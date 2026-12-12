/** Server-only text generation for the work tools. Four attempts leave 30s of the
 * gateway's 90s deadline for Vertex, even if every Mantle request times out. */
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

export function createWorkAi(env = process.env, deps = {}) {
  const key = env.AWS_BEDROCK_API_KEY?.trim()
  const url = endpoint(env.AWS_BEDROCK_BASE_URL)
  const send = deps.fetch ?? globalThis.fetch
  const log = deps.log ?? console.warn

  async function attempt(model, request, signal) {
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), deps.timeoutMs ?? 15_000)
    const stop = signal ? AbortSignal.any([signal, controller.signal]) : controller.signal
    let status = 0 // no HTTP response
    try {
      const response = await send(url, {
        method: 'POST',
        redirect: 'error',
        signal: stop,
        headers: { Authorization: 'Bearer ' + key, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          model,
          ...(model === MODELS[0] ? { reasoning_effort: 'low' } : {}),
          messages: [
            { role: 'system', content: request.system },
            { role: 'user', content: request.text },
          ],
          max_tokens: request.maxTokens,
        }),
      })
      status = response.status
      if (response.ok) {
        const body = await response.json()
        const text = body?.choices?.[0]?.message?.content
        if (!stop.aborted && typeof text === 'string' && text.trim()) return text
      } else {
        void response.body?.cancel().catch(() => {})
      }
    } catch {
      // Neither upstream error bodies nor thrown errors are safe to log.
    } finally {
      clearTimeout(timer)
    }
    signal?.throwIfAborted()
    log(model, controller.signal.aborted ? 0 : status)
    return null
  }

  async function answer(route, request, { signal, vertex }) {
    const turn =
      route === 'record' ? { ...request, system: request.system + '\n' + RECORD_RULE } : request
    // These models accept text only. Never drop the screenshot from an OCR request.
    if (key && url && !turn.images?.length) {
      for (const model of MODELS) {
        signal?.throwIfAborted()
        const text = await attempt(model, turn, signal)
        signal?.throwIfAborted()
        if (text !== null) return text
      }
    }
    signal?.throwIfAborted()
    return vertex(signal, turn)
  }
  return { answer }
}
