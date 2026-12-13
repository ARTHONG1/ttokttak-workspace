/** Server-only text chain. With Hoonify active, reserve at least 30s of 90s for Vertex. */
import { createHoonifyPool } from './hoonify-pool.mjs'

const HOONIFY_URL = 'https://api.hoonify.ai/v1/chat/completions'
const GEMMA = 'google/gemma-4-31B-it'
const HOONIFY_SAMPLING = {
  temperature: 0.9,
  top_p: 0.95,
  presence_penalty: 0.6,
  frequency_penalty: 0.4,
}
const DEFAULT_BASE = 'https://bedrock-mantle.ap-southeast-2.api.aws/v1'
const MODELS = [
  'openai.gpt-oss-120b',
  'nvidia.nemotron-super-3-120b',
  'qwen.qwen3-235b-a22b-2507',
  'qwen.qwen3-32b',
]
const RECORD_RULE =
  '응답 끝에 글자 수(예: (200자))를 덧붙이지 말고, 본문 어디에도 마크다운 기호(**, ## 등)를 출력하지 말 것.'

function endpoint(base) {
  try {
    const url = new URL(base?.trim() || DEFAULT_BASE)
    if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash)
      return null
    return url.href.replace(/\/+$/, '') + '/chat/completions'
  } catch {
    return null
  }
}

function retryDelay(header) {
  if (!header) return 0
  const delay = /^\d+$/.test(header) ? Number(header) * 1000 : Date.parse(header) - Date.now()
  return Number.isFinite(delay) ? Math.max(0, delay) : 0
}

export function createWorkAi(env = process.env, deps = {}) {
  const key = env.AWS_BEDROCK_API_KEY?.trim()
  const url = endpoint(env.AWS_BEDROCK_BASE_URL)
  const send = deps.fetch ?? globalThis.fetch
  const log = deps.log ?? console.warn
  const success = deps.onSuccess ?? ((fields) => console.info(JSON.stringify(fields)))
  const now = deps.now ?? (() => performance.now())
  const pool = createHoonifyPool(env, now)

  async function attempt(target, token, model, request, signal, timeout) {
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), timeout)
    const stop = signal ? AbortSignal.any([signal, controller.signal]) : controller.signal
    let status = 0,
      retryAfter = 0,
      refused = false
    try {
      const response = await send(target, {
        method: 'POST',
        redirect: 'error',
        signal: stop,
        headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          model,
          ...(model === GEMMA ? HOONIFY_SAMPLING : {}),
          ...(model === MODELS[0] ? { reasoning_effort: 'low' } : {}),
          messages: [
            { role: 'system', content: request.system },
            { role: 'user', content: request.text },
          ],
          max_tokens: model === MODELS[2] ? Math.min(8192, request.maxTokens) : request.maxTokens,
        }),
      })
      status = response.status
      if (response.ok) {
        const choice = (await response.json())?.choices?.[0]
        const text = choice?.message?.content
        refused = choice?.finish_reason === 'content_filter' || Boolean(choice?.message?.refusal)
        if (
          !stop.aborted &&
          !refused &&
          choice?.finish_reason !== 'length' &&
          typeof text === 'string' &&
          text.trim()
        )
          return { text }
      } else {
        retryAfter = retryDelay(response.headers?.get('Retry-After'))
        if (model === GEMMA && (status === 403 || status === 400)) {
          // A generic forbidden response is not evidence of a key-specific problem.
          refused = status === 403
          const error = (await response.json())?.error
          const code = error?.code ?? error?.type
          refused =
            status === 403
              ? !['key_disabled', 'insufficient_quota', 'insufficient_credits'].includes(code)
              : ['content_filter', 'content_policy_violation'].includes(code)
        } else {
          void response.body?.cancel().catch(() => {})
        }
      }
    } catch {
      // Neither upstream error bodies nor thrown errors are safe to log.
    } finally {
      clearTimeout(timer)
    }
    signal?.throwIfAborted()
    if (controller.signal.aborted && !refused) status = 0
    log(model, status)
    return { status, retryAfter, refused }
  }

  async function answer(route, request, { signal, vertex }) {
    const turn =
      route === 'record' ? { ...request, system: request.system + '\n' + RECORD_RULE } : request
    signal?.throwIfAborted()
    const textOnly = !turn.images?.length
    const active = textOnly && pool?.routes.has(route)
    const start = now()
    if (active) {
      const tried = new Set()
      const deadline = start + 15_000
      while (now() < deadline) {
        signal?.throwIfAborted()
        const slot = pool.take(tried)
        if (!slot) break
        let result
        try {
          const timeout = Math.min(deps.hoonifyTimeoutMs ?? 12_000, deadline - now())
          if (timeout <= 0) break
          result = await attempt(HOONIFY_URL, slot.key, GEMMA, turn, signal, timeout)
          signal?.throwIfAborted()
        } finally {
          pool.release(slot, result)
        }
        if (result.refused) throw new Error('Request refused')
        if (result.text) {
          success({ provider: 'hoonify', model: GEMMA, keyIndex: slot.index })
          return result.text
        }
        if (result.status < 500 && ![0, 200, 401, 402, 403, 429].includes(result.status)) break
      }
    }
    if (key && url && textOnly) {
      const deadline = active ? Math.min(start + 55_000, now() + 40_000) : Infinity
      for (const model of MODELS) {
        signal?.throwIfAborted()
        const timeout = Math.min(deps.timeoutMs ?? 15_000, deadline - now())
        if (timeout <= 0) break
        const result = await attempt(url, key, model, turn, signal, timeout)
        signal?.throwIfAborted()
        if (result.refused) throw new Error('Request refused')
        if (result.text) {
          success({ provider: 'bedrock', model })
          return result.text
        }
      }
    }
    signal?.throwIfAborted()
    return vertex(signal, turn, (model) => success({ provider: 'vertex', model }))
  }
  return { answer }
}
