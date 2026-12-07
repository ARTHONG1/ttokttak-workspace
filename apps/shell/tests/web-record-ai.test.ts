import { describe, expect, it } from 'vitest'
// the web edition's light 생기부 AI route (plain ESM, no build)
import {
  createRecordAiLimiter,
  createRecordCookie,
  generateRecordText,
  parseRecordAiRequest,
} from '../../../web/runtime/record-ai.mjs'

const limits = { perClient: 2, inFlight: 1, windowMs: 60_000, totalInFlight: 99, maxBrowsers: 99 }
const browser = (id: string) => ({ browser: id, address: 'school' })

describe('createRecordAiLimiter', () => {
  it('stops only the browser that goes past its pace, however many share an address', () => {
    const limiter = createRecordAiLimiter({ ...limits, inFlight: 9 })
    expect(limiter.take(browser('a'), 0).ok).toBe(true)
    expect(limiter.take(browser('a'), 1).ok).toBe(true)
    const third = limiter.take(browser('a'), 2)
    expect(third.ok).toBe(false)
    expect(third.retryAfter).toBe(60)
    // every other teacher at the same school, and everyone else, keeps going
    for (let i = 0; i < 50; i++) expect(limiter.take(browser('teacher-' + i), 3).ok).toBe(true)
  })

  it('counts a request without a signed browser by its address', () => {
    const limiter = createRecordAiLimiter({ ...limits, inFlight: 9 })
    expect(limiter.take({ browser: null, address: 'x' }, 0).ok).toBe(true)
    expect(limiter.take({ browser: null, address: 'x' }, 1).ok).toBe(true)
    expect(limiter.take({ browser: null, address: 'x' }, 2).ok).toBe(false)
    expect(limiter.take({ browser: null, address: 'y' }, 3).ok).toBe(true)
  })

  it('lets a browser go on once the window has passed', () => {
    const limiter = createRecordAiLimiter({ ...limits, inFlight: 9 })
    limiter.take(browser('a'), 0)
    limiter.take(browser('a'), 0)
    expect(limiter.take(browser('a'), 59_999).ok).toBe(false)
    expect(limiter.take(browser('a'), 60_000).ok).toBe(true)
  })

  it('limits how many requests one browser has waiting on the AI at once', () => {
    const limiter = createRecordAiLimiter({ ...limits, perClient: 9 })
    const first = limiter.take(browser('a'), 0)
    expect(first.ok).toBe(true)
    expect(limiter.take(browser('a'), 1).ok).toBe(false)
    // another browser is not held up by it
    expect(limiter.take(browser('b'), 1).ok).toBe(true)
    if (first.ok) first.release()
    expect(limiter.take(browser('a'), 2).ok).toBe(true)
  })

  it('holds new requests while the whole server has its emergency number waiting', () => {
    const limiter = createRecordAiLimiter({ ...limits, inFlight: 9, totalInFlight: 2 })
    const first = limiter.take(browser('a'), 0)
    expect(limiter.take(browser('b'), 0).ok).toBe(true)
    const third = limiter.take(browser('c'), 0)
    expect(third).toMatchObject({ ok: false, busy: true })
    if (first.ok) first.release()
    expect(limiter.take(browser('c'), 1).ok).toBe(true)
  })

  it('counts new browsers by their address once its list of browsers is full', () => {
    const limiter = createRecordAiLimiter({ ...limits, inFlight: 9, maxBrowsers: 2 })
    expect(limiter.take(browser('a'), 0).ok).toBe(true)
    expect(limiter.take(browser('b'), 0).ok).toBe(true)
    // 'c' and 'd' come from one address: together they get one browser's pace
    expect(limiter.take({ browser: 'c', address: 'z' }, 0).ok).toBe(true)
    expect(limiter.take({ browser: 'd', address: 'z' }, 0).ok).toBe(true)
    expect(limiter.take({ browser: 'e', address: 'z' }, 0).ok).toBe(false)
    // browsers already known keep their own count
    expect(limiter.take(browser('a'), 1).ok).toBe(true)
  })

  it('forgets browsers that have gone quiet', () => {
    const limiter = createRecordAiLimiter({ ...limits, inFlight: 9 })
    for (let i = 0; i < 5; i++) {
      const turn = limiter.take(browser('visitor-' + i), 0)
      if (turn.ok) turn.release()
    }
    expect(limiter.size()).toBe(5)
    limiter.take(browser('later'), 60_000)
    expect(limiter.size()).toBe(1)
  })
})

describe('createRecordCookie', () => {
  it('accepts only the browser ids this server signed', () => {
    const cookie = createRecordCookie('secret-1')
    const value = cookie.issue()
    const id = cookie.verify(value)
    expect(id).toMatch(/^[A-Za-z0-9_-]{16,}$/)
    expect(cookie.verify(id + '.' + 'x'.repeat(22))).toBeNull()
    expect(cookie.verify('made-up-value-12345678')).toBeNull()
    expect(cookie.verify(undefined)).toBeNull()
    // another key (another deployment's secret) does not accept it
    expect(createRecordCookie('secret-2').verify(value)).toBeNull()
    // the same key does, after a restart
    expect(createRecordCookie('secret-1').verify(value)).toBe(id)
  })
})

describe('parseRecordAiRequest', () => {
  it('keeps the instruction and the text, and caps the answer length', () => {
    expect(
      parseRecordAiRequest({
        system: '지시',
        text: '관찰',
        maxTokens: 99_999,
        model: 'gemini-4-argon',
      }),
    ).toEqual({ ok: true, request: { system: '지시', text: '관찰', maxTokens: 4000 } })
    expect(parseRecordAiRequest({ system: '지시', text: '관찰' })).toEqual({
      ok: true,
      request: { system: '지시', text: '관찰', maxTokens: 4000 },
    })
  })

  it('refuses a request without text or with text far beyond a class record', () => {
    expect(parseRecordAiRequest(null).ok).toBe(false)
    expect(parseRecordAiRequest({ system: '지시' }).ok).toBe(false)
    expect(parseRecordAiRequest({ system: 1, text: '관찰' }).ok).toBe(false)
    expect(parseRecordAiRequest({ system: '지시', text: 'x'.repeat(40_001) }).ok).toBe(false)
  })
})

function reply(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  })
}

describe('generateRecordText', () => {
  const answer = {
    candidates: [{ content: { parts: [{ text: '생각', thought: true }, { text: '성실함.' }] } }],
  }

  it('asks the model the server chose and returns the answer without its thoughts', async () => {
    const sent: { url: string; body: Record<string, unknown>; auth: string | null }[] = []
    const text = await generateRecordText(
      { system: '지시', text: '관찰', maxTokens: 300 },
      {
        chain: () => ['gemini-3.5-flash-lite'],
        token: async () => 'tok',
        baseUrl: 'https://vertex.test/publishers/google',
        fetch: async (url: string, init: RequestInit) => {
          sent.push({
            url,
            body: JSON.parse(String(init.body)),
            auth: new Headers(init.headers).get('Authorization'),
          })
          return reply(200, answer)
        },
      },
    )
    expect(text).toBe('성실함.')
    expect(sent).toHaveLength(1)
    expect(sent[0].url).toBe(
      'https://vertex.test/publishers/google/models/gemini-3.5-flash-lite:generateContent',
    )
    expect(sent[0].auth).toBe('Bearer tok')
    expect(sent[0].body).toEqual({
      systemInstruction: { parts: [{ text: '지시' }] },
      contents: [{ role: 'user', parts: [{ text: '관찰' }] }],
      generationConfig: { maxOutputTokens: 300, thinkingConfig: { thinkingLevel: 'low' } },
    })
  })

  it('goes on to the next model when one is refused for capacity, and notes the refusal', async () => {
    const asked: string[] = []
    const refused: string[] = []
    const text = await generateRecordText(
      { system: '지시', text: '관찰', maxTokens: 300 },
      {
        chain: () => ['gemini-3.5-flash-lite', 'gemini-3.1-flash-lite'],
        onRefused: (name: string) => refused.push(name),
        token: async () => 'tok',
        baseUrl: 'https://vertex.test',
        fetch: async (url: string) => {
          asked.push(url)
          return url.includes('3.5-flash-lite')
            ? reply(429, { error: { status: 'RESOURCE_EXHAUSTED' } })
            : reply(200, answer)
        },
      },
    )
    expect(text).toBe('성실함.')
    expect(refused).toEqual(['gemini-3.5-flash-lite'])
    expect(asked).toHaveLength(2)
  })

  it('reports an AI error with its status', async () => {
    await expect(
      generateRecordText(
        { system: '지시', text: '관찰', maxTokens: 300 },
        {
          chain: () => ['gemini-3.5-flash-lite'],
          token: async () => 'tok',
          baseUrl: 'https://vertex.test',
          fetch: async () => reply(500, { error: { message: 'boom' } }),
        },
      ),
    ).rejects.toMatchObject({ status: 500 })
  })

  it('goes on to the next model when one is briefly unavailable (503), without noting it', async () => {
    const refused: string[] = []
    const text = await generateRecordText(
      { system: '지시', text: '관찰', maxTokens: 300 },
      {
        chain: () => ['gemini-3.1-flash-lite', 'gemini-3.5-flash-lite'],
        onRefused: (name: string) => refused.push(name),
        token: async () => 'tok',
        baseUrl: 'https://vertex.test',
        fetch: async (url: string) =>
          url.includes('3.1-flash-lite')
            ? reply(503, { error: { status: 'UNAVAILABLE' } })
            : reply(200, answer),
      },
    )
    expect(text).toBe('성실함.')
    expect(refused).toEqual([])
  })

  it('reports 503 when every model is busy', async () => {
    await expect(
      generateRecordText(
        { system: '지시', text: '관찰', maxTokens: 300 },
        {
          chain: () => ['gemini-3.1-flash-lite', 'gemini-3.5-flash-lite'],
          token: async () => 'tok',
          baseUrl: 'https://vertex.test',
          fetch: async (url: string) => (url.includes('3.1') ? reply(429, {}) : reply(503, {})),
        },
      ),
    ).rejects.toMatchObject({ status: 503 })
  })

  /** a fetch that answers each request after its own delay, and records how each one ended */
  function delayedFetch(answers: { ms: number; status: number }[]) {
    const calls: { aborted: boolean }[] = []
    const fetch = (_url: string, init: RequestInit): Promise<Response> => {
      const { ms, status } = answers[calls.length]
      const call = { aborted: false }
      calls.push(call)
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => resolve(reply(status, answer)), ms)
        init.signal?.addEventListener('abort', () => {
          call.aborted = true
          clearTimeout(timer)
          reject(new DOMException('aborted', 'AbortError'))
        })
      })
    }
    return { fetch, calls }
  }
  const deps = (fetch: (url: string, init: RequestInit) => Promise<Response>) => ({
    chain: () => ['gemini-3.1-flash-lite'],
    token: async () => 'tok',
    baseUrl: 'https://vertex.test',
    slowMs: 30,
    fetch,
  })
  const request = { system: '지시', text: '관찰', maxTokens: 300 }

  it('asks a slow answer a second time, keeps the first answer and calls the other off', async () => {
    const { fetch, calls } = delayedFetch([
      { ms: 1000, status: 200 },
      { ms: 10, status: 200 },
    ])
    const started = Date.now()
    expect(await generateRecordText(request, deps(fetch))).toBe('성실함.')
    expect(Date.now() - started).toBeLessThan(500)
    expect(calls).toEqual([{ aborted: true }, { aborted: false }])
  })

  it('asks a quick answer only once', async () => {
    const { fetch, calls } = delayedFetch([{ ms: 5, status: 200 }])
    expect(await generateRecordText(request, deps(fetch))).toBe('성실함.')
    await new Promise((resolve) => setTimeout(resolve, 60))
    expect(calls).toHaveLength(1)
  })

  it('waits on the slow request when the second one is refused', async () => {
    const refused: string[] = []
    const { fetch, calls } = delayedFetch([
      { ms: 120, status: 200 },
      { ms: 5, status: 429 },
    ])
    const text = await generateRecordText(request, {
      ...deps(fetch),
      onRefused: (model: string) => refused.push(model),
    })
    expect(text).toBe('성실함.')
    expect(calls).toHaveLength(2)
    expect(refused).toEqual([])
  })

  it('calls both requests off when the page stops waiting', async () => {
    const { fetch, calls } = delayedFetch([
      { ms: 1000, status: 200 },
      { ms: 1000, status: 200 },
    ])
    const controller = new AbortController()
    setTimeout(() => controller.abort(), 60)
    await expect(
      generateRecordText(request, { ...deps(fetch), signal: controller.signal }),
    ).rejects.toBeDefined()
    expect(calls).toEqual([{ aborted: true }, { aborted: true }])
  })
})
