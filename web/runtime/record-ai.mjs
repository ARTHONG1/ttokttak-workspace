/**
 * The light 생기부 page (/saenggibu) asks the AI here instead of through a work space: one
 * instruction and one text in, one answer out. The page runs in anyone's browser, so this
 * route holds the line itself:
 *
 * - the model is the server's (WEB_BASIC_MODEL, then WEB_FALLBACK_MODELS when one is refused
 *   for capacity); a model named in the request is ignored;
 * - an instruction or a text past MAX_TEXT characters is refused, and the answer is capped
 *   at MAX_TOKENS;
 * - only a pace no person keeps is stopped: one browser may have IN_FLIGHT requests
 *   waiting and send PER_BROWSER in a window. The 생기부 screen writes a class three students
 *   at a time (at most 50 students, about two seconds each), so a teacher, even with two
 *   or three tabs, stays well under. Nothing is counted per address or for the whole
 *   server: a school's teachers share one address, and the page is used by many at once.
 *
 * The gateway checks that the request comes from this site's own page before it gets here.
 */

export const MAX_TEXT = 40_000
export const MAX_TOKENS = 4000

const num = (value, fallback) => {
  const n = Number(value)
  return Number.isFinite(n) && n > 0 ? n : fallback
}

export function recordAiLimitsFromEnv(env = process.env) {
  return {
    perClient: num(env.WEB_RECORD_AI_PER_BROWSER, 300),
    inFlight: num(env.WEB_RECORD_AI_IN_FLIGHT, 12),
    windowMs: num(env.WEB_RECORD_AI_WINDOW_MS, 60_000),
  }
}

/**
 * take(client) → { ok: true, release } while that browser keeps a person's pace (call
 * release when the answer is done), else { ok: false, retryAfter } in seconds. client is
 * the browser's cookie, or its address when it sends none.
 */
export function createRecordAiLimiter(limits = recordAiLimitsFromEnv()) {
  const browsers = new Map() // client -> { sent: times in the window, waiting }
  let sweptAt = 0

  /** forget the browsers that have gone quiet, so the map does not grow with every visitor */
  function sweep(now) {
    sweptAt = now
    for (const [client, browser] of browsers) {
      const last = browser.sent[browser.sent.length - 1] ?? 0
      if (browser.waiting === 0 && now - last >= limits.windowMs) browsers.delete(client)
    }
  }

  function take(client, now = Date.now()) {
    if (now - sweptAt >= limits.windowMs) sweep(now)
    const browser = browsers.get(client) || { sent: [], waiting: 0 }
    while (browser.sent.length > 0 && now - browser.sent[0] >= limits.windowMs) browser.sent.shift()
    if (browser.sent.length >= limits.perClient) {
      const retryAfter = Math.ceil((browser.sent[0] + limits.windowMs - now) / 1000)
      return { ok: false, retryAfter: Math.max(1, retryAfter) }
    }
    if (browser.waiting >= limits.inFlight) return { ok: false, retryAfter: 5 }
    browser.sent.push(now)
    browser.waiting++
    browsers.set(client, browser)
    let released = false
    return {
      ok: true,
      release: () => {
        if (released) return
        released = true
        browser.waiting--
      },
    }
  }

  return { take, size: () => browsers.size }
}

/** the page's JSON → { ok: true, request: { system, text, maxTokens } } or { ok: false, error } */
export function parseRecordAiRequest(body) {
  if (!body || typeof body !== 'object') return { ok: false, error: '요청을 읽지 못했어요.' }
  const { system, text } = body
  if (typeof system !== 'string' || typeof text !== 'string' || !text.trim())
    return { ok: false, error: '요청을 읽지 못했어요.' }
  if (system.length > MAX_TEXT || text.length > MAX_TEXT)
    return { ok: false, error: '보낼 내용이 너무 길어요. 줄여서 다시 해 주세요.' }
  const maxTokens = Math.min(MAX_TOKENS, Math.max(1, Math.floor(num(body.maxTokens, MAX_TOKENS))))
  return { ok: true, request: { system, text, maxTokens } }
}

/** Gemini 3 and later Flash models answer at 'low' thinking, as the desktop's Gemini code asks */
const LOW_THINKING = /(^|\/)gemini-[3-9][\w.]*-flash/i

/** an AI answer that was not OK, with its HTTP status */
export class RecordAiError extends Error {
  constructor(status, message) {
    super(message)
    this.status = status
  }
}

/**
 * The answer to one request from the server's models, in order: a model refused with 429
 * (its shared capacity full) is reported through onRefused and the next one is asked.
 * deps: { fetch, token, baseUrl, chain, onRefused, signal }
 */
export async function generateRecordText({ system, text, maxTokens }, deps) {
  const models = deps.chain()
  const authorization = 'Bearer ' + (await deps.token())
  let lastStatus = 0
  for (const model of models) {
    const res = await deps.fetch(deps.baseUrl + '/models/' + model + ':generateContent', {
      method: 'POST',
      signal: deps.signal,
      headers: { 'Content-Type': 'application/json', Authorization: authorization },
      body: JSON.stringify({
        systemInstruction: { parts: [{ text: system }] },
        contents: [{ role: 'user', parts: [{ text }] }],
        generationConfig: {
          maxOutputTokens: maxTokens,
          ...(LOW_THINKING.test(model) ? { thinkingConfig: { thinkingLevel: 'low' } } : {}),
        },
      }),
    })
    if (res.status === 429) {
      lastStatus = 429
      deps.onRefused?.(model)
      continue
    }
    if (!res.ok) throw new RecordAiError(res.status, 'AI HTTP ' + res.status)
    const body = await res.json()
    const parts = body?.candidates?.[0]?.content?.parts ?? []
    return parts
      .filter((part) => !part.thought && typeof part.text === 'string')
      .map((part) => part.text)
      .join('')
  }
  throw new RecordAiError(lastStatus || 502, 'AI HTTP ' + (lastStatus || 502))
}
