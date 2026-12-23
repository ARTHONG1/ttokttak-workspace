import { createHash } from 'node:crypto'
import { validEcoDraft } from '../runtime/opengateway.mjs'
import { cleanDraft, fits, neisBytes, target } from '../runtime/record-policy.mjs'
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
const single =
  '교실 화분 물 주기를 맡아 아침마다 흙의 마른 정도를 살피고, 시든 잎을 따 준 뒤 물을 나누어 주며 이름표를 다시 붙이고 자란 모습을 적어 둠.'
const flower = [
  single,
  '화분을 돌보는 순서를 모둠 친구들과 정할 때 각자 맡고 싶은 일을 먼저 물어보고 차례가 겹친 날에는 서로 맡은 일을 조정함.',
  '관찰한 잎의 색깔과 크기를 날짜에 맞춰 기록하고 지난주 그림과 나란히 놓아 새잎이 자란 부분을 친구들에게 설명함.',
  '친구가 물을 준 시각을 알기 어렵다고 이야기하자 화분 옆에 함께 쓰는 기록표를 놓고 물을 준 뒤에는 바로 시각을 적어 다음 순서의 친구가 확인할 수 있게 함.',
].join(' ')
const medium = { kind: 'behavior', length: 'medium' }
const long = { kind: 'behavior', length: 'long' }
function sized(n, count) {
  const left = n - (count * 6 - 1)
  return Array.from(
    { length: count },
    (_, i) =>
      `${i}${'가'.repeat(Math.floor(left / (count * 3)))}${i === 0 ? 'x'.repeat(left % (count * 3)) : ''}함.`,
  ).join(' ')
}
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
    assert.match(body.messages[0].content, /700~800/)
    assert.doesNotMatch(body.messages[0].content, /300~400/)
  }
  assert.doesNotMatch(JSON.stringify(calls[2]), /짧음/)
  assert.equal(calls[2].temperature, undefined)
})

test('Vertex corrects once on either side of long limits; reject final mismatch instead of logging it', async () => {
  for (const n of [899, 900, 1150, 1151]) {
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
          assert.match(req.system, /900~1150/)
          return sized(n, 5)
        },
      },
    )
    if (n === 899 || n === 1151) {
      await assert.rejects(ask)
      assert.equal(count, 2)
      assert.equal(accepted, 0)
    } else {
      assert.equal(neisBytes(await ask), n)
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
const santaListing = { ...ecoListing, id: 'deepseek/deepseek-v4.1-flash-santa' }
const cutoff = Date.parse('2026-12-27T23:55:00+09:00')
const catalog = () => Response.json({ data: [ecoListing, santaListing] })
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
    ai,
    ask: (input = turn) => ai.answer('record', input, { vertex: async () => flower }),
  }
}

test('record selects at send time, including repairs, and reports the actual model', async (t) => {
  let now = cutoff - 1
  t.mock.method(Date, 'now', () => now)
  const { ask, calls, successes } = setup(
    [complete(flower), complete('짧음.'), complete(flower), complete(flower)],
    ecoEnv,
    () => {
      if (calls.length === 2) now = cutoff
      return catalog()
    },
  )
  assert.equal(await ask(), flower)
  assert.equal(await ask(), flower)
  now = cutoff + 1
  assert.equal(await ask(), flower)
  assert.deepEqual(
    calls.map(({ body }) => body.model),
    [santaListing.id, santaListing.id, ecoListing.id, ecoListing.id],
  )
  assert.deepEqual(
    successes.map(({ model }) => model),
    [santaListing.id, ecoListing.id, ecoListing.id],
  )
  for (const { body } of calls) {
    assert.equal(body.reasoning_effort, 'none')
    assert.deepEqual(body.provider, { only: ['sionic-ai'] })
    assert.equal(body.max_tokens, 4096)
  }
})

test('do not use the other model listing to authorize a record', async (t) => {
  let now = cutoff - 1
  t.mock.method(Date, 'now', () => now)
  for (const other of [ecoListing, santaListing]) {
    const { ask, calls } = setup([complete(flower)], ecoEnv, () => Response.json({ data: [other] }))
    await ask()
    assert.equal(calls[0].headers.Authorization, 'Bearer aws')
    now = cutoff
  }
})

test('no Eco prompt if catalog unavailable, ambiguous or not exclusively Sionic', async (t) => {
  t.mock.method(Date, 'now', () => cutoff)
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

test('Eco corrects a short answer once with an assistant turn and accepts a four-sentence paragraph', async (t) => {
  t.mock.method(Date, 'now', () => cutoff)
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
    max_tokens: 4096,
  })
  assert.match(first.body.messages[1].content, /^초등학교 3학년 행동특성.*'화분 돌보기'/)
  assert.match(first.body.messages[0].content, /3~4문장, 전체 나이스 700~800바이트/)
  assert.equal(repair.body.max_tokens, 4096)
  assert.equal(repair.body.reasoning_effort, 'none')
  assert.equal(repair.body.temperature, 0.85)
  assert.deepEqual(repair.body.messages[2], { role: 'assistant', content: '짧음.' })
  assert.equal(repair.body.messages[3].role, 'user')
  assert.match(
    repair.body.messages[3].content,
    /1문장, 나이스 7바이트.*693바이트 이상 늘리고 3~4문장/,
  )
})

test('Eco never sends another provider its rejected draft; correction and regeneration budgets are per student', async () => {
  const { ask, calls } = setup([
    ...Array.from({ length: 4 }, () => complete('금칙어 매사.')),
    complete(flower),
  ])
  assert.equal(await ask(), flower)
  assert.deepEqual(
    calls.map((c) => c.body.max_tokens),
    [4096, 4096, 4096, 4096, 4000],
  )
  assert.doesNotMatch(JSON.stringify(calls[4]), /매사|분량 규칙|sionic/)
})

test('Eco repairs iteratively from the closest draft instead of discarding progress', async () => {
  const draft1 = sized(540, 4)
  const draft2 = sized(674, 4)
  const { ask, calls, successes } = setup([complete(draft1), complete(draft2), complete(flower)])
  assert.equal(await ask(), flower)
  assert.equal(successes[0].provider, 'opengateway')
  assert.equal(calls.length, 3)
  assert.equal(calls[1].body.messages[2].content, draft1)
  assert.equal(calls[2].body.messages[2].content, draft2)
})

test('Eco keeps a short trait separate from facts and repairs toward the midpoint', async () => {
  for (const [length, count, aim, extra, pacing] of [
    ['medium', 4, 750, 118, /4문장이면 문장당 평균 약 75자, 3문장이면 약 100자/],
    ['long', 5, 1025, 233, /5문장이면 문장당 평균 약 82자, 4문장이면 약 103자/],
  ]) {
    const input = request('behavior', length)
    input.draft.notes = '착함'
    input.draft.grade = 5
    const reply = sized(aim, count)
    const { ask, calls } = setup([complete(sized(466, count)), complete(reply)])
    assert.equal(await ask(input), reply)
    assert.equal(calls.length, 2)
    const [system, user] = calls[0].body.messages
    assert.match(user.content, /초등학교 5학년.*관찰 메모: '착함'/)
    assert.match(system.content, /짧은 키워드.*성향.*일화.*지어내거나/)
    assert.doesNotMatch(system.content, /각 문장에는 다른 행동/)
    assert.match(system.content, pacing)
    const repair = calls[1].body.messages.at(-1).content
    assert.ok(repair.includes(`약 ${extra}자를 더`))
    assert.match(repair, /근거 없는 새 사건이나 상투적 칭찬은 넣지 마세요/)
  }
})

test('Eco behavior system/user pair stays byte-exact for both lengths', async () => {
  for (const [length, digest] of Object.entries({
    medium: 'd8aed77c6d308ba1e3bd1f5e420e14085f3328ea2c02158760ecfdd82286e795',
    long: '733d854453d1be7346e3ec4d090ef820d71e66ede71eeda0e2e3b955b39108b0',
  })) {
    const reply = length === 'medium' ? flower : sized(1000, 5)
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
  assert.equal(fits(medium, single), false)
  assert.equal(fits(medium, flower), true)
  assert.equal(fits(medium, Array(4).fill(single).join(' ')), false)
  for (const n of [699, 700, 800, 801]) {
    for (const count of [2, 3, 4, 5]) {
      const text = sized(n, count)
      assert.equal(neisBytes(text), n)
      assert.equal(fits(medium, text), n >= 700 && n <= 800 && count >= 3 && count <= 4)
    }
  }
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
    assert.equal(validEcoDraft(medium, term + flower.slice(3)), false, term)
  const base = sized(1000, 5)
  assert.equal(validEcoDraft(long, base.replace('함.', '기타.')), true)
  assert.equal(validEcoDraft(long, base.replace('함.', '한다.')), false)
  assert.equal(validEcoDraft(long, base.replace('함.', '기타.').replace('함.', '기타.')), false)
  assert.equal(validEcoDraft(long, sized(1151, 5)), false)
})

test('oversized answer receives only one shrink request using the exact difference', async () => {
  const { calls, ask } = setup([complete(sized(802, 4)), complete(flower)])
  assert.equal(await ask(), flower)
  assert.match(calls[1].body.messages[3].content, /802바이트.*2바이트 이상 줄이고 3~4문장/)
  assert.match(calls[1].body.messages[3].content, /의미가 겹치는 구절을 합치세요/)
})

test('disabled Eco or restricted OPENGATEWAY_ALL_RECORDS=0 skips non-matching drafts', async () => {
  const restricted = { ...ecoEnv, OPENGATEWAY_ALL_RECORDS: '0' }
  for (const [config, overrides] of [
    [restricted, { grade: null }],
    [restricted, { custom: true }],
    [{ ...ecoEnv, OPENGATEWAY_ENABLED: '0' }, {}],
    [{ ...ecoEnv, OPENGATEWAY_API_KEY: '' }, {}],
  ]) {
    const { ask, calls } = setup([complete(flower)], config)
    await ask({ ...turn, behavior: { ...behavior, ...overrides } })
    assert.equal(calls[0].headers.Authorization, 'Bearer aws')
  }
})

test('default Eco routes grade-null, custom instructions, and rewrite record requests', async () => {
  // grade: null behavior
  {
    const { ask, calls, successes } = setup([complete(flower)])
    assert.equal(await ask({ ...turn, behavior: { ...behavior, grade: null } }), flower)
    assert.equal(calls[0].headers.Authorization, 'Bearer eco')
    assert.equal(calls[0].body.reasoning_effort, 'none')
    assert.equal(calls[0].body.max_tokens, 4096)
    assert.deepEqual(calls[0].body.provider, { only: ['sionic-ai'] })
    assert.equal(successes[0].provider, 'opengateway')
  }
  // custom: true uses turn with teacher instructions
  {
    const { ask, calls, successes } = setup([complete(flower)])
    assert.equal(await ask({ ...turn, behavior: { ...behavior, custom: true } }), flower)
    assert.equal(calls[0].headers.Authorization, 'Bearer eco')
    assert.match(calls[0].body.messages[1].content, /학생 관찰 및 특성 기록: 화분 돌보기/)
    assert.equal(successes[0].provider, 'opengateway')
  }
  // rewrite request without draft/behavior entry
  {
    const { ask, calls, successes } = setup([complete('다듬은 문장임.')])
    assert.equal(
      await ask({ system: '문장을 다듬으세요.', text: '원문입니다.', maxTokens: 500 }),
      '다듬은 문장임.',
    )
    assert.equal(calls[0].headers.Authorization, 'Bearer eco')
    assert.equal(calls[0].body.reasoning_effort, 'none')
    assert.equal(calls[0].body.max_tokens, 4096)
    assert.deepEqual(calls[0].body.provider, { only: ['sionic-ai'] })
    assert.equal(successes[0].provider, 'opengateway')
  }
})

test('a full 40s Eco record attempt still leaves time for Gemma before AWS', async (t) => {
  t.mock.method(Date, 'now', () => cutoff)
  let elapsed = 0
  const models = []
  const ai = createWorkAi(
    { ...env, ...ecoEnv },
    {
      now: () => elapsed,
      ecoBalance: { take: async () => ({ finish: async () => {} }) },
      fetch: async (url, opts) => {
        if (url.endsWith('/models')) return catalog()
        models.push(JSON.parse(opts.body).model)
        if (models.length === 1) {
          elapsed = 40_001
          return Response.json({}, { status: 408 })
        }
        return complete(flower)
      },
      log: () => {},
      onSuccess: () => {},
    },
  )
  assert.equal(await ai.answer('record', turn, {}), flower)
  assert.deepEqual(models, [ecoListing.id, 'google/gemma-4-31B-it'])
})

test('Eco first, then Hoonify, then AWS, then Vertex. No repeats on 402, 429 or 5xx.', async () => {
  for (const status of [402, 429, 503]) {
    const failure = Response.json(
      { error: { code: status === 402 ? 'insufficient_balance' : 'busy' } },
      { status },
    )
    const { ask, calls, statuses, successes } = setup(
      [failure, complete('짧음.'), complete('짧음.'), complete('짧음.'), complete('짧음.')],
      { ...env, ...ecoEnv },
    )
    assert.equal(await ask(), flower)
    assert.deepEqual(statuses, [status === 402 ? 402 : 0])
    assert.deepEqual(
      calls.map((c) => new URL(c.url).hostname.split('.')[1]),
      ['opengateway', 'hoonify', 'hoonify', 'ap-southeast-2', 'ap-southeast-2'],
    )
    assert.deepEqual(
      successes.map((s) => s.provider),
      ['vertex'],
    )
  }
})

test('OPENGATEWAY_PRIORITY=secondary keeps Hoonify first, then Eco, then AWS, then Vertex', async () => {
  const failure = Response.json({ error: { code: 'busy' } }, { status: 503 })
  const { ask, calls, successes } = setup(
    [complete('짧음.'), complete('짧음.'), failure, complete('짧음.'), complete('짧음.')],
    { ...env, ...ecoEnv, OPENGATEWAY_PRIORITY: 'secondary' },
  )
  assert.equal(await ask(), flower)
  assert.deepEqual(
    calls.map((c) => new URL(c.url).hostname.split('.')[1]),
    ['hoonify', 'hoonify', 'opengateway', 'ap-southeast-2', 'ap-southeast-2'],
  )
  assert.deepEqual(
    successes.map((s) => s.provider),
    ['vertex'],
  )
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
        if (url.includes('opengateway') && note === '관찰0') {
          return Response.json({ error: { code: 'busy' } }, { status: 503 })
        }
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
  assert.equal(winners.filter((p) => p === 'opengateway').length, 23)
  assert.equal(winners.filter((p) => p === 'hoonify').length, 1)
})

const lesson = {
  subject: '과학',
  unit: '환경',
  task: '화분 관찰',
  standard: '변화 비교',
  level: '보통',
}
const fields = {
  subject: { school: 'high', ...lesson },
  elementary: { school: 'elementary', ...lesson },
  activity: { school: 'middle', area: '동아리활동', activity: '식물부', content: '관찰 그림' },
  behavior: { school: 'elementary' },
}
const labels = {
  'very-short': '매우 짧게',
  short: '짧게',
  medium: '보통',
  long: '길게',
  'very-long': '매우 길게',
}
const expanded = { ...ecoEnv, OPENGATEWAY_ALL_RECORDS: '1' }
function request(kind, length) {
  const draft = { ...behavior, kind, length, ...fields[kind] }
  const system = '기본 원칙\n   - 매우 짧게/짧게/보통: 1문장\n- 보통: 3문장\n- 길게: 5문장'
  const text = `추가자료\n- 학생 성취도: 보통\n- 요청된 분량 수준: ${labels[length]} (1문장, 120자 안팎)\n- 개별 관찰 기록: 화분 돌보기`
  return { system, text, draft }
}

test('only the fields appropriate to the requested draft are retained', () => {
  const body = request('subject', 'medium')
  const parse = (extra) => parseRecordAiRequest({ ...body, draft: { ...body.draft, ...extra } })
  assert.deepEqual(parse({ model: 'x', name: 'x', area: 'x' }).request.draft, body.draft)
  for (const bad of [
    { kind: '__proto__' },
    { length: 'constructor' },
    { kind: ['subject'] },
    { length: [] },
    { school: 'elementary' },
    { grade: 4 },
    { grade: '1' },
    { custom: 1 },
    { notes: 'x'.repeat(40000) },
    { level: '1' },
    { task: null },
    { standard: '' },
  ])
    assert.equal(parse(bad).ok, false)
  assert.equal(parseRecordAiRequest({ ...body, behavior }).ok, false)
  assert.equal(parseRecordAiRequest({ ...body, draft: null }).ok, false)
  assert.equal(parse({ notes: '', grade: null }).ok, true)
})

test('OPENGATEWAY_ALL_RECORDS=0 restricts Eco away from non-behavior drafts', async () => {
  const restricted = { ...ecoEnv, OPENGATEWAY_ALL_RECORDS: '0' }
  for (const extra of [{}, { grade: null }, { custom: true }]) {
    const input = request('activity', 'medium')
    Object.assign(input.draft, extra)
    const { ask, calls } = setup([complete(sized(150, 1))], restricted, () =>
      assert.fail('unexpected catalog access'),
    )
    await ask(input)
    assert.equal(calls[0].headers.Authorization, 'Bearer aws')
  }
})

for (const kind of Object.keys(fields)) {
  for (const length of Object.keys(labels)) {
    test(`${kind} ${length}: all four providers repair to one shared target with independent instructions`, async () => {
      const input = parseRecordAiRequest(request(kind, length)).request
      const { min, max, from, to } = target(input.draft)
      const reply =
        length === 'medium' && kind === 'behavior'
          ? flower
          : sized(length === 'medium' ? 150 : Math.floor((min + max) / 2), from)
      const rejected = kind === 'behavior' && length === 'medium' ? single : sized(min - 1, from)
      const prompts = new Set()
      for (const [provider, config] of Object.entries({
        hoonify: env,
        opengateway: expanded,
        bedrock: { AWS_BEDROCK_API_KEY: 'aws' },
        vertex: {},
      })) {
        const calls = [],
          winners = []
        const answer = (system, text) => {
          calls.push({ system, text })
          return calls.length === 1 ? rejected : reply
        }
        const ai = createWorkAi(config, {
          ecoBalance: { take: async () => ({ finish: async () => {} }) },
          onSuccess: ({ provider }) => winners.push(provider),
          fetch: async (url, opts) => {
            if (url.endsWith('/models')) return catalog()
            const { messages } = JSON.parse(opts.body)
            return complete(answer(messages[0].content, messages.at(-1).content))
          },
        })
        const output = await ai.answer('record', input, {
          vertex: async (_, turn, ok) => {
            assert.equal('draft' in turn, false)
            ok('mock')
            return answer(turn.system, turn.text)
          },
        })
        assert.equal(output, reply)
        assert.deepEqual(winners, [provider])
        assert.equal(calls.length, 2)
        const { system, text } = calls[0]
        prompts.add(system)
        const ecoBehavior =
          provider === 'opengateway' && kind === 'behavior' && ['medium', 'long'].includes(length)
        assert.equal(system.includes('문장당 평균'), provider === 'opengateway')
        assert.equal(
          calls[1].text.includes('근거 없는 새 사건이나 상투적 칭찬은 넣지 마세요'),
          ecoBehavior,
        )
        assert.ok(
          system.includes(
            `${from === to ? from : from + '~' + to}문장, 전체 나이스 ${min}~${max}바이트`,
          ),
        )
        assert.doesNotMatch(system, /보통: 3문장|짧게\/짧게\/보통|길게: 5문장/)
        assert.doesNotMatch(text, /120자 안팎/)
        assert.match(text, /화분 돌보기/)
        assert.ok(calls[1].text.includes(`${neisBytes(rejected)}바이트`))
        if (provider === 'opengateway') {
          assert.doesNotMatch(system + text, /추가자료|기본 원칙/)
          if (kind === 'activity') assert.match(text, /동아리활동.*식물부.*관찰 그림/)
          if (input.draft.subject) assert.match(text, /과학.*환경.*화분 관찰.*변화 비교.*보통/)
        } else {
          assert.match(text, /- 학생 성취도: 보통/)
          assert.match(system, /기본 원칙/)
        }
      }
      assert.equal(prompts.size, 4)
    })
  }
}

test('single-sentence medium targets reject multiple sentences, stock praise and indicative endings', () => {
  for (const kind of ['subject', 'elementary', 'activity']) {
    const key = { kind, length: 'medium' }
    assert.equal(fits(key, sized(150, 1)), true)
    assert.equal(fits(key, sized(150, 2)), false)
    assert.equal(fits(key, sized(150, 1).replace('함.', '한다.')), false)
    assert.equal(fits(key, sized(150, 1).replace('함.', '돋보임.')), false)
    assert.equal(fits(key, cleanDraft('1.5배 ' + sized(145, 1))), true)
  }
})

const vertexFirst = { ...env, ...ecoEnv, WEB_RECORD_VERTEX_FIRST: '1' }

test('Vertex first: validate and repair records before accessing any fallback provider', async () => {
  for (const input of [turn, request('behavior', 'medium'), { ...turn, behavior: undefined }]) {
    let attempts = 0,
      catalogs = 0
    const { ai, calls, successes } = setup([], vertexFirst, () => {
      catalogs++
      return catalog()
    })
    const checked = Boolean(input.draft || input.behavior)
    const text = await ai.answer('record', input, {
      vertex: async (_, prompt, ok) => {
        ok(`model-${++attempts}`)
        if (checked && attempts === 1) return '짧음.'
        if (checked) assert.match(prompt.text, /직전 초안: 짧음/)
        return flower
      },
    })
    assert.equal(text, flower)
    assert.equal(catalogs, 0)
    assert.equal(calls.length, 0)
    assert.deepEqual(successes, [{ provider: 'vertex', model: checked ? 'model-2' : 'model-1' }])
  }
})

test('Vertex capacity failure during correction falls back with only the original input', async () => {
  const { ai, calls, successes } = setup([complete(flower)], vertexFirst)
  let count = 0
  assert.equal(
    await ai.answer('record', turn, {
      vertex: async () => {
        if (++count === 1) return '짧음.'
        throw Object.assign(new Error('busy'), { status: 503 })
      },
    }),
    flower,
  )
  assert.equal(count, 2)
  assert.equal(calls.length, 1)
  assert.doesNotMatch(JSON.stringify(calls[0].body), /짧음/)
  assert.deepEqual(
    successes.map((s) => s.provider),
    ['opengateway'],
  )
})

test('Vertex is not tried again after all fallbacks fail', async () => {
  const busy = Object.assign(new Error('busy'), { status: 429 })
  let count = 0
  const { ai, calls } = setup([], { WEB_RECORD_VERTEX_FIRST: '1', AWS_BEDROCK_API_KEY: 'aws' })
  await assert.rejects(
    ai.answer('record', turn, {
      vertex: async () => {
        count++
        throw busy
      },
    }),
    busy,
  )
  assert.equal(count, 1)
  assert.ok(calls.length > 0)
})

test('Vertex first: refusal, empty output and client cancellation stop the chain', async () => {
  const { ai, calls, successes } = setup([complete(flower)], vertexFirst)
  const controller = new AbortController()
  const denied = Object.assign(new Error('refused'), { status: 403 })
  await assert.rejects(
    ai.answer('record', turn, {
      vertex: async () => {
        throw denied
      },
    }),
    denied,
  )
  await assert.rejects(
    ai.answer('record', turn, { vertex: async () => '' }),
    /Invalid record draft/,
  )
  await assert.rejects(
    ai.answer('record', turn, {
      signal: controller.signal,
      vertex: async () => {
        controller.abort()
        throw Object.assign(new Error('busy'), { status: 503 })
      },
    }),
    { name: 'AbortError' },
  )
  assert.deepEqual(calls, [])
  assert.deepEqual(successes, [])
})

test('the record switch leaves other routes and the disabled order alone', async () => {
  for (const route of ['quiz', 'pumui', 'rename', 'record']) {
    const { ai, calls } = setup([complete(flower)], {
      AWS_BEDROCK_API_KEY: 'aws',
      WEB_RECORD_VERTEX_FIRST: route === 'record' ? '0' : '1',
    })
    assert.equal(
      await ai.answer(route, turn, { vertex: () => assert.fail('unexpected Vertex') }),
      flower,
    )
    assert.equal(calls.length, 1)
  }
})

test('after a failed Vertex repair only the original prompt goes to the fallback', async () => {
  const { ai, calls, successes } = setup([complete(flower)], vertexFirst)
  let count = 0
  assert.equal(
    await ai.answer('record', turn, {
      vertex: async () => {
        count++
        return '짧음.'
      },
    }),
    flower,
  )
  assert.equal(count, 2)
  assert.doesNotMatch(JSON.stringify(calls[0].body), /짧음/)
  assert.deepEqual(
    successes.map((s) => s.provider),
    ['opengateway'],
  )
})

test('the Vertex deadline leaves the caller signal available to fallback providers', async () => {
  const controller = new AbortController()
  const successes = []
  const ai = createWorkAi(
    { WEB_RECORD_VERTEX_FIRST: '1', AWS_BEDROCK_API_KEY: 'aws' },
    {
      vertexTimeoutMs: 2,
      fetch: async () => complete(flower),
      onSuccess: (s) => successes.push(s.provider),
    },
  )
  const text = await ai.answer('record', turn, {
    signal: controller.signal,
    vertex: (signal) =>
      new Promise((resolve, reject) => {
        const timer = setTimeout(() => resolve(flower), 500)
        signal.addEventListener(
          'abort',
          () => {
            clearTimeout(timer)
            reject(signal.reason)
          },
          { once: true },
        )
      }),
  })
  assert.equal(controller.signal.aborted, false)
  assert.deepEqual(successes, ['bedrock'])
  assert.equal(text, flower)
})

test('long subjects and club drafts keep their byte ranges but require exactly one sentence', async () => {
  for (const [kind, area, min, max] of [
    ['subject', undefined, 480, 760],
    ['elementary', undefined, 350, 520],
    ['activity', '동아리활동', 620, 900],
    ['activity', '자율·자치활동 및 동아리활동', 620, 900],
  ]) {
    const input = request(kind, 'long')
    if (area) input.draft.area = area
    assert.deepEqual(target(input.draft), { min, max, from: 1, to: 1 })
    const one = sized(min, 1)
    const two = sized(min, 2)
    assert.equal(fits(input.draft, two), false)
    const calls = []
    const ai = createWorkAi({ WEB_RECORD_VERTEX_FIRST: '1' }, { onSuccess: () => {} })
    const result = await ai.answer('record', input, {
      vertex: async (_, prompt) => {
        calls.push(prompt)
        return calls.length === 1 ? two : one
      },
    })
    assert.equal(result, one)
    assert.match(calls[0].system, /최종 분량: 1문장/)
    assert.match(calls[1].text, /직전 초안은 2문장.*1문장/)
  }
  for (const area of ['자율·자치활동', '진로활동']) {
    assert.equal(target({ kind: 'activity', area, length: 'long' }).from, 4)
  }
  assert.equal(target({ kind: 'activity', area: '동아리활동', length: 'very-long' }).from, 5)
  assert.equal(target({ kind: 'behavior', length: 'long' }).from, 4)
})
