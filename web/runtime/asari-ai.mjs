/**
 * December 2026 only: the light pages' AI asks Asari AI (an OpenAI-style chat API, free credits)
 * first and Vertex AI second. Asari is used as much as it will take; only what it cannot take
 * right away goes to Vertex, and a teacher never waits on Asari for longer than Vertex alone.
 *
 * - ASARI_API_KEYS: the keys, comma-separated (Secret Manager → env). Never logged, never sent
 *   to a page; the gateway removes them from its env before any work space is started.
 * - ASARI_ENABLED=0 turns Asari off at once (every request goes to Vertex as before).
 * - ASARI_UNTIL (default 2027-01-01 00:00 KST): from then on Asari is not asked at all.
 * - ASARI_ROUTES (default "record,rename"): which light pages use it ("record", "pumui",
 *   "rename").
 * - ASARI_EXTRA_TOKENS (default 8000) is added to the page's max_tokens for Asari only, up to
 *   ASARI_MAX_TOKENS_CAP (default 16000): the model's hidden thinking counts against max_tokens,
 *   and without room it can stop before writing the answer. 0 sends the page's value as it is.
 *   On a 400 the request is sent again with the page's value; when that one is not refused, the
 *   larger value is not sent again until the server restarts.
 *
 * One request: the key with the most free room is asked (ties at random), so all keys work in
 * parallel. Each key has its own number of requests at once, starting at ASARI_START_IN_FLIGHT,
 * one more after a run of answers while it was full, halved on a 429 (up to ASARI_MAX_IN_FLIGHT).
 * A key refused with 429 rests ASARI_RATE_REST_MS; with 401/402/403 (a bad key, no credit) it
 * rests ASARI_KEY_REST_MS; either way the next key is asked at once. When no key has room, the
 * request goes to Vertex. A 5xx, a network error, an empty answer or any other refusal goes to
 * Vertex; ASARI_TRIP_FAILURES of those within ASARI_TRIP_WINDOW_MS stop Asari for
 * ASARI_TRIP_REST_MS, then one request at a time checks it again. An answer not back after
 * ASARI_HEDGE_MS is also asked of Vertex, and whichever answer comes first is used.
 *
 * Remove in January 2027: this file, its lines in gateway.mjs, the test, and the secret.
 */

export const ASARI_URL = 'https://prod.asari.ai/api/v1/serving/chat/completions'
export const ASARI_MODEL = 'deepseek-v4.1-flash-1017'
/** the last moment Asari may be asked, unless ASARI_UNTIL says otherwise */
export const ASARI_DEFAULT_UNTIL = '2027-01-01T00:00:00+09:00'

const ROUTES = new Set(['record', 'pumui', 'rename'])

const positive = (value, fallback) => {
  const n = Number(value)
  return Number.isFinite(n) && n > 0 ? n : fallback
}

const notNegative = (value, fallback) => {
  if (value === undefined || value === null || value === '') return fallback
  const n = Number(value)
  return Number.isFinite(n) && n >= 0 ? n : fallback
}

/** the settings, from the server's env; keys are the raw strings and stay inside this module */
export function asariConfigFromEnv(env = process.env) {
  const keys = [
    ...new Set(
      String(env.ASARI_API_KEYS || '')
        .split(',')
        .map((key) => key.trim())
        .filter(Boolean),
    ),
  ]
  const untilText = env.ASARI_UNTIL ? String(env.ASARI_UNTIL) : ASARI_DEFAULT_UNTIL
  const until = Date.parse(untilText)
  const routes = new Set(
    String(env.ASARI_ROUTES || 'record,rename')
      .split(',')
      .map((name) => name.trim())
      .filter((name) => ROUTES.has(name)),
  )
  const startInFlight = Math.floor(positive(env.ASARI_START_IN_FLIGHT, 4))
  return {
    keys,
    enabled: env.ASARI_ENABLED !== '0',
    // a date that cannot be read turns Asari off rather than on for ever
    until: Number.isFinite(until) ? until : 0,
    routes,
    url: env.ASARI_URL || ASARI_URL,
    model: env.ASARI_MODEL || ASARI_MODEL,
    startInFlight,
    maxInFlight: Math.max(startInFlight, Math.floor(positive(env.ASARI_MAX_IN_FLIGHT, 16))),
    hedgeMs: positive(env.ASARI_HEDGE_MS, 10_000),
    timeoutMs: positive(env.ASARI_TIMEOUT_MS, 45_000),
    rateRestMs: positive(env.ASARI_RATE_REST_MS, 10_000),
    keyRestMs: positive(env.ASARI_KEY_REST_MS, 30 * 60_000),
    tripFailures: Math.floor(positive(env.ASARI_TRIP_FAILURES, 5)),
    tripWindowMs: positive(env.ASARI_TRIP_WINDOW_MS, 30_000),
    tripRestMs: positive(env.ASARI_TRIP_REST_MS, 30_000),
    summaryMs: positive(env.ASARI_SUMMARY_MS, 5 * 60_000),
    extraTokens: Math.floor(notNegative(env.ASARI_EXTRA_TOKENS, 8000)),
    maxTokensCap: Math.floor(positive(env.ASARI_MAX_TOKENS_CAP, 16_000)),
  }
}

/** the max_tokens sent to Asari: the page's value plus room for thinking, never below the page's */
export function asariMaxTokens(config, pageMaxTokens) {
  const page = Math.max(1, Math.floor(Number(pageMaxTokens) || 1))
  const extra = Math.max(0, Math.floor(Number(config.extraTokens) || 0))
  const cap = Math.max(page, Math.floor(Number(config.maxTokensCap) || page))
  return Math.min(cap, page + extra)
}

/** an answer without the model's <think> part, or '' when nothing is left */
export function asariAnswerText(body) {
  const content = body?.choices?.[0]?.message?.content
  if (typeof content !== 'string') return ''
  return (
    content
      .replace(/<think>[\s\S]*?<\/think>/gi, '')
      .replace(/^[\s\S]*<\/think>/i, '')
      // thinking cut off by max_tokens, never closed: there is no answer after it
      .replace(/<think>[\s\S]*$/i, '')
      .trim()
  )
}

/**
 * createAsari(config, deps) → { answer(route, request, { signal, vertex }), stats() }
 * deps: { fetch, now, random, log, setTimeout, clearTimeout } (the globals by default).
 * vertex(signal) is the Vertex path as it was: it returns the text or throws its error.
 */
export function createAsari(config, deps = {}) {
  const fetchFn = deps.fetch || globalThis.fetch
  const now = deps.now || Date.now
  const random = deps.random || Math.random
  const log = deps.log || ((line) => console.log(line))
  const later = deps.setTimeout || setTimeout
  const cancel = deps.clearTimeout || clearTimeout

  const keys = config.keys.map((secret, index) => ({
    secret,
    label: '#' + (index + 1),
    inFlight: 0,
    limit: config.startInFlight,
    fullRun: 0,
    restUntil: 0,
  }))
  const breaker = { failures: [], openUntil: 0, probing: false, open: false }
  const counts = { asari: 0, vertex: {} }
  let summaryAt = now()
  // set when Asari refused the larger max_tokens once: from then on the page's value is sent
  let raiseRefused = false

  const toVertex = (reason) => {
    counts.vertex[reason] = (counts.vertex[reason] || 0) + 1
  }

  function summarize() {
    const at = now()
    if (at - summaryAt < config.summaryMs) return
    summaryAt = at
    const moved = Object.entries(counts.vertex)
    if (counts.asari === 0 && moved.length === 0) return
    log(
      '[asari] last ' +
        Math.round(config.summaryMs / 60_000) +
        'min: asari ok ' +
        counts.asari +
        ', to vertex ' +
        (moved.map(([reason, n]) => reason + ' ' + n).join(', ') || '0') +
        ' | in flight/limit ' +
        keys.map((key) => key.label + ' ' + key.inFlight + '/' + key.limit).join(' '),
    )
    counts.asari = 0
    counts.vertex = {}
  }

  /** why this request goes straight to Vertex, or '' when Asari may be asked */
  function skipReason(route, request) {
    if (!config.enabled) return 'off'
    if (keys.length === 0) return 'no-keys'
    if (now() >= config.until) return 'ended'
    if (!config.routes.has(route)) return 'route'
    if (Array.isArray(request.images) && request.images.length > 0) return 'image'
    if (breaker.open) {
      if (now() < breaker.openUntil) return 'tripped'
      if (breaker.probing) return 'tripped'
    }
    return ''
  }

  function tripFailure() {
    const at = now()
    if (breaker.open) {
      // the check after a rest failed: rest again
      breaker.openUntil = at + config.tripRestMs
      breaker.probing = false
      return
    }
    breaker.failures = breaker.failures.filter((t) => at - t < config.tripWindowMs)
    breaker.failures.push(at)
    if (breaker.failures.length >= config.tripFailures) {
      breaker.open = true
      breaker.openUntil = at + config.tripRestMs
      breaker.failures = []
      log('[asari] stopped for ' + Math.round(config.tripRestMs / 1000) + 's after repeated errors')
    }
  }

  function tripSuccess() {
    if (breaker.open) log('[asari] answering again')
    breaker.open = false
    breaker.probing = false
    breaker.failures = []
  }

  /** the key with the most free room that this request has not tried, or null */
  function pickKey(tried) {
    const at = now()
    let best = []
    let room = 0
    for (const key of keys) {
      if (tried.has(key) || key.restUntil > at) continue
      const free = key.limit - key.inFlight
      if (free <= 0) continue
      if (free > room) {
        room = free
        best = [key]
      } else if (free === room) best.push(key)
    }
    return best.length === 0 ? null : best[Math.floor(random() * best.length) % best.length]
  }

  /** one key's answer: { ok: true, text } or { ok: false, status | reason } */
  async function askKey(key, request, signal) {
    const raised = raiseRefused ? request.maxTokens : asariMaxTokens(config, request.maxTokens)
    const result = await askKeyOnce(key, request, raised, signal)
    if (result.status !== 400 || raised === request.maxTokens || signal.aborted) return result
    // a 400 may be the larger value or the request itself: ask once more with the page's value
    const again = await askKeyOnce(key, request, request.maxTokens, signal)
    if (again.status !== 400 && !raiseRefused) {
      raiseRefused = true
      log('[asari] max_tokens ' + raised + ' refused (400), the page value is sent from now on')
    }
    return again
  }

  async function askKeyOnce(key, request, maxTokens, signal) {
    const controller = new AbortController()
    const onAbort = () => controller.abort()
    signal.addEventListener('abort', onAbort)
    const timer = later(() => controller.abort(), config.timeoutMs)
    try {
      const res = await fetchFn(config.url, {
        method: 'POST',
        signal: controller.signal,
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + key.secret },
        body: JSON.stringify({
          model: config.model,
          messages: [
            { role: 'system', content: request.system },
            { role: 'user', content: request.text },
          ],
          max_tokens: maxTokens,
          stream: false,
        }),
      })
      if (!res.ok) {
        // the body may say anything (even the key): it is not read
        res.body?.cancel?.().catch?.(() => {})
        return { ok: false, status: res.status }
      }
      const body = await res.json()
      const text = asariAnswerText(body)
      if (text) return { ok: true, text }
      // numbers only: never the content or the key
      const choice = body?.choices?.[0]
      const content = choice?.message?.content
      const reasoning = choice?.message?.reasoning_content
      log(
        '[asari] empty answer: finish ' +
          String(choice?.finish_reason ?? '-').slice(0, 20) +
          ', completion tokens ' +
          (Number(body?.usage?.completion_tokens) || 0) +
          ', content chars ' +
          (typeof content === 'string' ? content.length : 0) +
          ', reasoning chars ' +
          (typeof reasoning === 'string' ? reasoning.length : 0) +
          ', max_tokens ' +
          maxTokens,
      )
      return { ok: false, reason: 'empty' }
    } catch {
      if (signal.aborted) return { ok: false, reason: 'aborted' }
      return { ok: false, reason: controller.signal.aborted ? 'timeout' : 'network' }
    } finally {
      cancel(timer)
      signal.removeEventListener('abort', onAbort)
    }
  }

  /** Asari's answer from the keys in turn: { text } or { fail: reason } */
  async function askAsari(request, signal) {
    const tried = new Set()
    let lastRefusal = ''
    if (breaker.open) breaker.probing = true
    for (;;) {
      if (signal.aborted) return { fail: 'aborted' }
      const key = pickKey(tried)
      if (!key) {
        if (breaker.probing) breaker.probing = false
        return { fail: lastRefusal || 'full' }
      }
      tried.add(key)
      const wasFull = key.inFlight + 1 >= key.limit
      key.inFlight += 1
      let result
      try {
        result = await askKey(key, request, signal)
      } finally {
        key.inFlight -= 1
      }
      if (result.ok) {
        tripSuccess()
        if (wasFull && key.limit < config.maxInFlight && ++key.fullRun >= key.limit) {
          key.limit += 1
          key.fullRun = 0
        }
        counts.asari += 1
        return { text: result.text, key }
      }
      const status = result.status
      if (status === 429) {
        key.limit = Math.max(1, Math.floor(key.limit / 2))
        key.fullRun = 0
        key.restUntil = now() + config.rateRestMs
        lastRefusal = '429'
        continue
      }
      if (status === 401 || status === 402 || status === 403) {
        key.restUntil = now() + config.keyRestMs
        log('[asari] key ' + key.label + ' refused (' + status + '), rests a while')
        lastRefusal = String(status)
        continue
      }
      if (result.reason === 'aborted') {
        if (breaker.probing) breaker.probing = false
        return { fail: 'aborted' }
      }
      // the request itself (400…) is not Asari's fault; a server or network error is
      if (!(status >= 400 && status < 500)) tripFailure()
      else if (breaker.probing) breaker.probing = false
      return { fail: status ? String(status) : result.reason }
    }
  }

  /**
   * The answer to one light-page request: Asari first, Vertex when Asari cannot answer, both
   * when Asari is slow (the first answer is kept, the other request called off). Rejects as
   * vertex() does, or with the signal's reason when the page stops waiting.
   */
  function answer(route, request, { signal, vertex }) {
    summarize()
    const skip = skipReason(route, request)
    if (skip) {
      if (skip !== 'route') toVertex(skip)
      return vertex(signal)
    }
    return new Promise((resolve, reject) => {
      const asariStop = new AbortController()
      const vertexStop = new AbortController()
      let settled = false
      let vertexState = 'idle' // idle → running → failed
      let vertexError = null
      let asariDone = false

      const finish = (settle) => {
        if (settled) return
        settled = true
        cancel(hedge)
        signal?.removeEventListener('abort', onAbort)
        settle()
      }
      const onAbort = () => {
        asariStop.abort()
        vertexStop.abort()
        finish(() => reject(signal.reason ?? new Error('aborted')))
      }
      const startVertex = (reason) => {
        if (vertexState !== 'idle' || settled) return
        vertexState = 'running'
        toVertex(reason)
        if (reason !== 'slow') log('[asari] → vertex (' + reason + ')')
        Promise.resolve()
          .then(() => vertex(vertexStop.signal))
          .then(
            (text) => {
              asariStop.abort()
              finish(() => resolve(text))
            },
            (error) => {
              vertexState = 'failed'
              vertexError = error
              if (asariDone) finish(() => reject(error))
            },
          )
      }
      const hedge = later(() => startVertex('slow'), config.hedgeMs)
      if (signal?.aborted) return onAbort()
      signal?.addEventListener('abort', onAbort)

      askAsari(request, asariStop.signal)
        // nothing in askAsari should throw; if it ever does, Vertex still answers
        .catch(() => ({ fail: 'error' }))
        .then((result) => {
          asariDone = true
          if (settled) return
          if (result.text !== undefined) {
            vertexStop.abort()
            return finish(() => resolve(result.text))
          }
          if (vertexState === 'failed') return finish(() => reject(vertexError))
          if (vertexState === 'idle') startVertex(result.fail)
        })
    })
  }

  return {
    answer,
    /** numbers only, for tests and logs */
    stats: () => ({
      keys: keys.map((key) => ({
        label: key.label,
        inFlight: key.inFlight,
        limit: key.limit,
        resting: key.restUntil > now(),
      })),
      tripped: breaker.open,
      counts: { asari: counts.asari, vertex: { ...counts.vertex } },
    }),
  }
}
