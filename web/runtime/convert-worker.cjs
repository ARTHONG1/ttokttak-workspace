'use strict'
// One fork, one private job directory, one conversion. No renderer or session messages
// go to the parent: only the detached browser PID (if any) and the final ConvertRunResult.
const fs = require('node:fs')
const path = require('node:path')
const { fileURLToPath } = require('node:url')
const { subscribe } = require('node:diagnostics_channel')
const pdf = require('./server-pdf.cjs')
const cwd = process.cwd()
const origin = 'https://convert.invalid'
const failed = { ok: false, error: 'conversion_failed' }
const children = new Set()
let browserPid

// Engine diagnostics may include input paths and content, even on handled failures.
for (const method of ['log', 'info', 'warn', 'error', 'debug', 'trace']) console[method] = () => {}

subscribe('child_process', ({ process: child }) => {
  child.once('spawn', () => {
    children.add(child)
    child.once('exit', () => children.delete(child))
    if (child.spawnfile === process.env.WEB_PDF_CHROMIUM) {
      // Playwright puts Chromium in a separate process group on Unix.
      browserPid = child.pid
      if (process.connected)
        process.send({ browserPid }, (err) => {
          if (err) abort()
        })
    }
  })
})

function abort() {
  if (browserPid && process.platform !== 'win32') {
    try {
      process.kill(-browserPid, 'SIGKILL')
    } catch {}
  }
  for (const child of children) child.kill('SIGKILL')
  process.exit(1)
}
for (const event of ['disconnect', 'SIGTERM', 'SIGINT', 'uncaughtException', 'unhandledRejection'])
  process.once(event, abort)

// Neither the editor nor the print page sees file: URLs, the network, or a server.
// Fulfill only files below the selected built renderer or this job's print directory.
async function localPage(page, root, entry, handoff) {
  const context = page.context()
  await context.setOffline(true)
  await context.routeWebSocket('**/*', (socket) => socket.close())
  await context.route('**/*', async (route) => {
    try {
      const request = route.request()
      const url = new URL(request.url())
      if (url.origin !== origin || request.method() !== 'GET') return route.abort()
      if (url.pathname === '/handoff' && handoff?.file) {
        const file = handoff.file
        handoff.file = null
        return await route.fulfill({ path: file })
      }
      const candidate = path.join(root, decodeURIComponent(url.pathname))
      if (!candidate.startsWith(root + path.sep)) return route.abort()
      const file = await fs.promises.realpath(candidate)
      if (!file.startsWith(root + path.sep)) return route.abort()
      if (entry === 'print.html') {
        if (file === path.join(root, entry)) {
          const html = await fs.promises.readFile(file, 'utf8')
          return await route.fulfill({
            contentType: 'text/html',
            body: html
              .replace('img-src file:', "img-src 'self'")
              .replace('font-src file:', "font-src 'self'"),
          })
        }
        if (!/^\/image-\d+\.(png|bmp|jpeg|gif|webp|svg)$/.test(url.pathname)) return route.abort()
      }
      await route.fulfill({ path: file })
    } catch {
      await route.abort().catch(() => {})
    }
  })
  await page.goto(`${origin}/${entry}`, { waitUntil: 'load' })
}

function printRoot(url) {
  const file = fs.realpathSync(fileURLToPath(url))
  if (!/^ttok-hwp-print-[\w-]+\/print\.html$/.test(path.relative(cwd, file))) throw Error()
  return path.dirname(file)
}

const allowed = new Set([
  'app:get-language',
  'app:get-theme',
  'hwp:consume-pending',
  'hwp:untitled-copy',
  'hwp:read-file',
  'hwp:tracking-dropped',
  'hwp:headless-export',
  'hwp:headless-export-done',
  'docs:consume-pending-open',
  'docs:consume-headless-export',
  'docs:export-html',
  'docs:export-markdown',
])

// The existing hidden HWP and Word views run their own headless export flows. They
// get the real preload, but only the IPCs needed for the file granted to this view.
async function editor(web, wc, kind, event) {
  if (!process.env.WEB_PDF_CHROMIUM) throw Error()
  const out = path.join(process.env.WEB_APP_ROOT, 'apps', kind, 'out')
  const browser = await pdf.chromium()
  const context = await browser.newContext({ serviceWorkers: 'block', acceptDownloads: false })
  const page = await context.newPage()
  const handoff = {}
  const stopped = () => wc.emit('render-process-gone', {}, { reason: 'failed' })
  wc.once('destroyed', () => context.close().catch(() => {}))
  page.once('crash', stopped)
  await page.exposeBinding('invokeExport', async ({ frame }, channel, ...args) => {
    if (frame !== page.mainFrame() || frame.url() !== `${origin}/index.html` || wc.isDestroyed())
      return
    if (channel === 'docs:headless-export-done' && kind === 'docs') {
      web.ipcMain.emit(channel, event, ...args)
      return
    }
    if (!allowed.has(channel) || !(channel.startsWith(kind + ':') || channel.startsWith('app:')))
      return
    try {
      const result = await web.ipcMain.handlers.get(channel)(event, ...args)
      if (channel === 'docs:consume-pending-open' && result?.dataUrl) {
        // The desktop's one-use media protocol is registered only at app ready.
        // Serve the exact file queued by the main process, never a renderer path.
        const file = await fs.promises.realpath(result.path)
        if (!file.startsWith(cwd + path.sep)) throw Error()
        handoff.file = file
        return { ...result, dataUrl: `${origin}/handoff` }
      }
      if (Buffer.isBuffer(result)) return new Uint8Array(result)
      return result
    } catch {
      stopped()
    }
  })
  const preload = await fs.promises.readFile(path.join(out, 'preload/index.js'), 'utf8')
  await page.addInitScript({
    content: `(() => {
    if (window !== top || location.href !== '${origin}/index.html') return
    const ipcRenderer = {invoke: window.invokeExport, send: window.invokeExport, on() {}, removeListener() {}, sendSync() {}}
    const contextBridge = {exposeInMainWorld(key, value) {window[key] = value}}
    const require = name => { if (name === 'electron') return {ipcRenderer, contextBridge} }
    ${preload}
  })()`,
  })
  await localPage(page, fs.realpathSync(path.join(out, 'renderer')), 'index.html', handoff)
  wc.fromBrowser('did-finish-load')
}

async function run(extension, format) {
  if (
    !extension ||
    !format ||
    !/^[a-z0-9]{1,10}$/.test(extension) ||
    !/^[a-z0-9]{1,10}$/.test(format)
  )
    return failed
  if (fs.realpathSync(process.env.WEB_SESSION_DIR) !== cwd) return failed
  for (const key of [
    'WEB_SESSION_DIR',
    'HOME',
    'TMPDIR',
    'TMP',
    'TEMP',
    'XDG_CACHE_HOME',
    'XDG_DATA_HOME',
    'XDG_CONFIG_HOME',
  ])
    process.env[key] = cwd
  delete process.env.GENOFFICE_USER_DATA
  const input = path.join(cwd, `input.${extension}`)
  if (!fs.lstatSync(input).isFile()) return failed
  const { loadMain, ipcEvent } = require('./session-host.cjs')
  const web = loadMain()
  pdf.useWorkerPages((page, url) => localPage(page, printRoot(url), 'print.html'))
  web.link.send = (msg) => {
    if (msg.t !== 'wc-load') return
    const wc = web.allContents.get(msg.wc)
    const app = /^genoffice-app:\/\/(hwp|docs)\/index\.html$/.exec(msg.original)
    if (app) {
      editor(web, wc, app[1], ipcEvent(wc)).catch(() =>
        wc.emit('render-process-gone', {}, { reason: 'failed' }),
      )
    } else {
      printRoot(msg.original)
      queueMicrotask(() => wc.fromBrowser('did-finish-load'))
    }
  }
  const event = { sender: { isDestroyed: () => false, send() {} } }
  const source = await web.ipcMain.handlers.get('home:open-convert-path')(event, [input])
  if (!source.ok) return source
  return web.ipcMain.handlers.get('home:run-convert')(event, source.token, format)
}

if (!process.connected) process.exit(1)
run(...process.argv.slice(2))
  .catch(() => failed)
  .then(async (result) => {
    await pdf.closeBrowser()
    process.send(result, (err) => process.exit(err ? 1 : 0))
  })
  .catch(abort)
