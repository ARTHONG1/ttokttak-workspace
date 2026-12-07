import { describe, expect, it } from 'vitest'
// the web edition's light 생기부 AI route (plain ESM, no build)
import {
  createRecordAiLimiter,
  generateRecordText,
  parseRecordAiRequest,
} from '../../../web/runtime/record-ai.mjs'

const limits = { perClient: 2, perIp: 3, total: 4, windowMs: 60_000, inFlight: 10 }

describe('createRecordAiLimiter', () => {
  it('holds one browser to its own limit while others at the same school keep going', () => {
    const limiter = createRecordAiLimiter(limits)
    expect(limiter.take({ ip: 'school', client: 'a' }, 0).ok).toBe(true)
    expect(limiter.take({ ip: 'school', client: 'a' }, 1).ok).toBe(true)
    const third = limiter.take({ ip: 'school', client: 'a' }, 2)
    expect(third.ok).toBe(false)
    expect(third.retryAfter).toBe(60)
    expect(limiter.take({ ip: 'school', client: 'b' }, 3).ok).toBe(true)
    // the school's address has now used its three
    expect(limiter.take({ ip: 'school', client: 'c' }, 4).ok).toBe(false)
    expect(limiter.take({ ip: 'home', client: 'd' }, 5).ok).toBe(true)
    // and the whole server its four
    expect(limiter.take({ ip: 'other', client: 'e' }, 6).ok).toBe(false)
  })

  it('lets requests through again once the window has passed', () => {
    const limiter = createRecordAiLimiter(limits)
    limiter.take({ ip: 'x', client: 'a' }, 0)
    limiter.take({ ip: 'x', client: 'a' }, 0)
    expect(limiter.take({ ip: 'x', client: 'a' }, 59_999).ok).toBe(false)
    expect(limiter.take({ ip: 'x', client: 'a' }, 60_000).ok).toBe(true)
  })

  it('limits the requests waiting on the AI at once until they finish', () => {
    const limiter = createRecordAiLimiter({
      ...limits,
      perClient: 9,
      perIp: 9,
      total: 9,
      inFlight: 1,
    })
    const first = limiter.take({ ip: 'x', client: 'a' }, 0)
    expect(first.ok).toBe(true)
    expect(limiter.take({ ip: 'y', client: 'b' }, 1).ok).toBe(false)
    if (first.ok) first.release()
    expect(limiter.take({ ip: 'y', client: 'b' }, 2).ok).toBe(true)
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
