/**
 * Web gateway for the Hangul AI Workbench: one desktop main process per browser
 * session (session-host.cjs on the fake 'electron'), the browser host page, and the
 * HTTP routes the session's frames need.
 */
import { createConversionHandler } from './convert.mjs'
import { createServer } from 'node:http'
import { fork } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import path from 'node:path'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import { WebSocketServer } from 'ws'
import { REFUSALS, clientIp, createSessionGuard, isAutomated } from './abuse-guard.mjs'
import { createPopupRoutes, popupDevEnabled, popupLocalRequest } from './popup-routes.mjs'
import { createNoticeFeed } from './notice-feed.mjs'
import { createPromoFeed } from './promo-feed.mjs'
import {
  createRecordAiLimiter,
  recordAiLimitsFromEnv,
  createRecordCookie,
  generateRecordText,
  parsePumuiAiRequest,
  parseQuizAiRequest,
  parseRecordAiRequest,
} from './record-ai.mjs'
import { parseRenameAiRequest } from './rename-ai.mjs'
import { readYoutubeTranscript } from './quiz-youtube.mjs'
import { createEcoBalance } from './eco-balance.mjs'
import { createWorkAi } from './bedrock-ai.mjs'
import zlib from 'node:zlib'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const vertexTiers = createRequire(import.meta.url)('./vertex-auth.cjs')
// Only the gateway may hold provider secrets, never a forked work space.
const workAi = createWorkAi(process.env, {
  ecoBalance: createEcoBalance({
    project: process.env.OPENGATEWAY_STATE_PROJECT,
    token: vertexTiers.accessToken,
  }),
})
delete process.env.OPENGATEWAY_API_KEY
delete process.env.AWS_BEDROCK_API_KEY
delete process.env.AWS_BEDROCK_BASE_URL
delete process.env.ASARI_API_KEYS
delete process.env.HOONIFY_API_KEYS
const APP_ROOT = path.resolve(process.env.WEB_APP_ROOT || path.join(HERE, '..', '..'))
const CLIENT = path.join(HERE, 'client')
// the light 생기부 page (/saenggibu): the shell's record-web.html entry, built with its renderer
const RECORD_PAGE_DIR = path.join(APP_ROOT, 'apps', 'shell', 'out', 'renderer')
const SAMPLES = path.join(HERE, 'samples')
// short: the desktop's control socket lives under the session and Unix sockets cap paths near 104 bytes
const SESSIONS_ROOT = process.env.WEB_SESSIONS_ROOT || '/tmp/hs'
const PORT = Number(process.env.PORT || 8080)
// local preview binds to 127.0.0.1 (WEB_HOST); Cloud Run leaves it unset
const HOST = process.env.WEB_HOST || undefined
const popupRoutes = createPopupRoutes({
  repoDir: process.env.WEB_NOTICE_REPO,
  devDir: path.join(HERE, '..', 'dev', 'popups'),
})
const promoFeed = createPromoFeed()
// the 알림·홍보 목록: the public repository on Cloud Run, the checked-out drafts in the local preview
const noticeFeed = createNoticeFeed({
  repoDir: popupDevEnabled() ? process.env.WEB_NOTICE_REPO : undefined,
})
const PICTURE_TYPES = { png: 'image/png', jpg: 'image/jpeg', webp: 'image/webp', gif: 'image/gif' }
function withPopupEditor(body, req) {
  if (!popupDevEnabled() || !popupLocalRequest(req)) return body
  return body
    .toString()
    .replace(
      '</body>',
      '<a href="/__dev/popups/" class="pp-dev-entry">알림·홍보 관리 · 미리보기 전용</a></body>',
    )
}
const IDLE_MS = Number(process.env.WEB_SESSION_IDLE_MS || 5 * 60 * 1000)
const MAX_UPLOAD = 200 * 1024 * 1024
const DOC_EXT =
  /\.(hwp|hwpx|docx|doc|xlsx|xls|xlsm|csv|pptx|ppt|pdf|md|markdown|html|htm|epub|xmind|txt|odt|rtf|png|jpg|jpeg|zip)$/i
fs.mkdirSync(SESSIONS_ROOT, { recursive: true })

const conversionCatalog = await fsp
  .readFile(path.join(CLIENT, 'convert/out/catalog.json'), 'utf8')
  .catch((err) => {
    if (err.code !== 'ENOENT' || process.env.K_SERVICE) throw err
    return '{}'
  })
const answerConvert = await createConversionHandler({
  root: path.resolve(SESSIONS_ROOT + '-convert'),
  appRoot: APP_ROOT,
  catalog: JSON.parse(conversionCatalog),
  sameOrigin,
})

// ---------------------------------------------------------------- codec (browser ⇄ gateway)
function encode(value) {
  return JSON.stringify(value, function (key, v) {
    const raw = this[key]
    if (raw instanceof Uint8Array)
      return {
        __t: 'u8',
        b: Buffer.from(raw.buffer, raw.byteOffset, raw.byteLength).toString('base64'),
      }
    if (raw instanceof ArrayBuffer) return { __t: 'u8', b: Buffer.from(raw).toString('base64') }
    if (raw instanceof Date) return { __t: 'date', v: raw.getTime() }
    if (raw instanceof Map) return { __t: 'map', v: [...raw.entries()] }
    if (raw instanceof Set) return { __t: 'set', v: [...raw.values()] }
    if (raw instanceof Error) return { __t: 'err', message: raw.message }
    if (typeof raw === 'bigint') return Number(raw)
    return v
  })
}
function revive(value) {
  if (Array.isArray(value)) return value.map(revive)
  if (value && typeof value === 'object') {
    if (value.__t === 'u8') return new Uint8Array(Buffer.from(value.b, 'base64'))
    if (value.__t === 'date') return new Date(value.v)
    if (value.__t === 'map') return new Map(revive(value.v))
    if (value.__t === 'set') return new Set(revive(value.v))
    if (value.__t === 'err') return new Error(value.message)
    const out = {}
    for (const [k, v] of Object.entries(value)) out[k] = revive(v)
    return out
  }
  return value
}

// ---------------------------------------------------------------- sessions
const sessions = new Map()
/** who may open a new work space (abuse-guard.mjs): limits per address and in all */
const guard = createSessionGuard()
/**
 * Ends a session's program for good. The desktop main catches SIGTERM (sheets-main.ts turns it
 * into app.quit(), which the web edition does not act on), so a plain kill() left one process
 * behind per reload. Closing the IPC channel lets session-host exit on 'disconnect'; whatever
 * is still running after that is killed.
 */
function endChild(c) {
  if (c.exitCode !== null || c.signalCode !== null) return
  try {
    if (c.connected) c.disconnect()
  } catch {}
  c.kill()
  setTimeout(() => {
    if (c.exitCode === null && c.signalCode === null) c.kill('SIGKILL')
  }, 3000).unref()
}
for (const signal of ['SIGTERM', 'SIGINT']) {
  process.once(signal, () => {
    for (const s of sessions.values()) if (s.child) s.child.kill('SIGKILL')
    process.exit(0)
  })
}
class Session {
  constructor(id) {
    this.id = id
    this.dir = path.join(SESSIONS_ROOT, id)
    this.home = path.join(this.dir, 'home')
    this.uploads = path.join(this.home, '업로드')
    fs.mkdirSync(this.uploads, { recursive: true })
    // the trial's sample documents: every session gets its own copies to edit
    this.samples = path.join(this.home, '예시 문서')
    this.known = new Map()
    if (!fs.existsSync(this.samples)) {
      fs.mkdirSync(this.samples, { recursive: true })
      try {
        for (const name of fs.readdirSync(SAMPLES)) {
          const target = path.join(this.samples, name)
          fs.copyFileSync(path.join(SAMPLES, name), target)
          // a fresh copy is not a document the user saved: no download toast for it
          const info = fs.statSync(target)
          this.known.set(target, {
            handle: null,
            announced: false,
            size: info.size,
            mtime: info.mtimeMs,
          })
        }
      } catch {}
    }
    this.ws = null
    this.child = null
    /** the address that opened it, and since when no tab has been attached (abuse-guard.mjs) */
    this.ip = null
    this.idleSince = null
    this.pending = new Map()
    this.nextId = 1
    this.idleTimer = null
    this.watcher = null
    this.writeTimers = new Map()
  }
  start() {
    this.stop()
    const serverEnv = { ...process.env }
    delete serverEnv.AWS_BEDROCK_API_KEY
    delete serverEnv.AWS_BEDROCK_BASE_URL
    delete serverEnv.ASARI_API_KEYS
    delete serverEnv.HOONIFY_API_KEYS
    delete serverEnv.WEB_PROMO_READER
    delete serverEnv.WEB_PROMO_SHEET_ID
    delete serverEnv.WEB_PROMO_FOLDER_ID
    const child = fork(path.join(HERE, 'session-host.cjs'), [], {
      cwd: this.home,
      env: {
        ...serverEnv,
        HOME: this.home,
        TMPDIR: path.join(this.dir, 'tmp'),
        WEB_SESSION_DIR: this.dir,
        WEB_APP_ROOT: APP_ROOT,
        // the session's home reads the 알림·홍보 목록 from this server's copy
        WEB_NOTICE_URL: 'http://127.0.0.1:' + PORT + '/__web/notices.json',
        NODE_ENV: 'production',
      },
      serialization: 'advanced',
      stdio: ['ignore', 'inherit', 'inherit', 'ipc'],
    })
    fs.mkdirSync(path.join(this.dir, 'tmp'), { recursive: true })
    this.child = child
    child.on('message', (msg) => this.fromChild(msg))
    child.on('exit', (code, signal) => {
      if (this.child === child) {
        this.child = null
        console.warn('[gateway] session program ended', { code, signal })
        this.toBrowser({ t: 'session-ended', code })
      }
    })
    this.watch()
  }
  stop() {
    if (this.child) {
      const c = this.child
      this.child = null
      endChild(c)
    }
    if (this.watcher) {
      this.watcher.close()
      this.watcher = null
    }
    for (const r of this.pending.values()) r({ ok: false, error: 'session restarted' })
    this.pending.clear()
  }
  dispose() {
    this.stop()
    sessions.delete(this.id)
    fsp.rm(this.dir, { recursive: true, force: true }).catch(() => {})
  }
  toChild(msg) {
    if (this.child && this.child.connected) this.child.send(msg)
  }
  requestChild(msg) {
    return new Promise((resolve) => {
      const id = 'g' + this.nextId++
      this.pending.set(id, resolve)
      this.toChild({ ...msg, id })
      setTimeout(() => {
        if (this.pending.delete(id)) resolve({ ok: false, error: 'timeout' })
      }, 120_000)
    })
  }
  toBrowser(msg) {
    if (this.ws && this.ws.readyState === 1) this.ws.send(encode(msg))
  }
  fromChild(msg) {
    if (msg.t === 'reply' && typeof msg.id === 'string' && msg.id.startsWith('g')) {
      const resolve = this.pending.get(msg.id)
      this.pending.delete(msg.id)
      if (resolve) resolve(msg)
      return
    }
    if (msg.t === 'dialog') return void this.dialog(msg)
    if (msg.t === 'ai-flood') return void this.closeForFlood()
    this.toBrowser(msg)
  }
  /**
   * A work space that sent AI requests past its limit (vertex-auth.cjs): no person does that,
   * so it is closed. Its address is not blocked; other people there go on as before.
   */
  closeForFlood() {
    console.warn('[gateway] work space closed: AI requests past the limit')
    this.toBrowser({ t: 'refused', ...REFUSALS['ai-flood'] })
    const ws = this.ws
    this.ws = null
    if (ws) ws.close()
    this.dispose()
  }
  /** dialogs: the browser answers in its own terms, paths are made here */
  async dialog(msg) {
    this.toBrowser(msg)
    const answer = await new Promise((resolve) => this.pending.set('d' + msg.id, resolve))
    let reply = { t: 'reply', id: msg.id }
    if (msg.kind === 'message')
      reply = { ...reply, response: answer.response, checkboxChecked: answer.checkboxChecked }
    else if (msg.kind === 'open')
      reply = { ...reply, filePaths: (answer.paths || []).filter((p) => this.owns(p)) }
    else if (msg.kind === 'save') {
      if (!answer.name) reply = { ...reply, filePath: '' }
      else {
        const dir = this.saveDirFor(msg.options && msg.options.defaultPath)
        const filePath = path.join(dir, path.basename(String(answer.name)))
        this.known.set(filePath, { handle: answer.handle ?? null, announced: false })
        reply = { ...reply, filePath }
      }
    }
    this.toChild(reply)
  }
  saveDirFor(defaultPath) {
    if (defaultPath && path.isAbsolute(defaultPath)) {
      const dir = path.dirname(defaultPath)
      if (this.owns(dir) && fs.existsSync(dir)) return dir
    }
    const docs = path.join(this.home, 'Documents')
    fs.mkdirSync(docs, { recursive: true })
    return docs
  }
  owns(p) {
    const rel = path.relative(this.dir, path.resolve(String(p)))
    return !!rel && !rel.startsWith('..') && !path.isAbsolute(rel)
  }
  /** documents written anywhere under the session's home go back to the browser */
  watch() {
    try {
      this.watcher = fs.watch(this.home, { recursive: true }, (_event, name) => {
        if (
          !name ||
          !DOC_EXT.test(name) ||
          /(^|\/)\.|\.tmp$|~$/.test(name) ||
          name.includes('/.config/')
        )
          return
        const full = path.join(this.home, name)
        clearTimeout(this.writeTimers.get(full))
        this.writeTimers.set(
          full,
          setTimeout(() => this.announce(full), 600),
        )
      })
    } catch (err) {
      console.warn('[gateway] watch failed', err)
    }
  }
  async announce(full) {
    this.writeTimers.delete(full)
    let info
    try {
      info = await fsp.stat(full)
    } catch {
      return
    }
    if (!info.isFile()) return
    const known = this.known.get(full)
    if (known && known.size === info.size && known.mtime === info.mtimeMs) return
    const entry = {
      handle: known?.handle ?? null,
      announced: true,
      size: info.size,
      mtime: info.mtimeMs,
    }
    this.known.set(full, entry)
    // an upload is registered by /__upload with its size and time, so it returned above;
    // a new file here was written by the app (an opened .hwp saved as .hwpx beside it)
    this.toBrowser({
      t: 'file-written',
      path: full,
      name: path.basename(full),
      size: info.size,
      handle: entry.handle,
    })
  }
}

/** the running work spaces, as the guard counts them (abuse-guard.mjs) */
function liveWorkSpaces() {
  return [...sessions.values()]
    .filter((s) => s.child)
    .map((s) => ({ sid: s.id, ip: s.ip, idleSince: s.ws ? null : s.idleSince }))
}

function sessionFromCookie(req) {
  const m = /(?:^|;\s*)hs=([A-Za-z0-9_-]{16,64})/.exec(req.headers.cookie || '')
  if (m) return m[1]
  try {
    const u = new URL(req.url, 'http://localhost')
    const q = u.searchParams.get('hs')
    if (q && /^[A-Za-z0-9_-]{16,64}$/.test(q)) return q
    if (req.headers.referer) {
      const ref = new URL(req.headers.referer)
      const rq = ref.searchParams.get('hs')
      if (rq && /^[A-Za-z0-9_-]{16,64}$/.test(rq)) return rq
    }
  } catch {}
  return null
}
function sessionCookie(req, sid) {
  const https = req.headers['x-forwarded-proto'] === 'https'
  return (
    'hs=' +
    sid +
    '; Path=/; HttpOnly; ' +
    (https ? 'SameSite=None; Secure; Partitioned' : 'SameSite=Lax')
  )
}
/** a state-changing request must come from this site's own pages (Origin set by the browser) */
function sameOrigin(req) {
  const origin = req.headers.origin
  if (!origin) return false
  try {
    const host = req.headers['x-forwarded-host'] || req.headers.host
    return new URL(origin).host === host
  } catch {
    return false
  }
}

// ---------------------------------------------------------------- HTTP
const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json',
  '.wasm': 'application/wasm',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.otf': 'font/otf',
  '.pdf': 'application/pdf',
}
// Only advertise a full class when the operator has verified the provider quota
// and both gateway limits can admit it. The browser cannot raise those limits.
const recordLimits = recordAiLimitsFromEnv()
const behaviorMeta =
  process.env.WEB_BEHAVIOR_PARALLEL === '24' &&
  Math.min(recordLimits.inFlight, recordLimits.totalInFlight) >= 24
    ? '<meta name="web-behavior-parallel" content="24">'
    : ''
const convertLink = '<script defer src="/__web/convert-link.js"></script>'
const FRAME_SCRIPT =
  behaviorMeta +
  '<script src="/__web/frame.js' +
  (vertexTiers.ADVANCED_ENABLED ? '?adv=1' : '') +
  '"></script>'

/** App schemes become same-origin paths on the web, so CSP that names a scheme also allows 'self'. */
const WEB_SCHEMES = /^(https?|data|blob|wss?|mediastream|filesystem):$/i
function relaxCsp(csp) {
  return String(csp)
    .split(';')
    .map((d) => {
      const tokens = d.trim().split(/\s+/)
      if (tokens.length < 2) return d
      const hasScheme = tokens
        .slice(1)
        .some((t) => /^[a-z][a-z0-9+.-]*:$/i.test(t) && !WEB_SCHEMES.test(t))
      if (hasScheme && !tokens.includes("'self'") && !tokens.includes("'none'"))
        tokens.push("'self'")
      return ' ' + tokens.join(' ')
    })
    .join(';')
    .trim()
}

function injectFrame(html, home = false) {
  let text = Buffer.from(html).toString('utf8')
  text = text.replace(
    /(<meta[^>]+http-equiv=["']Content-Security-Policy["'][^>]*content=")([^"]*)(")/gi,
    (_m, a, csp, b) => a + relaxCsp(csp) + b,
  )
  if (text.includes('/__web/frame.js')) return text
  const head = /<head[^>]*>/i.exec(text)
  if (head)
    return (
      text.slice(0, head.index + head[0].length) +
      FRAME_SCRIPT +
      (home ? convertLink : '') +
      text.slice(head.index + head[0].length)
    )
  return FRAME_SCRIPT + text
}

async function readBody(req, limit) {
  const chunks = []
  let size = 0
  for await (const c of req) {
    size += c.length
    if (size > limit) throw Object.assign(new Error('too large'), { status: 413 })
    chunks.push(c)
  }
  return Buffer.concat(chunks)
}

function send(res, status, body, headers = {}) {
  res.writeHead(status, { 'Cache-Control': 'no-store', ...headers })
  res.end(body)
}

// Built editor files carry a content hash in their name (index-B8ntjEV5.js), so they never
// change under one URL: the browser may keep them, and they are sent compressed. The sheets
// bundle alone is 21 MB raw, 3.5 MB with brotli. Compressed copies are made once per file.
const HASHED = /[-.][A-Za-z0-9_]{8}\.(js|mjs|css|wasm|ttf|otf|woff2?|png|svg|json)$/
const COMPRESSIBLE = /\.(js|mjs|css|html|json|wasm|svg|ttf|otf|txt)$/i
const packed = new Map()
function pickEncoding(req) {
  const accept = String(req?.headers?.['accept-encoding'] || '')
  return /\bbr\b/.test(accept) ? 'br' : /\bgzip\b/.test(accept) ? 'gzip' : null
}
function packOnce(key, body, enc) {
  const k = enc + ':' + key
  let hit = packed.get(k)
  if (!hit) {
    hit =
      enc === 'br'
        ? zlib.brotliCompressSync(body, {
            params: {
              [zlib.constants.BROTLI_PARAM_QUALITY]: 9,
              [zlib.constants.BROTLI_PARAM_SIZE_HINT]: body.length,
            },
          })
        : zlib.gzipSync(body, { level: 6 })
    packed.set(k, hit)
  }
  return hit
}
function sendBody(req, res, status, body, headers, { cacheKey = null, immutable = false } = {}) {
  const type = String(headers['Content-Type'] || '')
  const h = {
    ...headers,
    'Cache-Control': immutable ? 'public, max-age=31536000, immutable' : 'no-store',
    Vary: 'Accept-Encoding',
  }
  const enc =
    body.length > 1024 &&
    (COMPRESSIBLE.test(cacheKey || '') ||
      /^(text\/|application\/(javascript|json|wasm))/.test(type))
      ? pickEncoding(req)
      : null
  if (enc) {
    body = cacheKey
      ? packOnce(cacheKey, body, enc)
      : enc === 'br'
        ? zlib.brotliCompressSync(body, { params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 5 } })
        : zlib.gzipSync(body, { level: 6 })
    h['Content-Encoding'] = enc
  }
  h['Content-Length'] = body.length
  res.writeHead(status, h)
  res.end(req?.method === 'HEAD' ? undefined : body)
}

async function serveFile(res, file, { inject = false, req = null } = {}) {
  let body
  try {
    body = await fsp.readFile(file)
  } catch {
    return send(res, 404, 'not found')
  }
  const type = MIME[path.extname(file).toLowerCase()] || 'application/octet-stream'
  if (inject && type.startsWith('text/html'))
    body = Buffer.from(injectFrame(body, file === path.join(RECORD_PAGE_DIR, 'index.html')))
  const immutable = HASHED.test(file) && !type.startsWith('text/html')
  // app files are the same for every session: compress them once. Only a hashed name keeps
  // its content; index.html changes with every build, and a copy kept from before a rebuild
  // points at assets the build has deleted, which leaves the window blank.
  const appFile = file.startsWith(APP_ROOT + path.sep) || file.startsWith(CLIENT + path.sep)
  sendBody(
    req,
    res,
    200,
    body,
    { 'Content-Type': type },
    { cacheKey: appFile && immutable ? file + (inject ? '#i' : '') : null, immutable },
  )
}

async function serveVideo(req, res, file) {
  let info
  try {
    info = await fsp.stat(file)
  } catch {
    return send(res, 404, 'not found')
  }
  const size = info.size
  const base = {
    'Content-Type': 'video/mp4',
    'Accept-Ranges': 'bytes',
    'Cache-Control': 'public, max-age=86400',
  }
  const m = /^bytes=(\d*)-(\d*)$/.exec(String(req.headers.range || ''))
  if (!m) {
    res.writeHead(200, { ...base, 'Content-Length': size })
    return req.method === 'HEAD' ? res.end() : fs.createReadStream(file).pipe(res)
  }
  let start = m[1] === '' ? size - Number(m[2]) : Number(m[1])
  let end = m[1] === '' || m[2] === '' ? size - 1 : Math.min(size - 1, Number(m[2]))
  if (!(start >= 0 && start <= end && end < size)) {
    res.writeHead(416, { ...base, 'Content-Range': 'bytes */' + size })
    return res.end()
  }
  res.writeHead(206, {
    ...base,
    'Content-Range': 'bytes ' + start + '-' + end + '/' + size,
    'Content-Length': end - start + 1,
  })
  return req.method === 'HEAD' ? res.end() : fs.createReadStream(file, { start, end }).pipe(res)
}

function allowedAppFile(file) {
  const rel = path.relative(APP_ROOT, file)
  if (rel.startsWith('..') || path.isAbsolute(rel)) return false
  return /^(apps\/[^/]+\/out\/renderer\/|apps\/[^/]+\/(public|resources)\/|node_modules\/)/.test(
    rel.split(path.sep).join('/'),
  )
}

const recordAiLimiter = createRecordAiLimiter(recordLimits)
/**
 * the light 생기부 page's signed browser cookie (record-ai.mjs createRecordCookie). Its secret
 * is the same on every server and after a restart (WEB_RECORD_COOKIE_SECRET); without it a
 * server makes its own, and the browsers it signed count by address after a restart.
 */
if (!process.env.WEB_RECORD_COOKIE_SECRET && process.env.K_SERVICE)
  console.warn(
    '[record-ai] WEB_RECORD_COOKIE_SECRET is not set: browsers are told apart only until a restart',
  )
const recordCookie = createRecordCookie(
  process.env.WEB_RECORD_COOKIE_SECRET || randomBytes(32).toString('hex'),
)
const RECORD_COOKIE = 'hr'
function recordBrowser(req) {
  const value = new RegExp('(?:^|;\\s*)' + RECORD_COOKIE + '=([^;]+)').exec(
    req.headers.cookie || '',
  )
  return value ? recordCookie.verify(value[1]) : null
}
/** an answer the light 생기부 page waits for at most this long (one Vertex request rarely takes 20s) */
const RECORD_AI_TIMEOUT_MS = 90_000
/** the page sends an instruction and a text of at most MAX_TEXT characters each (record-ai.mjs) */
const RECORD_AI_BODY_LIMIT = 256 * 1024
/** the light 품의서 page may also send one cart screenshot (≤ 5 MB raw ≈ 6.7 MB base64) */
const PUMUI_AI_BODY_LIMIT = 8 * 1024 * 1024
/** the light 똑딱파일명 page sends a request and at most 100 masked file names (rename-ai.mjs) */
const RENAME_AI_BODY_LIMIT = 64 * 1024
/** the light 똑딱퀴즈 page sends one YouTube URL to extract captions */
const QUIZ_YOUTUBE_BODY_LIMIT = 4 * 1024
const QUIZ_YOUTUBE_TIMEOUT_MS = 45_000
/** static templates and BGM shipped under apps/shell/resources/special-features */
const QUIZ_ASSETS = {
  'quiz-worksheet.pdf': 'application/pdf',
  'quiz-answers.pdf': 'application/pdf',
  'quizn-template.xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  'blooket-template.xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  'quiz-bgm.mp3': 'audio/mpeg',
}

function ensureRecordCookieHeader(req) {
  const headers = {}
  if (!recordBrowser(req))
    headers['Set-Cookie'] =
      RECORD_COOKIE +
      '=' +
      recordCookie.issue() +
      '; Path=/; Max-Age=31536000; HttpOnly; SameSite=Lax' +
      (req.headers['x-forwarded-proto'] === 'https' ? '; Secure' : '')
  return headers
}

/**
 * A light page (record-web.html for /saenggibu, pumui-web.html for /ttokpumui, sign-web.html
 * for /ttoksign): a plain page of the built renderer with no work space behind it. The built
 * page names its files relative to itself, which the app-file route serves; the icon and the
 * 알림·홍보 popups are the web app's own (client/).
 */
async function sendLightPage(res, file, title, headers, req) {
  const page = await fsp.readFile(path.join(RECORD_PAGE_DIR, file), 'utf8').catch(() => null)
  if (!page) return send(res, 503, title + ' 화면을 준비하고 있어요. 잠시 뒤 다시 열어 주세요.')
  const head =
    (file === 'home-web.html' ? convertLink : '') +
    (file === 'record-web.html' ? behaviorMeta : '') +
    '<base href="/__file' +
    encodeURI(RECORD_PAGE_DIR) +
    '/"><link rel="icon" href="/__web/icon.png"><link rel="stylesheet" href="/__web/announcements.css">'
  const popups = '<script type="module" src="/__web/announcements.js"></script></body>'
  const html = page.replace('<head>', '<head>' + head).replace('</body>', popups)
  return send(res, 200, req ? withPopupEditor(html, req) : html, {
    'Content-Type': 'text/html; charset=utf-8',
    ...headers,
  })
}

/**
 * POST /__web/record-ai (light 생기부), POST /__web/pumui-ai (light 똑딱품의) and
 * POST /__web/rename-ai (light 똑딱파일명), plus /__web/quiz-ai inside the web work space.
 * Only this site's own page in a person's browser may ask; the limits and the models are
 * chosen by the server, whatever the request says.
 */
async function answerLightAi(req, res, { route, screenName, bodyLimit, parse, browser }) {
  const json = (status, body, headers = {}) =>
    send(res, status, JSON.stringify(body), {
      'Content-Type': 'application/json; charset=utf-8',
      ...headers,
    })
  if (req.method !== 'POST') return json(405, { error: '요청을 읽지 못했어요.' })
  const fetchSite = req.headers['sec-fetch-site']
  if (!sameOrigin(req) || (fetchSite && fetchSite !== 'same-origin') || isAutomated(req))
    return json(403, { error: '똑딱작업실 ' + screenName + ' 화면에서만 쓸 수 있어요.' })
  let parsed
  try {
    const body = await readBody(req, bodyLimit)
    parsed = parse(JSON.parse(body.toString('utf8')))
  } catch {
    parsed = { ok: false, error: '보낼 내용이 너무 길거나 읽을 수 없어요.' }
  }
  if (!parsed.ok) return json(400, { error: parsed.error })
  // one browser is its signed cookie (set with the page); a request without one counts by address
  const turn = recordAiLimiter.take({
    browser: browser ?? recordBrowser(req),
    address: clientIp(req),
  })
  if (!turn.ok)
    return json(
      turn.busy ? 503 : 429,
      { error: turn.busy ? 'busy' : 'rate-limit', retryAfter: turn.retryAfter },
      { 'Retry-After': String(turn.retryAfter) },
    )
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), RECORD_AI_TIMEOUT_MS)
  // the page called the request off ([멈추기]) or went away
  res.on('close', () => {
    if (!res.writableEnded) controller.abort()
  })
  try {
    const text = await workAi.answer(route, parsed.request, {
      signal: controller.signal,
      vertex: (signal, request, onSuccess) =>
        generateRecordText(request, {
          onSuccess,
          fetch: globalThis.fetch,
          token: vertexTiers.accessToken,
          onUnauthorized: vertexTiers.clearAccessToken,
          baseUrl: vertexTiers.vertexBaseUrl(),
          chain: route === 'record' ? vertexTiers.recordModelChain : vertexTiers.basicModelChain,
          onRefused: vertexTiers.noteRefused,
          onFailure: (model, status) => console.warn(model, status),
          signal,
        }),
    })
    return json(200, { text })
  } catch (err) {
    if (res.destroyed) return
    if (controller.signal.aborted) return json(504, { error: 'timeout' })
    // every model busy is the AI's capacity (503); anything else is an AI error (502)
    return err && err.status === 503
      ? json(503, { error: 'overloaded' }, { 'Retry-After': '10' })
      : json(502, { error: 'upstream' })
  } finally {
    clearTimeout(timer)
    turn.release()
  }
}

function answerRecordAi(req, res) {
  return answerLightAi(req, res, {
    route: 'record',
    screenName: '생기부',
    bodyLimit: RECORD_AI_BODY_LIMIT,
    parse: parseRecordAiRequest,
  })
}

function answerPumuiAi(req, res) {
  return answerLightAi(req, res, {
    route: 'pumui',
    screenName: '품의서 생성',
    bodyLimit: PUMUI_AI_BODY_LIMIT,
    parse: parsePumuiAiRequest,
  })
}

function answerRenameAi(req, res) {
  return answerLightAi(req, res, {
    route: 'rename',
    screenName: '똑딱파일명',
    bodyLimit: RENAME_AI_BODY_LIMIT,
    parse: parseRenameAiRequest,
  })
}

function answerQuizAi(req, res) {
  const sid = sessionFromCookie(req)
  const browser = recordBrowser(req) ?? (sid && sessions.has(sid) ? 'quiz:' + sid : null)
  return answerLightAi(req, res, {
    route: 'quiz',
    screenName: '똑딱퀴즈',
    bodyLimit: RECORD_AI_BODY_LIMIT,
    parse: parseQuizAiRequest,
    browser,
  })
}

async function answerQuizYoutube(req, res) {
  const json = (status, body, headers = {}) =>
    send(res, status, JSON.stringify(body), {
      'Content-Type': 'application/json; charset=utf-8',
      ...headers,
    })
  if (req.method !== 'POST') return json(405, { ok: false, error: '요청을 읽지 못했어요.' })
  const fetchSite = req.headers['sec-fetch-site']
  if (!sameOrigin(req) || (fetchSite && fetchSite !== 'same-origin') || isAutomated(req))
    return json(403, { ok: false, error: '똑딱작업실 똑딱퀴즈 화면에서만 쓸 수 있어요.' })
  let targetUrl = ''
  try {
    const raw = await readBody(req, QUIZ_YOUTUBE_BODY_LIMIT)
    const body = JSON.parse(raw.toString('utf8'))
    if (typeof body?.url === 'string') targetUrl = body.url.trim()
  } catch {
    return json(400, { ok: false, error: '유튜브 주소를 확인해 주세요.' })
  }
  if (!targetUrl) return json(400, { ok: false, error: '유튜브 주소를 확인해 주세요.' })
  const turn = recordAiLimiter.take({
    browser: recordBrowser(req),
    address: clientIp(req),
  })
  if (!turn.ok)
    return json(
      turn.busy ? 503 : 429,
      { ok: false, error: '잠시 후 다시 시도해 주세요.' },
      { 'Retry-After': String(turn.retryAfter) },
    )
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), QUIZ_YOUTUBE_TIMEOUT_MS)
  res.on('close', () => {
    if (!res.writableEnded) controller.abort()
  })
  try {
    const result = await readYoutubeTranscript(targetUrl, globalThis.fetch, controller.signal, {
      vertex: {
        baseUrl: vertexTiers.vertexBaseUrl(),
        token: vertexTiers.accessToken,
        onUnauthorized: vertexTiers.clearAccessToken,
        chain: vertexTiers.basicModelChain,
        onRefused: vertexTiers.noteRefused,
        onSuccess: (model) => console.info(JSON.stringify({ provider: 'vertex-youtube', model })),
      },
    })
    return json(200, result)
  } finally {
    clearTimeout(timer)
    turn.release()
  }
}

async function serveQuizAsset(req, res, name) {
  if (!['GET', 'HEAD'].includes(req.method)) return send(res, 405, '', { Allow: 'GET, HEAD' })
  if (!Object.hasOwn(QUIZ_ASSETS, name)) return send(res, 404, 'not found')
  const file = path.join(APP_ROOT, 'apps', 'shell', 'resources', 'special-features', name)
  const bytes = await fsp.readFile(file).catch(() => null)
  if (!bytes) return send(res, 404, 'not found')
  return send(res, 200, req.method === 'HEAD' ? '' : bytes, {
    'Content-Type': QUIZ_ASSETS[name],
    'Cache-Control': 'public, max-age=3600',
    'Cross-Origin-Resource-Policy': 'same-origin',
    'X-Content-Type-Options': 'nosniff',
  })
}

// the two OFL template fonts the 똑딱퀴즈 worksheet PDF draws with, fetched only when a PDF
// is made so the page script stays small (packages/ui/template-fonts, copied by web/build.mjs)
const QUIZ_FONTS = new Set(['Pretendard-Regular.otf', 'Pretendard-Bold.otf'])

async function serveQuizFont(req, res, name) {
  if (!['GET', 'HEAD'].includes(req.method)) return send(res, 405, '', { Allow: 'GET, HEAD' })
  if (!QUIZ_FONTS.has(name)) return send(res, 404, 'not found')
  const file = path.join(APP_ROOT, 'packages', 'ui', 'template-fonts', name)
  const bytes = await fsp.readFile(file).catch(() => null)
  if (!bytes) return send(res, 404, 'not found')
  return send(res, 200, req.method === 'HEAD' ? '' : bytes, {
    'Content-Type': 'font/otf',
    'Cache-Control': 'public, max-age=86400',
    'Cross-Origin-Resource-Policy': 'same-origin',
    'X-Content-Type-Options': 'nosniff',
  })
}

async function handleHttp(req, res) {
  const url = new URL(req.url, 'http://localhost')
  const p = url.pathname
  if (p === '/__web/convert') return answerConvert(req, res)
  if (await popupRoutes(req, res, p)) return
  if (p === '/api/health')
    return send(res, 200, '{"ok":true}', { 'Content-Type': 'application/json' })
  // what the 똑딱작업실 extension keeps and sends (linked from its Chrome Web Store listing)
  if (p === '/privacy/extension') {
    const body = await fsp.readFile(path.join(CLIENT, 'privacy-extension.html'))
    return send(res, 200, body, { 'Content-Type': 'text/html; charset=utf-8' })
  }
  // the 화면 이름표 the 똑딱작업실 extension refreshes from (names only, no session)
  if (p === '/edufine/screen-map.json') {
    const body = await fsp
      .readFile(path.join(CLIENT, 'edufine', 'screen-map.json'))
      .catch(() => null)
    return body
      ? send(res, 200, body, {
          'Content-Type': 'application/json; charset=utf-8',
          'Cache-Control': 'no-store',
        })
      : send(res, 404, 'not found')
  }
  // the 똑딱작업실 extension test build the intro page's 테스트 dialog downloads (web/build.mjs)
  if (p === '/edufine/extension.zip') {
    const body = await fsp.readFile(path.join(CLIENT, 'edufine', 'extension.zip')).catch(() => null)
    return body
      ? send(res, 200, body, {
          'Content-Type': 'application/zip',
          // header values stay ASCII; the Korean name goes in the RFC 5987 form
          'Content-Disposition':
            'attachment; filename="ttokttak-extension-0.13.10.zip"; filename*=UTF-8\'\'' +
            encodeURIComponent('똑딱작업실-크롬확장-0.13.10.zip'),
          'Cache-Control': 'no-store',
        })
      : send(res, 404, 'not found')
  }
  // the page 똑딱작업실 opens after [K-에듀파인으로 보내기]: it asks the extension to bring the
  // task's site forward (no session, no work: the extension takes that from the app).
  // /edufine/go is the address 0.15.5 and earlier open.
  if (p === '/go' || p === '/go.js' || p === '/edufine/go' || p === '/edufine/go.js') {
    const js = p.endsWith('.js')
    const body = await fsp.readFile(path.join(CLIENT, js ? 'go.js' : 'go.html')).catch(() => null)
    return body
      ? send(res, 200, body, {
          'Content-Type': js ? 'text/javascript; charset=utf-8' : 'text/html; charset=utf-8',
          'Cache-Control': 'no-store',
        })
      : send(res, 404, 'not found')
  }
  // the intro and download page, behind the app's 소개 및 다운로드 button; the address opens
  // straight on the app (/ and the earlier /app)
  if (p === '/intro' || p === '/intro/') {
    const body = await fsp.readFile(path.join(CLIENT, 'intro.html'))
    return send(res, 200, withPopupEditor(body, req), {
      'Content-Type': 'text/html; charset=utf-8',
    })
  }
  // /saenggibu (with a trailing slash or a query such as ?utm_source=…, too) is the light
  // 생기부 page: the 생기부 screen as a plain page that asks the AI at /__web/record-ai, with no
  // work space behind it. It is never moved to the next server: the 똑딱작업실 extension talks
  // only to this address.
  if (p === '/saenggibu' || p === '/saenggibu/') {
    // the AI route tells browsers apart by this signed cookie (record-ai.mjs)
    return sendLightPage(res, 'record-web.html', '생기부', ensureRecordCookieHeader(req))
  }
  if (p === '/__web/record-ai') return answerRecordAi(req, res)
  // /ttokpumui is the light 품의서 생성 page: reads Excel/CSV/PDF/Hangul files in the browser and
  // asks the AI at /__web/pumui-ai with no work space behind it. Never moved to the overflow
  // servers so the 똑딱작업실 extension keeps talking to this address. WEB_PUMUI_LIGHT=0 puts it
  // back on the whole app, opened on 똑딱업무 › 품의서 생성 (edition.ts webAddressFeature).
  const pumuiLight = process.env.WEB_PUMUI_LIGHT !== '0'
  if (pumuiLight && (p === '/ttokpumui' || p === '/ttokpumui/')) {
    return sendLightPage(res, 'pumui-web.html', '똑딱품의', ensureRecordCookieHeader(req))
  }
  if (p === '/__web/pumui-ai') return answerPumuiAi(req, res)
  // /ttoksign is the light 똑딱서명 page: PDF and Hangul documents are opened, signed and saved
  // in the browser, and no document comes to this server. WEB_SIGN_LIGHT=0 puts the address
  // back on the whole app, opened on 똑딱업무 › 똑딱서명 (edition.ts webAddressFeature).
  const signLight = process.env.WEB_SIGN_LIGHT !== '0'
  if (signLight && (p === '/ttoksign' || p === '/ttoksign/')) {
    return sendLightPage(res, 'sign-web.html', '똑딱서명', {})
  }
  if ((p === '/app' || p === '/app/') && url.searchParams.get('open') === 'convert') {
    url.searchParams.delete('open')
    return send(res, 302, '', { Location: '/ttokconvert' + url.search })
  }
  if (p === '/ttokconvert' || p === '/ttokconvert/') {
    const page = await fsp.readFile(path.join(CLIENT, 'convert/out/index.html'), 'utf8')
    const base =
      '<base href="/__file' +
      encodeURI(RECORD_PAGE_DIR) +
      '/"><link rel="icon" href="/__web/icon.png">'
    const html = page
      .replace('<head>', '<head>' + base)
      .replace('</body>', '<script type="module" src="/__web/announcements.js"></script></body>')
    return send(res, 200, html, { 'Content-Type': 'text/html; charset=utf-8' })
  }
  // /ttokrename is the light 똑딱파일명 page: the files are picked, renamed and saved in the
  // browser; only their names (numbers masked) and the request come to /__web/rename-ai.
  if (p === '/ttokrename' || p === '/ttokrename/') {
    // the AI route tells browsers apart by this signed cookie (record-ai.mjs)
    return sendLightPage(res, 'rename-web.html', '똑딱파일명', ensureRecordCookieHeader(req))
  }
  if (p === '/__web/rename-ai') return answerRenameAi(req, res)
  // /ttokquiz is the light 똑딱퀴즈 page: PDF and Hangul sources are parsed in the browser,
  // YouTube captions use /__web/quiz-youtube, templates load from /__web/quiz-asset/, and AI
  // requests go to /__web/quiz-ai with no work space behind it. WEB_QUIZ_LIGHT=0 restores /app.
  const quizLight = process.env.WEB_QUIZ_LIGHT !== '0'
  if (quizLight && (p === '/ttokquiz' || p === '/ttokquiz/')) {
    return sendLightPage(res, 'quiz-web.html', '똑딱퀴즈', ensureRecordCookieHeader(req))
  }
  if (p === '/__web/quiz-ai') return answerQuizAi(req, res)
  if (p === '/__web/quiz-youtube') return answerQuizYoutube(req, res)
  if (p.startsWith('/__web/quiz-asset/'))
    return serveQuizAsset(req, res, p.slice('/__web/quiz-asset/'.length))
  if (p.startsWith('/__web/quiz-font/'))
    return serveQuizFont(req, res, p.slice('/__web/quiz-font/'.length))
  // / is the light home hub page: renders TrialHome, 똑딱업무 list and 똑딱수업 with no work
  // space behind them; only document editing/organization hand off to /app.
  // WEB_HOME_LIGHT=0 puts / back on the full work space.
  const homeLight = process.env.WEB_HOME_LIGHT !== '0'
  if (homeLight && (p === '/' || p === '/index.html')) {
    return sendLightPage(res, 'home-web.html', '똑딱작업실', {}, req)
  }
  if (
    (!homeLight && (p === '/' || p === '/index.html')) ||
    p === '/app' ||
    p === '/app/' ||
    (!pumuiLight && (p === '/ttokpumui' || p === '/ttokpumui/')) ||
    (!signLight && (p === '/ttoksign' || p === '/ttoksign/')) ||
    (!quizLight && (p === '/ttokquiz' || p === '/ttokquiz/'))
  ) {
    // an address blocked for opening too many work spaces is told so at the door
    if (guard.bannedUntil(clientIp(req))) {
      const r = REFUSALS.banned
      return send(
        res,
        429,
        '<!doctype html><meta charset="utf-8"><title>똑딱작업실</title><p style="font:16px/1.6 sans-serif;margin:3em auto;max-width:32em"><b>' +
          r.title +
          '</b><br>' +
          r.detail +
          '</p>',
        { 'Content-Type': 'text/html; charset=utf-8' },
      )
    }
    const headers = {}
    let sid = sessionFromCookie(req)
    // a newcomer to a full server goes straight to the next one (WEB_OVERFLOW_URL, another
    // Cloud Run service) at the same address, before loading the app here; a work space
    // already open on this server (a reload) stays
    const overflow = process.env.WEB_OVERFLOW_URL
    if (overflow && !(sid && sessions.has(sid)) && guard.isFull(liveWorkSpaces())) {
      return send(res, 302, '', { Location: new URL(req.url, overflow).href })
    }
    if (!sid) {
      sid = randomBytes(18).toString('base64url')
      headers['Set-Cookie'] = sessionCookie(req, sid)
    }
    const rawBody = await fsp.readFile(path.join(CLIENT, 'index.html'), 'utf8')
    const body = rawBody.replace('<html ', '<html data-hs="' + sid + '" ')
    return send(res, 200, withPopupEditor(body, req), {
      'Content-Type': 'text/html; charset=utf-8',
      ...headers,
    })
  }
  if (p.startsWith('/__web/') && p !== '/__web/preload.js' && p !== '/__web/quiz-ai') {
    // Only expose the current item. A media request can never select a Drive file.
    const promoMedia = /^\/__web\/promo-media\/(promo-[a-f0-9]{64})$/.exec(p)
    if (p === '/__web/promo.json' || promoMedia) {
      if (!['GET', 'HEAD'].includes(req.method)) return send(res, 405, '', { Allow: 'GET, HEAD' })
      const current = await promoFeed.current().catch(() => null)
      if (!promoMedia) {
        return send(res, 200, JSON.stringify({ item: current?.item ?? null }), {
          'Content-Type': 'application/json; charset=utf-8',
        })
      }
      if (!current?.picture || current.item.id !== promoMedia[1]) return send(res, 404, 'not found')
      return send(res, 200, current.picture.bytes, {
        'Content-Type': current.picture.type,
        'Cache-Control': 'private, max-age=300',
        'Cross-Origin-Resource-Policy': 'same-origin',
        'X-Content-Type-Options': 'nosniff',
      })
    }
    // the 알림·홍보 목록: the popups for the intro page and the web app, everything for the
    // session's home, and their uploaded pictures
    if (p === '/__web/announcements.json' || p === '/__web/notices.json') {
      const notices = await noticeFeed.list()
      const body =
        p === '/__web/notices.json'
          ? notices
          : {
              version: 1,
              items: notices.popups.filter((item) =>
                item.placements.some((place) => place === 'home' || place === 'app'),
              ),
            }
      return send(res, 200, JSON.stringify(body), {
        'Content-Type': 'application/json; charset=utf-8',
      })
    }
    const picture = /^\/__web\/popup-media\/([a-f0-9-]{36}\.(png|jpg|webp|gif))$/.exec(p)
    if (picture) {
      const bytes = await noticeFeed.picture(picture[1])
      if (!bytes) return send(res, 404, 'not found')
      return send(res, 200, bytes, {
        'Content-Type': PICTURE_TYPES[picture[2]],
        'Cache-Control': 'public, max-age=300',
        'X-Content-Type-Options': 'nosniff',
      })
    }
    // the license notices the desktop installer ships (apps/shell/build, copied by web/build.mjs)
    if (p === '/__web/licenses') {
      const body = await fsp
        .readFile(path.join(APP_ROOT, 'apps', 'shell', 'build', 'THIRD-PARTY-NOTICES.txt'))
        .catch(() => null)
      return body
        ? send(res, 200, body, { 'Content-Type': 'text/plain; charset=utf-8' })
        : send(res, 404, 'not found')
    }
    const file = path.normalize(path.join(CLIENT, p.slice('/__web/'.length)))
    if (!file.startsWith(CLIENT)) return send(res, 403, 'forbidden')
    // the intro film: Safari plays video only with byte ranges; cache it, it never changes under one name
    if (file.endsWith('.mp4')) return serveVideo(req, res, file)
    return serveFile(res, file, { req })
  }
  // the app's own built files do not depend on a session
  if (p.startsWith('/__file/')) {
    const file = path.resolve(decodeURIComponent(p.slice('/__file'.length)))
    if (allowedAppFile(file)) return serveFile(res, file, { inject: true, req })
  }
  const sid = sessionFromCookie(req)
  const session = sid ? sessions.get(sid) : null
  if (!session || !session.child) return send(res, 409, 'no session')

  if (p === '/__web/preload.js') {
    const reply = await session.requestChild({
      t: 'preload-of',
      wc: Number(url.searchParams.get('wc')),
    })
    const file = reply.value
    if (
      !file ||
      (!allowedAppFile(path.resolve(file)) && !/\/apps\/[^/]+\/out\/preload\//.test(file))
    ) {
      return send(res, 200, '/* no preload */', {
        'Content-Type': 'text/javascript; charset=utf-8',
      })
    }
    const code = await fsp.readFile(file, 'utf8')
    const wrapped =
      '(function(){var require=window.__electronRequire,process=window.__electronProcess,module={exports:{}},exports=module.exports,global=window;\n' +
      code +
      '\n})();'
    return send(res, 200, wrapped, { 'Content-Type': 'text/javascript; charset=utf-8' })
  }
  if (p.startsWith('/__proto/')) {
    const rest = p.slice('/__proto/'.length)
    const slash = rest.indexOf('/')
    const scheme = rest.slice(0, slash)
    const original = scheme + '://' + rest.slice(slash + 1) + url.search
    const body =
      req.method === 'GET' || req.method === 'HEAD' ? null : await readBody(req, MAX_UPLOAD)
    const headers = {}
    for (const [k, v] of Object.entries(req.headers))
      if (typeof v === 'string' && !/^(cookie|host|connection)$/i.test(k)) headers[k] = v
    const reply = await session.requestChild({
      t: 'proto',
      scheme,
      url: original,
      method: req.method,
      headers,
      body: body ? new Uint8Array(body) : null,
    })
    const out = reply.value || { status: 502, headers: {}, body: null }
    const h = { ...out.headers }
    delete h['content-length']
    delete h['content-encoding']
    delete h['x-frame-options']
    if (h['content-security-policy'])
      h['content-security-policy'] = relaxCsp(h['content-security-policy'])
    let data = out.body ? Buffer.from(out.body) : Buffer.alloc(0)
    const isHtml = String(h['content-type'] || '').startsWith('text/html')
    if (isHtml) data = Buffer.from(injectFrame(data))
    const status = out.status || 200
    // genoffice-app://<app>/assets/<name>-<hash>.<ext> is a built file: shared across sessions
    const appAsset =
      status === 200 && scheme === 'genoffice-app' && !isHtml && HASHED.test(url.pathname)
    const headersOut = {}
    for (const [k, v] of Object.entries(h))
      if (!/^cache-control$/i.test(k)) headersOut[k === 'content-type' ? 'Content-Type' : k] = v
    return sendBody(req, res, status, data, headersOut, {
      cacheKey: appAsset ? 'proto:' + url.pathname : null,
      immutable: appAsset,
    })
  }
  if (p.startsWith('/__file/')) {
    const file = path.resolve(decodeURIComponent(p.slice('/__file'.length)))
    if (!allowedAppFile(file) && !session.owns(file)) return send(res, 403, 'forbidden')
    return serveFile(res, file, { inject: true, req })
  }
  if (p === '/__upload' && req.method === 'POST') {
    const want = String(url.searchParams.get('path') || '')
    const target = path.resolve(want)
    if (!target.startsWith(session.uploads + path.sep)) return send(res, 400, 'bad path')
    const body = await readBody(req, MAX_UPLOAD)
    await fsp.mkdir(path.dirname(target), { recursive: true })
    await fsp.writeFile(target, body)
    const info = await fsp.stat(target)
    session.known.set(target, {
      handle: url.searchParams.get('handle') || null,
      announced: false,
      size: info.size,
      mtime: info.mtimeMs,
    })
    return send(res, 200, JSON.stringify({ ok: true, path: target }), {
      'Content-Type': 'application/json',
    })
  }
  if (p === '/__upload-root') {
    return send(
      res,
      200,
      JSON.stringify({ root: session.uploads, samples: session.samples, sep: path.sep }),
      { 'Content-Type': 'application/json' },
    )
  }
  if (p === '/__download') {
    const file = path.resolve(String(url.searchParams.get('path') || ''))
    if (!session.owns(file)) return send(res, 403, 'forbidden')
    try {
      const body = await fsp.readFile(file)
      const name = encodeURIComponent(path.basename(file))
      return send(res, 200, body, {
        'Content-Type': 'application/octet-stream',
        'Content-Disposition': "attachment; filename*=UTF-8''" + name,
      })
    } catch {
      return send(res, 404, 'not found')
    }
  }
  if (p === '/__ipc-sync' && req.method === 'POST') {
    const msg = revive(JSON.parse((await readBody(req, MAX_UPLOAD)).toString('utf8')))
    const reply = await session.requestChild({
      t: 'sendSync',
      wc: msg.wc,
      ch: msg.ch,
      args: msg.args,
    })
    return send(res, 200, encode({ value: reply.value }), { 'Content-Type': 'application/json' })
  }
  return send(res, 404, 'not found')
}

const server = createServer((req, res) => {
  handleHttp(req, res).catch((err) => {
    if (req.url.startsWith('/__web/convert')) {
      if (!res.headersSent) send(res, 500, '')
      else res.destroy()
      return
    }
    console.error('[gateway]', req.method, req.url, err)
    if (!res.headersSent) send(res, err.status || 500, String(err.message || err))
    else res.end()
  })
})

// ---------------------------------------------------------------- WebSocket
const wss = new WebSocketServer({ noServer: true, maxPayload: MAX_UPLOAD })
server.on('upgrade', (req, socket, head) => {
  const url = new URL(req.url, 'http://localhost')
  const sid = sessionFromCookie(req)
  // only this site's own pages open a work space
  if (url.pathname !== '/__ws' || !sid || !sameOrigin(req)) return socket.destroy()
  const ip = clientIp(req)
  // a work space that exists (a reload) always comes back; a new one asks the guard
  const verdict = sessions.has(sid)
    ? { ok: true, evict: [] }
    : isAutomated(req)
      ? { ok: false, reason: 'automated' }
      : guard.admit({
          ip,
          sid,
          live: liveWorkSpaces(),
        })
  wss.handleUpgrade(req, socket, head, (ws) => {
    if (!verdict.ok) {
      console.warn('[gateway] work space refused:', verdict.reason)
      // said over the socket, so the page shows why instead of reconnecting
      // when this server is full and a second server is set (WEB_OVERFLOW_URL, another
      // region's Cloud Run service), the page moves there instead
      const moveTo =
        verdict.reason === 'server-full' ? process.env.WEB_OVERFLOW_URL || undefined : undefined
      ws.send(encode({ t: 'refused', ...REFUSALS[verdict.reason], moveTo }))
      ws.close()
      return
    }
    for (const old of verdict.evict) {
      console.warn('[gateway] idle work space closed to make room')
      sessions.get(old)?.dispose()
    }
    attach(sid, ws, ip)
  })
})

function attach(sid, ws, ip) {
  let session = sessions.get(sid)
  if (!session) {
    session = new Session(sid)
    session.ip = ip
    sessions.set(sid, session)
  }
  clearTimeout(session.idleTimer)
  session.idleSince = null
  if (session.ws && session.ws !== ws) session.ws.close()
  session.ws = ws
  // a (re)loaded page starts the desktop app afresh; the session's files stay
  session.start()
  ws.on('message', (data) => {
    let msg
    try {
      msg = revive(JSON.parse(String(data)))
    } catch {
      return
    }
    if (msg.t === 'dialog-answer') {
      const resolve = session.pending.get('d' + msg.id)
      session.pending.delete('d' + msg.id)
      if (resolve) resolve(msg)
      return
    }
    if (msg.t === 'hello') {
      session.toChild({ t: 'resize', width: msg.width, height: msg.height })
      return
    }
    session.toChild(msg)
  })
  ws.on('close', () => {
    if (session.ws !== ws) return
    session.ws = null
    session.idleSince = Date.now()
    session.idleTimer = setTimeout(() => session.dispose(), IDLE_MS)
  })
}

server.listen(PORT, HOST, () =>
  console.log(
    '[gateway] Hangul AI Workbench web on ' + (HOST || '') + ':' + PORT + ' (app ' + APP_ROOT + ')',
  ),
)
