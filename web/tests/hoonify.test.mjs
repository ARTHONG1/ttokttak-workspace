import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createWorkAi } from '../runtime/bedrock-ai.mjs'
import { createHoonifyPool } from '../runtime/hoonify-pool.mjs'
import { generateRecordText } from '../runtime/record-ai.mjs'

const env = {
  HOONIFY_API_KEYS: 'one, two, three, four, five',
  HOONIFY_ENABLED: '1',
  HOONIFY_ROUTES: 'record,quiz,pumui',
  AWS_BEDROCK_API_KEY: 'aws',
}
const gemma = 'google/gemma-4-31B-it'
const endpoint = 'https://api.hoonify.ai/v1/chat/completions'
const input = { system: 'private system', text: 'private text', maxTokens: 4000 }
const complete = (content, finish_reason = 'stop') =>
  Response.json({ choices: [{ message: { content }, finish_reason }] })
const fail = (status, code, headers) =>
  Response.json({ error: { code, message: 'private failure' } }, { status, headers })
function setup(reply, config = {}, overrides = {}) {
  const calls = [],
    successes = [],
    failures = [],
    backups = []
  const ai = createWorkAi(
    { ...env, ...config },
    {
      fetch: (url, init) => {
        const call = { url, ...init, body: JSON.parse(init.body) }
        calls.push(call)
        return reply(call, calls.length)
      },
      log: (...values) => failures.push(values),
      onSuccess: (details) => successes.push(details),
      ...overrides,
    },
  )
  const ask = (route = 'record', turn = input, signal, vertex) =>
    ai.answer(route, turn, {
      signal,
      vertex:
        vertex ??
        ((_, request) => {
          backups.push(request)
          return 'backup'
        }),
    })
  return { ask, calls, successes, failures, backups }
}

test('seven accounts rotate twice without skipping the new slots', async () => {
  const keys = ['one', 'two', 'three', 'four', 'five', 'six', 'seven']
  const { ask, calls, successes } = setup(() => complete('ok'), {
    HOONIFY_API_KEYS: keys.join(', '),
    HOONIFY_GATEWAYS: '8',
  })
  for (let i = 0; i < 14; i++) {
    assert.equal(await ask(), 'ok')
    assert.equal(calls[i].url, endpoint)
    assert.equal(calls[i].headers.Authorization, `Bearer ${keys[i % 7]}`)
    assert.deepEqual(successes[i], { provider: 'hoonify', model: gemma, keyIndex: (i % 7) + 1 })
  }
})

test('seven accounts still limit one request to five accounts and respect cooldown', async () => {
  const { ask, calls } = setup(({ url }) => (url === endpoint ? fail(429) : complete('aws')), {
    HOONIFY_API_KEYS: 'one,two,three,four,five,six,seven',
  })
  assert.equal(await ask(), 'aws')
  assert.equal(calls.filter((c) => c.url === endpoint).length, 5)
  assert.equal(await ask(), 'aws')
  assert.equal(calls.filter((c) => c.url === endpoint).length, 7)
  assert.equal(calls.length, 9)
})

test('20 separate requests fill five accounts evenly; overflow goes to AWS without racing', async () => {
  const pending = []
  const { ask, calls, successes } = setup(({ url, body }) =>
    url === endpoint
      ? new Promise((resolve) => pending.push(() => resolve(complete(body.messages[1].content))))
      : complete('aws'),
  )
  const names = Array.from({ length: 20 }, (_, i) => `synthetic-${i}`)
  const batch = names.map((text) => ask('record', { ...input, text }))
  assert.equal(calls.length, 20)
  assert.deepEqual(
    calls.map((c) => c.headers.Authorization),
    Array(4)
      .fill(['one', 'two', 'three', 'four', 'five'])
      .flat()
      .map((s) => 'Bearer ' + s),
  )
  assert.equal(await ask(), 'aws')
  assert.equal(calls.length, 21)
  assert.equal(calls[20].body.reasoning_effort, 'low')
  assert.equal(calls[0].redirect, 'error')
  assert.equal(calls[0].body.model, gemma)
  assert.equal(calls[0].body.reasoning_effort, undefined)
  assert.match(calls[0].body.messages[0].content, /글자 수.*마크다운/)
  pending.reverse().forEach((f) => f())
  assert.deepEqual(await Promise.all(batch), names)
  assert.equal(successes.length, 21)
  assert.deepEqual(successes[0], { provider: 'bedrock', model: 'openai.gpt-oss-120b' })
  assert.deepEqual(successes[1], { provider: 'hoonify', model: gemma, keyIndex: 5 })
  assert.doesNotMatch(JSON.stringify(successes), /private|synthetic|Bearer/)
})

test('all five Hoonify keys use route-appropriate Gemma sampling without changing Bedrock or Vertex', async () => {
  const defaultSampling = {
    temperature: 0.9,
    top_p: 0.95,
    presence_penalty: 0.6,
    frequency_penalty: 0.4,
  }
  const renameSampling = {
    temperature: 0.1,
    top_p: 0.9,
  }
  for (const route of ['record', 'pumui', 'rename', 'quiz']) {
    const sampling = route === 'rename' ? renameSampling : defaultSampling
    const { ask, calls, backups } = setup(() => fail(503), { HOONIFY_ROUTES: route })
    assert.equal(await ask(route), 'backup')
    assert.equal(calls.length, 9)
    for (const { url, body } of calls.slice(0, 5)) {
      assert.equal(url, endpoint)
      assert.equal(body.model, gemma)
      assert.deepEqual(
        body.chat_template_kwargs,
        route === 'record' ? { enable_thinking: true } : undefined,
      )
      assert.equal(body.max_tokens, route === 'record' ? 4096 : input.maxTokens)
      for (const [key, value] of Object.entries(sampling)) assert.equal(body[key], value)
      if (route === 'rename') {
        assert.equal(Object.hasOwn(body, 'presence_penalty'), false)
        assert.equal(Object.hasOwn(body, 'frequency_penalty'), false)
      }
    }
    for (const request of [...calls.slice(5).map((call) => call.body), ...backups]) {
      assert.equal(request.chat_template_kwargs, undefined)
      for (const key of Object.keys(defaultSampling))
        assert.equal(Object.hasOwn(request, key), false)
    }
  }
})

const numbered = (order) => ({
  ...input,
  text: `- 글 번호: ${order} (같은 반 다른 학생의 글과 겹치지 않도록, 이 번호의 글만의 첫머리·문장 구성·어휘로 쓸 것. 번호 자체는 글에 쓰지 않음)`,
})

test('only medium subject and activity prompts use one 150-byte sentence on Hoonify', async () => {
  for (const [role, guide, size] of [
    ['교과 세부능력 및 특기사항(세특)', '   - 매우 짧게/짧게/보통: 1문장', ' (1문장, 120자 안팎)'],
    ['교과 세부능력 및 특기사항(세특)', '   - 매우 짧게/짧게/보통: 1문장', ' (1문장, 150자 안팎)'],
    ['「창의적 체험활동 상황」 특기사항', '- 보통: 3문장', ''],
  ]) {
    const { ask, calls, backups } = setup(() => fail(503))
    const system = `${role}\n${guide}`
    const text = `- 요청된 분량 수준: 보통${size}\n${numbered(1).text}`
    await ask('record', { ...input, system, text })
    for (const { body } of calls.slice(0, 5)) {
      const [rules, request] = body.messages
      assert.match(rules.content, /150바이트의 명료한 한 문장/)
      assert.doesNotMatch(rules.content, /보통: 3문장/)
      assert.match(request.content, /150바이트/)
      assert.doesNotMatch(request.content, /1[25]0자 안팎/)
      assert.equal(body.temperature, 1.08)
    }
    assert.equal(backups[0].text, text)
    assert.ok(backups[0].system.startsWith(system))
    for (const { body } of calls.slice(5)) {
      assert.equal(body.messages[0].content, backups[0].system)
      assert.equal(body.messages[1].content, text)
    }
  }
})

test('achievement level, other lengths and behavior never trigger the byte target', async () => {
  for (const [system, length] of [
    ['교과 세부능력 및 특기사항(세특)', '짧게'],
    ['「창의적 체험활동 상황」 특기사항', '길게'],
    ['행동특성 및 종합의견', '보통'],
  ]) {
    const { ask, calls } = setup(() => complete('ok'))
    const text = `- 학생 성취도: 보통\n- 요청된 분량 수준: ${length}\n${numbered(1).text}`
    await ask('record', { ...input, system, text })
    assert.equal(calls[0].body.messages[1].content, text)
    assert.doesNotMatch(calls[0].body.messages[0].content, /150바이트/)
  }
})

test('42 numbered drafts get distinct Gemma styles without sharing observations', async () => {
  const { ask, calls } = setup(() => complete('ok'))
  for (let n = 1; n <= 42; n++) await ask('record', numbered(n))
  assert.equal(new Set(calls.map(({ body }) => body.messages[0].content)).size, 42)
  for (const [i, { body }] of calls.entries()) {
    assert.equal(body.messages[1].content, numbered(i + 1).text)
    assert.match(body.messages[0].content, /글자 수.*마크다운.*\n.*근거 없는 내용/)
    assert.doesNotMatch(body.messages[0].content, /글 번호/)
  }
})

test('only numbered records use tuned sampling, stable on retries and isolated from fallback', async () => {
  const { ask, calls, backups } = setup(() => fail(503))
  const turn = Object.freeze(numbered(2))
  await ask('record', turn)
  assert.equal(calls.length, 9)
  for (const { body } of calls.slice(0, 5)) {
    assert.deepEqual(body, calls[0].body)
    assert.equal(body.temperature, 1.08)
    assert.equal(body.top_p, 0.98)
    assert.equal(body.presence_penalty, 0.65)
    assert.equal(body.frequency_penalty, 0.25)
  }
  assert.equal(backups.length, 1)
  assert.deepEqual(Object.keys(backups[0]), Object.keys(input))
  assert.doesNotMatch(backups[0].system, /근거 없는 내용/)
  for (const { body } of calls.slice(5)) {
    assert.equal(body.messages[0].content, backups[0].system)
    assert.equal(body.temperature, undefined)
  }
  await ask('quiz', turn)
  assert.equal(calls[9].body.messages[0].content, input.system)
  assert.equal(calls[9].body.temperature, 0.9)
})

test('no explicit route, missing or duplicate accounts, or invalid gateway count: original chain only', async () => {
  for (const config of [
    { HOONIFY_ROUTES: '' },
    { HOONIFY_ENABLED: '0' },
    { HOONIFY_API_KEYS: 'one,two,three,four,one' },
    { HOONIFY_API_KEYS: 'one,two' },
    { HOONIFY_API_KEYS: 'one,two,three,four,five,six' },
    { HOONIFY_API_KEYS: 'one,two,three,four,five,six, one' },
    { HOONIFY_API_KEYS: 'one,two,three,four,five,six, ' },
    { HOONIFY_API_KEYS: 'one,two,three,four,five,six,seven,eight' },
    { HOONIFY_GATEWAYS: '0' },
    { K_SERVICE: 'cloud' },
  ]) {
    const { ask, calls } = setup(() => complete('ok'), config)
    await ask()
    assert.deepEqual(
      calls.map((c) => c.headers.Authorization),
      ['Bearer aws'],
    )
  }
  const { ask, calls } = setup(() => complete('ok'))
  await ask('rename')
  assert.equal(
    await ask('pumui', { ...input, images: [{ base64: 'AQ==', mime: 'image/png' }] }),
    'backup',
  )
  assert.deepEqual(
    calls.map((c) => c.headers.Authorization),
    ['Bearer aws'],
  )
})

test('retry only distinct accounts; 402 and key-specific 403 cool down ten minutes and respect Retry-After', async () => {
  let clock = 0
  const { ask, calls, successes } = setup(
    ({ url }, index) =>
      url !== endpoint
        ? complete('aws')
        : index === 1
          ? fail(403, 'insufficient_credits')
          : index === 2
            ? fail(429, 'rate_limit', { 'Retry-After': '700' })
            : fail(402),
    {},
    { now: () => clock },
  )
  assert.equal(await ask(), 'aws')
  assert.equal(calls.length, 6)
  clock = 599999
  await ask()
  assert.equal(calls.length, 7)
  clock = 600000
  await ask()
  assert.deepEqual(
    calls.slice(7).map((c) => c.headers.Authorization),
    ['Bearer one', 'Bearer three', 'Bearer four', 'Bearer five', 'Bearer aws'],
  )
  clock = 700000
  await ask()
  assert.equal(calls.at(-2).headers.Authorization, 'Bearer two')
  assert.equal(successes.length, 4)
})

test('active saturated slots grow up to their slice, halve on 429 and recover after rest', () => {
  let clock = 0
  const pool = createHoonifyPool({ ...env, HOONIFY_GATEWAYS: '4' }, () => clock)
  const onlyOne = () => pool.take(new Set([2, 3, 4, 5]))
  for (let size = 1; size <= 4; size++) {
    const slots = Array.from({ length: size }, onlyOne)
    assert.equal(onlyOne(), null)
    for (let i = 0; i < size; i++) {
      pool.release(slots.pop(), { text: 'full' })
      slots.push(onlyOne())
    }
    slots.forEach((slot) => pool.release(slot, null))
  }
  pool.release(onlyOne(), { status: 429, retryAfter: 0 })
  assert.equal(onlyOne(), null)
  clock = 10000
  assert.ok(onlyOne())
  assert.ok(onlyOne())
  assert.equal(onlyOne(), null)
})

test('five quick failures, then all four Mantle models, then the actual winning Vertex model', async () => {
  const { ask, calls, failures, successes } = setup((_, i) => {
    if (i === 1) throw new Error('private text')
    if (i === 2) return complete('cut', 'length')
    if (i === 3) return complete(' ')
    return fail(503)
  })
  const text = await ask('record', input, undefined, (signal, request, onSuccess) =>
    generateRecordText(request, {
      signal,
      onSuccess,
      token: async () => 'fake',
      baseUrl: 'https://example.org',
      chain: () => ['first', 'winner'],
      fetch: async (url) =>
        url.includes('/first:')
          ? fail(429)
          : Response.json({ candidates: [{ content: { parts: [{ text: 'ok' }] } }] }),
    }),
  )
  assert.equal(text, 'ok')
  assert.deepEqual(
    calls.map((c) => c.body.model),
    [
      ...Array(5).fill(gemma),
      'openai.gpt-oss-120b',
      'nvidia.nemotron-super-3-120b',
      'qwen.qwen3-235b-a22b-2507',
      'qwen.qwen3-32b',
    ],
  )
  assert.deepEqual(successes, [{ provider: 'vertex', model: 'winner' }])
  assert.doesNotMatch(JSON.stringify(failures), /private|Bearer|one|two/)
})

test('a rejected thinking option retries the original request once on the same slot', async () => {
  for (const [status, error] of [
    [400, { error: { param: 'chat_template_kwargs', type: 'invalid_request' } }],
    [422, { detail: [{ loc: ['body', 'chat_template_kwargs', 'enable_thinking'] }] }],
  ]) {
    const { ask, calls } = setup((_, i) =>
      i === 1 ? Response.json(error, { status }) : complete('ok'),
    )
    assert.equal(await ask(), 'ok')
    assert.equal(calls.length, 2)
    assert.equal(calls[1].headers.Authorization, calls[0].headers.Authorization)
    const { chat_template_kwargs: options, ...original } = calls[0].body
    assert.deepEqual(options, { enable_thinking: true })
    assert.deepEqual(calls[1].body, { ...original, max_tokens: input.maxTokens })
  }
})

test('record thinking does not retry refusals or publish inline thought channels', async () => {
  const refused = setup(() =>
    Response.json(
      { error: { code: 'content_filter', message: 'enable_thinking' } },
      { status: 400 },
    ),
  )
  await assert.rejects(refused.ask(), /Request refused/)
  assert.equal(refused.calls.length, 1)
  for (const content of [
    '<|channel>thought\nprivate<channel|>draft',
    '<think>private</think>draft',
  ]) {
    const { ask, calls } = setup(({ url }) =>
      url === endpoint ? complete(content) : complete('aws'),
    )
    assert.equal(await ask(), 'aws')
    assert.equal(calls.length, 2)
  }
})

test('20s record phase keeps the 55s cutoff before Vertex', async () => {
  let clock = 0
  const { ask, calls } = setup(
    (_, i) => {
      clock += [12000, 8000, 15000, 15000, 5000][i - 1]
      return fail(500)
    },
    {},
    { now: () => clock },
  )
  assert.equal(await ask(), 'backup')
  assert.equal(clock, 55000)
  assert.deepEqual(
    calls.map((c) => c.body.model),
    [
      gemma,
      gemma,
      'openai.gpt-oss-120b',
      'nvidia.nemotron-super-3-120b',
      'qwen.qwen3-235b-a22b-2507',
    ],
  )
})

const wait = (signal) =>
  new Promise((_, reject) =>
    signal.addEventListener('abort', () => reject(signal.reason), { once: true }),
  )
test('response read timeout releases the slot and moves to another key', async () => {
  const { ask, calls, successes } = setup(
    ({ signal }, i) =>
      i === 1 ? { ok: true, status: 200, json: () => wait(signal) } : complete('ok'),
    {},
    { hoonifyTimeoutMs: 10 },
  )
  assert.equal(await ask(), 'ok')
  assert.ok(calls[0].signal.aborted)
  assert.deepEqual(successes, [{ provider: 'hoonify', model: gemma, keyIndex: 2 }])
})

test('cancellation does not spill to another provider or strand capacity', async () => {
  const controller = new AbortController()
  const { ask, calls, backups } = setup(
    ({ signal }, i) => (i <= 5 ? wait(signal) : complete('ok')),
    { HOONIFY_MAX_IN_FLIGHT: '1' },
  )
  const batch = Array.from({ length: 5 }, () => ask('record', input, controller.signal))
  controller.abort()
  for (const item of batch) await assert.rejects(item, { name: 'AbortError' })
  await Promise.all(Array.from({ length: 5 }, () => ask()))
  assert.equal(calls.length, 10)
  assert.ok(calls.every((c) => c.url === endpoint))
  assert.equal(backups.length, 0)
})

test('policy denials never trigger another attempt; bad model skips other keys', async () => {
  for (const response of [
    fail(403, 'content_policy_violation'),
    complete('blocked', 'content_filter'),
  ]) {
    const { ask, calls, backups } = setup(() => response)
    await assert.rejects(ask(), /refused/)
    assert.equal(calls.length, 1)
    assert.equal(backups.length, 0)
  }
  const { ask, calls } = setup((_, i) => (i === 1 ? fail(404) : complete('aws')))
  assert.equal(await ask(), 'aws')
  assert.equal(calls.length, 2)
})

test('four gateways share an initial allocation of four requests per account', async () => {
  const pending = []
  const gateways = Array.from({ length: 4 }, () =>
    setup(
      ({ url }) =>
        url === endpoint
          ? new Promise((resolve) => pending.push(() => resolve(complete('ok'))))
          : complete('overflow'),
      { K_SERVICE: 'cloud', HOONIFY_GATEWAYS: '4' },
    ),
  )
  const batch = gateways.flatMap(({ ask }) => Array.from({ length: 6 }, () => ask()))
  const counts = new Map()
  for (const call of gateways.flatMap(({ calls }) => calls)) {
    const token = call.headers.Authorization
    counts.set(token, (counts.get(token) ?? 0) + 1)
  }
  assert.equal(pending.length, 20)
  assert.deepEqual([...counts.values()], [4, 4, 4, 4, 4, 4])
  pending.forEach((finish) => finish())
  assert.equal((await Promise.all(batch)).filter((text) => text === 'overflow').length, 4)
})
