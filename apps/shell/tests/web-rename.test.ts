import { describe, expect, it } from 'vitest'
// the web edition's light 똑딱파일명 AI route (plain ESM, no build)
import { RENAME_SYSTEM, parseRenameAiRequest } from '../../../web/runtime/rename-ai.mjs'
import {
  applyOps,
  isJunkFile,
  mappingCsv,
  maskStem,
  newMaskTable,
  parseAiAnswer,
  resolveDuplicates,
  sanitizeStem,
  splitName,
  unmaskStem,
} from '../src/renderer/src/rename-web/rename-core'
import { aiPayload } from '../src/renderer/src/rename-web/rename-ai'

describe('parseRenameAiRequest (the server takes names and a request, nothing else)', () => {
  const good = { version: 1, instruction: '이름_이수증으로', names: [{ id: '1', stem: '홍길동' }] }

  it('builds the request with the server prompt', () => {
    const parsed = parseRenameAiRequest(good)
    expect(parsed.ok).toBe(true)
    if (!parsed.ok) return
    expect(parsed.request.system).toBe(RENAME_SYSTEM)
    expect(JSON.parse(parsed.request.text)).toEqual({
      request: '이름_이수증으로',
      files: [{ id: '1', stem: '홍길동' }],
    })
    expect(parsed.request.maxTokens).toBeLessThanOrEqual(4000)
  })

  it('refuses a prompt, a model, images, extra keys and too many or too long names', () => {
    expect(parseRenameAiRequest({ ...good, system: 'x' }).ok).toBe(false)
    expect(parseRenameAiRequest({ ...good, model: 'x' }).ok).toBe(false)
    expect(parseRenameAiRequest({ ...good, images: [] }).ok).toBe(false)
    expect(parseRenameAiRequest({ ...good, version: 2 }).ok).toBe(false)
    expect(parseRenameAiRequest({ ...good, instruction: ' ' }).ok).toBe(false)
    expect(parseRenameAiRequest({ ...good, instruction: 'x'.repeat(1001) }).ok).toBe(false)
    expect(parseRenameAiRequest({ ...good, names: [{ id: '1', stem: 'a', size: 3 }] }).ok).toBe(
      false,
    )
    expect(parseRenameAiRequest({ ...good, names: [{ id: '1', stem: 'x'.repeat(201) }] }).ok).toBe(
      false,
    )
    expect(
      parseRenameAiRequest({
        ...good,
        names: [
          { id: '1', stem: 'a' },
          { id: '1', stem: 'b' },
        ],
      }).ok,
    ).toBe(false)
    const many = Array.from({ length: 101 }, (_, i) => ({ id: String(i), stem: 'a' }))
    expect(parseRenameAiRequest({ ...good, names: many }).ok).toBe(false)
    expect(parseRenameAiRequest(null).ok).toBe(false)
    expect(parseRenameAiRequest([]).ok).toBe(false)
  })

  it('takes up to 5 "this name → that name" examples, with or without words', () => {
    const examples = [
      { from: '이수증(홍길동)', to: '홍길동_연수이수증' },
      { from: '김철수 이수증 최종', to: '김철수_연수이수증' },
    ]
    const parsed = parseRenameAiRequest({ ...good, instruction: '', examples })
    expect(parsed.ok).toBe(true)
    if (!parsed.ok) return
    expect(JSON.parse(parsed.request.text)).toEqual({
      examples,
      files: [{ id: '1', stem: '홍길동' }],
    })
    expect(RENAME_SYSTEM).toContain('examples')
    // neither words nor examples: nothing to go on
    expect(parseRenameAiRequest({ ...good, instruction: '', examples: [] }).ok).toBe(false)
    expect(parseRenameAiRequest({ ...good, instruction: '' }).ok).toBe(false)
    const six = Array.from({ length: 6 }, () => examples[0])
    expect(parseRenameAiRequest({ ...good, examples: six }).ok).toBe(false)
    expect(parseRenameAiRequest({ ...good, examples: [{ from: 'a', to: 'b', why: 'x' }] }).ok).toBe(
      false,
    )
    expect(parseRenameAiRequest({ ...good, examples: [{ from: 'a', to: ' ' }] }).ok).toBe(false)
    expect(
      parseRenameAiRequest({ ...good, examples: [{ from: 'a', to: 'x'.repeat(201) }] }).ok,
    ).toBe(false)
    expect(parseRenameAiRequest({ ...good, examples: 'a' }).ok).toBe(false)
  })

  it('takes a name format, alone or with examples, and puts it first', () => {
    const parsed = parseRenameAiRequest({
      ...good,
      instruction: '',
      format: ' 학교명_이름_연수이수증 ',
      examples: [{ from: '가나초 홍길동', to: '가나초_홍길동_연수이수증' }],
    })
    expect(parsed.ok).toBe(true)
    if (!parsed.ok) return
    const sent = JSON.parse(parsed.request.text)
    expect(Object.keys(sent)).toEqual(['format', 'examples', 'files'])
    expect(sent.format).toBe('학교명_이름_연수이수증')
    expect(parseRenameAiRequest({ ...good, instruction: '', format: '이름_이수증' }).ok).toBe(true)
    expect(parseRenameAiRequest({ ...good, instruction: '', format: ' ' }).ok).toBe(false)
    expect(parseRenameAiRequest({ ...good, format: 'x'.repeat(201) }).ok).toBe(false)
    expect(parseRenameAiRequest({ ...good, format: 3 }).ok).toBe(false)
    const payload = aiPayload('', [{ id: '1', stem: 'a' }], newMaskTable(), [], '학교명_이름')
    expect(payload.format).toBe('학교명_이름')
    expect(parseRenameAiRequest(payload).ok).toBe(true)
  })

  it('masks numbers in the examples too', () => {
    const payload = aiPayload('', [{ id: '1', stem: '홍길동' }], newMaskTable(), [
      { from: '홍길동_010-1234-5678', to: '홍길동_이수증_010-1234-5678' },
    ])
    expect(payload.examples).toEqual([{ from: '홍길동_<전화1>', to: '홍길동_이수증_<전화1>' }])
    expect(parseRenameAiRequest(payload).ok).toBe(true)
    expect(aiPayload('x', [{ id: '1', stem: 'a' }], newMaskTable())).not.toHaveProperty('examples')
  })
})

describe('splitName', () => {
  it('keeps the extension as it is and leaves names without one alone', () => {
    expect(splitName('보고서.final.PDF')).toEqual({ stem: '보고서.final', ext: '.PDF' })
    expect(splitName('.hidden')).toEqual({ stem: '.hidden', ext: '' })
    expect(splitName('이름 없음')).toEqual({ stem: '이름 없음', ext: '' })
    expect(splitName('a. b c')).toEqual({ stem: 'a. b c', ext: '' })
    expect(isJunkFile('.DS_Store')).toBe(true)
    expect(isJunkFile('Thumbs.db')).toBe(true)
    expect(isJunkFile('보고서.hwp')).toBe(false)
  })
})

describe('masking (numbers that identify a person never reach the AI)', () => {
  it('hides phone, resident numbers, e-mail and long digit runs, and brings them back', () => {
    const table = newMaskTable()
    const masked = maskStem('홍길동_010-1234-5678_900101-1234567_a.b@school.kr_202612345', table)
    expect(masked).toBe('홍길동_<전화1>_<주민1>_<이메일1>_<번호1>')
    expect(masked).not.toMatch(/\d{4}/)
    expect(unmaskStem('<번호1>_홍길동_<전화1>', table)).toBe('202612345_홍길동_010-1234-5678')
    // the same number gets the same token across names; dates stay
    expect(maskStem('김철수 010-1234-5678', table)).toBe('김철수 <전화1>')
    expect(maskStem('결과보고_20261211', table)).toBe('결과보고_20261211')
    // a token the AI made up is dropped, not passed on
    expect(unmaskStem('a<전화9>b', table)).toBe('ab')
  })

  it('sends only masked names and the request', () => {
    const payload = aiPayload(
      ' 맞춰 줘 ',
      [{ id: '1', stem: '이수증 010-1111-2222' }],
      newMaskTable(),
    )
    expect(payload).toEqual({
      version: 1,
      instruction: '맞춰 줘',
      names: [{ id: '1', stem: '이수증 <전화1>' }],
    })
    expect(parseRenameAiRequest(payload).ok).toBe(true)
  })
})

describe('the AI answer and the rules', () => {
  it('applies a checked plan in order', () => {
    const plan = parseAiAnswer(
      '```json\n{"mode":"plan","summary":"정리","operations":[{"op":"removeCopySuffix"},{"op":"normalizeSpaces","to":"_"},{"op":"prepend","text":"2026_"},{"op":"sequence","position":"suffix","start":1,"pad":2,"separator":"_"}]}\n```',
    )
    expect(plan?.mode).toBe('plan')
    if (plan?.mode !== 'plan') return
    expect(applyOps('연수  이수증 - 복사본 (2)', plan.operations, 0)).toBe('2026_연수_이수증_01')
    expect(applyOps('계획서_최종', plan.operations, 9)).toBe('2026_계획서_10')
  })

  it('refuses unknown operations and reads a mapping', () => {
    expect(parseAiAnswer('{"mode":"plan","operations":[{"op":"regex","find":".*"}]}')).toBeNull()
    expect(parseAiAnswer('not json')).toBeNull()
    const map = parseAiAnswer(
      '{"mode":"mapping","summary":"","items":[{"id":"1","stem":"홍길동_이수증"},{"id":2}]}',
    )
    expect(map).toEqual({
      mode: 'mapping',
      summary: '',
      items: [{ id: '1', stem: '홍길동_이수증' }],
    })
  })

  it('removes brackets and does literal replace', () => {
    expect(applyOps('이수증(김철수) [수정]', [{ op: 'removeBrackets' }], 0)).toBe('이수증')
    expect(applyOps('a.b.c', [{ op: 'replace', find: '.', with: '_' }], 0)).toBe('a_b_c')
  })
})

describe('safe names', () => {
  it('makes names every system accepts', () => {
    expect(sanitizeStem('a/b:c*?"<>|')).toBe('a_b_c______')
    expect(sanitizeStem('보고서\u202Efdp.exe')).toBe('보고서fdp.exe')
    expect(sanitizeStem('  끝에 점...  ')).toBe('끝에 점')
    expect(sanitizeStem('CON')).toBe('CON_')
    expect(sanitizeStem('   ')).toBe('이름없음')
    expect(sanitizeStem('x'.repeat(300)).length).toBe(180)
    // decomposed Hangul from a Mac becomes composed
    expect(sanitizeStem('\u1112\u1161\u11ab')).toBe('한')
  })

  it('numbers names that would land on each other, ignoring case', () => {
    expect(resolveDuplicates(['a.pdf', 'A.pdf', 'a.pdf', 'b.hwp'])).toEqual({
      names: ['a.pdf', 'A (2).pdf', 'a (3).pdf', 'b.hwp'],
      renamed: [false, true, true, false],
    })
  })

  it('writes the list as a CSV Excel reads', () => {
    const csv = mappingCsv([{ from: 'a "1".pdf', to: 'b.pdf' }])
    expect(csv.startsWith('\ufeff원래 이름,바뀐 이름\r\n')).toBe(true)
    expect(csv).toContain('"a ""1"".pdf","b.pdf"')
  })
})
