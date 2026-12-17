import { cleanDraft, fits, neisBytes, sentences, target } from './record-policy.mjs'

const emphasis = {
  subject:
    '교과 세특: 과제에서 실제 사용한 방법과 그 근거를 성취기준에 연결하고, 관찰된 수행 수준을 과장하지 마세요.',
  elementary:
    '초등 평어: 해당 학년의 쉬운 교과 어휘로 무엇을 어떻게 할 수 있는지 구체적으로 적고, 성취 수준 자체를 글에 표시하지 마세요.',
  activity:
    '창체: 선택한 영역에서 개인이 맡은 역할과 참여 과정을 중심으로 쓰고, 공통 활동 소개나 활동 목록으로 대신하지 마세요.',
  behavior:
    '행발: 관찰된 생활 모습과 학습 태도, 관계 맺기 중 근거가 있는 면만 종합하세요. 장면과 행동, 그에 따른 변화를 구분하고 같은 평가를 되풀이하지 마세요.',
}

export function goal(key) {
  const { min, max, from, to } = target(key)
  const count = from === to ? from : `${from}~${to}`
  const aim = key.length === 'medium' && to === 1 ? 150 : Math.round((min + max) / 2)
  return `${count}문장, 전체 나이스 ${min}~${max}바이트(목표 ${aim}바이트, 공백 포함 약 ${Math.round(aim / 2.5)}자)`
}

export function correction(key, text) {
  const { min, max } = target(key)
  const size = neisBytes(text)
  const delta =
    size < min
      ? `${min - size}바이트 이상 늘리고`
      : size > max
        ? `${size - max}바이트 이상 줄이고`
        : '분량은 유지하고'
  return `직전 초안은 ${sentences(text).length}문장, 나이스 ${size}바이트입니다. ${delta} ${goal(key)}로 다시 작성하세요. 원자료에 있는 행동과 과정만 구체화하고 반복·상투적 찬사·불필요한 수식을 빼세요. 각 문장은 명사형과 마침표로 맺고 본문만 출력하세요.`
}

const style = {
  hoonify:
    '첫 구절부터 실제 행동을 적으세요. 주어진 표현을 베끼지 말고, 한 문장 안에서는 동작을 자연스럽게 이어 마지막에만 종결하세요.',
  opengateway:
    '관찰 기록의 구체적 행동과 과정이 잘 드러나게 담백한 교사 문체로 작성하고, 목표 분량과 문장 수를 정확히 맞추세요.',
  bedrock:
    '관찰 근거와 부합하는 서술만 남긴 뒤, 문장마다 초점과 서술어가 겹치지 않는지 확인하세요. 분석 과정은 출력하지 마세요.',
  vertex: '관찰의 핵심을 살리되 개별 학생의 수행 과정이 읽히도록 자연스럽게 구성하세요.',
}

// Remove only the stock guide and the generated length field. Never replace a level or note.
export function recordTurn(turn, key, provider) {
  const base = turn.system
    .replace(
      /^ *(?:- (?:매우 짧게\/짧게\/보통|매우 짧게|짧게|보통|길게|매우 길게): .*|\[분량 가이드\]|3\. 분량 가이드:)\n?/gm,
      '',
    )
    .replace('[필수 평가 요소]', '[관찰 근거가 있을 때만 반영할 요소]')
    .trimEnd()
  const limit = goal(key)
  const system = [
    base,
    key.kind === 'behavior' && key.grade
      ? `초등학교 ${key.grade}학년. ${emphasis.behavior}`
      : emphasis[key.kind],
    style[provider],
    '이름과 번호, 근거 없는 사건·성과·수치, 돋보임·인상적임 같은 상투적 찬사는 쓰지 마세요. 주어를 생략하고 각 문장을 ~함. ~임. ~음. 등 명사형과 마침표로 끝내세요.',
    `최종 분량: ${limit}. 한글은 3바이트, 공백과 마침표는 1바이트입니다.`,
  ].join('\n')
  const text = turn.text.replace(
    /^- 요청된 분량 수준: (매우 짧게|짧게|보통|길게|매우 길게)(?: \([\d~]+문장, \d+자 (?:안팎|이내)\))?$/m,
    `- 요청된 분량 수준: $1 (${limit})`,
  )
  return { ...turn, system, text }
}

// Only the same provider can see its rejected draft.
export async function checkedDraft(key, turn, generate) {
  const first = await generate(turn)
  if (!key || !first.text) return first
  const text = cleanDraft(first.text)
  if (fits(key, text)) return { ...first, text }
  if (!text) return { invalid: true }
  const next = await generate({
    ...turn,
    text: `${turn.text}\n\n직전 초안: ${text}\n${correction(key, text)}`,
  })
  if (!next.text) return next
  const revised = cleanDraft(next.text)
  return fits(key, revised) ? { ...next, text: revised } : { invalid: true }
}
