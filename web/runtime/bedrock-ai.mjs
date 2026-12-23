/** Server-only text chain. With Hoonify active, reserve at least 30s of 90s for Vertex. */
import { createEco } from './opengateway.mjs'
import { recordTurn, checkedDraft } from './behavior.mjs'
import { createHoonifyPool } from './hoonify-pool.mjs'

const HOONIFY_URL = 'https://api.hoonify.ai/v1/chat/completions'
const GEMMA = 'google/gemma-4-31B-it'
const GEMMA_THINKING = { chat_template_kwargs: { enable_thinking: true } }
const HOONIFY_SAMPLING = {
  temperature: 0.9,
  top_p: 0.95,
  presence_penalty: 0.6,
  frequency_penalty: 0.4,
}
const RECORD_SAMPLING = {
  temperature: 1.08,
  top_p: 0.98,
  presence_penalty: 0.65,
  frequency_penalty: 0.25,
}
const RENAME_SAMPLING = {
  temperature: 0.1,
  top_p: 0.9,
}

// Only replace the renderer's length instructions, not a student's '보통' achievement level.
function legacyMediumRecord(turn) {
  const subject = turn.system.includes('교과 세부능력 및 특기사항(세특)')
  const activity = turn.system.includes('「창의적 체험활동 상황」 특기사항')
  if (!subject && !activity) return turn
  const length = /^- 요청된 분량 수준: 보통(?: \(1문장, \d+자 안팎\))?$/m
  if (!length.test(turn.text)) return turn
  const target = '나이스 기준 약 150바이트의 명료한 한 문장'
  const guide = subject ? /^ {3}- 매우 짧게\/짧게\/보통: .*$/m : /^- 보통: .*$/m
  return {
    ...turn,
    system: turn.system.replace(guide, `- 보통: ${target}`),
    text: turn.text.replace(
      length,
      `- 요청된 분량 수준: 보통 (${target}, 한글 위주로 공백 포함 약 55~60자). 관찰된 핵심 행동 하나와 그 의미만 간결하게 연결하세요. 수식어나 나열을 줄이고 마침표는 끝에 한 번만 쓰세요. 분량 수치는 출력하지 마세요.`,
    ),
  }
}

// Independent calls cannot see other drafts. Vary form, never the evidence or attainment.
const openings = [
  '관찰된 행동의 대상을 첫머리에 두고',
  '활동에서 사용한 방법을 앞세우고',
  '과제의 핵심을 짧은 구로 풀어 시작하고',
  '활동이 이루어진 맥락을 먼저 밝히고',
  '수행 과정에서 주목한 부분으로 시작하고',
  '활동의 목적을 먼저 드러내고',
  '기록에서 가장 구체적인 낱말을 중심으로 첫 구절을 구성하고',
]
const structures = [
  '수행한 일을 구체적인 동사로 맺으세요.',
  '과정과 결과를 수단과 효과의 관계로 연결하세요.',
  '행동을 짧은 관형절로 압축하고 그 의미를 서술하세요.',
  '같은 비중의 내용을 병렬로 엮어 간결하게 쓰세요.',
  '핵심 동작에 방법을 나타내는 부사어를 붙여 서술하세요.',
  '관찰 근거를 제시한 뒤 그에 맞는 성취로 마무리하세요.',
]
function gemmaRecord(turn) {
  const match = /^- 글 번호: ([1-9]\d{0,5}) \(같은 반 다른 학생의 글과/m.exec(turn.text)
  if (!match) return turn
  const index = Number(match[1]) - 1
  const style = openings[index % openings.length] + ' ' + structures[index % structures.length]
  return {
    ...turn,
    system: `${turn.system}\n제공된 사실·성취 수준·교사 지시·분량을 우선하고, 근거 없는 내용은 만들지 마세요. 가능한 범위에서 ${style} 개별 관찰이 있으면 그 표현을 중심에 두세요. 과제나 성취기준의 문구를 길게 옮기거나 상투적인 칭찬으로 끝내지 마세요.`,
  }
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

class InvalidDraftError extends Error {}

export function createWorkAi(env = process.env, deps = {}) {
  const key = env.AWS_BEDROCK_API_KEY?.trim()
  const url = endpoint(env.AWS_BEDROCK_BASE_URL)
  const send = deps.fetch ?? globalThis.fetch
  const log = deps.log ?? console.warn
  const success = deps.onSuccess ?? ((fields) => console.info(JSON.stringify(fields)))
  const now = deps.now ?? (() => performance.now())
  const pool = createHoonifyPool(env, now)
  const eco = createEco(env, {
    balance: deps.ecoBalance,
    send,
    log,
    timeoutMs: deps.ecoTimeoutMs,
  })
  const ecoFirst = env.OPENGATEWAY_PRIORITY !== 'secondary'
  let bedrockBlockedUntil = 0

  async function attempt(target, token, model, request, signal, timeout, sampling) {
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), timeout)
    const stop = signal ? AbortSignal.any([signal, controller.signal]) : controller.signal
    let status = 0,
      retryAfter = 0,
      refused = false,
      thinkingRejected = false,
      accountBlocked = false
    try {
      const response = await send(target, {
        method: 'POST',
        redirect: 'error',
        signal: stop,
        headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          model,
          ...sampling,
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
        ) {
          // Never forward inline thought channels to the record editor or a repair prompt.
          if (
            sampling?.chat_template_kwargs &&
            /<\|channel>|<channel\|>|<\/?think>|<\|think\|>/i.test(text)
          )
            return { invalid: true }
          return { text }
        }
      } else {
        retryAfter = retryDelay(response.headers?.get('Retry-After'))
        if (model === GEMMA && (status === 403 || status === 400 || status === 422)) {
          // A generic forbidden response is not evidence of a key-specific problem.
          refused = status === 403
          const { error, detail } = await response.json()
          const code = error?.code ?? error?.type
          refused =
            status === 403
              ? !['key_disabled', 'insufficient_quota', 'insufficient_credits'].includes(code)
              : ['content_filter', 'content_policy_violation'].includes(code)
          if (sampling?.chat_template_kwargs && !refused && status !== 403 && !retryAfter) {
            const field = /\b(chat_template_kwargs|enable_thinking)\b/i
            thinkingRejected =
              field.test(error?.param) ||
              field.test(error?.message) ||
              (Array.isArray(detail) && detail.some((item) => field.test(item?.loc)))
          }
        } else if (model !== GEMMA && status === 400) {
          // Stop trying the remaining Bedrock models when the AWS account itself is blocked.
          const message = (await response.json())?.error?.message
          accountBlocked =
            typeof message === 'string' &&
            /not allowed for this account|\bError 002\b/i.test(message)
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
    return { status, retryAfter, refused, accountBlocked, thinkingRejected }
  }

  async function answer(route, request, { signal, vertex }) {
    const { behavior, draft, ...base } = request
    const entry =
      route === 'record'
        ? (draft ?? (behavior && { ...behavior, kind: 'behavior', school: 'elementary' }))
        : undefined
    const turn = route === 'record' ? { ...base, system: base.system + '\n' + RECORD_RULE } : base
    const forProvider = (provider) => (entry ? recordTurn(turn, entry, provider) : turn)
    signal?.throwIfAborted()
    const textOnly = !turn.images?.length
    const active = textOnly && pool?.routes.has(route)
    const ecoActive = Boolean(eco && (route === 'record' || route === 'quiz') && textOnly)

    async function askVertex(vertexSignal) {
      if (!entry)
        return vertex(vertexSignal, turn, (model) => success({ provider: 'vertex', model }))
      const result = await checkedDraft(entry, forProvider('vertex'), async (draft) => {
        vertexSignal?.throwIfAborted()
        let model
        const text = await vertex(vertexSignal, draft, (id) => {
          model = id
        })
        vertexSignal?.throwIfAborted()
        return { text, model }
      })
      if (result.invalid) throw new InvalidDraftError('Invalid record draft')
      if (!result.text) throw new Error('Invalid record draft')
      success({ provider: 'vertex', model: result.model })
      return result.text
    }

    // Leave the existing 55s fallback budget within the gateway's 90s limit.
    let vertexError
    if (route === 'record' && env.WEB_RECORD_VERTEX_FIRST === '1') {
      const timeout = AbortSignal.timeout(deps.vertexTimeoutMs ?? 30_000)
      try {
        return await askVertex(signal ? AbortSignal.any([signal, timeout]) : timeout)
      } catch (error) {
        signal?.throwIfAborted()
        const canFallback =
          error instanceof InvalidDraftError ||
          timeout.aborted ||
          error?.status === 429 ||
          error?.status >= 500 ||
          (error instanceof TypeError && error.cause?.code)
        if (!canFallback) throw error
        vertexError = error
      }
    }
    const start = now()

    async function tryEco() {
      signal?.throwIfAborted()
      const ecoTurn =
        route === 'record' ? (entry ? forProvider('opengateway') : legacyMediumRecord(turn)) : turn
      const result = await eco(entry, signal, ecoTurn, { route })
      signal?.throwIfAborted()
      if (result) {
        success({ provider: 'opengateway', model: result.model })
        return result.text
      }
      return null
    }

    if (ecoFirst && ecoActive) {
      const text = await tryEco()
      if (text) return text
    }
    if (active) {
      const prompt =
        route === 'record' && !entry ? legacyMediumRecord(turn) : forProvider('hoonify')
      const gemmaTurn = route === 'record' ? gemmaRecord(prompt) : prompt
      const sampling =
        route === 'rename'
          ? RENAME_SAMPLING
          : gemmaTurn === prompt
            ? HOONIFY_SAMPLING
            : RECORD_SAMPLING
      const tried = new Set()
      // Allow more thinking time without moving the existing Bedrock and Vertex cutoffs.
      let thinking = route === 'record'
      const budget = thinking ? 20_000 : 15_000
      const deadline =
        ecoActive && ecoFirst
          ? Math.min(start + (route === 'quiz' ? 55_000 : 50_000), now() + budget)
          : start + budget
      while (now() < deadline) {
        signal?.throwIfAborted()
        const slot = pool.take(tried)
        if (!slot) break
        let result
        try {
          const generate = (draft) => {
            signal?.throwIfAborted()
            const timeout = Math.min(
              deps.hoonifyTimeoutMs ?? (thinking ? 20_000 : 12_000),
              deadline - now(),
            )
            if (timeout <= 0) return { invalid: true }
            return attempt(
              HOONIFY_URL,
              slot.key,
              GEMMA,
              thinking ? { ...draft, maxTokens: 4096 } : draft,
              signal,
              timeout,
              thinking ? { ...sampling, ...GEMMA_THINKING } : sampling,
            )
          }
          result = await checkedDraft(entry, gemmaTurn, async (draft) => {
            const reply = await generate(draft)
            if (!reply.thinkingRejected) return reply
            // Retry only a rejected template option, once on this slot, inside the same deadline.
            thinking = false
            return generate(draft)
          })
          signal?.throwIfAborted()
        } finally {
          pool.release(slot, result?.invalid ? undefined : result)
        }
        if (result.invalid) break
        if (result.refused) throw new Error('Request refused')
        if (result.text) {
          success({ provider: 'hoonify', model: GEMMA, keyIndex: slot.index })
          return result.text
        }
        if (result.status < 500 && ![0, 200, 401, 402, 403, 429].includes(result.status)) break
      }
    }
    if (!ecoFirst && ecoActive) {
      const text = await tryEco()
      if (text) return text
    }
    if (key && url && textOnly && now() >= bedrockBlockedUntil) {
      const phaseCap = route === 'quiz' ? 60_000 : 55_000
      const deadline =
        active || entry || ecoActive ? Math.min(start + phaseCap, now() + 40_000) : Infinity
      for (const model of MODELS) {
        signal?.throwIfAborted()
        const result = await checkedDraft(entry, forProvider('bedrock'), (draft) => {
          signal?.throwIfAborted()
          const timeout = Math.min(deps.timeoutMs ?? 15_000, deadline - now())
          if (timeout <= 0) return { invalid: true }
          return attempt(url, key, model, draft, signal, timeout)
        })
        signal?.throwIfAborted()
        if (result.accountBlocked) {
          bedrockBlockedUntil = now() + 10 * 60_000
          break
        }
        if (result.invalid) break
        if (result.refused) throw new Error('Request refused')
        if (result.text) {
          success({ provider: 'bedrock', model })
          return result.text
        }
      }
    }
    signal?.throwIfAborted()
    if (vertexError) throw vertexError
    return askVertex(signal)
  }
  return { answer }
}
