import { maskStem, newMaskTable } from './rename-core'
import type { AiExample } from './rename-ai'

type Kind = 'name' | 'student' | 'school'
const labels = { name: '이름', student: '학번', school: '학교' }
export interface PrivacyOptions {
  custom: string[]
  decisions: Map<string, 'hide' | 'allow'>
}
export function emptyPrivacy(): PrivacyOptions {
  return { custom: [], decisions: new Map() }
}

// Never classify an arbitrary three-syllable word as a confirmed person.
const words =
  /^(이수증|연수증|교육청|담당자|확인서|신청서|동의서|계획서|보고서|보고|이름|성명|학교명|학교|연수|수료증|명단|제출자|참가자|학번|문서|학생|교사|파일명|연수이수증|연수수료증|참여자|결과|제출|붙임|사본|서류|학교이름|파일|요청|참고|공문|서명|원본|대상자|작성자|제목|이메일|가나다|정리|교육|공개|비공개|자료|최종|양식|일괄|양식지|변경|파일이름|공통|학교별|개인별|학교장|연수명|교육명|소속|설문지|사진|제출용|지원서|증명서|추천서|교직원|첨부|최종본|대상|결과보고|연수결과|학년|학생명|교사명|학급|앞에|뒤에|먼저|다음|으로|에는|에서|순서|순서로|넣고|하고|빼고|바꾸고|정리해|추가|제외|정렬|삭제|표시|유지|변경해|남기고|없으면|제거|모두|같은|바꿔|앞으로|뒤로|마지막|그대로|적어|사용|대신|기준|가나다순|비고|최고|기초|집중|진행중|작성중|수정중|제출중|검토중|대기중|공고|신고|원고|재고|중간보고|최종보고|사업보고|출장보고|모집공고|안내공고|수료|과제|출석|평가|활동|안내|안내문|영수증|회의록|학습지|활동지|참가증|결과물|확인|승인|결재|품의|품의서|기안|기안문|지출|예산|실적|증빙|별첨|수정|완료|참석|기타|서식|초안|본문|요약|목록|현황|통계|분석|조사|설문|결과표|출결|성적|생활|기록|세특|행발|창체|진로|동아리|자율|봉사|방과후|돌봄|체험|현장|수업|지도안|교안|평가표|채점|답안|문제|시험|고사|퀴즈)$/
const particle = /(?:을|를|은|는|이|가|과|와|도|의|에|로|으로|에서|처럼|만|순으로)$/
export const ordinary = (value: string) =>
  words.test(value) || words.test(value.replace(particle, ''))
const school = /^[가-힣0-9]+(?:초등학교|중학교|고등학교|대학교|초교|중교|고교|학교|초|중|고)$/
const SCHOOL_PARTS = /^([가-힣0-9]+?)(초등학교|중학교|고등학교|초교|중교|고교|초|중|고)$/
const FULL_SUFFIX = { 초: '초등학교', 중: '중학교', 고: '고등학교' } as const

export type SchoolForm = 'short' | 'mid' | 'full'
export interface SchoolRule {
  form?: SchoolForm
  stripPrefix?: string
}
interface ParsedSchool {
  root: string
  level: '초' | '중' | '고'
  form: SchoolForm
}

export function parseSchool(value: string): ParsedSchool | null {
  const normalized = value.normalize('NFC')
  if (ordinary(normalized)) return null
  const m = SCHOOL_PARTS.exec(normalized)
  if (!m) return null
  const [, root, suffix] = m
  const level = suffix[0] as '초' | '중' | '고'
  const form: SchoolForm = suffix.length === 1 ? 'short' : suffix.length === 2 ? 'mid' : 'full'
  return { root, level, form }
}

export function formatSchool(value: string, rule: SchoolRule): string {
  const parsed = parseSchool(value)
  if (!parsed) return value
  let root = parsed.root
  if (
    rule.stripPrefix &&
    root.startsWith(rule.stripPrefix) &&
    root.length - rule.stripPrefix.length >= 2
  ) {
    root = root.slice(rule.stripPrefix.length)
  }
  const form = rule.form ?? parsed.form
  if (form === 'short') return root + parsed.level
  if (form === 'mid') return root + parsed.level + '교'
  return root + FULL_SUFFIX[parsed.level]
}

/** Check whether a candidate school name matches any school in the source text. */
export function sameSchoolBase(source: string, candidate: string): boolean {
  const normSource = source.normalize('NFC')
  const normCand = candidate.normalize('NFC')
  if (normSource.includes(normCand)) return true
  const target = parseSchool(normCand)
  if (!target) return false
  for (const part of parts(normSource)) {
    const src = parseSchool(part)
    if (!src || src.level !== target.level) continue
    if (src.root === target.root || (target.root.length >= 2 && src.root.endsWith(target.root)))
      return true
  }
  return false
}

/** Detect a consistent local school abbreviation/expansion rule from masked examples. */
export function detectSchoolRule(
  examples: readonly AiExample[],
  selected?: ReadonlyMap<string, string>,
): SchoolRule | null {
  if (!examples.length || !selected?.size) return null
  const pairs: Array<{
    from: string
    to: string
    src: ParsedSchool
    dst: ParsedSchool
    prefix: string
  }> = []
  let changed = false
  for (const ex of examples) {
    const fromSchools = parts(ex.from).filter((v, i) => i % 2 === 0 && selected.get(v) === '학교')
    if (!fromSchools.length) continue
    const toSchools = parts(ex.to).filter((v, i) => i % 2 === 0 && school.test(v) && !ordinary(v))
    const used = new Set<number>()
    for (const fs of fromSchools) {
      const src = parseSchool(fs)
      if (!src) continue
      let matched = -1
      let stripped = ''
      for (let j = 0; j < toSchools.length; j++) {
        if (used.has(j)) continue
        const dst = parseSchool(toSchools[j])
        if (!dst || dst.level !== src.level) continue
        if (src.root === dst.root) {
          matched = j
          stripped = ''
          break
        }
        if (
          dst.root.length >= 2 &&
          src.root.endsWith(dst.root) &&
          src.root.length > dst.root.length
        ) {
          matched = j
          stripped = src.root.slice(0, src.root.length - dst.root.length)
          break
        }
      }
      if (matched < 0) return null
      used.add(matched)
      const ts = toSchools[matched]
      if (fs !== ts) changed = true
      pairs.push({ from: fs, to: ts, src, dst: parseSchool(ts)!, prefix: stripped })
    }
  }
  if (!changed || !pairs.length) return null
  const forms = new Set(pairs.map((p) => p.dst.form))
  const prefixes = new Set(pairs.map((p) => p.prefix).filter(Boolean))
  if (prefixes.size > 1) return null
  const stripPrefix = prefixes.size === 1 ? [...prefixes][0] : undefined
  const form = forms.size === 1 ? [...forms][0] : undefined
  if (!form && !stripPrefix) return null
  const rule: SchoolRule = { ...(form ? { form } : {}), ...(stripPrefix ? { stripPrefix } : {}) }
  if (!pairs.every((p) => formatSchool(p.from, rule) === p.to)) return null
  return rule
}

/** Map transformed school names in an example's answer back to the source school in the same example. */
export function exampleSchoolAliases(
  fromStem: string,
  selected?: ReadonlyMap<string, string>,
  rule?: SchoolRule | null,
): Map<string, string> | undefined {
  if (!rule || !selected?.size) return undefined
  const aliases = new Map<string, string>()
  for (const part of parts(fromStem)) {
    if (selected.get(part) !== '학교') continue
    const formatted = formatSchool(part, rule)
    if (formatted !== part) aliases.set(formatted, part)
  }
  return aliases.size ? aliases : undefined
}
const person = /^[가-힣]{2,4}$/
const likely =
  /^[김이박최정강조윤장임한오서신권황안송전고문손양명유류홍진남하곽성차주우구나민지엄채원천방공현염변여추노심백배허전손신서황유][가-힣]{1,3}$/
const parts = (s: string) => s.normalize('NFC').split(/([^가-힣a-zA-Z0-9]+)/)
function shape(fields: string[]) {
  return fields
    .map((v, i) =>
      i % 2
        ? v
        : words.test(v)
          ? v
          : v
              .replace(/[가-힣]+/g, '한')
              .replace(/\d/g, '0')
              .replace(/[a-z]+/gi, 'A'),
    )
    .join('')
}
interface Group {
  key: string
  kind: Kind
  values: string[]
  count: number
  decision?: 'hide' | 'allow'
}

export function inspectPrivacy(
  rows: readonly { stem: string }[],
  instruction: string,
  examples: AiExample[],
  options: PrivacyOptions,
) {
  const selected = new Map<string, string>()
  const fields = rows.map((r) => parts(r.stem))
  const inputs = [
    ...rows.map((r) => r.stem),
    ...examples.flatMap((e) => [e.from, e.to]),
    instruction,
  ].map((s) => s.normalize('NFC'))
  const byKind = new Map<string, { kind: Kind; values: Set<string> }>()
  const occurrences = new Map<string, number>()
  const classified = new Set<string>()
  const auto = (value: string, kind: Kind) => selected.set(value, labels[kind])
  const suggest = (value: string, kind: Kind, group: string) => {
    occurrences.set(value, (occurrences.get(value) ?? 0) + 1)
    if (classified.has(value)) return
    classified.add(value)
    const key = kind + ':' + group
    const bucket = byKind.get(key) ?? { kind, values: new Set<string>() }
    bucket.values.add(value)
    byKind.set(key, bucket)
  }
  // Explicit labels apply across all inputs, including example answers and free text.
  for (const text of inputs) {
    for (const m of text.matchAll(/(?:학번|학생번호)[\s_:#.-]*(\d{3,8})(?!\d)/g))
      auto(m[1], 'student')
    for (const m of text.matchAll(
      /(?:성명|이름|학생명|교사명)[\s_:.=-]*([가-힣]{2,4})(?![가-힣])/g,
    ))
      if (!ordinary(m[1])) auto(m[1], 'name')
  }
  const sample = examples.map((e) => ({ source: parts(e.from), answer: parts(e.to) }))
  const positions = new Set<string>()
  if (sample.length >= 2)
    for (const [i, v] of sample[0].source.entries()) {
      if (i % 2 || !v || !sample.some((s) => s.source[i] !== v)) continue
      if (
        sample.every(
          (s) =>
            s.source[i] &&
            s.answer.includes(s.source[i]) &&
            shape(s.source) === shape(sample[0].source),
        )
      )
        positions.add(shape(sample[0].source) + ':' + i)
    }
  const scan = (f: string[], free: boolean) => {
    const form = shape(f)
    for (let i = 0; i < f.length; i += 2) {
      const v = f[i],
        key = form + ':' + i
      if (!v || selected.has(v) || ordinary(v)) continue
      if (
        free &&
        (classified.has(v) ||
          classified.has(v.replace(particle, '')) ||
          selected.has(v.replace(particle, '')))
      )
        continue
      if (school.test(v)) {
        suggest(v, 'school', 'all')
        continue
      }
      if (/^\d{5,7}$/.test(v) && !/^\d{2}(?:0[1-9]|1[0-2])(?:0[1-9]|[12]\d|3[01])$/.test(v))
        suggest(v, 'student', free ? 'extra' : key)
      else if (
        person.test(v) &&
        (likely.test(v) || (!free && (positions.has(key) || v.length === 3)))
      )
        suggest(v, 'name', free ? 'extra' : key)
    }
  }
  fields.forEach((f) => scan(f, false))
  // Cover values found exclusively in the instructions or the example answers too.
  for (const s of [...examples.flatMap((e) => [e.from, e.to]), instruction]) scan(parts(s), true)
  const custom = options.custom.map((text) => text.trim().normalize('NFC')).filter(Boolean)
  const direct = custom.map((value) => {
    const count = inputs.reduce((n, s) => n + s.split(value).length - 1, 0)
    if (count) selected.set(value, '직접')
    return { value, count }
  })
  const groups: Group[] = []
  for (const [key, group] of byKind) {
    const values = [...group.values].filter((v) => !selected.has(v))
    if (!values.length) continue
    const decision = options.decisions.get(key)
    if (decision !== 'allow') for (const v of values) auto(v, group.kind)
    groups.push({
      key,
      kind: group.kind,
      values,
      count: values.reduce((n, v) => n + (occurrences.get(v) ?? 0), 0),
      decision,
    })
  }
  return { selected, groups, direct, pending: groups.filter((g) => !g.decision).length }
}

/** Only expand an explicitly selected example field across structurally matching files. */
export function samePosition(
  value: string,
  examples: AiExample[],
  rows: readonly { stem: string }[],
) {
  const matches = new Set<string>()
  const samples = examples.map((e) => parts(e.from))
  const indices = new Set(samples.flatMap((f) => f.flatMap((v, i) => (v === value ? [i] : []))))
  if (indices.size !== 1) return []
  for (const { from } of examples) {
    const sample = parts(from),
      index = sample.indexOf(value)
    if (!value || index < 0 || index % 2 || sample.lastIndexOf(value) !== index) continue
    const key = shape(sample)
    const peers = samples.filter((f) => shape(f) === key)
    const fixed = sample.map(
      (v, i) => i !== index && peers.length > 1 && peers.every((f) => f[i] === v),
    )
    for (const { stem } of rows) {
      const f = parts(stem)
      if (
        shape(f) === key &&
        fixed.every((same, i) => !same || f[i] === sample[i]) &&
        f[index] &&
        maskStem(f[index], newMaskTable()) === f[index]
      )
        matches.add(f[index])
    }
  }
  return [...matches]
}
