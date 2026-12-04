/**
 * 똑딱업무 > 생기부 > 유사도 검사: which students' texts read alike. Everything is counted
 * on this device, without the AI: two texts are alike by the share of their letters that
 * sit in a run of SHINGLE or more letters found in both (spaces and marks left out), and
 * those runs are what the page marks.
 */
export interface Entry {
  name: string
  text: string
  /** the student this text belongs to, when it was written here */
  id?: string
}

/** letters in a row that must match before it counts as the same wording */
export const SHINGLE = 6
/** shorter texts say too little to compare */
export const MIN_LETTERS = 12

export interface Pair {
  a: number
  b: number
  /** 0..100: the share of both texts' letters that are in shared runs */
  percent: number
}

interface Prepared {
  /** the text's letters and digits, lower case, nothing else */
  letters: string
  /** where each of them is in the text */
  at: number[]
  grams: Set<string>
}

const LETTER = /[\p{L}\p{N}]/u

function prepare(text: string): Prepared {
  let letters = ''
  const at: number[] = []
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]
    if (!LETTER.test(ch)) continue
    letters += ch.toLowerCase()
    at.push(i)
  }
  const grams = new Set<string>()
  for (let i = 0; i + SHINGLE <= letters.length; i++) grams.add(letters.slice(i, i + SHINGLE))
  return { letters, at, grams }
}

/** which letters of one text are inside a run the other text has too */
function covered(self: Prepared, other: Prepared): boolean[] {
  const hit = new Array<boolean>(self.letters.length).fill(false)
  for (let i = 0; i + SHINGLE <= self.letters.length; i++) {
    if (!other.grams.has(self.letters.slice(i, i + SHINGLE))) continue
    for (let j = i; j < i + SHINGLE; j++) hit[j] = true
  }
  return hit
}

const count = (hit: boolean[]): number => hit.reduce((n, h) => n + (h ? 1 : 0), 0)

function percentOf(a: Prepared, b: Prepared): number {
  const total = a.letters.length + b.letters.length
  if (a.letters.length < MIN_LETTERS || b.letters.length < MIN_LETTERS) return 0
  return Math.round(((count(covered(a, b)) + count(covered(b, a))) / total) * 100)
}

/** how alike two texts are, 0..100 */
export const similarity = (a: string, b: string): number => percentOf(prepare(a), prepare(b))

/**
 * A rewording that hands the text back in the same words (the built-in 2B model does now and
 * then, at temperature 0 every time for that text): it is not counted as reworded.
 */
export function sameWording(before: string, after: string): boolean {
  const squeeze = (s: string): string => s.replace(/\s+/g, '')
  return squeeze(before) === squeeze(after) || similarity(before, after) >= 95
}

export const NOT_REWORDED = 'AI가 같은 글을 그대로 돌려줘 표현을 바꾸지 못했어요. 직접 고쳐 주세요.'

/** every pair of entries at or over the floor, the most alike first */
export function similarPairs(entries: readonly Entry[], floor: number): Pair[] {
  const prepared = entries.map((e) => prepare(e.text))
  const pairs: Pair[] = []
  for (let a = 0; a < prepared.length; a++) {
    for (let b = a + 1; b < prepared.length; b++) {
      const percent = percentOf(prepared[a], prepared[b])
      if (percent >= floor) pairs.push({ a, b, percent })
    }
  }
  return pairs.sort((x, y) => y.percent - x.percent || x.a - y.a || x.b - y.b)
}

export interface Piece {
  text: string
  shared: boolean
}

/** a text cut into pieces, the wording it shares with the other text marked */
export function sharedPieces(text: string, other: string): Piece[] {
  const self = prepare(text)
  const hit = covered(self, prepare(other))
  const mark = new Array<boolean>(text.length).fill(false)
  for (let i = 0; i < hit.length; i++) {
    if (!hit[i]) continue
    mark[self.at[i]] = true
    // the spaces and marks between two shared letters belong to the run
    if (i > 0 && hit[i - 1]) for (let k = self.at[i - 1] + 1; k < self.at[i]; k++) mark[k] = true
  }
  const pieces: Piece[] = []
  for (let i = 0; i < text.length; i++) {
    const last = pieces[pieces.length - 1]
    if (last && last.shared === mark[i]) last.text += text[i]
    else pieces.push({ text: text[i], shared: mark[i] })
  }
  return pieces
}

/* ------------------------------------------------------------------ warnings and rewording */

/** from this much on a text is warned about beside the student */
export const WARN_FLOOR = 50

export interface Warning {
  /** the entry it reads most like */
  other: number
  percent: number
  /** how many entries it is alike with */
  count: number
}

/** for each entry that reads like another: the one it is most like, by entry index */
export const warnings = (entries: readonly Entry[], floor: number): Map<number, Warning> =>
  warningsOf(similarPairs(entries, floor))

/** the same, from pairs already counted */
export function warningsOf(pairs: readonly Pair[]): Map<number, Warning> {
  const out = new Map<number, Warning>()
  const note = (self: number, other: number, percent: number): void => {
    const now = out.get(self)
    if (!now) out.set(self, { other, percent, count: 1 })
    else
      out.set(
        self,
        percent > now.percent
          ? { other, percent, count: now.count + 1 }
          : { ...now, count: now.count + 1 },
      )
  }
  for (const p of pairs) {
    note(p.a, p.b, p.percent)
    note(p.b, p.a, p.percent)
  }
  return out
}

/** the wording a text shares with any of the others, longest first, without repeats */
export function sharedPhrases(text: string, others: readonly string[]): string[] {
  const found = new Set<string>()
  for (const other of others) {
    for (const piece of sharedPieces(text, other)) {
      const phrase = piece.text.trim()
      if (piece.shared && phrase) found.add(phrase)
    }
  }
  return [...found].sort((a, b) => b.length - a.length).slice(0, 12)
}

export const REWORD_SYSTEM = [
  '당신은 대한민국 학교생활기록부 문장을 다듬는 교사 보조자입니다.',
  '주어진 글의 내용과 사실은 그대로 두고 표현만 바꿉니다.',
  '',
  '[지킬 것]',
  '1. 글에 있는 활동, 성취, 평가의 내용을 빼거나 새로 지어내지 마십시오. 없는 사실을 더하지 마십시오.',
  "2. '겹치는 표현'으로 준 구절은 그대로 쓰지 말고, 같은 뜻의 다른 낱말과 다른 문장 구성으로 바꾸십시오. 문장의 순서와 첫머리도 바꾸십시오.",
  '3. 문장 끝은 "~함", "~임", "~음", "~됨", "~보임" 같은 학교생활기록부 종결 어미를 쓰십시오. "~입니다", "~해요"는 쓰지 마십시오.',
  '4. 분량은 원래 글과 비슷하게 하고, 원래 글보다 길어지지 않게 하십시오.',
  '5. 학생의 이름이나 번호를 쓰지 마십시오.',
  "6. '#', '**' 같은 기호, 제목, 설명 없이 고친 글만 한 문단으로 출력하십시오.",
].join('\n')

/** the request to reword one text away from the texts it reads like */
export function rewordRequest(text: string, others: readonly string[]): string {
  const phrases = sharedPhrases(text, others)
  return [
    '[고칠 글]',
    text.trim(),
    '',
    '[겹치는 표현] (다른 학생의 글과 같아서 바꿔야 하는 구절)',
    ...(phrases.length ? phrases.map((p) => '- ' + p) : ['- 글 전체의 문장 구성']),
    '',
    '위 글의 내용은 그대로 두고, 겹치는 표현이 남지 않게 표현과 문장 구성을 바꿔 쓰십시오.',
  ].join('\n')
}

/** the same rewording in 똑딱AI's short format (record-core.ts COMPACT_SYSTEM) */
export function compactRewordRequest(
  text: string,
  others: readonly string[],
  variant: number,
): string {
  const phrases = sharedPhrases(text, others)
  return [
    '[표현 바꾸기]',
    '글: ' + text.trim().replace(/\s*\n\s*/g, ' '),
    '겹치는 표현:',
    ...(phrases.length ? phrases.map((p) => '- ' + p) : ['- 글 전체의 문장 구성']),
    '변형: ' + variant,
  ].join('\n')
}

/** the entries to reword so that no pair stays over the floor: the later one of each pair */
export function rewordTargets(entries: readonly Entry[], floor: number): number[] {
  const targets = new Set<number>()
  for (const p of similarPairs(entries, floor)) {
    if (!targets.has(p.a) && !targets.has(p.b)) targets.add(p.b)
  }
  return [...targets].sort((a, b) => a - b)
}
