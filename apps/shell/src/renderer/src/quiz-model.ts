/**
 * 특화 기능 > 퀴즈 생성기: the data and rules of the author's ACE QUIZ LAB
 * ported by the author from that app into this one.
 *
 * A quiz is { questions: Question[] }. Five types: 선택형 (four options, the answer is
 * one of them), OX형 (options O and X), 단답형 (no options), 순서 완성형 (the options are
 * the items, the answer the right order as 1-based positions, "2,4,1,3") and 초성퀴즈
 * (the one option is the hint). Blooket CSV and the QuizN template take them as the
 * original exports them.
 */

export type QuestionType =
  'multiple-choice' | 'ox' | 'short-answer' | 'ordering' | 'initial-consonant'

export interface Question {
  id: string
  type: QuestionType
  question: string
  options?: string[]
  answer: string
  explanation?: string
}

export interface QuizData {
  questions: Question[]
}

export type Difficulty = 'easy' | 'medium' | 'hard'

export interface QuizCounts {
  multipleChoice: number
  ox: number
  shortAnswer: number
  ordering: number
  initialConsonant: number
}

export const QUESTION_TYPES: QuestionType[] = [
  'multiple-choice',
  'ox',
  'short-answer',
  'ordering',
  'initial-consonant',
]

/** the original's labels: the list badge, the tab and the QuizN template's type column */
export const TYPE_LABEL: Record<QuestionType, string> = {
  'multiple-choice': '선택형',
  ox: 'OX형',
  'short-answer': '단답형',
  ordering: '순서 완성형',
  'initial-consonant': '초성퀴즈',
}

export const TYPE_TAB: Record<QuestionType, string> = {
  'multiple-choice': '선택',
  ox: 'OX',
  'short-answer': '단답',
  ordering: '순서',
  'initial-consonant': '초성',
}

const QUIZN_TYPE: Record<QuestionType, string> = {
  'multiple-choice': '선택형',
  ox: 'OX형',
  'short-answer': '단답형',
  ordering: '순서완성형',
  'initial-consonant': '초성퀴즈',
}

export const MAX_QUESTIONS = 30

export const totalOf = (c: QuizCounts): number =>
  c.multipleChoice + c.ox + c.shortAnswer + c.ordering + c.initialConsonant

export const DIFFICULTY_LABEL: Record<Difficulty, string> = {
  easy: '쉬움',
  medium: '보통',
  hard: '어려움',
}

export const LANGUAGES: { code: string; label: string; name: string }[] = [
  { code: 'ko', label: '한국어', name: 'Korean' },
  { code: 'en', label: 'English', name: 'English' },
  { code: 'ja', label: '日本語', name: 'Japanese' },
  { code: 'zh', label: '中文', name: 'Simplified Chinese' },
  { code: 'ru', label: 'Русский', name: 'Russian' },
  { code: 'vi', label: 'Tiếng Việt', name: 'Vietnamese' },
]

const CHOSUNG = 'ㄱㄲㄴㄷㄸㄹㅁㅂㅃㅅㅆㅇㅈㅉㅊㅋㅌㅍㅎ'

/** the initial consonants of a Hangul word ("엽록소" → "ㅇㄹㅅ"); other characters stay */
export function chosungOf(word: string): string {
  let out = ''
  for (const ch of word) {
    const code = ch.codePointAt(0) ?? 0
    out += code >= 0xac00 && code <= 0xd7a3 ? CHOSUNG[Math.floor((code - 0xac00) / 588)] : ch
  }
  return out
}

let idSeed = 0
export const newId = (): string => Date.now().toString(36) + '-' + (idSeed++).toString(36)

const clean = (v: unknown): string =>
  typeof v === 'string' ? v.trim() : typeof v === 'number' ? String(v) : ''

/** "2, 4,1 ,3" → [2,4,1,3] when it is a full ordering of n items, else null */
export function orderOf(answer: string, n: number): number[] | null {
  const parts = answer
    .split(/[,\s→>-]+/)
    .filter(Boolean)
    .map((p) => Number(p))
  if (parts.length !== n || parts.some((p) => !Number.isInteger(p) || p < 1 || p > n)) return null
  return new Set(parts).size === n ? parts : null
}

/**
 * One question as the AI wrote it, made usable, or null when it cannot be: a 선택형 gets
 * its answer as one of its options (a number names an option), an OX answer is O or X, a
 * 순서 완성형 answer is a full ordering of its items, and a 초성퀴즈 hint is computed from
 * the answer so it always matches.
 */
export function normalizeQuestion(raw: unknown): Question | null {
  const q = (raw ?? {}) as Record<string, unknown>
  const type = QUESTION_TYPES.includes(q.type as QuestionType) ? (q.type as QuestionType) : null
  const question = clean(q.question)
  let answer = clean(q.answer)
  const explanation = clean(q.explanation)
  if (!type || !question) return null
  const options = Array.isArray(q.options) ? q.options.map(clean).filter(Boolean) : []
  const id = clean(q.id) || newId()
  const base = { id, type, question, explanation: explanation || undefined }
  switch (type) {
    case 'multiple-choice': {
      if (options.length < 2) return null
      const byNumber = /^\d+$/.test(answer) ? options[Number(answer) - 1] : undefined
      const match =
        options.find((o) => o === answer) ??
        byNumber ??
        options.find((o) => o.toLowerCase() === answer.toLowerCase())
      if (!match) return null
      return { ...base, options: options.slice(0, 4), answer: match }
    }
    case 'ox': {
      const a = answer.toUpperCase()
      answer =
        a.startsWith('O') || a === '참' || a === 'TRUE' || a === '1' || answer === '○'
          ? 'O'
          : a.startsWith('X') || a === '거짓' || a === 'FALSE' || answer === '×'
            ? 'X'
            : ''
      if (!answer) return null
      return { ...base, options: ['O', 'X'], answer }
    }
    case 'short-answer':
      if (!answer) return null
      return { ...base, answer }
    case 'ordering': {
      if (options.length < 2) return null
      let order = orderOf(answer, options.length)
      if (!order) {
        // the answer may list the items themselves in the right order
        const items = answer.split(/\s*(?:→|->|,|>)\s*/).filter(Boolean)
        const idx = items.map((it) => options.indexOf(it) + 1)
        if (
          idx.length === options.length &&
          idx.every((i) => i > 0) &&
          new Set(idx).size === idx.length
        )
          order = idx
      }
      if (!order) return null
      return { ...base, options, answer: order.join(',') }
    }
    case 'initial-consonant':
      if (!answer) return null
      return { ...base, options: [chosungOf(answer)], answer }
  }
}

/** the questions of an AI reply: the first JSON object in it, normalized */
export function parseQuizReply(reply: string): QuizData {
  const start = reply.indexOf('{')
  const end = reply.lastIndexOf('}')
  if (start < 0 || end <= start) throw new Error('AI 답에서 문제를 찾지 못했어요. 다시 해 주세요.')
  let data: unknown
  try {
    data = JSON.parse(reply.slice(start, end + 1))
  } catch {
    throw new Error('AI 답을 읽지 못했어요. 다시 해 주세요.')
  }
  const list = (data as { questions?: unknown }).questions
  if (!Array.isArray(list)) throw new Error('AI 답에서 문제를 찾지 못했어요. 다시 해 주세요.')
  const questions = list.map(normalizeQuestion).filter((q): q is Question => q !== null)
  if (questions.length === 0) throw new Error('AI가 제공된 내용으로 문제를 만들지 못했어요.')
  return { questions }
}

const DIFFICULTY_TEXT: Record<Difficulty, string> = {
  easy: '쉬움: 본문에 그대로 나온 사실을 묻는다. 보기의 오답은 뚜렷하게 다르다.',
  medium: '보통: 본문의 내용을 이해해야 풀 수 있다. 오답 보기는 그럴듯하게 만든다.',
  hard: '어려움: 여러 문장을 연결하거나 적용해야 풀 수 있다. 오답 보기는 헷갈리게 만든다.',
}

export function generationPrompt(counts: QuizCounts, difficulty: Difficulty): string {
  const want = [
    ['multiple-choice', counts.multipleChoice],
    ['ox', counts.ox],
    ['short-answer', counts.shortAnswer],
    ['ordering', counts.ordering],
    ['initial-consonant', counts.initialConsonant],
  ]
    .filter(([, n]) => Number(n) > 0)
    .map(([t, n]) => '- ' + t + ': ' + n + '문제')
    .join('\n')
  return [
    '너는 학교 선생님을 돕는 퀴즈 출제자다. 사용자가 준 학습 자료의 내용만으로 퀴즈를 만들어 JSON 하나로만 답한다.',
    '만들 문제 수(유형별로 정확히 이만큼):',
    want,
    '난이도 ' + DIFFICULTY_TEXT[difficulty],
    '형식: {"questions":[{"type":"유형","question":"질문","options":["..."],"answer":"정답","explanation":"해설"}]}',
    '유형별 규칙(퀴즈앤 엑셀 업로드 규격 준수):',
    '- 모든 question은 공백 포함 150자 이내로 간결하게 쓴다.',
    '- multiple-choice: options는 보기 4개(각 30자 이내). answer는 정답 보기의 글자 그대로.',
    '- ox: options는 ["O","X"]. question은 참이나 거짓을 판단할 문장. answer는 "O" 또는 "X".',
    '- short-answer: options를 넣지 않는다. answer는 15자 이내의 한두 낱말.',
    '- ordering: options는 순서를 맞출 항목 정확히 4개(각 15자 이내)를 섞은 순서로 넣는다. answer는 올바른 순서대로 options의 번호(1~4)를 쉼표로 잇는다. 예: "2,4,1,3".',
    '- initial-consonant: answer는 본문에 나온 15자 이내 한글 낱말 하나. options에는 그 낱말의 초성을 하나 넣는다(예: 엽록소 → ["ㅇㄹㅅ"]). question은 그 낱말을 설명한다.',
    '모든 문제에 한두 문장의 explanation을 쓴다. 같은 내용을 두 번 묻지 않는다.',
    '자료가 한국어가 아니어도 문제는 한국어로 쓴다.',
    '설명, 머리말, 코드 블록 없이 JSON만 출력한다.',
  ].join('\n')
}

export function translationPrompt(language: string): string {
  return [
    '너는 퀴즈 번역가다. 사용자가 준 퀴즈 JSON의 question, options, answer, explanation을 ' +
      language +
      '로 번역해 같은 모양의 JSON 하나로만 답한다.',
    '규칙: id와 type은 그대로 둔다. ox의 options와 answer("O","X")는 바꾸지 않는다. ordering의 answer(번호 목록)는 바꾸지 않고 options의 순서도 그대로 둔다.',
    'multiple-choice의 answer는 번역한 options 가운데 하나와 글자가 같아야 한다. initial-consonant는 answer만 번역하고 options는 그대로 둔다.',
    '설명이나 코드 블록 없이 JSON만 출력한다.',
  ].join('\n')
}

/** a translated quiz back in the original's ids and order; a question the reply lost stays as it was */
export function mergeTranslation(original: QuizData, reply: string): QuizData {
  const start = reply.indexOf('{')
  const end = reply.lastIndexOf('}')
  const data = JSON.parse(reply.slice(start, end + 1)) as { questions?: unknown[] }
  const byId = new Map<string, Record<string, unknown>>()
  for (const q of data.questions ?? []) {
    const r = (q ?? {}) as Record<string, unknown>
    if (typeof r.id === 'string') byId.set(r.id, r)
  }
  return {
    questions: original.questions.map((q) => {
      const t = byId.get(q.id)
      if (!t) return q
      const options = Array.isArray(t.options) ? t.options.map(clean) : q.options
      const out: Question = {
        ...q,
        question: clean(t.question) || q.question,
        explanation: clean(t.explanation) || q.explanation,
      }
      if (q.type === 'multiple-choice' && options && options.length === q.options?.length) {
        const answer = clean(t.answer)
        out.options = options
        out.answer = options.includes(answer)
          ? answer
          : (options[q.options.indexOf(q.answer)] ?? answer)
      } else if (q.type === 'short-answer' || q.type === 'initial-consonant') {
        out.answer = clean(t.answer) || q.answer
      } else if (q.type === 'ordering' && options && options.length === q.options?.length) {
        out.options = options
      }
      return out
    }),
  }
}

/** what a learner's answer is checked against, and how the right answer reads */
export function answerText(q: Question): string {
  if (q.type === 'ordering' && q.options) {
    const order = orderOf(q.answer, q.options.length)
    if (order) return order.map((i) => q.options![i - 1]).join(' → ')
  }
  return q.answer
}

export function isCorrect(q: Question, given: string | string[]): boolean {
  if (q.type === 'ordering') {
    const order = q.options ? orderOf(q.answer, q.options.length) : null
    return !!order && JSON.stringify(given) === JSON.stringify(order.map((i) => q.options![i - 1]))
  }
  const g = String(given)
  if (q.type === 'short-answer' || q.type === 'initial-consonant') {
    const flat = (s: string) => s.replace(/\s+/g, '').toLowerCase()
    return flat(g) === flat(q.answer)
  }
  return g === q.answer
}

/** Blooket's import CSV, as the original writes it: 선택형 and OX only, 20 seconds each */
export function blooketCsv(data: QuizData): string {
  const cell = (v: unknown) => {
    const t = v == null ? '' : String(v)
    return t.includes('"') || t.includes(',') || t.includes('\n')
      ? '"' + t.replace(/"/g, '""') + '"'
      : t
  }
  const rows: unknown[][] = [
    ['Blooket Import Template', '', '', '', '', '', '', ''],
    [
      'Question #',
      'Question Text',
      'Answer 1',
      'Answer 2',
      'Answer 3 (Optional)',
      'Answer 4 (Optional)',
      'Time Limit (sec)',
      'Correct Answer(s)',
    ],
  ]
  data.questions
    .filter((q) => q.type === 'multiple-choice' || q.type === 'ox')
    .forEach((q, i) => {
      const opts = [...(q.options ?? (q.type === 'ox' ? ['O', 'X'] : []))]
      while (opts.length < 4) opts.push('')
      const at = opts.findIndex((o) => o.trim().toLowerCase() === q.answer.trim().toLowerCase()) + 1
      rows.push([i + 1, q.question, opts[0], opts[1], opts[2], opts[3], 20, at > 0 ? at : ''])
    })
  return '\uFEFF' + rows.map((r) => r.map(cell).join(',')).join('\n')
}

/** Strip XML-illegal control characters and flatten newlines for single-cell Excel values. */
function cleanExcelText(text: string): string {
  let out = ''
  for (const ch of text) {
    const code = ch.codePointAt(0) ?? 0
    if (code >= 0x20 || code === 0x09 || code === 0x0a || code === 0x0d) out += ch
  }
  return out
    .replace(/\r?\n+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

function fitLength(text: string, maxChars: number): string {
  const cleaned = cleanExcelText(text)
  const chars = [...cleaned]
  return chars.length > maxChars ? chars.slice(0, maxChars).join('').trimEnd() : cleaned
}

/**
 * One row of QuizN's Sample_makeshow_ko.xlsx upload template (columns B to K from row 22):
 * question <= 150 chars, multiple-choice options <= 30 chars, ordering options <= 15 chars,
 * short-answer / initial-consonant hint & answer <= 15 chars.
 */
export function quiznRow(q: Question): (string | number)[] {
  const question = fitLength(q.question, 150)
  let opts: string[] = []
  let answer = cleanExcelText(q.answer)
  switch (q.type) {
    case 'multiple-choice': {
      const rawOpts = (q.options ?? []).slice(0, 4).map((o) => cleanExcelText(o))
      const rawAns = cleanExcelText(q.answer)
      let at = rawOpts.findIndex((o) => o === rawAns)
      if (at < 0) at = rawOpts.findIndex((o) => o.toLowerCase() === rawAns.toLowerCase())
      if (at < 0 && /^[1-4]$/.test(rawAns)) at = Number(rawAns) - 1
      opts = rawOpts.map((o) => fitLength(o, 30))
      answer = at >= 0 && at < opts.length ? String(at + 1) : ''
      break
    }
    case 'ox': {
      opts = ['O', 'X']
      const upper = answer.toUpperCase()
      answer =
        upper.startsWith('O') ||
        upper === '참' ||
        upper === 'TRUE' ||
        upper === '1' ||
        answer === '○'
          ? 'O'
          : upper.startsWith('X') || upper === '거짓' || upper === 'FALSE' || answer === '×'
            ? 'X'
            : ''
      break
    }
    case 'short-answer': {
      opts = []
      answer = fitLength(answer, 15)
      break
    }
    case 'ordering': {
      const rawOpts = (q.options ?? []).slice(0, 4)
      opts = rawOpts.map((o) => fitLength(o, 15))
      const order = orderOf(answer, opts.length)
      answer = order ? order.join(',') : answer.replace(/\s+/g, '')
      break
    }
    case 'initial-consonant': {
      answer = fitLength(answer, 15)
      const hint = q.options?.[0] ? cleanExcelText(q.options[0]) : chosungOf(answer)
      opts = [fitLength(hint || chosungOf(answer), 15)]
      break
    }
  }
  return [
    QUIZN_TYPE[q.type],
    question,
    opts[0] ?? '',
    opts[1] ?? '',
    opts[2] ?? '',
    opts[3] ?? '',
    20,
    answer,
    'On',
    'Off',
  ]
}

const xmlEscape = (s: string) =>
  s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')

const xmlUnescape = (s: string) =>
  s
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&gt;/g, '>')
    .replace(/&lt;/g, '<')
    .replace(/&amp;/g, '&')

/**
 * The template's sheet XML with the questions written into rows 22 on (inlineStr fallback).
 * Each cell keeps its style attribute, so the template's look, checks and pictures stay intact.
 */
export function fillQuiznSheet(sheetXml: string, data: QuizData): string {
  const cols = 'BCDEFGHIJK'
  let xml = sheetXml
  data.questions.slice(0, 100).forEach((q, i) => {
    const r = 22 + i
    quiznRow(q).forEach((value, c) => {
      const ref = cols[c] + r
      const cell = new RegExp('<c r="' + ref + '"([^>]*?)(?:/>|>[\\s\\S]*?</c>)')
      const m = xml.match(cell)
      if (!m) return
      const style = (m[1].match(/ s="\d+"/) ?? [''])[0]
      const out =
        typeof value === 'number'
          ? '<c r="' + ref + '"' + style + '><v>' + value + '</v></c>'
          : value === ''
            ? '<c r="' + ref + '"' + style + '/>'
            : '<c r="' +
              ref +
              '"' +
              style +
              ' t="inlineStr"><is><t xml:space="preserve">' +
              xmlEscape(value) +
              '</t></is></c>'
      xml = xml.replace(m[0], out)
    })
  })
  return xml
}

/**
 * Fill QuizN's sheet1.xml and sharedStrings.xml using Excel-standard shared strings (t="s")
 * and numeric cells (<v>N</v>), matching Sample_makeshow_ko.xlsx byte-for-byte above row 22.
 */
export function fillQuiznWorkbookXml(
  sheetXml: string,
  sharedStringsXml: string,
  data: QuizData,
): { sheetXml: string; sharedStringsXml: string } {
  const existingEntries = [...sharedStringsXml.matchAll(/<si>[\s\S]*?<\/si>/g)]
  const indexByText = new Map<string, number>()
  existingEntries.forEach((m, idx) => {
    // Only reuse plain single-<t> entries (skip rich-text <r> entries).
    const plain = /^<si><t(?:\s+[^>]*)?>([\s\S]*?)<\/t>(?:<phoneticPr[^>]*\/>)?<\/si>$/.exec(m[0])
    if (plain) {
      const text = xmlUnescape(plain[1])
      if (!indexByText.has(text)) indexByText.set(text, idx)
    }
  })

  let nextIdx = existingEntries.length
  const appended: string[] = []
  let addedUses = 0

  const intern = (text: string): number => {
    addedUses++
    const found = indexByText.get(text)
    if (found !== undefined) return found
    const idx = nextIdx++
    indexByText.set(text, idx)
    appended.push('<si><t xml:space="preserve">' + xmlEscape(text) + '</t></si>')
    return idx
  }

  const cols = 'BCDEFGHIJK'
  let xml = sheetXml
  data.questions.slice(0, 100).forEach((q, i) => {
    const r = 22 + i
    quiznRow(q).forEach((value, c) => {
      const ref = cols[c] + r
      const cell = new RegExp('<c r="' + ref + '"([^>]*?)(?:/>|>[\\s\\S]*?</c>)')
      const m = xml.match(cell)
      if (!m) return
      const style = (m[1].match(/ s="\d+"/) ?? [''])[0]
      let out: string
      if (typeof value === 'number') {
        out = '<c r="' + ref + '"' + style + '><v>' + value + '</v></c>'
      } else if (value === '') {
        out = '<c r="' + ref + '"' + style + '/>'
      } else if (c === 7 && q.type === 'multiple-choice' && /^[1-4]$/.test(value)) {
        // Store single-choice answer index (1..4) as numeric cell, matching Excel input.
        out = '<c r="' + ref + '"' + style + '><v>' + value + '</v></c>'
      } else {
        const sstIdx = intern(value)
        out = '<c r="' + ref + '"' + style + ' t="s"><v>' + sstIdx + '</v></c>'
      }
      xml = xml.replace(m[0], out)
    })
  })

  let sst = sharedStringsXml
  if (appended.length > 0) {
    sst = sst.replace('</sst>', appended.join('') + '</sst>')
  }
  const prevCount = Number(/count="(\d+)"/.exec(sst)?.[1] ?? existingEntries.length)
  const newCount = prevCount + addedUses
  const newUnique = nextIdx
  sst = sst
    .replace(/count="\d+"/, 'count="' + newCount + '"')
    .replace(/uniqueCount="\d+"/, 'uniqueCount="' + newUnique + '"')

  return { sheetXml: xml, sharedStringsXml: sst }
}

/**
 * One row of Blooket's Blooket_Spreadsheet_Import_Template.xlsx (columns B to H from row 3):
 * Question Text, Answer 1..4, Time Limit (20), Correct Answer # (1..4).
 */
export function blooketRow(q: Question): (string | number)[] {
  const rawOpts =
    q.type === 'ox' ? ['O', 'X'] : (q.options ?? []).slice(0, 4).map((o) => cleanExcelText(o))
  const rawAns = cleanExcelText(q.answer)
  let at = rawOpts.findIndex((o) => o === rawAns)
  if (at < 0) at = rawOpts.findIndex((o) => o.toLowerCase() === rawAns.toLowerCase())
  if (at < 0 && q.type === 'multiple-choice' && /^[1-4]$/.test(rawAns)) at = Number(rawAns) - 1
  if (at < 0 && q.type === 'ox') {
    const u = rawAns.toUpperCase()
    if (u.startsWith('O') || u === '참' || u === 'TRUE' || u === '1' || rawAns === '○') at = 0
    else if (u.startsWith('X') || u === '거짓' || u === 'FALSE' || rawAns === '×') at = 1
  }
  const answerNum = at >= 0 && at < rawOpts.length ? at + 1 : ''
  return [
    cleanExcelText(q.question),
    rawOpts[0] ?? '',
    rawOpts[1] ?? '',
    rawOpts[2] ?? '',
    rawOpts[3] ?? '',
    20,
    answerNum,
  ]
}

/**
 * Fill Blooket's official spreadsheet template (sheet1.xml + sharedStrings.xml) from row 3
 * using Excel-standard shared strings (t="s") and numeric cells. Sample rows 3 and 4 are
 * always overwritten or cleared so leftover sample questions are never exported.
 */
export function fillBlooketWorkbookXml(
  sheetXml: string,
  sharedStringsXml: string,
  data: QuizData,
): { sheetXml: string; sharedStringsXml: string } {
  const existingEntries = [...sharedStringsXml.matchAll(/<si>[\s\S]*?<\/si>/g)]
  const indexByText = new Map<string, number>()
  existingEntries.forEach((m, idx) => {
    const plain = /^<si><t(?:\s+[^>]*)?>([\s\S]*?)<\/t>(?:<phoneticPr[^>]*\/>)?<\/si>$/.exec(m[0])
    if (plain) {
      const text = xmlUnescape(plain[1])
      if (!indexByText.has(text)) indexByText.set(text, idx)
    }
  })

  let nextIdx = existingEntries.length
  const appended: string[] = []
  let addedUses = 0

  const intern = (text: string): number => {
    addedUses++
    const found = indexByText.get(text)
    if (found !== undefined) return found
    const idx = nextIdx++
    indexByText.set(text, idx)
    appended.push('<si><t xml:space="preserve">' + xmlEscape(text) + '</t></si>')
    return idx
  }

  const eligible = data.questions
    .filter((q) => q.type === 'multiple-choice' || q.type === 'ox')
    .slice(0, 1000)
  const cols = 'BCDEFGH'
  let xml = sheetXml
  const totalRowsToTouch = Math.max(eligible.length, 2)

  for (let i = 0; i < totalRowsToTouch; i++) {
    const r = 3 + i
    const values = i < eligible.length ? blooketRow(eligible[i]) : ['', '', '', '', '', '', '']
    values.forEach((value, c) => {
      const ref = cols[c] + r
      const cell = new RegExp('<c r="' + ref + '"([^>]*?)(?:/>|>[\\s\\S]*?</c>)')
      const m = xml.match(cell)
      if (!m) return
      const style = (m[1].match(/ s="\d+"/) ?? [''])[0]
      let out: string
      if (typeof value === 'number') {
        out = '<c r="' + ref + '"' + style + '><v>' + value + '</v></c>'
      } else if (value === '') {
        out = '<c r="' + ref + '"' + style + '/>'
      } else {
        const sstIdx = intern(value)
        out = '<c r="' + ref + '"' + style + ' t="s"><v>' + sstIdx + '</v></c>'
      }
      xml = xml.replace(m[0], out)
    })
  }

  let sst = sharedStringsXml
  if (appended.length > 0) {
    sst = sst.replace('</sst>', appended.join('') + '</sst>')
  }
  const prevCount = Number(/count="(\d+)"/.exec(sst)?.[1] ?? existingEntries.length)
  const newCount = prevCount + addedUses
  const newUnique = nextIdx
  sst = sst
    .replace(/count="\d+"/, 'count="' + newCount + '"')
    .replace(/uniqueCount="\d+"/, 'uniqueCount="' + newUnique + '"')

  return { sheetXml: xml, sharedStringsXml: sst }
}

/**
 * The counts in parts of at most `per` questions, each type's count kept. The built-in AI
 * answers at most about 1,000 tokens: five questions with explanations in one JSON reply were
 * cut off and could not be read, so on it a quiz is asked for a few questions at a time.
 */
export function splitCounts(counts: QuizCounts, per: number): QuizCounts[] {
  const keys: (keyof QuizCounts)[] = [
    'multipleChoice',
    'ox',
    'shortAnswer',
    'ordering',
    'initialConsonant',
  ]
  const queue = keys.flatMap((key) => Array.from({ length: counts[key] }, () => key))
  const parts: QuizCounts[] = []
  for (let i = 0; i < queue.length; i += Math.max(1, per)) {
    const part: QuizCounts = {
      multipleChoice: 0,
      ox: 0,
      shortAnswer: 0,
      ordering: 0,
      initialConsonant: 0,
    }
    for (const key of queue.slice(i, i + Math.max(1, per))) part[key] += 1
    parts.push(part)
  }
  return parts
}

/** the parts' questions as one quiz: a question asked twice is kept once, every id its own */
export function joinQuizParts(parts: QuizData[]): QuizData {
  const seen = new Set<string>()
  const ids = new Set<string>()
  const questions: Question[] = []
  for (const part of parts) {
    for (const q of part.questions) {
      const key = q.type + '|' + q.question.replace(/\s+/g, '')
      if (seen.has(key)) continue
      seen.add(key)
      const id = ids.has(q.id) ? newId() : q.id
      ids.add(id)
      questions.push(id === q.id ? q : { ...q, id })
    }
  }
  return { questions }
}
