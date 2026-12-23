import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createWorkAi } from '../runtime/bedrock-ai.mjs'
import { parseQuizAiRequest } from '../runtime/record-ai.mjs'
import { captionText, readYoutubeTranscript, youtubeIdOf } from '../runtime/quiz-youtube.mjs'

const ecoListing = {
  id: 'deepseek/deepseek-v4.1-flash-eco',
  status: 'active',
  endpoints: ['chat_completions'],
  providers: [{ id: 'sionic-ai', region: 'global' }],
}
const catalog = () => Response.json({ data: [ecoListing] })
const complete = (content) =>
  Response.json({ choices: [{ message: { content }, finish_reason: 'stop' }] })

const quizInput = parseQuizAiRequest({
  system: 'Generate valid JSON quiz questions.',
  text: 'Source text about ecosystems.',
  maxTokens: 12000,
}).request

const fullEnv = {
  OPENGATEWAY_ENABLED: '1',
  OPENGATEWAY_API_KEY: 'eco-key',
  HOONIFY_ENABLED: '1',
  HOONIFY_API_KEYS: 'h1,h2,h3,h4,h5',
  HOONIFY_ROUTES: 'record,pumui,rename,quiz',
  AWS_BEDROCK_API_KEY: 'aws-key',
}

test('quiz route uses OpenGateway Eco primary with sionic-ai, reasoning none, and 12000 max_tokens', async (t) => {
  t.mock.method(Date, 'now', () => Date.parse('2026-12-24T00:00:00Z'))
  const calls = [],
    successes = []
  const ai = createWorkAi(
    { ...fullEnv, OPENGATEWAY_ALL_RECORDS: '0' },
    {
      ecoBalance: { take: async () => ({ finish: async () => {} }) },
      onSuccess: (v) => successes.push(v),
      fetch: async (url, opts) => {
        if (url === 'https://apis.opengateway.ai/v1/models') return catalog()
        calls.push({ url, body: JSON.parse(opts.body), headers: opts.headers })
        return complete('{"questions":[]}')
      },
    },
  )
  const out = await ai.answer('quiz', quizInput, { vertex: async () => 'vertex' })
  assert.equal(out, '{"questions":[]}')
  assert.equal(calls.length, 1)
  assert.equal(calls[0].url, 'https://apis.opengateway.ai/v1/chat/completions')
  assert.equal(calls[0].body.model, 'deepseek/deepseek-v4.1-flash-eco')
  assert.equal(calls[0].body.reasoning_effort, 'none')
  assert.deepEqual(calls[0].body.provider, { only: ['sionic-ai'] })
  assert.equal(calls[0].body.max_tokens, 12000)
  assert.equal(calls[0].body.temperature, 0.5)
  assert.deepEqual(successes, [
    { provider: 'opengateway', model: 'deepseek/deepseek-v4.1-flash-eco' },
  ])
})

test('quiz route falls back Eco -> Hoonify -> Bedrock (account-block skip) -> Vertex', async () => {
  const hosts = [],
    successes = []
  let hoonifyCount = 0
  const ai = createWorkAi(fullEnv, {
    ecoBalance: { take: async () => ({ finish: async () => {} }) },
    onSuccess: (v) => successes.push(v),
    log: () => {},
    fetch: async (url) => {
      if (url === 'https://apis.opengateway.ai/v1/models') return catalog()
      const host = new URL(url).hostname
      hosts.push(host)
      if (host === 'apis.opengateway.ai') return new Response('{}', { status: 503 })
      if (host === 'api.hoonify.ai') {
        hoonifyCount++
        return new Response('{}', { status: 502 })
      }
      return Response.json(
        {
          error: {
            code: 'validation_error',
            message: 'Error 002: Access to Bedrock models is not allowed for this account',
          },
        },
        { status: 400 },
      )
    },
  })
  const out = await ai.answer('quiz', quizInput, {
    vertex: async (_s, _t, ok) => {
      ok('gemini-3.1-flash-lite')
      return '{"questions":[{"id":"1"}]}'
    },
  })
  assert.equal(out, '{"questions":[{"id":"1"}]}')
  assert.equal(hosts[0], 'apis.opengateway.ai')
  assert.equal(hoonifyCount, 5)
  assert.equal(hosts.at(-1), 'bedrock-mantle.ap-southeast-2.api.aws')
  assert.equal(hosts.filter((h) => h === 'bedrock-mantle.ap-southeast-2.api.aws').length, 1)
  assert.deepEqual(successes, [{ provider: 'vertex', model: 'gemini-3.1-flash-lite' }])
})

test('quiz route respects OPENGATEWAY_PRIORITY=secondary rollback order', async () => {
  const hosts = []
  const ai = createWorkAi(
    { ...fullEnv, OPENGATEWAY_PRIORITY: 'secondary' },
    {
      ecoBalance: { take: async () => ({ finish: async () => {} }) },
      onSuccess: () => {},
      log: () => {},
      fetch: async (url) => {
        if (url === 'https://apis.opengateway.ai/v1/models') return catalog()
        const host = new URL(url).hostname
        hosts.push(host)
        if (host === 'api.hoonify.ai') return new Response('{}', { status: 502 })
        return complete('{"ok":true}')
      },
    },
  )
  assert.equal(await ai.answer('quiz', quizInput, { vertex: async () => 'v' }), '{"ok":true}')
  assert.equal(hosts[0], 'api.hoonify.ai')
  assert.equal(hosts.at(-1), 'apis.opengateway.ai')
})

test('youtubeIdOf parses standard, short, shorts, live, and bare video ids', () => {
  assert.equal(youtubeIdOf('https://www.youtube.com/watch?v=dQw4w9WgXcQ'), 'dQw4w9WgXcQ')
  assert.equal(youtubeIdOf('https://youtu.be/dQw4w9WgXcQ?t=10'), 'dQw4w9WgXcQ')
  assert.equal(youtubeIdOf('https://www.youtube.com/shorts/dQw4w9WgXcQ'), 'dQw4w9WgXcQ')
  assert.equal(youtubeIdOf('https://www.youtube.com/live/dQw4w9WgXcQ'), 'dQw4w9WgXcQ')
  assert.equal(youtubeIdOf('dQw4w9WgXcQ'), 'dQw4w9WgXcQ')
  assert.equal(youtubeIdOf('https://example.com/not-youtube'), null)
})

test('captionText strips tags and decodes entities', () => {
  const xml = '<transcript><text>Hello &amp; &quot;world&quot;</text><p>안녕&#33;</p></transcript>'
  assert.equal(captionText(xml), 'Hello & "world" 안녕!')
})

test('readYoutubeTranscript prefers manual Korean track and rejects untrusted caption hosts', async () => {
  const okRes = await readYoutubeTranscript('https://youtu.be/dQw4w9WgXcQ', async (url) => {
    if (url.includes('/youtubei/v1/player')) {
      return Response.json({
        playabilityStatus: { status: 'OK' },
        videoDetails: { title: '생태계 수업' },
        captions: {
          playerCaptionsTracklistRenderer: {
            captionTracks: [
              { languageCode: 'en', baseUrl: 'https://www.youtube.com/api/timedtext?lang=en' },
              {
                languageCode: 'ko',
                kind: 'asr',
                baseUrl: 'https://www.youtube.com/api/timedtext?lang=ko-asr',
              },
              { languageCode: 'ko', baseUrl: 'https://www.youtube.com/api/timedtext?lang=ko' },
            ],
          },
        },
      })
    }
    assert.match(url, /lang=ko$/)
    return new Response('<transcript><p>생산자와 소비자</p></transcript>')
  })
  assert.deepEqual(okRes, {
    ok: true,
    name: '생태계 수업',
    text: '생산자와 소비자',
    truncated: false,
  })

  // SSRF guard: reject non-YouTube caption baseUrl
  let fetchedCaption = false
  const blocked = await readYoutubeTranscript('https://youtu.be/dQw4w9WgXcQ', async (url) => {
    if (url.includes('/youtubei/v1/player')) {
      return Response.json({
        playabilityStatus: { status: 'OK' },
        captions: {
          playerCaptionsTracklistRenderer: {
            captionTracks: [{ languageCode: 'ko', baseUrl: 'http://169.254.169.254/latest' }],
          },
        },
      })
    }
    fetchedCaption = true
    return new Response('secret')
  })
  assert.equal(blocked.ok, false)
  assert.equal(fetchedCaption, false)
})

test('readYoutubeTranscript falls back to oEmbed + Vertex AI fileData when direct player is blocked', async () => {
  const vertexCalls = []
  const refused = []
  const succeeded = []
  const res = await readYoutubeTranscript(
    'https://youtu.be/gqiAytNKI_0',
    async (url, opts) => {
      if (url.includes('/youtubei/v1/player')) {
        return Response.json({ playabilityStatus: { status: 'LOGIN_REQUIRED' } })
      }
      if (url.includes('/oembed')) {
        return Response.json({ title: '똑딱품의 사용법 영상' })
      }
      if (url.includes(':generateContent')) {
        const body = JSON.parse(opts.body)
        vertexCalls.push({ url, body, auth: opts.headers.Authorization })
        if (vertexCalls.length === 1) return new Response('{}', { status: 429 })
        return Response.json({
          candidates: [
            {
              content: {
                parts: [{ text: '품의서 생성 방법을 단계별로 안내하는 영상 내용입니다.' }],
              },
            },
          ],
        })
      }
      throw new Error('unexpected url: ' + url)
    },
    undefined,
    {
      vertex: {
        baseUrl:
          'https://aiplatform.googleapis.com/v1/projects/p/locations/global/publishers/google',
        token: async () => 'tok-1',
        chain: () => ['gemini-3.1-flash-lite', 'gemini-3.5-flash-lite'],
        onRefused: (m) => refused.push(m),
        onSuccess: (m) => succeeded.push(m),
      },
    },
  )
  assert.deepEqual(res, {
    ok: true,
    name: '똑딱품의 사용법 영상',
    text: '품의서 생성 방법을 단계별로 안내하는 영상 내용입니다.',
    truncated: false,
  })
  assert.equal(vertexCalls.length, 2)
  assert.deepEqual(vertexCalls[0].body.contents[0].parts[0].fileData, {
    fileUri: 'https://www.youtube.com/watch?v=gqiAytNKI_0',
    mimeType: 'video/mp4',
  })
  assert.deepEqual(refused, ['gemini-3.1-flash-lite'])
  assert.deepEqual(succeeded, ['gemini-3.5-flash-lite'])
})

test('readYoutubeTranscript skips Vertex AI when oEmbed reports video is private or missing', async () => {
  let vertexCalled = false
  const res = await readYoutubeTranscript(
    'https://youtu.be/dQw4w9WgXcQ',
    async (url) => {
      if (url.includes('/youtubei/v1/player')) {
        return Response.json({ playabilityStatus: { status: 'LOGIN_REQUIRED' } })
      }
      if (url.includes('/oembed')) {
        return new Response('Unauthorized', { status: 401 })
      }
      vertexCalled = true
      return new Response('{}', { status: 200 })
    },
    undefined,
    {
      vertex: {
        baseUrl: 'https://example.org',
        token: async () => 'tok',
        chain: () => ['gemini-3.1-flash-lite'],
      },
    },
  )
  assert.equal(res.ok, false)
  assert.equal(vertexCalled, false)
})
