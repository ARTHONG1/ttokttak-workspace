import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createWorkAi } from '../runtime/bedrock-ai.mjs'
import { parseQuizAiRequest, generateRecordText } from '../runtime/record-ai.mjs'

const models = [
  'openai.gpt-oss-120b',
  'nvidia.nemotron-super-3-120b',
  'qwen.qwen3-235b-a22b-2507',
  'qwen.qwen3-32b',
]
const env = { AWS_BEDROCK_API_KEY: 'test-only' }
const input = { system: 'instruction', text: 'private text', maxTokens: 4000 }
const completion = (content) => Response.json({ choices: [{ message: { content } }] })
function setup(responses, { config = env, timeoutMs, vertexAnswer = async () => 'backup' } = {}) {
  const calls = [],
    failures = [],
    backups = []
  const ai = createWorkAi(config, {
    timeoutMs,
    log: (...args) => failures.push(args),
    fetch: async (url, options) => {
      calls.push({ url, options, body: JSON.parse(options.body) })
      const next = responses.shift()
      if (typeof next === 'function') return next(options.signal)
      return typeof next === 'number' ? new Response('private response', { status: next }) : next
    },
  })
  const ask = (route = 'rename', request = input, signal = new AbortController().signal) =>
    ai.answer(route, request, {
      signal,
      vertex: (s, turn) => {
        backups.push({ signal: s, turn })
        return vertexAnswer(turn)
      },
    })
  return { ask, calls, failures, backups }
}

test('strictly ordered Mantle calls, no races, extra reasoning parameter only on GPT', async () => {
  const { ask, calls, failures, backups } = setup([401, 402, 403, completion('answer')])
  assert.equal(await ask('quiz'), 'answer')
  assert.equal(backups.length, 0)
  assert.deepEqual(failures, [
    [models[0], 401],
    [models[1], 402],
    [models[2], 403],
  ])
  assert.equal(calls.length, 4)
  for (const [i, { url, options, body }] of calls.entries()) {
    assert.equal(url, 'https://bedrock-mantle.ap-southeast-2.api.aws/v1/chat/completions')
    assert.equal(options.method, 'POST')
    assert.equal(options.redirect, 'error')
    assert.equal(options.headers.Authorization, 'Bearer test-only')
    assert.equal(options.headers['Content-Type'], 'application/json')
    assert.deepEqual(body, {
      model: models[i],
      max_tokens: 4000,
      messages: [
        { role: 'system', content: input.system },
        { role: 'user', content: input.text },
      ],
      ...(i === 0 ? { reasoning_effort: 'low' } : {}),
    })
  }
})

test('all four failures reach the original Vertex call once, preserving its error', async () => {
  const err = Object.assign(new Error('upstream'), { status: 503 })
  const { ask, calls, failures, backups } = setup([429, 500, 503, 599], {
    vertexAnswer: async () => {
      throw err
    },
  })
  await assert.rejects(ask('pumui'), (e) => e === err)
  assert.equal(backups.length, 1)
  assert.deepEqual(backups[0].turn, input)
  assert.deepEqual(
    calls.map((c) => c.body.model),
    models,
  )
  assert.deepEqual(
    failures.map((f) => f[1]),
    [429, 500, 503, 599],
  )
})

test('blank or malformed replies are failures; the same record rule reaches Vertex', async () => {
  const { ask, calls, backups } = setup([
    completion(''),
    completion(null),
    completion('  \n'),
    new Response('not json'),
  ])
  assert.equal(await ask('record'), 'backup')
  assert.match(backups[0].turn.system, /글자 수.*200자.*마크다운.*\*\*.*##/)
  assert.equal(input.system, 'instruction')
  for (const c of calls) assert.equal(c.body.messages[0].content, backups[0].turn.system)
})

test('timeout including response read, missing content and network errors never log sensitive data', async () => {
  const wait = (signal) =>
    new Promise((_, reject) => signal.addEventListener('abort', () => reject(signal.reason)))
  const { ask, calls, failures } = setup(
    [
      (signal) => ({ status: 200, ok: true, json: () => wait(signal) }),
      () => {
        throw new Error('test-only private text')
      },
      Response.json({ choices: [] }),
      completion('ok'),
    ],
    { timeoutMs: 10, config: { ...env, AWS_BEDROCK_BASE_URL: 'https://example.org/v1/' } },
  )
  assert.equal(await ask(), 'ok')
  assert.equal(calls[0].url, 'https://example.org/v1/chat/completions')
  assert.ok(calls[0].options.signal.aborted)
  assert.deepEqual(failures, [
    [models[0], 0],
    [models[1], 0],
    [models[2], 200],
  ])
})

test('cancel stops this call and never sends another', async () => {
  const stop = new AbortController()
  const { ask, calls, backups } = setup([
    () => {
      stop.abort()
      return completion('late')
    },
  ])
  await assert.rejects(ask('record', input, stop.signal), { name: 'AbortError' })
  await assert.rejects(ask('record', input, stop.signal), { name: 'AbortError' })
  assert.equal(calls.length, 1)
  assert.equal(backups.length, 0)
})

test('no key, insecure base URL or images: never send a Mantle request', async () => {
  for (const config of [{}, { ...env, AWS_BEDROCK_BASE_URL: 'http://example.org' }, env]) {
    const request =
      config === env ? { ...input, images: [{ mime: 'image/png', base64: 'AQ==' }] } : input
    const { ask, calls, backups } = setup([], { config })
    assert.equal(await ask('pumui', request), 'backup')
    assert.equal(calls.length, 0)
    assert.deepEqual(backups[0].turn, request)
  }
})

test('quiz caps tokens independently, keeps the original backup format', async () => {
  const { request } = parseQuizAiRequest({ ...input, maxTokens: 999999, model: 'other' })
  assert.deepEqual(request, { ...input, maxTokens: 12000 })
  const { ask } = setup([429, 429, 429, 429], {
    vertexAnswer: (turn) =>
      generateRecordText(turn, {
        token: async () => 'fake',
        chain: () => ['gemini'],
        baseUrl: 'https://example.org',
        fetch: async (_, options) =>
          Response.json({
            candidates: [
              {
                content: { parts: [{ text: JSON.parse(options.body).contents[0].parts[0].text }] },
              },
            ],
          }),
      }),
  })
  assert.equal(await ask('quiz', request), input.text)
})

test('Bedrock account-blocked 400 skips remaining models and cools down for 10 minutes', async () => {
  let clock = 1000
  const calls = [],
    backups = []
  const ai = createWorkAi(env, {
    now: () => clock,
    log: () => {},
    fetch: async (url, options) => {
      calls.push({ url, body: JSON.parse(options.body) })
      return Response.json(
        {
          error: {
            code: 'validation_error',
            message: 'Error 002: Access to Bedrock models is not allowed for this account',
            type: 'invalid_request_error',
          },
        },
        { status: 400 },
      )
    },
  })
  const vertex = () => {
    backups.push(clock)
    return Promise.resolve('vertex-ok')
  }
  assert.equal(await ai.answer('pumui', input, { vertex }), 'vertex-ok')
  assert.equal(calls.length, 1)
  // Subsequent request within 10 minutes skips Bedrock entirely.
  clock += 60_000
  assert.equal(await ai.answer('pumui', input, { vertex }), 'vertex-ok')
  assert.equal(calls.length, 1)
  assert.equal(backups.length, 2)
  // After 10 minutes, Bedrock is probed again.
  clock += 10 * 60_000
  assert.equal(await ai.answer('pumui', input, { vertex }), 'vertex-ok')
  assert.equal(calls.length, 2)
})
