import { fork } from 'node:child_process'
import { mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createRecordAiLimiter } from './record-ai.mjs'
import { clientIp, isAutomated } from './abuse-guard.mjs'

// Cloud Run HTTP/1 request limit. Responses are streamed without a Content-Length.
const maxInput = 32 * 1024 * 1024
const maxOutput = 100 * 1024 * 1024
const worker = fileURLToPath(new URL('convert-worker.cjs', import.meta.url))
const remove = (dir) => rm(dir, { recursive: true, force: true, maxRetries: 4, retryDelay: 80 })

function killGroup(pid) {
  if (!Number.isSafeInteger(pid) || pid <= 1) return
  try {
    process.kill(-pid, 'SIGKILL')
  } catch (err) {
    if (err.code !== 'ESRCH') throw err
  }
}

export function runWorker({ dir, appRoot, from, to, signal }) {
  signal.throwIfAborted()
  const env = {
    WEB_APP_ROOT: appRoot,
    WEB_SESSION_DIR: dir,
    HOME: dir,
    TMPDIR: dir,
    TMP: dir,
    TEMP: dir,
    XDG_CACHE_HOME: dir,
    XDG_CONFIG_HOME: dir,
    XDG_DATA_HOME: dir,
  }
  for (const key of [
    'PATH',
    'LANG',
    'NODE_ENV',
    'WEB_PDF_CHROMIUM',
    'WEB_SOFFICE',
    'WEB_RESOURCES_PATH',
  ]) {
    if (process.env[key]) env[key] = process.env[key]
  }
  return new Promise((resolve, reject) => {
    const child = fork(worker, [from, to], {
      cwd: dir,
      env,
      execArgv: [],
      serialization: 'advanced',
      detached: true,
      stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
    })
    let browserPid
    let result
    let error
    const stop = () => {
      try {
        killGroup(browserPid)
        killGroup(child.pid)
      } catch (err) {
        error = err
        child.kill('SIGKILL')
      }
    }
    signal.addEventListener('abort', stop, { once: true })
    child.on('message', (msg) => {
      if (msg?.browserPid) {
        browserPid = msg.browserPid
        if (signal.aborted) stop()
      } else result = msg
    })
    child.on('error', (err) => {
      error = err
      stop()
    })
    child.once('close', (code) => {
      signal.removeEventListener('abort', stop)
      stop()
      if (error || signal.aborted || code !== 0 || !result)
        reject(error || new Error('conversion stopped'))
      else resolve(result)
    })
  })
}

// This private root belongs to one gateway instance, not to a browser session.
export async function createConversionHandler({
  root,
  appRoot,
  catalog,
  sameOrigin,
  run = runWorker,
  timeoutMs = 210000,
}) {
  await mkdir(root, { recursive: true, mode: 0o700 })
  for (const name of await readdir(root)) {
    if (/^job-[a-zA-Z0-9]{6}$/.test(name)) await remove(join(root, name))
  }
  const limiter = createRecordAiLimiter({
    windowMs: 60000,
    perClient: 20,
    inFlight: 2,
    totalInFlight: 4,
    maxBrowsers: 10000,
  })
  return async function convert(req, res) {
    res.setHeader('Cache-Control', 'no-store')
    res.setHeader('X-Content-Type-Options', 'nosniff')
    const end = (code) => {
      if (!res.destroyed && !res.headersSent) res.writeHead(code).end()
    }
    if (req.method !== 'POST') return end(405)
    const site = req.headers['sec-fetch-site']
    if (!sameOrigin(req) || (site && site !== 'same-origin') || isAutomated(req)) return end(403)
    const from = req.headers['x-convert-from']
    const to = req.headers['x-convert-to']
    if (
      req.headers['content-type'] !== 'application/octet-stream' ||
      !Object.hasOwn(catalog, from) ||
      !catalog[from].some((t) => t.format === to && !t.local)
    )
      return end(400)
    const size = Number(req.headers['content-length'])
    if (!Number.isSafeInteger(size) || size < 1) return end(400)
    if (size > maxInput) return end(413)
    const slot = limiter.take({ address: clientIp(req) })
    if (!slot.ok) {
      res.setHeader('Retry-After', slot.retryAfter)
      return end(429)
    }
    const abort = new AbortController()
    const cancel = () => abort.abort()
    res.once('close', cancel)
    const timer = setTimeout(() => {
      cancel()
      if (!req.complete) req.destroy()
    }, timeoutMs)
    let result
    let dir
    let status
    try {
      // Do not allocate a file until the bounded upload is complete.
      const chunks = []
      let received = 0
      for await (const chunk of req) {
        received += chunk.length
        if (received > size) throw new Error('invalid size')
        chunks.push(chunk)
      }
      if (received !== size) throw new Error('incomplete')
      abort.signal.throwIfAborted()
      dir = await mkdtemp(join(root, 'job-'))
      await writeFile(join(dir, 'input.' + from), Buffer.concat(chunks), {
        flag: 'wx',
        mode: 0o600,
        signal: abort.signal,
      })
      chunks.length = 0
      result = await run({ dir, appRoot, from, to, signal: abort.signal })
      status =
        result?.ok && result.bytes?.byteLength && result.bytes.byteLength <= maxOutput ? 200 : 422
    } catch {
      status = abort.signal.aborted ? 504 : 500
    } finally {
      clearTimeout(timer)
      if (dir) {
        try {
          await remove(dir)
        } catch {
          status = 500
          console.error('[convert] cleanup failed')
        }
      }
      res.removeListener('close', cancel)
      slot.release()
    }
    if (res.destroyed) return
    if (status !== 200) return end(status)
    // No filenames, data in response headers, cache entries or persisted download URLs.
    const { facts, warnings, previewSvg, previewPdf, bytes } = result
    const metadata = Buffer.from(JSON.stringify({ facts, warnings, previewSvg }))
    res.writeHead(200, {
      'Content-Type': 'application/octet-stream',
      'X-Convert-Meta': metadata.length,
      'X-Convert-Size': bytes.byteLength,
    })
    res.write(metadata)
    res.write(bytes)
    if (to !== 'pdf' && previewPdf) res.write(previewPdf)
    res.end()
  }
}
