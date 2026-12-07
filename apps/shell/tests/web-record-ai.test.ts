import { describe, expect, it } from 'vitest'
// the web edition's light 생기부 AI route (plain ESM, no build)
import {
  createRecordAiLimiter,
  generateRecordText,
  parseRecordAiRequest,
} from '../../../web/runtime/record-ai.mjs'

const limits = { perClient: 2, inFlight: 1, windowMs: 60_000 }

describe('createRecordAiLimiter', () => {
  it('stops only the browser that goes past its pace, however many share an address', () => {
    const limiter = createRecordAiLimiter({ ...limits, inFlight: 9 })
    expect(limiter.take('a', 0).ok).toBe(true)
    expect(limiter.take('a', 1).ok).toBe(true)
    const third = limiter.take('a', 2)
    expect(third.ok).toBe(false)
    expect(third.retryAfter).toBe(60)
    // every other teacher at the same school, and everyone else, keeps going
    for (let i = 0; i < 50; i++) expect(limiter.take('teacher-' + i, 3).ok).toBe(true)
  })

  it('lets a browser go on once the window has passed', () => {
    const limiter = createRecordAiLimiter({ ...limits, inFlight: 9 })
    limiter.take('a', 0)
    limiter.take('a', 0)
    expect(limiter.take('a', 59_999).ok).toBe(false)
    expect(limiter.take('a', 60_000).ok).toBe(true)
  })

  it('limits how many requests one browser has waiting on the AI at once', () => {
    const limiter = createRecordAiLimiter({ ...limits, perClient: 9 })
    const first = limiter.take('a', 0)
    expect(first.ok).toBe(true)
    expect(limiter.take('a', 1).ok).toBe(false)
    // another browser is not held up by it
    expect(limiter.take('b', 1).ok).toBe(true)
    if (first.ok) first.release()
    expect(limiter.take('a', 2).ok).toBe(true)
  })

  it('forgets browsers that have gone quiet', () => {
    const limiter = createRecordAiLimiter({ ...limits, inFlight: 9 })
    for (let i = 0; i < 5; i++) {
      const turn = limiter.take('visitor-' + i, 0)
      if (turn.ok) turn.release()
    }
    expect(limiter.size()).toBe(5)
    limiter.take('later', 60_000)
    expect(limiter.size()).toBe(1)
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
})
