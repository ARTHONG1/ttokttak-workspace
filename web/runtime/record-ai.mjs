/**
 * The light 생기부 page (/saenggibu) asks the AI here instead of through a work space: one
 * instruction and one text in, one answer out. The page runs in anyone's browser, so this
 * route holds the line itself:
 *
 * - the server selects the models (Mantle, then the existing Vertex chain); a model named
 *   in the request is ignored;
 * - an instruction or a text past MAX_TEXT characters is refused, and the answer is capped
 *   at MAX_TOKENS;
 * - only a pace no person keeps is stopped: one browser may have IN_FLIGHT requests
 *   waiting and send PER_BROWSER in a window. The 생기부 page writes a class six students
 *   at a time (at most 50 students, about two seconds each), so a teacher, even with two
 *   or three tabs, stays under. A browser is the id in its signed cookie
 *   (createRecordCookie); a request without one counts by its address. A school's teachers
 *   share one address but each has a signed cookie, so they are not held up by each other;
 * - two emergency limits guard the server and the AI credits against a script that keeps
 *   fetching new cookies: at most TOTAL_IN_FLIGHT requests wait on the AI at once, and at
 *   most MAX_BROWSERS browsers are told apart (more are counted by address).
 *
 * The gateway checks that the request comes from this site's own page before it gets here.
 */

import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto'
import { target } from './record-policy.mjs'

export const MAX_TEXT = 40_000
export const MAX_TOKENS = 4000
/** one cart screenshot at most (5 MB raw bytes ≈ 6.7 MB base64) */
export const MAX_PUMUI_IMAGE_BASE64 = 7_000_000
const ALLOWED_IMAGE_MIMES = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/gif'])
const BASE64_PATTERN = /^[A-Za-z0-9+/=]+$/

const num = (value, fallback) => {
  const n = Number(value)
  return Number.isFinite(n) && n > 0 ? n : fallback
}

export function recordAiLimitsFromEnv(env = process.env) {
  return {
    perClient: num(env.WEB_RECORD_AI_PER_BROWSER, 450),
    inFlight: num(env.WEB_RECORD_AI_IN_FLIGHT, 18),
    windowMs: num(env.WEB_RECORD_AI_WINDOW_MS, 60_000),
    totalInFlight: num(env.WEB_RECORD_AI_TOTAL_IN_FLIGHT, 400),
    maxBrowsers: num(env.WEB_RECORD_AI_MAX_BROWSERS, 10_000),
  }
}

/**
 * take({ browser, address }) → { ok: true, release } while that browser keeps a person's pace
 * (call release when the answer is done), else { ok: false, retryAfter } in seconds, with
 * busy: true when the whole server has its emergency number waiting. browser is the id
 * from the signed cookie, or null; address is the request's.
 */
export function createRecordAiLimiter(limits = recordAiLimitsFromEnv()) {
  const browsers = new Map() // 'browser:id' or 'address:ip' -> { sent: times in the window, waiting }
  let waitingInAll = 0
  let sweptAt = 0

  /** forget the browsers that have gone quiet, so the map does not grow with every visitor */
  function sweep(now) {
    sweptAt = now
    for (const [key, browser] of browsers) {
      const last = browser.sent[browser.sent.length - 1] ?? 0
      if (browser.waiting === 0 && now - last >= limits.windowMs) browsers.delete(key)
    }
  }

  function take({ browser, address }, now = Date.now()) {
    if (now - sweptAt >= limits.windowMs) sweep(now)
    let key = browser ? 'browser:' + browser : 'address:' + address
    if (browser && !browsers.has(key) && browsers.size >= limits.maxBrowsers)
      key = 'address:' + address
    const counted = browsers.get(key) || { sent: [], waiting: 0 }
    while (counted.sent.length > 0 && now - counted.sent[0] >= limits.windowMs) counted.sent.shift()
    if (counted.sent.length >= limits.perClient) {
      const retryAfter = Math.ceil((counted.sent[0] + limits.windowMs - now) / 1000)
      return { ok: false, retryAfter: Math.max(1, retryAfter) }
    }
    if (counted.waiting >= limits.inFlight) return { ok: false, retryAfter: 5 }
    if (waitingInAll >= limits.totalInFlight) return { ok: false, busy: true, retryAfter: 5 }
    counted.sent.push(now)
    counted.waiting++
    waitingInAll++
    browsers.set(key, counted)
    let released = false
    return {
      ok: true,
      release: () => {
        if (released) return
        released = true
        counted.waiting--
        waitingInAll--
      },
    }
  }

  return { take, size: () => browsers.size }
}

/**
 * The light 생기부 page's browser id, signed with the server's secret
 * (WEB_RECORD_COOKIE_SECRET, the same on every server and after every restart) so a script
 * cannot make up a new browser for each request. issue() → 'id.signature';
 * verify(value) → the id, or null when this secret did not sign it.
 */
export function createRecordCookie(secret) {
  const sign = (id) => createHmac('sha256', secret).update(id).digest('base64url').slice(0, 22)
  return {
    issue() {
      const id = randomBytes(18).toString('base64url')
      return id + '.' + sign(id)
    },
    verify(value) {
      const parts = /^([A-Za-z0-9_-]{24})\.([A-Za-z0-9_-]{22})$/.exec(String(value ?? ''))
      if (!parts) return null
      const expected = Buffer.from(sign(parts[1]))
      return timingSafeEqual(expected, Buffer.from(parts[2])) ? parts[1] : null
    },
  }
}

// Whitelist each kind separately. Do not forward whole form objects to providers.
function readDraft(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const { kind, length, grade, school, custom } = raw
  try {
    target({ kind, length })
  } catch {
    return null
  }
  if (
    typeof custom !== 'boolean' ||
    !(
      grade === null ||
      (Number.isInteger(grade) && grade >= 1 && grade <= (school === 'elementary' ? 6 : 3))
    )
  )
    return null
  if (kind === 'behavior') {
    if (school !== (grade ? 'elementary' : '')) return null
  } else {
    if (!['elementary', 'middle', 'high'].includes(school)) return null
    if (kind !== 'activity' && (school === 'elementary') !== (kind === 'elementary')) return null
  }
  const draft = { kind, length, grade, school, custom }
  const fields =
    kind === 'behavior'
      ? []
      : kind === 'activity'
        ? ['area', 'activity', 'content']
        : ['subject', 'unit', 'task', 'standard', 'level']
  let total = 0
  for (const name of ['notes', ...fields]) {
    const value = raw[name]
    if (typeof value !== 'string') return null
    total += value.length
    if (total > MAX_TEXT) return null
    draft[name] = value.trim()
    if (
      !draft[name] &&
      !['unit', 'activity'].includes(name) &&
      !(name === 'notes' && kind !== 'behavior')
    )
      return null
  }
  if (draft.level && !['최상', '상', '보통', '하', '최하'].includes(draft.level)) return null
  return draft
}

/** the page's JSON → { ok: true, request: { system, text, maxTokens } } or { ok: false, error } */
export function parseRecordAiRequest(body) {
  const result = parseTextRequest(body, MAX_TOKENS)
  if (!result.ok) return result
  if (body.draft !== undefined) {
    const draft = readDraft(body.draft)
    if (!draft || body.behavior !== undefined)
      return { ok: false, error: '항목과 생성 정보를 확인해 주세요.' }
    result.request.draft = draft
    return result
  }
  // Older behavior clients already send an explicit target, unlike legacy revisions.
  if (body.behavior === undefined) return result
  const { length, grade, notes, custom } = body.behavior ?? {}
  if (
    !['medium', 'long'].includes(length) ||
    !(grade === null || (Number.isInteger(grade) && grade >= 1 && grade <= 6)) ||
    typeof custom !== 'boolean' ||
    typeof notes !== 'string' ||
    !notes.trim() ||
    notes.length > MAX_TEXT
  )
    return { ok: false, error: '행발 학년과 관찰 기록을 확인해 주세요.' }
  result.request.behavior = { length, grade, notes: notes.trim(), custom }
  return result
}

/** A quiz or its translation may contain a whole worksheet. */
export function parseQuizAiRequest(body) {
  return parseTextRequest(body, 12_000)
}

function parseTextRequest(body, limit) {
  if (!body || typeof body !== 'object') return { ok: false, error: '요청을 읽지 못했어요.' }
  const { system, text } = body
  if (typeof system !== 'string' || typeof text !== 'string' || !text.trim())
    return { ok: false, error: '요청을 읽지 못했어요.' }
  if (system.length > MAX_TEXT || text.length > MAX_TEXT)
    return { ok: false, error: '보낼 내용이 너무 길어요. 줄여서 다시 해 주세요.' }
  const maxTokens = Math.min(limit, Math.max(1, Math.floor(num(body.maxTokens, MAX_TOKENS))))
  return { ok: true, request: { system, text, maxTokens } }
}

/**
 * the light 품의서 page's JSON → text extraction or one cart screenshot (≤ 5 MB) to read;
 * anything else is refused before reaching Vertex
 */
export function parsePumuiAiRequest(body) {
  const base = parseTextRequest(body, MAX_TOKENS)
  if (!base.ok) return base
  if (body.images === undefined) return base
  if (!Array.isArray(body.images) || body.images.length > 1)
    return { ok: false, error: '이미지는 한 번에 한 장만 읽을 수 있어요.' }
  if (body.images.length === 0) return base
  const img = body.images[0]
  if (!img || typeof img !== 'object') return { ok: false, error: '이미지를 읽지 못했어요.' }
  const { base64, mime } = img
  if (typeof mime !== 'string' || !ALLOWED_IMAGE_MIMES.has(mime))
    return { ok: false, error: '지원하지 않는 이미지 형식이에요.' }
  if (typeof base64 !== 'string' || base64.length === 0 || base64.length > MAX_PUMUI_IMAGE_BASE64)
    return { ok: false, error: '이미지가 너무 커요. 5MB 이하로 줄여 주세요.' }
  if (!BASE64_PATTERN.test(base64)) return { ok: false, error: '이미지를 읽지 못했어요.' }
  return { ok: true, request: { ...base.request, images: [{ base64, mime }] } }
}

/** Gemini 3 and later Flash models answer at 'low' thinking, as the desktop's Gemini code asks */
const LOW_THINKING = /(^|\/)gemini-[3-9][\w.]*-flash/i

/**
 * A model's answer not back after this long is asked for once more, and the first answer to
 * come is kept. Most answers take two or three seconds, but now and then Vertex holds one for
 * 10-20 seconds, and a whole class waits for its slowest student.
 */
export const SLOW_ANSWER_MS = 6_000

/** an AI answer that was not OK, with its HTTP status */
export class RecordAiError extends Error {
  constructor(status, message) {
    super(message)
    this.status = status
  }
}

/**
 * One model's answer: { status, text }, text only when status is 200.
 */
async function askModel(model, { system, text, maxTokens, images }, authorization, deps, signal) {
  const userParts = [{ text }]
  if (Array.isArray(images)) {
    for (const img of images)
      userParts.push({ inlineData: { mimeType: img.mime, data: img.base64 } })
  }
  const res = await deps.fetch(deps.baseUrl + '/models/' + model + ':generateContent', {
    method: 'POST',
    signal,
    headers: { 'Content-Type': 'application/json', Authorization: authorization },
    body: JSON.stringify({
      systemInstruction: { parts: [{ text: system }] },
      contents: [{ role: 'user', parts: userParts }],
      generationConfig: {
        maxOutputTokens: maxTokens,
        ...(LOW_THINKING.test(model) ? { thinkingConfig: { thinkingLevel: 'low' } } : {}),
      },
    }),
  })
  if (!res.ok) return { status: res.status }
  const body = await res.json()
  const parts = body?.candidates?.[0]?.content?.parts ?? []
  const answer = parts
    .filter((part) => !part.thought && typeof part.text === 'string')
    .map((part) => part.text)
    .join('')
  return { status: 200, text: answer }
}

/**
 * One model's answer, asked a second time when the first has not come back after
 * deps.slowMs (SLOW_ANSWER_MS). The first 200 answer is kept and the other request is called
 * off. A request that ends with an error waits on the other one still running; when none is
 * left, its result (or its thrown error) is the answer. deps.signal calls both off.
 */
function askModelTwiceIfSlow(model, request, authorization, deps) {
  return new Promise((resolve, reject) => {
    const requests = []
    let running = 0
    let settled = false
    /** settle once and call off every request but the one whose answer is kept */
    const finish = (settle, kept) => {
      if (settled) return
      settled = true
      clearTimeout(slowTimer)
      deps.signal?.removeEventListener('abort', onAbort)
      for (const controller of requests) if (controller !== kept) controller.abort()
      settle()
    }
    const onAbort = () => finish(() => reject(deps.signal.reason ?? new Error('aborted')))
    const endOne = (settle) => {
      running -= 1
      if (running === 0) finish(settle)
    }
    const start = () => {
      const controller = new AbortController()
      requests.push(controller)
      running += 1
      askModel(model, request, authorization, deps, controller.signal).then(
        (result) =>
          result.status === 200
            ? finish(() => resolve(result), controller)
            : endOne(() => resolve(result)),
        (error) => endOne(() => reject(error)),
      )
    }
    const slowTimer = setTimeout(start, deps.slowMs ?? SLOW_ANSWER_MS)
    if (deps.signal?.aborted) return onAbort()
    deps.signal?.addEventListener('abort', onAbort)
    start()
  })
}

/**
 * The answer to one request from the server's models, in order: a model refused with 429
 * (its shared capacity full) is reported through onRefused and the next one is asked, as is
 * the next one after a 503 (briefly unavailable, not noted). When every model is busy the
 * error is 503. A slow answer is asked for a second time (askModelTwiceIfSlow).
 * deps: { fetch, token, baseUrl, chain, onRefused, signal, slowMs }
 */
export async function generateRecordText(request, deps) {
  const models = deps.chain()
  let authorization = 'Bearer ' + (await deps.token())
  let retriedAuth = false
  for (let i = 0; i < models.length; i++) {
    const model = models[i]
    let result
    try {
      result = await askModelTwiceIfSlow(model, request, authorization, deps)
    } catch (error) {
      if (!deps.signal?.aborted) deps.onFailure?.(model, 0)
      throw error
    }
    if (result.status !== 200) deps.onFailure?.(model, result.status)
    if (result.status === 401 && !retriedAuth && deps.onUnauthorized) {
      retriedAuth = true
      deps.onUnauthorized()
      authorization = 'Bearer ' + (await deps.token())
      i -= 1
      continue
    }
    if (result.status === 429) deps.onRefused?.(model)
    if (result.status === 429 || result.status === 503) continue
    if (result.status !== 200) throw new RecordAiError(result.status, 'AI HTTP ' + result.status)
    deps.signal?.throwIfAborted()
    if (result.text?.trim()) deps.onSuccess?.(model)
    return result.text
  }
  throw new RecordAiError(503, 'every model is busy')
}
