import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
// December 2026 only: Asari first, Vertex second, for the light pages (plain ESM, no build)
import {
  ASARI_MODEL,
  ASARI_URL,
  asariAnswerText,
  asariConfigFromEnv,
  asariMaxTokens,
  createAsari,
} from '../../../web/runtime/asari-ai.mjs'

const KEYS = ['sk-secret-aaa111', 'sk-secret-bbb222', 'sk-secret-ccc333']
const request = { system: '너는 교사를 돕는다', text: '학생 메모', maxTokens: 800 }

type Init = { headers: Record<string, string>; body: string; signal: AbortSignal }
type Reply = Response | 'hang' | 'network' | Promise<Response>

const answerBody = (content: string) =>
  new Response(JSON.stringify({ choices: [{ message: { content } }] }), { status: 200 })
const status = (code: number) => new Response('{"error":"' + KEYS[0] + '"}', { status: code })
const keyOf = (init: Init) => init.headers.Authorization.replace('Bearer ', '')

/** a fetch that answers per key with reply(key, n), n = that key's call number */
function fakeFetch(reply: (key: string, n: number, init: Init) => Reply) {
  const calls: { key: string; init: Init }[] = []
  const perKey = new Map<string, number>()
  const fn = vi.fn((_url: string, init: Init) => {
    const key = keyOf(init)
    const n = (perKey.get(key) || 0) + 1
    perKey.set(key, n)
    calls.push({ key, init })
    const r = reply(key, n, init)
    if (r === 'network') return Promise.reject(new TypeError('fetch failed'))
    if (r === 'hang' || r instanceof Promise)
      return new Promise<Response>((resolve, reject) => {
        init.signal.addEventListener('abort', () => reject(new Error('aborted')))
        if (r instanceof Promise) r.then(resolve)
      })
    return Promise.resolve(r)
  })
  return { fn, calls }
}

function setup(
  reply: (key: string, n: number, init: Init) => Reply,
  env: Record<string, string> = {},
  vertexImpl?: (signal: AbortSignal) => Promise<string>,
) {
  const config = asariConfigFromEnv({ ASARI_API_KEYS: KEYS.join(','), ...env })
  const fetch = fakeFetch(reply)
  const logs: string[] = []
  const asari = createAsari(config, {
    fetch: fetch.fn,
    random: () => 0,
    log: (line: string) => logs.push(line),
  })
  const vertex = vi.fn(vertexImpl || (async () => 'vertex answer'))
  const ask = (signal = new AbortController().signal, req: object = request, route = 'record') =>
    asari.answer(route, req, { signal, vertex })
  return { asari, fetch, logs, vertex, ask, config }
}

beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(new Date('2026-12-10T10:00:00+09:00'))
})
afterEach(() => {
  vi.useRealTimers()
})

describe('asariConfigFromEnv', () => {
  it('reads the keys without blanks or repeats, and is for 생기부 and 똑딱파일명 by default', () => {
    const c = asariConfigFromEnv({ ASARI_API_KEYS: ' a , b,,a ,c ' })
    expect(c.keys).toEqual(['a', 'b', 'c'])
    expect([...c.routes]).toEqual(['record', 'rename'])
    expect(c.enabled).toBe(true)
    expect(c.until).toBe(Date.parse('2027-01-01T00:00:00+09:00'))
  })

  it('turns off on ASARI_ENABLED=0 and on a date it cannot read', () => {
    expect(asariConfigFromEnv({ ASARI_API_KEYS: 'a', ASARI_ENABLED: '0' }).enabled).toBe(false)
    expect(asariConfigFromEnv({ ASARI_API_KEYS: 'a', ASARI_UNTIL: 'soon' }).until).toBe(0)
  })

  it('takes only the known pages', () => {
    const c = asariConfigFromEnv({ ASARI_ROUTES: 'record, pumui, rename, app' })
    expect([...c.routes]).toEqual(['record', 'pumui', 'rename'])
  })
})

describe('asariMaxTokens', () => {
  it('adds room for thinking up to the cap, and 0 keeps the page value', () => {
    const c = asariConfigFromEnv({})
    expect(c.extraTokens).toBe(8000)
    expect(c.maxTokensCap).toBe(16000)
    expect(asariMaxTokens(c, 4000)).toBe(12000)
    expect(asariMaxTokens(c, 800)).toBe(8800)
    expect(asariMaxTokens({ ...c, maxTokensCap: 10000 }, 4000)).toBe(10000)
    const off = asariConfigFromEnv({ ASARI_EXTRA_TOKENS: '0' })
    expect(off.extraTokens).toBe(0)
    expect(asariMaxTokens(off, 4000)).toBe(4000)
    // a cap below the page value never lowers it
    expect(asariMaxTokens({ ...c, maxTokensCap: 100 }, 4000)).toBe(4000)
    // a value it cannot read keeps the default
    expect(asariConfigFromEnv({ ASARI_EXTRA_TOKENS: 'lots' }).extraTokens).toBe(8000)
  })
})

describe('asariAnswerText', () => {
  it('drops the think part', () => {
    const body = { choices: [{ message: { content: '<think>음…</think>\n세특 문장' } }] }
    expect(asariAnswerText(body)).toBe('세특 문장')
    expect(asariAnswerText({ choices: [{ message: { content: '생각</think>답' } }] })).toBe('답')
    expect(asariAnswerText({})).toBe('')
    expect(
      asariAnswerText({ choices: [{ message: { content: '<think>끝나지 않은 생각' } }] }),
    ).toBe('')
  })
})

describe('createAsari', () => {
  it('answers from Asari in the OpenAI form, without Vertex', async () => {
    const t = setup(() => answerBody('세특 문장'))
    await expect(t.ask()).resolves.toBe('세특 문장')
    expect(t.vertex).not.toHaveBeenCalled()
    const [url, init] = t.fetch.fn.mock.calls[0]
    expect(url).toBe(ASARI_URL)
    expect(init.headers['Content-Type']).toBe('application/json')
    expect(JSON.parse(init.body)).toEqual({
      model: ASARI_MODEL,
      messages: [
        { role: 'system', content: request.system },
        { role: 'user', content: request.text },
      ],
      max_tokens: 8800,
      stream: false,
    })
  })

  it('spreads requests at once over every key', async () => {
    const waiting: ((r: Response) => void)[] = []
    const t = setup(() => new Promise<Response>((resolve) => waiting.push(resolve)))
    const answers = Array.from({ length: 6 }, () => t.ask())
    const used = t.fetch.calls.map((c) => c.key)
    expect(new Set(used)).toEqual(new Set(KEYS))
    expect(t.asari.stats().keys.map((k: { inFlight: number }) => k.inFlight)).toEqual([2, 2, 2])
    waiting.forEach((resolve) => resolve(answerBody('ok')))
    await expect(Promise.all(answers)).resolves.toEqual(Array(6).fill('ok'))
    expect(t.vertex).not.toHaveBeenCalled()
  })

  it('on 429 asks the next key at once, rests that key and halves its room', async () => {
    const t = setup((key) => (key === KEYS[0] ? status(429) : answerBody('next key')))
    await expect(t.ask()).resolves.toBe('next key')
    expect(t.fetch.calls.map((c) => c.key)).toEqual([KEYS[0], KEYS[1]])
    const first = t.asari.stats().keys[0]
    expect(first.resting).toBe(true)
    expect(first.limit).toBe(2)
    expect(t.vertex).not.toHaveBeenCalled()
    // the rest ends
    vi.advanceTimersByTime(10_001)
    expect(t.asari.stats().keys[0].resting).toBe(false)
  })

  it.each([401, 402, 403])('on %i asks the next key and rests that key long', async (code) => {
    const t = setup((key) => (key === KEYS[0] ? status(code) : answerBody('next key')))
    await expect(t.ask()).resolves.toBe('next key')
    vi.advanceTimersByTime(29 * 60_000)
    expect(t.asari.stats().keys[0].resting).toBe(true)
    vi.advanceTimersByTime(60_001)
    expect(t.asari.stats().keys[0].resting).toBe(false)
  })

  it('goes to Vertex once every key has refused', async () => {
    const t = setup((key) => status(key === KEYS[1] ? 402 : 429))
    await expect(t.ask()).resolves.toBe('vertex answer')
    expect(t.fetch.calls).toHaveLength(3)
    expect(t.vertex).toHaveBeenCalledTimes(1)
  })

  it('goes to Vertex at once when no key has room', async () => {
    const t = setup(() => 'hang', { ASARI_START_IN_FLIGHT: '1', ASARI_HEDGE_MS: '60000' })
    const open = [t.ask(), t.ask(), t.ask()]
    expect(t.fetch.calls).toHaveLength(3)
    await expect(t.ask()).resolves.toBe('vertex answer')
    expect(t.fetch.calls).toHaveLength(3)
    expect(t.asari.stats().counts.vertex).toEqual({ full: 1 })
    open.forEach((p) => p.catch(() => {}))
  })

  it.each([
    ['a server error', () => status(500)],
    ['a network error', () => 'network' as const],
    ['an empty answer', () => answerBody('<think>…</think>')],
    ['a bad request', () => status(400)],
  ])('goes to Vertex on %s, without trying other keys', async (_name, reply) => {
    const t = setup(reply)
    await expect(t.ask()).resolves.toBe('vertex answer')
    // a 400 is asked once more of the same key with the page's max_tokens
    expect(new Set(t.fetch.calls.map((c) => c.key)).size).toBe(1)
    expect(t.fetch.calls.length).toBeLessThanOrEqual(2)
  })

  it('stops asking Asari after repeated errors, then checks it again with one request', async () => {
    let broken = true
    const t = setup(() => (broken ? status(503) : answerBody('back')))
    for (let i = 0; i < 5; i++) await t.ask()
    expect(t.asari.stats().tripped).toBe(true)
    await expect(t.ask()).resolves.toBe('vertex answer')
    expect(t.fetch.calls).toHaveLength(5)
    // after the rest one request checks it; still broken → rest again
    vi.advanceTimersByTime(30_001)
    await t.ask()
    expect(t.fetch.calls).toHaveLength(6)
    await t.ask()
    expect(t.fetch.calls).toHaveLength(6)
    vi.advanceTimersByTime(30_001)
    broken = false
    await expect(t.ask()).resolves.toBe('back')
    expect(t.asari.stats().tripped).toBe(false)
    await expect(t.ask()).resolves.toBe('back')
  })

  it('lets only one request check a stopped Asari at a time', async () => {
    let mode: 'fail' | 'hang' = 'fail'
    const t = setup(() => (mode === 'fail' ? status(503) : 'hang'))
    for (let i = 0; i < 5; i++) await t.ask()
    vi.advanceTimersByTime(30_001)
    mode = 'hang'
    const probe = t.ask()
    expect(t.fetch.calls).toHaveLength(6)
    await expect(t.ask()).resolves.toBe('vertex answer')
    expect(t.fetch.calls).toHaveLength(6)
    probe.catch(() => {})
  })

  it('also asks Vertex when Asari is slow, and keeps Vertex when it comes first', async () => {
    let vertexSignal: AbortSignal | undefined
    const t = setup(
      () => 'hang',
      {},
      async (signal) => {
        vertexSignal = signal
        return 'vertex first'
      },
    )
    const p = t.ask()
    await vi.advanceTimersByTimeAsync(9_999)
    expect(t.vertex).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1)
    await expect(p).resolves.toBe('vertex first')
    expect(vertexSignal?.aborted).toBe(false)
    // the Asari request was called off
    expect(t.fetch.calls[0].init.signal.aborted).toBe(true)
    expect(t.asari.stats().keys[0].inFlight).toBe(0)
  })

  it('keeps Asari when it comes first after Vertex was also asked', async () => {
    let finishAsari: (r: Response) => void = () => {}
    let vertexSignal: AbortSignal | undefined
    const t = setup(
      () => new Promise<Response>((resolve) => (finishAsari = resolve)),
      {},
      (signal) => {
        vertexSignal = signal
        return new Promise<string>(() => {})
      },
    )
    const p = t.ask()
    await vi.advanceTimersByTimeAsync(10_000)
    expect(t.vertex).toHaveBeenCalledTimes(1)
    finishAsari(answerBody('asari late'))
    await expect(p).resolves.toBe('asari late')
    expect(vertexSignal?.aborted).toBe(true)
  })

  it('waits for Asari when Vertex fails during the wait, and gives Vertex’s error when both fail', async () => {
    let finishAsari: (r: Response) => void = () => {}
    const vertexError = Object.assign(new Error('busy'), { status: 503 })
    const t = setup(
      () => new Promise<Response>((resolve) => (finishAsari = resolve)),
      {},
      async () => {
        throw vertexError
      },
    )
    const p = t.ask()
    await vi.advanceTimersByTimeAsync(10_000)
    finishAsari(answerBody('asari saved it'))
    await expect(p).resolves.toBe('asari saved it')

    const q = t.ask()
    await vi.advanceTimersByTimeAsync(10_000)
    finishAsari(status(500))
    await expect(q).rejects.toBe(vertexError)
  })

  it('gives Vertex’s error when Asari fails first and Vertex too', async () => {
    const vertexError = Object.assign(new Error('busy'), { status: 503 })
    const t = setup(
      () => status(500),
      {},
      async () => {
        throw vertexError
      },
    )
    await expect(t.ask()).rejects.toBe(vertexError)
  })

  it('calls both off when the page stops waiting', async () => {
    let vertexSignal: AbortSignal | undefined
    const t = setup(
      () => 'hang',
      {},
      (signal) => {
        vertexSignal = signal
        return new Promise<string>(() => {})
      },
    )
    const page = new AbortController()
    const p = t.ask(page.signal)
    await vi.advanceTimersByTimeAsync(10_000)
    page.abort()
    await expect(p).rejects.toBeDefined()
    expect(vertexSignal?.aborted).toBe(true)
    expect(t.fetch.calls[0].init.signal.aborted).toBe(true)
    await vi.advanceTimersByTimeAsync(0)
    expect(t.asari.stats().keys[0].inFlight).toBe(0)
  })

  it('gives up on an Asari request after its time and goes to Vertex', async () => {
    const t = setup(() => 'hang', { ASARI_HEDGE_MS: '999999', ASARI_TIMEOUT_MS: '5000' })
    const p = t.ask()
    await vi.advanceTimersByTimeAsync(5_000)
    await expect(p).resolves.toBe('vertex answer')
  })

  it.each([
    ['off', { ASARI_ENABLED: '0' }, request, 'record'],
    ['ended', { ASARI_UNTIL: '2026-12-01T00:00:00+09:00' }, request, 'record'],
    ['a page not on', {}, request, 'pumui'],
    ['an image', { ASARI_ROUTES: 'record,pumui' }, { ...request, images: [{}] }, 'pumui'],
  ])('goes straight to Vertex when %s', async (_name, env, req, route) => {
    const t = setup(() => answerBody('asari'), env as Record<string, string>)
    await expect(t.ask(undefined, req, route)).resolves.toBe('vertex answer')
    expect(t.fetch.fn).not.toHaveBeenCalled()
  })

  it('goes straight to Vertex without keys', async () => {
    const vertex = vi.fn(async () => 'vertex answer')
    const fetch = vi.fn()
    const asari = createAsari(asariConfigFromEnv({}), { fetch, log: () => {} })
    await expect(
      asari.answer('record', request, { signal: new AbortController().signal, vertex }),
    ).resolves.toBe('vertex answer')
    expect(fetch).not.toHaveBeenCalled()
  })

  it('stops by itself at the end of December', async () => {
    const t = setup(() => answerBody('asari'))
    await expect(t.ask()).resolves.toBe('asari')
    vi.setSystemTime(new Date('2027-01-01T00:00:00+09:00'))
    await expect(t.ask()).resolves.toBe('vertex answer')
    expect(t.fetch.calls).toHaveLength(1)
  })

  it('never writes a key into its logs or numbers', async () => {
    const t = setup((key, n) =>
      key === KEYS[0] ? status(401) : n === 1 ? status(500) : answerBody('ok'),
    )
    for (let i = 0; i < 4; i++) {
      await t.ask()
      vi.advanceTimersByTime(6 * 60_000)
    }
    expect(t.logs.length).toBeGreaterThan(0)
    const seen = t.logs.join('\n') + JSON.stringify(t.asari.stats())
    for (const key of KEYS) {
      expect(seen).not.toContain(key)
      expect(seen).not.toContain(key.slice(-6))
    }
  })

  it('sends the page value from env ASARI_EXTRA_TOKENS=0', async () => {
    const t = setup(() => answerBody('ok'), { ASARI_EXTRA_TOKENS: '0' })
    await t.ask()
    expect(JSON.parse(t.fetch.calls[0].init.body).max_tokens).toBe(800)
  })

  it('on a 400 asks again with the page value, and keeps to it after that', async () => {
    const t = setup((_key, _n, init) =>
      JSON.parse(init.body).max_tokens > 800 ? status(400) : answerBody('ok'),
    )
    await expect(t.ask()).resolves.toBe('ok')
    expect(t.fetch.calls.map((c) => JSON.parse(c.init.body).max_tokens)).toEqual([8800, 800])
    await expect(t.ask()).resolves.toBe('ok')
    expect(JSON.parse(t.fetch.calls[2].init.body).max_tokens).toBe(800)
    expect(t.vertex).not.toHaveBeenCalled()
  })

  it('keeps the larger value when the 400 was the request itself', async () => {
    const t = setup(() => status(400))
    await expect(t.ask()).resolves.toBe('vertex answer')
    const t2 = t.fetch.calls.length
    await t.ask()
    expect(JSON.parse(t.fetch.calls[t2].init.body).max_tokens).toBe(8800)
  })

  it('writes numbers only for an empty answer', async () => {
    const t = setup(
      () =>
        new Response(
          JSON.stringify({
            choices: [
              { finish_reason: 'length', message: { content: '<think>비밀 메모 ' + KEYS[0] } },
            ],
            usage: { completion_tokens: 8800 },
          }),
          { status: 200 },
        ),
    )
    await expect(t.ask()).resolves.toBe('vertex answer')
    const line = t.logs.find((l) => l.includes('empty answer'))
    expect(line).toContain('finish length')
    expect(line).toContain('completion tokens 8800')
    expect(line).toContain('max_tokens 8800')
    expect(line).not.toContain('비밀')
    for (const key of KEYS) expect(t.logs.join('\n')).not.toContain(key)
  })
})
