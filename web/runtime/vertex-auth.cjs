'use strict'
/** Vertex AI through ADC for the desktop main's Gemini protocol (x-goog-api-key → bearer). */
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { execFile } = require('node:child_process')

let cached = null
const METADATA = 'http://metadata.google.internal/computeMetadata/v1'

async function metadata(p, original) {
  try {
    const res = await original(METADATA + '/' + p, {
      headers: { 'Metadata-Flavor': 'Google' },
      signal: AbortSignal.timeout(1500),
    })
    return res.ok ? res : null
  } catch {
    return null
  }
}

function clearAccessToken() {
  cached = null
}

async function token(original) {
  if (process.env.VERTEX_ACCESS_TOKEN) return process.env.VERTEX_ACCESS_TOKEN
  if (cached && cached.expiresAt - 60000 > Date.now()) return cached.token
  // local preview: the signed-in gcloud account (its tokens last an hour; refresh before that)
  if (process.env.VERTEX_GCLOUD) {
    const value = await new Promise((resolve, reject) =>
      execFile(
        process.env.VERTEX_GCLOUD,
        ['auth', 'print-access-token'],
        { timeout: 30000 },
        (err, out) => (err ? reject(err) : resolve(String(out).trim())),
      ),
    )
    cached = { token: value, expiresAt: Date.now() + 50 * 60 * 1000 }
    return cached.token
  }
  const meta = await metadata('instance/service-accounts/default/token', original)
  if (meta) {
    const body = await meta.json()
    cached = { token: body.access_token, expiresAt: Date.now() + body.expires_in * 1000 }
    return cached.token
  }
  const file =
    process.env.GOOGLE_APPLICATION_CREDENTIALS ||
    path.join(os.homedir(), '.config', 'gcloud', 'application_default_credentials.json')
  const creds = JSON.parse(fs.readFileSync(file, 'utf8'))
  const res = await original('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'refresh_token',
      client_id: creds.client_id,
      client_secret: creds.client_secret,
      refresh_token: creds.refresh_token,
    }),
  })
  const body = await res.json()
  cached = { token: body.access_token, expiresAt: Date.now() + body.expires_in * 1000 }
  return cached.token
}

const VERTEX = /^https:\/\/([a-z0-9-]+-)?aiplatform\.googleapis\.com\//

/**
 * Vertex refuses a model with 429 RESOURCE_EXHAUSTED while Google's shared capacity for it is
 * full, however little this project sends (2026-12-07: gemini-3.5-flash-lite refused almost
 * every request for an hour while gemini-3.1-flash-lite answered). A 기본형 request refused
 * that way, or answered 503 (briefly unavailable), goes on to the next model in
 * WEB_FALLBACK_MODELS (comma separated), in order.
 * A refused model is then skipped for WEB_FALLBACK_COOLDOWN_MS (5 minutes by default) by every
 * work space on this server, so requests do not keep waiting on a refusal; after that it is
 * tried again and used once it answers.
 */
const FALLBACK_MODELS = String(process.env.WEB_FALLBACK_MODELS || '')
  .split(',')
  .map((name) => name.trim())
  .filter(Boolean)
const FALLBACK_COOLDOWN_MS = Number(process.env.WEB_FALLBACK_COOLDOWN_MS) || 5 * 60 * 1000

// each work space runs in its own process, so a refusal is noted in a file they all see; the
// gateway gives every work space its own TMPDIR, so the file goes to the server's shared one
const refusedMarker = (name) =>
  path.join(process.env.WEB_SHARED_TMP || '/tmp', 'vertex-refused-' + name)

function recentlyRefused(name) {
  try {
    return Date.now() - fs.statSync(refusedMarker(name)).mtimeMs < FALLBACK_COOLDOWN_MS
  } catch {
    return false
  }
}

/** a model Vertex refused with 429: every work space skips it for FALLBACK_COOLDOWN_MS */
function noteRefused(name) {
  try {
    fs.writeFileSync(refusedMarker(name), '')
  } catch {}
}

/**
 * the 기본형 model and its fallbacks in order, without those refused a moment ago; the last
 * model is always kept, so a request is never dropped by the cooldown
 */
function basicModelChain(primary = BASIC_MODEL) {
  const chain = [primary, ...FALLBACK_MODELS]
  return chain.filter((name, index) => index === chain.length - 1 || !recentlyRefused(name))
}

async function sendWithFallback(original, input, options, url, model) {
  // a Request object carries its own body, which cannot be sent twice
  const canResend = typeof input === 'string' || input instanceof URL
  if (!canResend || model !== BASIC_MODEL || FALLBACK_MODELS.length === 0)
    return original(input, options)
  let res
  for (const name of basicModelChain()) {
    res = await original(url.replace('models/' + model + ':', 'models/' + name + ':'), options)
    // 429: the model's shared capacity is full (skipped for a while); 503: briefly unavailable
    if (res.status === 429) {
      console.warn(name, 429)
      noteRefused(name)
    } else if (res.status !== 503) return res
  }
  return res
}

/**
 * The web edition's two tiers: 기본형 answers every request; 고급형 (Argon) is listed but
 * locked until WEB_ADVANCED_MODEL_ENABLED=1. The server holds the line itself, so a page
 * that asks for another model is refused here whatever its settings say.
 */
const BASIC_MODEL = process.env.WEB_BASIC_MODEL || 'gemini-3.5-flash-lite'
const ADVANCED_MODEL = process.env.WEB_ADVANCED_MODEL || 'gemini-4-argon'
const ADVANCED_ENABLED = process.env.WEB_ADVANCED_MODEL_ENABLED === '1'

function allowedModel(model) {
  if (model === BASIC_MODEL) return true
  return ADVANCED_ENABLED && model === ADVANCED_MODEL
}

/**
 * Each work space runs in its own process, so this counts one work space's AI requests: at
 * most AI_LIMIT in any AI_WINDOW_MS. More are refused before they reach Vertex (a bot or a
 * runaway page would otherwise run up the bill); a person's 생기부 class stays well under.
 */
const AI_LIMIT = 80
const AI_WINDOW_MS = 15_000
const sentAt = []

/**
 * No person's use comes near AI_LIMIT (the busiest, a 생기부 class, writes three students at
 * a time), so the first request past it tells the gateway, which closes this work space. Its
 * address stays open: a school's teachers share one.
 */
let reported = false

/** 0 when this request may go (and it is counted), else the seconds until one may */
function waitForTurn(now) {
  while (sentAt.length > 0 && now - sentAt[0] >= AI_WINDOW_MS) sentAt.shift()
  if (sentAt.length >= AI_LIMIT) return Math.ceil((sentAt[0] + AI_WINDOW_MS - now) / 1000)
  sentAt.push(now)
  return 0
}

function reportFlood() {
  if (reported || !process.connected) return
  reported = true
  process.send({ t: 'ai-flood' })
}

/** a refusal the desktop's Gemini code reads as an ordinary HTTP error */
function refusal(status, reason, message, headers = {}) {
  return new Response(JSON.stringify({ error: { code: status, status: reason, message } }), {
    status,
    headers: { 'Content-Type': 'application/json', ...headers },
  })
}

function vertexBaseUrl() {
  const project = process.env.GOOGLE_CLOUD_PROJECT
  const location = process.env.VERTEX_LOCATION || 'global'
  const host =
    location === 'global' ? 'aiplatform.googleapis.com' : location + '-aiplatform.googleapis.com'
  return (
    'https://' + host + '/v1/projects/' + project + '/locations/' + location + '/publishers/google'
  )
}

function install() {
  const original = globalThis.fetch
  globalThis.fetch = async (input, init) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
    if (!VERTEX.test(url)) return original(input, init)
    const model = (/models\/([^:/?]+)/.exec(url) || [])[1] || ''
    if (!allowedModel(model))
      return refusal(
        403,
        'PERMISSION_DENIED',
        '고급형 모델은 아직 열리지 않았어요. 기본형으로 바꿔서 다시 해 주세요.',
      )
    // Retry-After lets the desktop's AI code wait out the window and send again by itself
    const now = Date.now()
    const wait = waitForTurn(now)
    if (wait > 0) {
      reportFlood()
      return refusal(429, 'RESOURCE_EXHAUSTED', 'AI 요청이 너무 많아요. 잠시 뒤 다시 해 주세요.', {
        'Retry-After': String(wait),
      })
    }
    const sendOnce = async () => {
      const headers = new Headers(init && init.headers)
      headers.delete('x-goog-api-key')
      headers.set('Authorization', 'Bearer ' + (await token(original)))
      return sendWithFallback(original, input, { ...(init || {}), headers }, url, model)
    }
    const sendWithAuthRetry = async () => {
      const res = await sendOnce()
      // gcloud's local cached token may expire before our 50-minute window: clear once and retry
      if (res.status === 401 && !process.env.VERTEX_ACCESS_TOKEN) {
        clearAccessToken()
        return sendOnce()
      }
      return res
    }
    if (!process.env.WEB_AI_TRACE) return sendWithAuthRetry()
    // diagnostics only: model, status and timing, never request or response content
    const started = Date.now()
    const at = () => new Date().toISOString().slice(11, 19)
    console.warn('[vertex] ' + at() + ' ' + model + ' sent')
    // local debugging only (never set in the Cloud Run service): keep the request body to replay it
    if (process.env.WEB_AI_TRACE_DIR && init && typeof init.body === 'string') {
      try {
        fs.mkdirSync(process.env.WEB_AI_TRACE_DIR, { recursive: true })
        fs.writeFileSync(
          path.join(process.env.WEB_AI_TRACE_DIR, started + '-' + model + '.json'),
          init.body,
        )
      } catch {}
    }
    try {
      const res = await sendWithAuthRetry()
      console.warn(
        '[vertex] ' +
          at() +
          ' ' +
          model +
          ' HTTP ' +
          res.status +
          ' headers after ' +
          (Date.now() - started) +
          'ms',
      )
      return res
    } catch (err) {
      console.warn(
        '[vertex] ' +
          at() +
          ' ' +
          model +
          ' failed after ' +
          (Date.now() - started) +
          'ms: ' +
          String((err && err.name) || err),
      )
      throw err
    }
  }
}

module.exports = {
  install,
  vertexBaseUrl,
  // Only the school record route can override the primary model; cooldowns stay shared.
  accessToken: () => token(globalThis.fetch),
  clearAccessToken,
  basicModelChain,
  recordModelChain: () => basicModelChain(process.env.WEB_RECORD_VERTEX_MODEL || BASIC_MODEL),
  noteRefused,
  BASIC_MODEL,
  ADVANCED_MODEL,
  ADVANCED_ENABLED,
}
