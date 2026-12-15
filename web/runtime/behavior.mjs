// Web-only behavior drafts. Do not apply these limits to revisions, other lengths or subjects.
export function neisBytes(text) {
  let size = 0
  for (const ch of text) size += ch.codePointAt(0) < 128 ? 1 : 3
  return size
}

export function cleanDraft(text) {
  return text
    .replace(/```[a-z]*/gi, '')
    .replace(/^\s*(?:#+|[-*•·]|\d+[.)])\s*/gm, '')
    .replace(/\*\*|__|`|#/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^["'“‘「]+(.+?)["'”’」]+$/u, '$1')
    .replace(/^(?:초등학교|중학교|고등학교) ?\d+학년(?:의)? /u, '')
    .replace(
      /^(?:(?:(?:이|위|해당|본)\s*)?학생|[Oo○ㅇ]{2,3})(?:은|는|이|의 경우)(?=\s|,|$)\s*,?\s*/u,
      '',
    )
    .trim()
}

export function fits(length, text) {
  if (length === 'medium') {
    const size = neisBytes(text)
    return size >= 150 && size <= 200 && /^[^.!?。！？]+\.$/u.test(text)
  }
  const size = [...text].length
  return size >= 250 && size <= 350
}

const targets = {
  medium: '보통: 나이스 170~195바이트 목표(허용 150~200바이트), 마침표 하나로 끝나는 한 문장',
  long: '길게: 공백 포함 250~350자, 5문장 안팎',
}

export function behaviorTurn(turn, length) {
  const system = turn.system.replace(/^- (?:보통|길게): .*$/gm, '').trimEnd()
  return { ...turn, system: `${system}\n- ${targets[length]}` }
}

// One correction at the same provider. Never propagate the rejected draft to the next one.
export async function checkedDraft(length, turn, generate) {
  const first = await generate(turn)
  if (!length || !first.text) return first
  const text = cleanDraft(first.text)
  if (fits(length, text)) return { ...first, text }
  if (!text) return { invalid: true }
  const measure = length === 'medium' ? `${neisBytes(text)}바이트` : `${[...text].length}자`
  const next = await generate({
    ...turn,
    text: `${turn.text}\n\n직전 초안(${measure}): ${text}\n관찰 사실을 바꾸거나 추가하지 말고 다음 분량으로 다시 작성하세요. ${targets[length]}. 본문만 출력하세요.`,
  })
  if (!next.text) return next
  const revised = cleanDraft(next.text)
  return fits(length, revised) ? { ...next, text: revised } : { invalid: true }
}
