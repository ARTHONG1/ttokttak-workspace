import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createEcoBalance } from '../runtime/eco-balance.mjs'

const project = 'test-eco'
const token = async () => 'test-only'
const endpoint = `https://firestore.googleapis.com/v1/projects/${project}/databases/(default)/documents/webAi/openGateway`
const fields = (time) => ({ blockedUntilMs: { integerValue: String(time) } })

function setup() {
  let time = 1_800_000_000_000
  let revision = 0
  const version = () => new Date(++revision).toISOString()
  let doc = { fields: fields(0), updateTime: version() }
  const calls = []
  async function fetch(url, options) {
    const params = new URL(url).searchParams
    calls.push({ url, options, params })
    if (options.method === 'PATCH') {
      if (params.get('currentDocument.updateTime') !== doc.updateTime) {
        return new Response(null, { status: 400 })
      }
      doc = { ...JSON.parse(options.body), updateTime: version() }
    }
    return Response.json(doc)
  }
  return {
    calls,
    fetch,
    now: () => time,
    advance: (ms) => (time += ms),
    instance: (overrides) =>
      createEcoBalance({ project, token, fetch, now: () => time, ...overrides }),
  }
}

test('only 402 writes a cooldown; only the deadline goes to the fixed Firestore endpoint', async () => {
  const db = setup()
  const gate = db.instance()
  for (const status of [0, 200, 403, 429, 500]) await (await gate.take()).finish(status)
  const controller = new AbortController()
  const permit = await gate.take(controller.signal)
  controller.abort()
  await permit.finish(402)
  await permit.finish(402)
  assert.equal(db.calls.length, 7)
  for (const { url, options } of db.calls) {
    assert.equal(url.split('?')[0], endpoint)
    assert.equal(options.redirect, 'error')
    assert.equal(options.headers.Authorization, 'Bearer test-only')
    assert.ok(options.signal instanceof AbortSignal)
  }
  const { options, params } = db.calls.at(-1)
  assert.equal(options.method, 'PATCH')
  assert.equal(params.get('updateMask.fieldPaths'), 'blockedUntilMs')
  assert.equal(params.get('currentDocument.updateTime'), new Date(1).toISOString())
  assert.deepEqual(JSON.parse(options.body), { fields: fields(db.now() + 600_000) })
})

test('stale requests cannot extend the first cooldown; exactly one instance wins the probe', async () => {
  const db = setup()
  const gates = Array.from({ length: 8 }, () => db.instance())
  const [first, late, stale] = await Promise.all(gates.map((gate) => gate.take()))
  await first.finish(402)
  db.advance(599_999)
  await late.finish(402)
  assert.equal(await gates[1].take(), null)
  db.advance(1)
  const probes = (await Promise.all(gates.map((gate) => gate.take()))).filter(Boolean)
  assert.equal(probes.length, 1)
  assert.equal(await db.instance().take(), null)
  await probes[0].finish(204)
  await stale.finish(402)
  assert.ok(await gates[0].take())
  assert.ok(await gates[1].take())
})

test('an expired probe cannot clear a new lease; a probing 402 starts another ten minutes', async () => {
  const db = setup()
  const gate = db.instance()
  await (await gate.take()).finish(402)
  db.advance(600_000)
  const stale = await gate.take()
  db.advance(60_000)
  const active = await db.instance().take()
  await stale.finish(200)
  assert.equal(await gate.take(), null)
  await active.finish(402)
  db.advance(599_999)
  assert.equal(await gate.take(), null)
  db.advance(1)
  assert.ok(await gate.take())
})

test('network and HTTP failures keep the lease without reopening or extending it', async () => {
  const db = setup()
  const gate = db.instance()
  await (await gate.take()).finish(402)
  db.advance(600_000)
  for (const status of [0, 429, 503]) {
    const probe = await gate.take()
    await probe.finish(status)
    await probe.finish(200)
    db.advance(59_999)
    assert.equal(await db.instance().take(), null)
    db.advance(1)
  }
  assert.ok(await gate.take())
})

test('a late success cannot reopen an expired lease even before another probe starts', async () => {
  const db = setup()
  const gate = db.instance()
  await (await gate.take()).finish(402)
  db.advance(600_000)
  const stale = await gate.take()
  db.advance(60_000)
  await stale.finish(200)
  assert.ok(await gate.take())
  assert.equal(await db.instance().take(), null)
})

test('failed cooldown writes deny local calls and retry only the original deadline', async () => {
  const db = setup()
  let offline = true
  const gate = db.instance({
    fetch: async (url, options) => {
      if (offline && options.method === 'PATCH') return new Response(null, { status: 503 })
      return db.fetch(url, options)
    },
  })
  await (await gate.take()).finish(402)
  db.advance(30_000)
  assert.equal(await gate.take(), null)
  offline = false
  assert.equal(await gate.take(), null)
  assert.equal(await db.instance().take(), null)
  db.advance(570_000)
  assert.ok(await db.instance().take())
  assert.equal(await gate.take(), null)
})

test('invalid projects, cancellation and unavailable credentials never reach Firestore', async () => {
  const db = setup()
  for (const project of [undefined, 'bad', 'test/path', 'Test-eco', 'a'.repeat(31), 'bad-id-']) {
    assert.equal(await db.instance({ project }).take(), null)
  }
  assert.equal(await db.instance().take(AbortSignal.abort()), null)
  assert.equal(await db.instance({ token: async () => '' }).take(), null)
  assert.equal(await db.instance({ token: async () => Promise.reject(new Error()) }).take(), null)
  assert.equal(db.calls.length, 0)
})

test('missing or malformed documents and Firestore errors deny access', async () => {
  const db = setup()
  const updateTime = new Date().toISOString()
  for (const response of [
    new Response(null, { status: 404 }),
    new Response(null, { status: 403 }),
    new Response('not JSON'),
    Response.json({ fields: fields(0) }),
    Response.json({ fields: fields(0), updateTime: 'invalid' }),
    Response.json({ updateTime }),
    Response.json({ updateTime, fields: fields(-1) }),
    Response.json({ updateTime, fields: fields('') }),
    Response.json({ updateTime, fields: fields('9007199254740992') }),
  ]) {
    assert.equal(await db.instance({ fetch: async () => response }).take(), null)
  }
  const gate = db.instance({ fetch: async () => Promise.reject(new Error()) })
  assert.equal(await gate.take(), null)
})

test('a hung token lookup times out and its late result cannot issue a request', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const db = setup()
  const pending = Promise.withResolvers()
  const take = db.instance({ token: () => pending.promise }).take()
  t.mock.timers.tick(2_000)
  assert.equal(await take, null)
  pending.resolve('test-only')
  await Promise.resolve()
  assert.equal(db.calls.length, 0)
})
