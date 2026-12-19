import test from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createConversionHandler } from '../runtime/convert.mjs'

async function setup(t, run, timeoutMs) {
  const root = await mkdtemp(join(tmpdir(), 'web-convert-test-'))
  await mkdir(join(root, 'job-abcdef'))
  const catalog = {
    pdf: [
      { format: 'docx', local: false },
      { format: 'png', local: true },
    ],
  }
  const handle = await createConversionHandler({
    root,
    catalog,
    run,
    timeoutMs,
    sameOrigin: (req) => req.headers.origin === 'https://example.test',
  })
  assert.deepEqual(await readdir(root), [])
  const done = Promise.withResolvers()
  const server = createServer((req, res) =>
    handle(req, res).then(done.resolve, done.reject),
  ).listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(async () => {
    server.close()
    server.closeAllConnections()
    await rm(root, { recursive: true, force: true })
  })
  const send = (headers = {}, signal) =>
    fetch(`http://127.0.0.1:${server.address().port}/__web/convert`, {
      method: 'POST',
      headers: {
        'content-type': 'application/octet-stream',
        'x-convert-from': 'pdf',
        'x-convert-to': 'docx',
        origin: 'https://example.test',
        ...headers,
      },
      body: '%PDF-test',
      signal,
    })
  return { root, send, finished: done.promise }
}

test('rejects cross-site, local-only and unknown conversions before touching disk', async (t) => {
  const { root, send } = await setup(t, () => assert.fail())
  for (const [headers, status] of [
    [{ origin: 'null' }, 403],
    [{ 'sec-fetch-site': 'cross-site' }, 403],
    [{ 'x-convert-to': 'png' }, 400],
    [{ 'x-convert-from': '../pdf' }, 400],
    [{ 'x-convert-to': 'docx.exe' }, 400],
  ]) {
    const response = await send(headers)
    assert.equal(response.status, status)
    assert.equal(response.headers.get('cache-control'), 'no-store')
  }
  assert.deepEqual(await readdir(root), [])
})
for (const mode of ['success', 'failure', 'crash', 'timeout', 'disconnect'])
  test('removes original and intermediate files: ' + mode, async (t) => {
    const started = Promise.withResolvers()
    let input
    const { root, send, finished } = await setup(
      t,
      async ({ dir, signal }) => {
        input = await readFile(join(dir, 'input.pdf'), 'utf8')
        await writeFile(join(dir, 'partial'), 'private')
        started.resolve()
        if (mode === 'crash') throw new Error('private')
        if (mode === 'failure') return { ok: false, error: 'private' }
        if (mode === 'timeout' || mode === 'disconnect') {
          if (!signal.aborted) await once(signal, 'abort')
          signal.throwIfAborted()
        }
        return {
          ok: true,
          bytes: Buffer.from('result'),
          fileName: 'private',
          warnings: [],
          facts: [],
        }
      },
      mode === 'timeout' ? 250 : 5000,
    )
    const control = new AbortController()
    const request = send({}, control.signal)
    if (mode === 'disconnect') {
      await started.promise
      control.abort()
      await assert.rejects(request, { name: 'AbortError' })
      await finished
    } else {
      const response = await request
      assert.equal(response.status, { success: 200, failure: 422, crash: 500, timeout: 504 }[mode])
      assert.equal(response.headers.get('cache-control'), 'no-store')
      assert.equal(response.headers.get('set-cookie'), null)
      const body = await response.text()
      assert.ok(!body.includes('private'))
      if (mode === 'success')
        assert.equal(body.slice(+response.headers.get('x-convert-meta')), 'result')
    }
    assert.equal(input, '%PDF-test')
    assert.deepEqual(await readdir(root), [])
  })

test('caps concurrent jobs and releases slots', async (t) => {
  const ready = Promise.withResolvers(),
    go = Promise.withResolvers()
  const dirs = new Set()
  const { send, root } = await setup(t, async ({ dir }) => {
    dirs.add(dir)
    if (dirs.size === 2) ready.resolve()
    await go.promise
    return { ok: false }
  })
  const requests = [send(), send()]
  await ready.promise
  const response = await send()
  go.resolve()
  assert.equal(response.status, 429)
  await Promise.all(requests)
  assert.equal((await send()).status, 422)
  assert.deepEqual(await readdir(root), [])
})
