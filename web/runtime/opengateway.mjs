import { setTimeout as wait } from 'node:timers/promises'
import { cleanDraft, fits, neisBytes } from './behavior.mjs'

export const ECO_MODEL = 'deepseek/deepseek-v4.1-flash-eco'
const URL = 'https://apis.opengateway.ai/v1/chat/completions'
// Keep the evaluated examples and prompts verbatim. No shared record or provider instructions.
const SYSTEM = `당신은 대한민국 초등학교 교사입니다. 나이스(NEIS) 학교생활기록부 행동특성 및 종합의견 기재 요령에 따라 담백하고 구체적인 문장으로 작성하세요. 마크다운 기호나 글자 수 표기는 절대 넣지 마세요. 모든 문장은 주어 없이 '~함.', '~임.', '~됨.', '~보임.' 같은 명사형으로 끝내고, '~습니다', '~입니다', '~한다', '~이다', '~기대한다', '~바란다' 같은 서술형 종결은 쓰지 마세요. [어휘 규칙] '돋보임', '돋보인', '돋보이며', '두드러짐', '인상적임', '인상적', '눈에 띄는', '빛을 발함' 같은 상투적인 찬사 표현은 쓰지 마세요. 대신 학생이 무엇을 어떻게 했고 그 결과 무엇이 달라졌는지를 관찰된 행동 사실로 서술하세요. '기록함', '정리함', '설명함', '살핌', '나눔', '이어감', '고쳐 씀'처럼 행동을 가리키는 동사·명사형을 활용하고, 관찰 메모의 어구를 그대로 옮기지 말고 다른 표현으로 바꾸어 쓰세요. 한 문서 안에서 같은 단어나 같은 문장 구조를 반복하지 마세요. [분량 규칙] 출력은 마침표 하나로 끝나는 완결된 한 문장입니다. 길이는 공백 포함 74~82자, 나이스 기준 170~195바이트입니다. 72자보다 짧거나 200바이트를 넘으면 다시 작성하세요. 길이 기준 예시(76자·178바이트): '교실 화분 물 주기를 맡아 아침마다 흙의 마른 정도를 살피고, 시든 잎을 따 준 뒤 물을 나누어 주며 이름표를 다시 붙이고 자란 모습을 적어 둠.' 예시는 길이만 재는 기준이니 그대로 쓰거나 표현을 가져오지 말고, 학생의 특징에 맞는 행동·결과를 쉼표로 이어 쓰세요.`
function prompt({ length, grade, notes }) {
  const medium = length === 'medium'
  return [
    { role: 'system', content: medium ? SYSTEM : SYSTEM.split(' [분량 규칙]')[0] },
    {
      role: 'user',
      content: medium
        ? `초등학교 ${grade}학년 생특(행동특성 및 종합의견) 1건을 작성해 주세요. 학생 특징: '${notes}'. 나이스 '~함.', '~임.' 체의 완결된 한 문장으로, 공백 포함 74~82자(나이스 170~195바이트)에 맞춰 작성하세요. '돋보임', '인상적' 같은 상투적 찬사는 쓰지 마세요.`
        : `초등학교 ${grade}학년 생특(행동특성 및 종합의견) 1건을 작성해 주세요. 학생 특징: '${notes}'. 나이스 입력 기준 '~함.', '~임.' 체로 250~350자 내외(5문장 안팎)로 작성하세요. '돋보임', '인상적' 같은 상투적 찬사 없이 관찰된 행동 사실로만 쓰고, 첫 문장은 메모 표현을 그대로 옮기지 마세요.`,
    },
  ]
}
function correction(size) {
  return size < 150
    ? `위 문장은 나이스 ${size}바이트로 150바이트에 ${150 - size}바이트 모자랍니다. 기존 내용을 살리면서 구체적인 행동·결과 어구를 조금 보태 150~200바이트가 되도록 늘려 다시 한 문장으로 작성하세요. 마침표는 마지막 한 번만 쓰세요.`
    : `위 문장은 나이스 ${size}바이트로 200바이트를 ${size - 200}바이트 넘습니다. 덜 중요한 어구를 덜어 150~200바이트가 되도록 줄여 다시 한 문장으로 작성하세요. 마침표는 마지막 한 번만 쓰세요.`
}

export function validEcoDraft(length, text) {
  if (
    !fits(length, text) ||
    /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Cyrillic}]/u.test(text)
  )
    return false
  if (/매사|성취도|성적|교사는|부응|지도함|반장|학부모/u.test(text)) return false
  if (length === 'medium' && /[함음됨냄]\s*,\s*\S/u.test(text)) return false
  const sentences = text
    .split(/[.!?。！？]+/u)
    .map((s) => s.trim())
    .filter(Boolean)
  if (!sentences.length || sentences.some((s) => /(?:습니다|입니다|한다|이다|바란다)$/u.test(s)))
    return false
  // Include the nominal forms in the supplied examples (including ‘적어 둠.’).
  const nominal = sentences.filter((s) => /(?:함|임|됨|음|냄|살핌|나눔|이어감|씀|둠)$/u.test(s))
  return nominal.length * 5 >= sentences.length * 4
}

// OpenGateway documents catalog-based routing, not request-level pinning. Fail closed
// before each POST, including repairs, if the public listing changes or is unavailable.
async function sionicOnly(send, signal) {
  try {
    const res = await send('https://apis.opengateway.ai/v1/models', {
      redirect: 'error',
      cache: 'no-store',
      signal: AbortSignal.any([signal, AbortSignal.timeout(2000)]),
    })
    if (!res.ok) {
      await res.body?.cancel()
      return false
    }
    const models = (await res.json()).data.filter((m) => m.id === ECO_MODEL)
    const model = models[0]
    return (
      models.length === 1 &&
      model.status === 'active' &&
      Array.isArray(model.endpoints) &&
      model.endpoints.includes('chat_completions') &&
      Array.isArray(model.providers) &&
      model.providers.length === 1 &&
      model.providers[0].id === 'sionic-ai' &&
      model.providers[0].region === 'global'
    )
  } catch {
    signal.throwIfAborted()
    return false
  }
}

export function createEco(env, { balance, send, log }) {
  const key = env.OPENGATEWAY_API_KEY?.trim()
  if (env.OPENGATEWAY_ENABLED !== '1' || !key || !balance) return null
  let nextAllowed = 0
  async function generate(messages, signal) {
    if (Date.now() < nextAllowed) return null
    const permit = await balance.take(signal)
    if (!permit) return null
    let status = 0,
      denied = false,
      answer = null,
      balanceStatus = 0
    try {
      if (!(await sionicOnly(send, signal))) return null
      signal.throwIfAborted()
      const res = await send(URL, {
        method: 'POST',
        signal,
        redirect: 'error',
        headers: {
          Authorization: `Bearer ${key}`,
          'Content-Type': 'application/json',
          'User-Agent': 'Ttokttak-Web/1.0 (server; OpenGateway client)',
        },
        body: JSON.stringify({
          model: ECO_MODEL,
          messages,
          reasoning_effort: 'none',
          provider: { only: ['sionic-ai'] },
          temperature: 0.75,
          max_tokens: messages.length === 2 ? 1200 : 600,
        }),
      })
      status = res.status
      if (status === 429 || status >= 500) {
        const retry = res.headers?.get('Retry-After')
        const until = /^\d+$/.test(retry) ? Date.now() + Number(retry) * 1000 : Date.parse(retry)
        if (Number.isFinite(until)) nextAllowed = Math.max(nextAllowed, until)
      }
      const data = await res.json()
      const code = data?.error?.code ?? data?.error?.type
      if (status === 402 && code === 'insufficient_balance') balanceStatus = 402
      if (res.ok) balanceStatus = status
      const choice = data?.choices?.[0]
      denied =
        ['content_filter', 'content_policy_violation'].includes(code) ||
        choice?.finish_reason === 'content_filter' ||
        Boolean(choice?.message?.refusal)
      if (
        res.ok &&
        !data?.error &&
        choice?.finish_reason === 'stop' &&
        typeof choice.message?.content === 'string'
      )
        answer = choice.message.content.trim()
    } catch {
      // Never log upstream errors, bodies, credentials, or student notes.
    } finally {
      await permit.finish(balanceStatus)
    }
    if (denied) throw new Error('Request refused')
    if (!answer) log(ECO_MODEL, status)
    if (status === 429 || status >= 500) await wait(180, undefined, { signal })
    signal.throwIfAborted()
    return answer
  }
  return async function eco(behavior, parent) {
    if (!behavior.grade || behavior.custom) return null
    const timeout = AbortSignal.timeout(12000)
    const signal = parent ? AbortSignal.any([parent, timeout]) : timeout
    const messages = prompt(behavior)
    let corrected = false
    try {
      for (let i = 0; i < 3; i++) {
        const raw = await generate(messages, signal)
        if (!raw) return null
        let text = cleanDraft(raw)
        const size = neisBytes(text)
        if (behavior.length === 'medium' && text && !corrected && (size < 150 || size > 200)) {
          corrected = true
          const fixed = await generate(
            [
              ...messages,
              { role: 'assistant', content: raw },
              { role: 'user', content: correction(size) },
            ],
            signal,
          )
          if (!fixed) return null
          text = cleanDraft(fixed)
        }
        if (validEcoDraft(behavior.length, text)) return text
      }
      return null
    } catch (error) {
      parent?.throwIfAborted()
      if (timeout.aborted && (error === timeout.reason || error.name === 'AbortError')) return null
      throw error
    }
  }
}
