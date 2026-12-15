import { createHash } from 'node:crypto'
import { validEcoDraft } from '../runtime/opengateway.mjs'
import { cleanDraft, fits, neisBytes } from '../runtime/behavior.mjs'
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { parseRecordAiRequest } from '../runtime/record-ai.mjs'
import { createWorkAi } from '../runtime/bedrock-ai.mjs'

const behavior = { length: 'medium', grade: 3, notes: '화분 돌보기', custom: false }
const turn = {
  system: '행동특성 및 종합의견\n- 보통: 300~400자\n- 길게: 450자',
  text: '- 요청된 분량 수준: 보통\n- 학생 관찰 및 특성 기록: 화분 돌보기',
  maxTokens: 4000,
  behavior,
}
const flower =
  '교실 화분 물 주기를 맡아 아침마다 흙의 마른 정도를 살피고, 시든 잎을 따 준 뒤 물을 나누어 주며 이름표를 다시 붙이고 자란 모습을 적어 둠.'
const complete = (content) =>
  Response.json({ choices: [{ message: { content }, finish_reason: 'stop' }] })
const env = {
  HOONIFY_ENABLED: '1',
  HOONIFY_API_KEYS: '1,2,3,4,5',
  HOONIFY_ROUTES: 'record',
  AWS_BEDROCK_API_KEY: 'aws',
}

test('validate behavior separately from ordinary requests and reject unsupported modes', () => {
  assert.deepEqual(
    parseRecordAiRequest({ ...turn, behavior: { ...behavior, model: 'x', name: 'x' } }).request,
    turn,
  )
  for (const invalid of [
    { grade: 7 },
    { grade: '2' },
    { length: 'short' },
    { custom: 0 },
    { notes: ' ' },
    { notes: 'a'.repeat(40001) },
  ])
    assert.equal(parseRecordAiRequest({ ...turn, behavior: { ...behavior, ...invalid } }).ok, false)
})

test('a failed Hoonify correction goes to AWS without forwarding conversation; log only accepted result', async () => {
  const calls = [],
    successes = []
  const replies = ['짧음.', '짧음.', flower]
  const ai = createWorkAi(env, {
    fetch: async (_, opts) => {
      calls.push(JSON.parse(opts.body))
      return complete(replies.shift())
    },
    onSuccess: (v) => successes.push(v),
  })
  assert.equal(await ai.answer('record', turn, {}), flower)
  assert.deepEqual(
    successes.map((v) => v.provider),
    ['bedrock'],
  )
  assert.equal(calls.length, 3)
  for (const body of calls) {
    assert.match(body.messages[0].content, /170~195/)
    assert.doesNotMatch(body.messages[0].content, /300~400/)
  }
  assert.doesNotMatch(JSON.stringify(calls[2]), /짧음/)
  assert.equal(calls[2].temperature, undefined)
})

test('Vertex corrects once on either side of long limits; reject final mismatch instead of logging it', async () => {
  for (const n of [249, 250, 350, 351]) {
    let count = 0,
      accepted = 0
    const ai = createWorkAi({}, { onSuccess: () => accepted++ })
    const ask = ai.answer(
      'record',
      { ...turn, behavior: { ...behavior, length: 'long', grade: null } },
      {
        vertex: async (_, req, ok) => {
          count++
          ok('test')
          assert.match(req.system, /250~350/)
          return '가'.repeat(n - 2) + '함.'
        },
      },
    )
    if (n === 249 || n === 351) {
      await assert.rejects(ask)
      assert.equal(count, 2)
      assert.equal(accepted, 0)
    } else {
      assert.equal((await ask).length, n)
      assert.equal(count, 1)
      assert.equal(accepted, 1)
    }
  }
})

const ecoEnv = { OPENGATEWAY_ENABLED: '1', OPENGATEWAY_API_KEY: 'eco', AWS_BEDROCK_API_KEY: 'aws' }
const ecoListing = {
  id: 'deepseek/deepseek-v4.1-flash-eco',
  status: 'active',
  endpoints: ['chat_completions'],
  providers: [{ id: 'sionic-ai', region: 'global' }],
}
const catalog = () => Response.json({ data: [ecoListing] })
function setup(responses, config = ecoEnv, list = catalog) {
  const calls = [],
    statuses = [],
    successes = [],
    errors = []
  const ai = createWorkAi(config, {
    ecoBalance: { take: async () => ({ finish: async (status) => statuses.push(status) }) },
    fetch: async (url, opts) => {
      if (url === 'https://apis.opengateway.ai/v1/models') return list(opts)
      calls.push({ url, body: JSON.parse(opts.body), headers: opts.headers })
      return responses.shift()
    },
    onSuccess: (fields) => successes.push(fields),
    log: (...args) => errors.push(args),
  })
  return {
    calls,
    statuses,
    successes,
    errors,
    ask: (input = turn) => ai.answer('record', input, { vertex: async () => flower }),
  }
}

test('no Eco prompt if catalog unavailable, ambiguous or not exclusively Sionic', async () => {
  for (const result of [
    null,
    [],
    [ecoListing, ecoListing],
    [{ ...ecoListing, status: 'retired' }],
    [{ ...ecoListing, providers: [...ecoListing.providers, { id: 'other' }] }],
  ]) {
    const { ask, calls } = setup([complete(flower)], ecoEnv, () =>
      result ? Response.json({ data: result }) : new Response(null, { status: 503 }),
    )
    await ask()
    assert.equal(calls.length, 1)
    assert.equal(calls[0].headers.Authorization, 'Bearer aws')
  }
})

test('recheck before a repair without sending key or notes to the model catalog', async () => {
  const checks = []
  const { ask, calls } = setup([complete('짧음.'), complete(flower)], ecoEnv, (opts) => {
    checks.push(opts)
    return checks.length === 1 ? catalog() : Response.json({ data: [] })
  })
  await ask()
  assert.equal(checks.length, 2)
  for (const opts of checks) {
    assert.equal(opts.headers?.Authorization, undefined)
    assert.equal(opts.body, undefined)
    assert.equal(opts.redirect, 'error')
  }
  assert.deepEqual(
    calls.map((c) => c.headers.Authorization),
    ['Bearer eco', 'Bearer aws'],
  )
})

test('Eco corrects a short answer once with an assistant turn and accepts the supplied example', async () => {
  const { ask, calls, successes } = setup([complete('짧음.'), complete(flower)])
  assert.equal(await ask(), flower)
  assert.equal(successes[0].provider, 'opengateway')
  assert.equal(calls.length, 2)
  const [first, repair] = calls
  assert.equal(first.url, 'https://apis.opengateway.ai/v1/chat/completions')
  assert.equal(first.headers.Authorization, 'Bearer eco')
  assert.ok(first.headers['User-Agent'])
  assert.deepEqual(first.body, {
    model: 'deepseek/deepseek-v4.1-flash-eco',
    messages: first.body.messages,
    reasoning_effort: 'none',
    provider: { only: ['sionic-ai'] },
    temperature: 0.75,
    max_tokens: 1200,
  })
  assert.match(first.body.messages[1].content, /^초등학교 3학년 생특.*'화분 돌보기'/)
  assert.match(first.body.messages[0].content, /길이 기준 예시/)
  assert.equal(repair.body.max_tokens, 600)
  assert.deepEqual(repair.body.messages.slice(2), [
    { role: 'assistant', content: '짧음.' },
    {
      role: 'user',
      content:
        '위 문장은 나이스 7바이트로 150바이트에 143바이트 모자랍니다. 기존 내용을 살리면서 구체적인 행동·결과 어구를 조금 보태 150~200바이트가 되도록 늘려 다시 한 문장으로 작성하세요. 마침표는 마지막 한 번만 쓰세요.',
    },
  ])
})

test('Eco never sends another provider its rejected draft; correction and regeneration budgets are per student', async () => {
  const { ask, calls } = setup([
    ...Array.from({ length: 4 }, () => complete('금칙어 매사.')),
    complete(flower),
  ])
  assert.equal(await ask(), flower)
  assert.deepEqual(
    calls.map((c) => c.body.max_tokens),
    [1200, 600, 1200, 1200, 4000],
  )
  assert.doesNotMatch(JSON.stringify(calls[4]), /매사|분량 규칙|sionic/)
})

test('submitted system/user pair stays byte-exact for both lengths', async () => {
  for (const [length, digest] of Object.entries({
    medium: '97037cfbe5809ea9fc61f71fbeb056f3cf5359d37c247cb308d0c1d8e6e77cd2',
    long: 'f84fcaa431d5dbec71802e595738ac4378e1de913fa491ac4b6361f29bdf4d3e',
  })) {
    const reply = length === 'medium' ? flower : ('가'.repeat(50) + '함.').repeat(5)
    const { calls, ask } = setup([complete(reply)])
    assert.equal(await ask({ ...turn, behavior: { ...behavior, length } }), reply)
    const content = calls[0].body.messages.map((m) => m.content).join('\n')
    assert.equal(createHash('sha256').update(content).digest('hex'), digest)
  }
})

test('normal limits, dedicated fatal filters, 80% threshold and Markdown cleanup', () => {
  assert.equal(neisBytes('·🙂A'), 7)
  assert.equal(cleanDraft('## 학생은 **관찰**\n기록함.'), '관찰 기록함.')
  assert.equal(cleanDraft('OO는 화분을 살핌.'), '화분을 살핌.')
  for (const n of [149, 150, 200, 201])
    assert.equal(fits('medium', 'a'.repeat(n - 4) + '함.'), n >= 150 && n <= 200)
  for (const term of [
    '日',
    'キ',
    'あ',
    'Ж',
    '성취도',
    '매사',
    '성적',
    '부응',
    '교사는',
    '지도함',
    '반장',
    '학부모',
    '함, ',
    '임. ',
  ])
    assert.equal(validEcoDraft('medium', term + flower.slice(3)), false, term)
  const base = '가'.repeat(50)
  assert.equal(validEcoDraft('long', (base + '함.').repeat(4) + base + '기타.'), true)
  assert.equal(validEcoDraft('long', (base + '함.').repeat(4) + base + '한다.'), false)
  assert.equal(validEcoDraft('long', (base + '함.').repeat(3) + (base + '기타.').repeat(2)), false)
  assert.equal(validEcoDraft('long', '가'.repeat(349) + '함.'), false)
})

test('oversized answer receives only one shrink request using the exact difference', async () => {
  const { calls, ask } = setup([complete('가'.repeat(67) + '.'), complete(flower)])
  assert.equal(await ask(), flower)
  assert.equal(
    calls[1].body.messages[3].content,
    '위 문장은 나이스 202바이트로 200바이트를 2바이트 넘습니다. 덜 중요한 어구를 덜어 150~200바이트가 되도록 줄여 다시 한 문장으로 작성하세요. 마침표는 마지막 한 번만 쓰세요.',
  )
})

test('only enabled elementary new drafts without custom instructions use Eco', async () => {
  for (const [config, overrides] of [
    [ecoEnv, { grade: null }],
    [ecoEnv, { custom: true }],
    [{ ...ecoEnv, OPENGATEWAY_ENABLED: '0' }, {}],
    [{ ...ecoEnv, OPENGATEWAY_API_KEY: '' }, {}],
  ]) {
    const { ask, calls } = setup([complete(flower)], config)
    await ask({ ...turn, behavior: { ...behavior, ...overrides } })
    assert.equal(calls[0].headers.Authorization, 'Bearer aws')
  }
})

test('Hoonify first, then Eco, then AWS, then Vertex. No repeats on 402, 429 or 5xx.', async () => {
  for (const status of [402, 429, 503]) {
    const failure = Response.json(
      { error: { code: status === 402 ? 'insufficient_balance' : 'busy' } },
      { status },
    )
    const { ask, calls, statuses, successes } = setup(
      [complete('짧음.'), complete('짧음.'), failure, complete('짧음.'), complete('짧음.')],
      { ...env, ...ecoEnv },
    )
    assert.equal(await ask(), flower)
    assert.deepEqual(statuses, [status === 402 ? 402 : 0])
    assert.deepEqual(
      calls.map((c) => new URL(c.url).hostname.split('.')[1]),
      ['hoonify', 'hoonify', 'opengateway', 'ap-southeast-2', 'ap-southeast-2'],
    )
    assert.deepEqual(
      successes.map((s) => s.provider),
      ['vertex'],
    )
  }
})

test('refusal or user cancellation must not reach another provider', async () => {
  const { ask, calls } = setup([Response.json({ choices: [{ finish_reason: 'content_filter' }] })])
  await assert.rejects(ask(), /refused/)
  assert.equal(calls.length, 1)
  const controller = new AbortController()
  let attempts = 0
  const ai = createWorkAi(ecoEnv, {
    ecoBalance: { take: async () => ({ finish: async () => {} }) },
    fetch: async (url) => {
      if (url.endsWith('/models')) return catalog()
      attempts++
      controller.abort()
      return complete(flower)
    },
  })
  await assert.rejects(ai.answer('record', turn, { signal: controller.signal }), {
    name: 'AbortError',
  })
  assert.equal(attempts, 1)
})

test('24 concurrent students retain isolated prompts, independent results and one winning log each', async () => {
  const winners = [],
    notes = Array.from({ length: 24 }, (_, i) => `관찰${i}`)
  const ai = createWorkAi(
    { ...env, ...ecoEnv },
    {
      ecoBalance: { take: async () => ({ finish: async () => {} }) },
      onSuccess: (v) => winners.push(v.provider),
      fetch: async (url, opts) => {
        if (url.endsWith('/models')) return catalog()
        const user = JSON.parse(opts.body).messages[1].content
        const note = user.match(/관찰\d+/)?.[0]
        return complete(note + ' ' + flower)
      },
    },
  )
  const results = await Promise.all(
    notes.map((note) =>
      ai.answer('record', { ...turn, text: note, behavior: { ...behavior, notes: note } }, {}),
    ),
  )
  assert.deepEqual(
    results,
    notes.map((note) => note + ' ' + flower),
  )
  assert.equal(winners.length, 24)
  assert.ok(winners.includes('hoonify'))
  assert.ok(winners.includes('opengateway'))
})
