// Pure shared policy for new web drafts. Byte ranges include punctuation and spaces.
const range = (min, max, from, to = from) => ({ min, max, from, to })
const single = {
  'very-short': range(45, 85, 1),
  short: range(90, 125, 1),
  medium: range(130, 175, 1),
}
const targets = {
  subject: { ...single, long: range(480, 760, 1), 'very-long': range(850, 1150, 4, 5) },
  elementary: { ...single, long: range(350, 520, 1), 'very-long': range(580, 800, 3, 4) },
  activity: { ...single, long: range(620, 900, 4), 'very-long': range(950, 1200, 5) },
  behavior: {
    'very-short': range(180, 290, 1, 2),
    short: range(380, 550, 2, 3),
    medium: range(700, 800, 3, 4),
    long: range(900, 1150, 4, 5),
    'very-long': range(1160, 1300, 5, 6),
  },
}
export function target({ kind, length, area }) {
  if (
    typeof kind !== 'string' ||
    typeof length !== 'string' ||
    !Object.hasOwn(targets, kind) ||
    !Object.hasOwn(targets[kind], length)
  )
    throw new RangeError('Invalid draft target')
  const rule = targets[kind][length]
  if (
    kind === 'activity' &&
    length === 'long' &&
    (area === '동아리활동' || area === '자율·자치활동 및 동아리활동')
  )
    return range(rule.min, rule.max, 1)
  return rule
}
export function neisBytes(text) {
  let size = 0
  for (const ch of text) size += ch.codePointAt(0) < 128 ? 1 : 3
  return size
}

export function cleanDraft(text) {
  return text
    .replace(/```[a-z]*/gi, '')
    .replace(/^\s*(?:#+|[-*•·]|\d+[.)](?=\s))\s*/gm, '')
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

// Dots within numeric values or dates are not sentence boundaries.
export function sentences(text) {
  const parts = text.split(/(?<!\d)\.|\.(?!\s*\d)|[!?。！？]/u).map((s) => s.trim())
  if (parts.at(-1) === '') parts.pop()
  return parts
}

export function fits(key, text) {
  const { min, max, from, to } = target(key)
  const size = neisBytes(text)
  if (size < min || size > max || !text.endsWith('.') || /[!?。！？]/u.test(text)) return false
  const parts = sentences(text)
  if (parts.length < from || parts.length > to || new Set(parts).size !== parts.length) return false
  if (/돋보[이인임]|두드러짐|인상적|눈에 띄는|빛을 발함|\d+\s*(?:바이트|자)\s*\)?\.$/u.test(text))
    return false
  if (parts.some((s) => !s || /(?:다|요)$/u.test(s))) return false
  // Korean nominal endings share the final consonant mieum (including e.g. 씀, 키움, 살핌).
  const nominal = parts.filter((s) => {
    const last = s.charCodeAt(s.length - 1)
    return last >= 0xac00 && last <= 0xd7a3 && (last - 0xac00) % 28 === 16
  })
  return nominal.length * 5 >= parts.length * 4
}
