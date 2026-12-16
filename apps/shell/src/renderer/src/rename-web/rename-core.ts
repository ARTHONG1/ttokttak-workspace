/**
 * 똑딱파일명 (light web page /ttokrename): the name rules, all in the browser.
 *
 * The files themselves are never read here; only their names. Before names go to the AI,
 * numbers that can identify a person (phone, resident number, e-mail, long digit runs) are
 * swapped for tokens such as <전화1>, and swapped back in the answer.
 */

export interface SplitName {
  stem: string
  /** with its dot (".pdf"), or "" */
  ext: string
}

/** the extension is the part after the last dot, when it looks like one (no spaces) */
export function splitName(name: string): SplitName {
  const dot = name.lastIndexOf('.')
  if (dot <= 0 || dot === name.length - 1) return { stem: name, ext: '' }
  const ext = name.slice(dot)
  if (/\s/.test(ext)) return { stem: name, ext: '' }
  return { stem: name.slice(0, dot), ext }
}

/** system files a collected folder often carries; they are left out */
export function isJunkFile(name: string): boolean {
  return /^(\.ds_store|thumbs\.db|desktop\.ini|\._.*)$/i.test(name)
}

// ---------------------------------------------------------------- masking

export interface MaskTable {
  selected?: ReadonlyMap<string, string>
  index?: Map<string, string[]>
  invalid?: boolean
  invalidSource?: string
  /** token → original */
  byToken: Map<string, string>
  /** original → token */
  byValue: Map<string, string>
  counts: Record<string, number>
}

export function newMaskTable(selected?: ReadonlyMap<string, string>): MaskTable {
  const index = new Map<string, string[]>()
  if (selected)
    for (const value of selected.keys()) {
      const list = index.get(value[0]) ?? []
      list.push(value)
      index.set(value[0], list)
    }
  return { selected, index, byToken: new Map(), byValue: new Map(), counts: {} }
}

const MASKS: Array<{ label: string; pattern: RegExp }> = [
  { label: '주민', pattern: /(?<!\d)\d{6}\s*[-._ ]\s*[1-8]\d{6}(?!\d)/g },
  { label: '전화', pattern: /(?<!\d)0\d{1,2}[-._\s]?\d{3,4}[-._\s]?\d{4}(?!\d)/g },
  { label: '번호', pattern: /(?<!\d)\d{9,}(?!\d)/g },
  { label: '이메일', pattern: /[A-Za-z0-9.%+_-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g },
]

export const reserved = /<(?:이메일|주민|전화|번호|이름|학번|학교|직접)\d*/

/** Match only original text. Never run another substitution inside a generated token. */
export function maskStem(
  input: string,
  table: MaskTable,
  aliases?: ReadonlyMap<string, string>,
): string {
  const stem = input.normalize('NFC')
  let invalid = reserved.test(stem)
  const spans: { start: number; end: number; label: string }[] = []
  for (const { label, pattern } of MASKS) {
    for (const m of stem.matchAll(pattern)) {
      let start = m.index!
      if (label === '이메일') {
        // Keep an adjacent phone or ID separate from the local part of the address.
        for (const span of spans)
          if (
            span.end >= start &&
            span.end < m.index! + m[0].indexOf('@') &&
            stem[span.end] === '_'
          )
            start = span.end + 1
        while (stem[start] === '_') start++
      }
      spans.push({ start, end: m.index! + m[0].length, label })
    }
  }
  if (table.selected?.size) {
    for (let i = 0; i < stem.length; i++) {
      const values = table.index?.get(stem[i])
      if (!values) continue
      for (const value of values)
        if (stem.startsWith(value, i)) {
          spans.push({ start: i, end: i + value.length, label: table.selected.get(value)! })
        }
    }
  }
  if (aliases?.size) {
    for (const [alias, canonical] of aliases) {
      const label = table.selected?.get(canonical)
      if (!alias || !label) continue
      for (let pos = stem.indexOf(alias); pos >= 0; pos = stem.indexOf(alias, pos + 1)) {
        spans.push({ start: pos, end: pos + alias.length, label })
      }
    }
  }
  spans.sort((a, b) => a.start - b.start || b.end - a.end)
  let out = '',
    offset = 0
  for (const { start, end, label } of spans) {
    if (end <= offset) continue
    if (start < offset) {
      invalid = true
      continue
    }
    const value = stem.slice(start, end)
    const canonical = aliases?.get(value) ?? value
    let token = table.byValue.get(canonical)
    if (!token) {
      const n = (table.counts[label] = (table.counts[label] ?? 0) + 1)
      token = '<' + label + n + '>'
      table.byToken.set(token, canonical)
      table.byValue.set(canonical, token)
    }
    out += stem.slice(offset, start) + token
    offset = end
  }
  out += stem.slice(offset)
  if (invalid || out.includes('@')) {
    table.invalid = true
    table.invalidSource ??= stem
  }
  return out
}

/** the tokens back to what they hid; a token the table does not know is left out */
export function unmaskStem(
  stem: string,
  table: MaskTable,
  transform?: (token: string, original: string) => string,
): string {
  return stem.replace(/<(이메일|주민|전화|번호|이름|학번|학교|직접)\d+>/g, (token) => {
    const original = table.byToken.get(token)
    if (original === undefined) return ''
    return transform ? transform(token, original) : original
  })
}

// ---------------------------------------------------------------- operations

export type RenameOp =
  | { op: 'trim' }
  | { op: 'normalizeSpaces'; to: ' ' | '_' | '-' | '' }
  | { op: 'replace'; find: string; with: string }
  | { op: 'remove'; find: string }
  | { op: 'removeCopySuffix' }
  | { op: 'removeBrackets' }
  | { op: 'prepend'; text: string }
  | { op: 'append'; text: string }
  | {
      op: 'sequence'
      position: 'prefix' | 'suffix'
      start: number
      pad: number
      separator: string
    }

export type AiPlan =
  | { mode: 'plan'; summary: string; operations: RenameOp[] }
  | { mode: 'mapping'; summary: string; items: Array<{ id: string; stem: string }> }

const MAX_OPS = 20
const MAX_OP_TEXT = 100

function str(value: unknown, max = MAX_OP_TEXT): string | null {
  return typeof value === 'string' && value.length <= max ? value : null
}

function validOp(raw: unknown): RenameOp | null {
  if (!raw || typeof raw !== 'object') return null
  const o = raw as Record<string, unknown>
  switch (o.op) {
    case 'trim':
    case 'removeCopySuffix':
    case 'removeBrackets':
      return { op: o.op }
    case 'normalizeSpaces': {
      const to = o.to === undefined ? ' ' : o.to
      return to === ' ' || to === '_' || to === '-' || to === ''
        ? { op: 'normalizeSpaces', to }
        : null
    }
    case 'replace': {
      const find = str(o.find)
      const withText = str(o.with ?? '')
      return find && withText !== null ? { op: 'replace', find, with: withText } : null
    }
    case 'remove': {
      const find = str(o.find)
      return find ? { op: 'remove', find } : null
    }
    case 'prepend':
    case 'append': {
      const text = str(o.text)
      return text ? { op: o.op, text } : null
    }
    case 'sequence': {
      const start = Number.isInteger(o.start) ? (o.start as number) : 1
      const pad = Number.isInteger(o.pad) ? (o.pad as number) : 0
      const separator = str(o.separator ?? '_', 5)
      if (start < 0 || start > 100_000 || pad < 0 || pad > 6 || separator === null) return null
      return {
        op: 'sequence',
        position: o.position === 'suffix' ? 'suffix' : 'prefix',
        start,
        pad,
        separator,
      }
    }
    default:
      return null
  }
}

/** the AI's answer text → a checked plan, or null when it is not one we can apply */
export function parseAiAnswer(text: string): AiPlan | null {
  const start = text.indexOf('{')
  const end = text.lastIndexOf('}')
  if (start < 0 || end <= start) return null
  let raw: unknown
  try {
    raw = JSON.parse(text.slice(start, end + 1))
  } catch {
    return null
  }
  if (!raw || typeof raw !== 'object') return null
  const o = raw as Record<string, unknown>
  const summary = typeof o.summary === 'string' ? o.summary.slice(0, 200) : ''
  if (o.mode === 'plan' && Array.isArray(o.operations)) {
    if (o.operations.length === 0 || o.operations.length > MAX_OPS) return null
    const operations: RenameOp[] = []
    for (const item of o.operations) {
      const op = validOp(item)
      if (!op) return null
      operations.push(op)
    }
    return { mode: 'plan', summary, operations }
  }
  if (o.mode === 'mapping' && Array.isArray(o.items)) {
    const items: Array<{ id: string; stem: string }> = []
    for (const item of o.items) {
      if (!item || typeof item !== 'object') continue
      const { id, stem } = item as Record<string, unknown>
      if (typeof id !== 'string') continue
      if (typeof stem !== 'string' || stem.length > 300) return null
      items.push({ id, stem })
    }
    return items.length ? { mode: 'mapping', summary, items } : null
  }
  return null
}

const COPY_SUFFIX =
  /(\s*[-_]?\s*(복사본|사본|copy|최종|final|수정본?|진짜\s*최종))+(\s*\(\d+\))?$|\s*\(\d+\)$|\s*\[\d+\]$/i

/** one operation on one name; index is the name's place in the list (for sequence) */
export function applyOp(stem: string, op: RenameOp, index: number): string {
  switch (op.op) {
    case 'trim':
      return stem.trim()
    case 'normalizeSpaces':
      return stem.replace(/[\s_-]+/g, op.to).trim()
    case 'replace':
      return stem.split(op.find).join(op.with)
    case 'remove':
      return stem.split(op.find).join('')
    case 'removeCopySuffix': {
      let out = stem
      for (let i = 0; i < 3; i++) {
        const next = out.replace(COPY_SUFFIX, '')
        if (next === out) break
        out = next
      }
      return out.replace(/[\s_-]+$/, '')
    }
    case 'removeBrackets':
      return stem
        .replace(/\s*[([{【［（][^)\]}】］）]*[)\]}】］）]\s*/g, ' ')
        .replace(/\s{2,}/g, ' ')
        .trim()
    case 'prepend':
      return op.text + stem
    case 'append':
      return stem + op.text
    case 'sequence': {
      const no = String(op.start + index).padStart(op.pad, '0')
      return op.position === 'suffix' ? stem + op.separator + no : no + op.separator + stem
    }
  }
}

export function applyOps(stem: string, ops: RenameOp[], index: number): string {
  for (const op of ops) {
    stem = applyOp(stem, op, index)
    if (stem.length > 1024) return ''
  }
  return stem
}

// ---------------------------------------------------------------- safe names

const RESERVED = /^(con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(?=\s*(?:\.|$))/i
const encoder = new TextEncoder()

export function nameKey(name: string): string {
  return name.normalize('NFC').toUpperCase().toLowerCase().normalize('NFC')
}

function fit(stem: string, tail: string): string {
  let budget = 255 - encoder.encode(tail).length
  if (encoder.encode(stem).length <= budget && stem.length <= MAX_STEM) return stem
  let result = ''
  for (const char of stem) {
    budget -= encoder.encode(char).length
    if (budget < 0 || result.length + char.length > MAX_STEM) break
    result += char
  }
  return result.replace(/[.\s]+$/, '')
}

export function hasUnsafeNameChars(name: string): boolean {
  return (
    !name ||
    // eslint-disable-next-line no-control-regex -- prevent unsafe paths and misleading extensions
    /[\\/:*?"<>|\u0000-\u001f\u007f\u200e\u200f\u202a-\u202e\u2066-\u2069]|[.\s]$|[\ud800-\udfff]/u.test(
      name,
    ) ||
    RESERVED.test(name)
  )
}

export function safeName(name: string): boolean {
  return !hasUnsafeNameChars(name) && encoder.encode(name).length <= 255
}
const MAX_STEM = 180

/** a name every Windows, macOS and ZIP tool accepts; the extension is added after this */
export function sanitizeStem(stem: string): string {
  let out = stem
    .normalize('NFC')
    // control characters and the direction marks that can disguise an extension
    // eslint-disable-next-line no-control-regex -- removing them is the point
    .replace(/[\u0000-\u001f\u007f\u200e\u200f\u202a-\u202e\u2066-\u2069]/g, '')
    .replace(/[\\/:*?"<>|]/g, '_')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/[.\s]+$/, '')
  out = fit(out, '') || '이름없음'
  return fit(out.replace(RESERVED, '$1_'), '')
}

/** full names with the same name (case-insensitive) numbered " (2)", " (3)" … in list order */
export function resolveDuplicates(
  names: string[],
  occupied: string[] = [],
): { names: string[]; renamed: boolean[] } {
  const taken = new Set(occupied.map(nameKey))
  const out: string[] = []
  const renamed: boolean[] = []
  const next = new Map<string, number>()
  const reserved = new Set(names.map(nameKey))
  for (const name of names) {
    const { stem, ext } = splitName(name)
    let candidate = fit(stem, ext) + ext
    const key = nameKey(candidate)
    const duplicate = taken.has(key)
    if (duplicate) {
      let n = next.get(key) ?? 2
      do {
        const suffix = ' (' + n++ + ')' + ext
        candidate = fit(stem, suffix) + suffix
      } while (taken.has(nameKey(candidate)) || reserved.has(nameKey(candidate)))
      next.set(key, n)
    }
    taken.add(nameKey(candidate))
    out.push(candidate)
    renamed.push(duplicate)
  }
  return { names: out, renamed }
}

/** the CSV (원래 이름, 바뀐 이름) a 장학사 keeps next to the files; Excel reads it with the BOM */
export function mappingCsv(rows: Array<{ from: string; to: string }>): string {
  const cell = (s: string) => '"' + s.replace(/"/g, '""') + '"'
  const lines = ['원래 이름,바뀐 이름', ...rows.map((r) => cell(r.from) + ',' + cell(r.to))]
  return '\ufeff' + lines.join('\r\n') + '\r\n'
}
