import { expect, it } from 'vitest'
import { parseRenameAiRequest } from '../../../web/runtime/rename-ai.mjs'
import { aiPayload } from '../src/renderer/src/rename-web/rename-ai'
import { newMaskTable } from '../src/renderer/src/rename-web/rename-core'
import { prepare, applyAnswers } from '../src/renderer/src/rename-web/rename-review'

function rows(...names: string[]) {
  return names.map((stem, i) => ({
    id: String(i),
    stem,
    ext: '.pdf',
    file: new File(['test'], stem + '.pdf'),
    manual: null,
    planned: null,
    excluded: false,
  }))
}
it('protects the full address, resident ID and optional format', () => {
  const text = 'test_user@example.org 900101_1234567 010.1111.2222'
  const payload = aiPayload(text, [{ id: '1', stem: text }], newMaskTable(), [], text)
  expect(JSON.stringify(payload)).not.toMatch(/test|900101|1111/)
  expect(parseRenameAiRequest(payload).ok).toBe(true)
})
it('never silently truncates or accepts raw placeholders', () => {
  for (const value of ['x'.repeat(201), '<이름1>', '<전화2>']) {
    expect(prepare(rows(value), 'ok', []).blocked).toBeTruthy()
  }
})
it('does not accept missing required placeholders', () => {
  const input = rows('010-1111-2222_연수')
  const [row] = applyAnswers(input, prepare(input, '정리', []), [
    { mode: 'mapping', summary: '', items: [{ id: '0', stem: '연수' }] },
  ])
  expect(row.planned).toBeNull()
})

import {
  emptyPrivacy,
  inspectPrivacy,
  samePosition,
} from '../src/renderer/src/rename-web/rename-privacy'
import { finalNames } from '../src/renderer/src/rename-web/rename-review'

function protect(
  input: ReturnType<typeof rows>,
  request = '',
  examples: { id: string; from: string; to: string }[] = [],
) {
  const opt = emptyPrivacy()
  const report = inspectPrivacy(input, request, examples, opt)
  for (const g of report.groups) opt.decisions.set(g.key, 'hide')
  return inspectPrivacy(input, request, examples, opt)
}
const mapping = (items: { id: string; stem: string }[]) => ({
  mode: 'mapping' as const,
  summary: '',
  items,
})
it('blocks pending decisions and restores only the correct school and student after reordering', () => {
  const input = rows(
    '김하늘(가온초)_학번20315_이수증',
    '박민수(나래초)_학번20316_이수증',
    '김하늘(새봄초)_학번20317_이수증',
  )
  const examples = input.slice(0, 2).map(({ id, stem }, i) => ({
    id,
    from: stem,
    to: ['가온초_20315_김하늘_이수증', '나래초_20316_박민수_이수증'][i],
  }))
  const request = '김하늘을 가온초 20315 순서로 정리'
  const report = inspectPrivacy(input, request, examples, emptyPrivacy())
  expect(report.pending).toBeGreaterThan(0)
  expect(prepare(input, request, examples, undefined, report).payloads).toEqual([])
  const work = prepare(input, request, examples, undefined, protect(input, request, examples))
  const [payload] = work.payloads
  expect(payload.instruction).toContain('<이름1>을')
  expect(payload.names[0].stem).toBe('<이름1>(<학교1>)_학번<학번1>_이수증')
  const parsed = parseRenameAiRequest(payload)
  expect(parsed.ok).toBe(true)
  for (const text of [JSON.stringify(payload), parsed.request.text])
    expect(text).not.toMatch(/김하늘|박민수|가온초|나래초|새봄초|2031[567]|\.pdf|byToken/)
  const answer = mapping(
    payload.names.map(({ id, stem }) => ({
      id,
      stem: stem.replace(/^(.*?)\((.*?)\)_학번(.*?)_/, '$2_$3_$1_'),
    })),
  )
  const result = finalNames(applyAnswers(input, work, [answer]))
  expect(result.get('2')).toMatchObject({ name: '새봄초_20317_김하늘_이수증.pdf', review: false })
  for (const stem of [
    '<학교1>_<학번3>_<이름1>',
    '<학교3>_<학번2>_<이름1>',
    '<학교3>_<학번3>_<이름1>_<이름1>',
    '<학교3>_<학번3>_이름1',
    '<학교3>_<학번3>_<이름91>',
    '<학교3>_<학번3>_<이름1>_박민수',
  ]) {
    expect(applyAnswers(input, work, [mapping([{ id: '2', stem }])])[2]).toMatchObject({
      planned: null,
      reason: 'restore',
    })
  }
})
it('distinguishes date, document number, common words and bare candidate IDs', () => {
  const input = rows(
    '성명 김하늘_학번20315_20261213_제2026-15호_이수증_교육청_담당자',
    '20316_신청서',
  )
  const request = '학번을 이름 앞에 넣고 이름으로 정리'
  const opt = emptyPrivacy()
  const report = inspectPrivacy(input, request, [], opt)
  expect(report.groups.flatMap((g) => g.values)).toEqual(['20316'])
  opt.decisions.set(report.groups[0].key, 'allow')
  const work = prepare(input, request, [], undefined, inspectPrivacy(input, request, [], opt))
  expect(work.payloads[0].instruction).toBe(request)
  expect(work.payloads[0].names[0].stem).toBe(
    '성명 <이름1>_학번<학번1>_20261213_제2026-15호_이수증_교육청_담당자',
  )
  expect(work.payloads[0].names[1].stem).toBe(input[1].stem)
  expect(applyAnswers(input, work, [mapping(work.payloads[0].names)])[0].planned).toBe(
    input[0].stem,
  )
})
it('limits explicit positions to matching formats and masks repeated composed or decomposed values', () => {
  const input = rows(
    'ALPHA_이수증',
    'BETA_이수증',
    'XYZ-이수증',
    'OTHER_보고서',
    '김하늘'.normalize('NFD'),
  )
  const ex = [
    { from: input[0].stem, to: '이수증_ALPHA', id: '0' },
    { from: input[1].stem, to: '이수증_BETA', id: '1' },
  ]
  const custom = samePosition('ALPHA', ex, input)
  expect(custom).toEqual(['ALPHA', 'BETA'])
  const request = '김하늘 ALPHA ALPHA'
  const report = inspectPrivacy(input, request, ex, {
    ...emptyPrivacy(),
    custom: [...custom, '김하늘'],
  })
  expect(report.direct[0].count).toBe(5)
  const work = prepare(input, request, ex, undefined, report)
  expect(work.blocked).toBe(false)
  expect(JSON.stringify(work.payloads)).not.toMatch(/ALPHA|BETA|김하늘/)
})
it('blocks partially overlapping selections and malformed addresses', () => {
  const input = rows('abcdef')
  const report = inspectPrivacy(input, '', [], { ...emptyPrivacy(), custom: ['abcd', 'def'] })
  expect(prepare(input, '', [], undefined, report).blocked).toBe(true)
  expect(prepare(rows('test@broken'), 'ok', []).payloads).toEqual([])
})
it.each([1, 2, 50, 51, 101, 1000])('keeps previews and provider text aligned for %i files', (n) => {
  const input = rows(...Array.from({ length: n }, (_, i) => `김하늘_학번${30000 + i}`))
  const examples = input.slice(0, 2).map(({ id, stem }) => ({ id, from: stem, to: stem }))
  const req = '김하늘 30000'
  const report = protect(input, req, examples)
  const work = prepare(input, req, examples, undefined, report)
  expect(work.payloads).toHaveLength(Math.ceil(n / 50))
  expect(work.payloads.flatMap((b) => b.names.map((x) => x.id))).toEqual(input.map((x) => x.id))
  for (const b of work.payloads) {
    const { request } = parseRenameAiRequest(b)
    expect(request.text).not.toMatch(/김하늘|3\d{4}/)
    expect(JSON.parse(request.text)).toEqual({
      request: b.instruction,
      examples: b.examples,
      files: b.names,
    })
  }
  const result = applyAnswers(
    input,
    work,
    work.payloads.map((b) => mapping(b.names)),
  )
  expect(result.every((r) => r.planned === r.stem && !r.reason)).toBe(true)
})
it('sends seven protected targets and separate examples while preserving 293 other results', () => {
  const input = rows(...Array.from({ length: 300 }, (_, i) => `김하늘_학번${30000 + i}`)).map(
    (r, i) => ({
      ...r,
      manual: i === 0 ? 'manual' : null,
      planned: i < 293 ? r.stem : null,
      position: i,
    }),
  )
  const ex = input.slice(0, 2).map(({ id, stem }) => ({ id, from: stem, to: stem }))
  const targets = new Set(input.slice(293).map((r) => r.id))
  const work = prepare(input, '', ex, targets, protect(input, '', ex))
  const [p] = work.payloads
  expect(p.names.map((r) => r.id)).toEqual([...targets])
  expect(p.examples).toHaveLength(2)
  expect(JSON.stringify(p)).not.toMatch(/김하늘|3\d{4}/)
  const updated = applyAnswers(input, work, [mapping(p.names)])
  const before = finalNames(input),
    after = finalNames(updated)
  for (const r of input.slice(0, 293)) expect(after.get(r.id)?.name).toBe(before.get(r.id)?.name)
})

it('groups all school names into one review item and ignores ordinary administrative words', () => {
  const schools = Array.from({ length: 30 }, (_, i) => `새빛${i + 1}초등학교_이수증`)
  const admin = ['비고_최고_기초_집중', '진행중_작성중_중간보고_모집공고']
  const input = rows(...schools, ...admin)
  const report = inspectPrivacy(input, '', [], emptyPrivacy())
  const schoolGroups = report.groups.filter((g) => g.kind === 'school')
  expect(schoolGroups).toHaveLength(1)
  expect(schoolGroups[0].values).toHaveLength(30)
  for (const word of ['비고', '최고', '기초', '집중', '진행중', '작성중', '중간보고', '모집공고']) {
    expect(schoolGroups[0].values).not.toContain(word)
  }
})

it('keeps schools masked while applying local abbreviation, prefix stripping and full expansion', () => {
  // 1) Abbreviation: 초등학교/중학교/고등학교 -> 초/중/고
  const shortInput = rows(
    '가나초등학교_홍길동_이수증',
    '다라중학교_김철수_이수증',
    '마바고등학교_이영희_수료',
  )
  const shortEx = [
    { id: '0', from: shortInput[0].stem, to: '가나초_홍길동_연수이수증' },
    { id: '1', from: shortInput[1].stem, to: '다라중_김철수_연수이수증' },
  ]
  const shortWork = prepare(shortInput, '', shortEx, undefined, protect(shortInput, '', shortEx))
  expect(shortWork.blocked).toBe(false)
  expect(shortWork.schoolRule).toEqual({ form: 'short' })
  const [shortPayload] = shortWork.payloads
  expect(JSON.stringify(shortPayload)).not.toMatch(/가나초|다라중|마바고|홍길동|김철수|이영희/)
  expect(shortPayload.examples).toEqual([
    { from: '<학교1>_<이름1>_이수증', to: '<학교1>_<이름1>_연수이수증' },
    { from: '<학교2>_<이름2>_이수증', to: '<학교2>_<이름2>_연수이수증' },
  ])
  const shortRes = finalNames(
    applyAnswers(shortInput, shortWork, [
      mapping(
        shortPayload.names.map(({ id, stem }) => {
          const [s, n] = stem.split('_')
          return { id, stem: `${s}_${n}_연수이수증` }
        }),
      ),
    ]),
  )
  expect(shortRes.get('0')).toMatchObject({ name: '가나초_홍길동_연수이수증.pdf', review: false })
  expect(shortRes.get('1')).toMatchObject({ name: '다라중_김철수_연수이수증.pdf', review: false })
  expect(shortRes.get('2')).toMatchObject({ name: '마바고_이영희_연수이수증.pdf', review: false })

  // 2) Regional prefix stripping + abbreviation
  const prefInput = rows(
    '서울가나초등학교_홍길동',
    '서울다라중학교_김철수',
    '서울마바고등학교_이영희',
    '한빛초등학교_박민수',
  )
  const prefEx = [
    { id: '0', from: prefInput[0].stem, to: '가나초_홍길동' },
    { id: '1', from: prefInput[1].stem, to: '다라중_김철수' },
  ]
  const prefWork = prepare(prefInput, '', prefEx, undefined, protect(prefInput, '', prefEx))
  expect(prefWork.blocked).toBe(false)
  expect(prefWork.schoolRule).toEqual({ form: 'short', stripPrefix: '서울' })
  const prefRes = finalNames(
    applyAnswers(prefInput, prefWork, [mapping(prefWork.payloads[0].names)]),
  )
  expect(prefRes.get('2')).toMatchObject({ name: '마바고_이영희.pdf', review: false })
  expect(prefRes.get('3')).toMatchObject({ name: '한빛초_박민수.pdf', review: false })

  // 3) Full expansion: 초/중/고 -> 초등학교/중학교/고등학교
  const fullInput = rows('가나초_홍길동', '다라중_김철수', '마바고_이영희')
  const fullEx = [
    { id: '0', from: fullInput[0].stem, to: '가나초등학교_홍길동' },
    { id: '1', from: fullInput[1].stem, to: '다라중학교_김철수' },
  ]
  const fullWork = prepare(fullInput, '', fullEx, undefined, protect(fullInput, '', fullEx))
  expect(fullWork.blocked).toBe(false)
  expect(fullWork.schoolRule).toEqual({ form: 'full' })
  const fullRes = finalNames(
    applyAnswers(fullInput, fullWork, [mapping(fullWork.payloads[0].names)]),
  )
  expect(fullRes.get('2')).toMatchObject({ name: '마바고등학교_이영희.pdf', review: false })
})

it('allows intentional omission of masked fields shown by all examples and flags arbitrary school rewrites', () => {
  const input = rows(
    '010-1234-5678_가나초등학교_홍길동_이수증',
    '010-9876-5432_다라중학교_김철수_이수증',
    '010-5555-6666_마바고등학교_이영희_수료',
  )
  const examples = [
    { id: '0', from: input[0].stem, to: '홍길동_이수증' },
    { id: '1', from: input[1].stem, to: '김철수_이수증' },
  ]
  const work = prepare(input, '', examples, undefined, protect(input, '', examples))
  expect(work.blocked).toBe(false)
  expect([...work.omittedLabels].sort()).toEqual(['전화', '학교'])
  const answer = mapping(
    work.payloads[0].names.map(({ id, stem }) => ({
      id,
      stem: stem.split('_')[2] + '_이수증',
    })),
  )
  const res = finalNames(applyAnswers(input, work, [answer]))
  expect(res.get('0')).toMatchObject({ name: '홍길동_이수증.pdf', review: false })
  expect(res.get('2')).toMatchObject({ name: '이영희_이수증.pdf', review: false })

  // Arbitrary school rewrite cannot be inferred while schools are hidden, but works once allowed.
  const customInput = rows('한국과학영재학교_홍길동', '경기과학고등학교_김철수')
  const customEx = [
    { id: '0', from: customInput[0].stem, to: '한과영_홍길동' },
    { id: '1', from: customInput[1].stem, to: '경과영_김철수' },
  ]
  const hiddenWork = prepare(
    customInput,
    '',
    customEx,
    undefined,
    protect(customInput, '', customEx),
  )
  expect(hiddenWork.blocked).toBe(true)
  expect(hiddenWork.schoolMismatch).toBe(true)

  const allowOpt = emptyPrivacy()
  const report = inspectPrivacy(customInput, '', customEx, allowOpt)
  for (const g of report.groups) {
    const mismatched = g.kind === 'school' || g.values.some((v) => hiddenWork.mismatchValues.has(v))
    allowOpt.decisions.set(g.key, mismatched ? 'allow' : 'hide')
  }
  const allowedWork = prepare(
    customInput,
    '',
    customEx,
    undefined,
    inspectPrivacy(customInput, '', customEx, allowOpt),
  )
  expect(allowedWork.blocked).toBe(false)
  expect(allowedWork.payloads[0].names[0].stem).toBe('한국과학영재학교_<이름1>')
  expect(allowedWork.payloads[0].examples).toEqual([
    { from: '한국과학영재학교_<이름1>', to: '한과영_<이름1>' },
    { from: '경기과학고등학교_<이름2>', to: '경과영_<이름2>' },
  ])
})

it('preserves literal 학교1 or 번호1 in source stems and tolerates repeated spaces or long restored names', () => {
  const input = rows(
    '가나초_홍길동',
    '학교1_계획서',
    '번호1_사진',
    '홍길동  010-1234-5678',
    '김철수_' + '가'.repeat(185),
  )
  const work = prepare(input, '앞에 2026_ 추가', [], undefined, protect(input, '앞에 2026_ 추가'))
  const answer = mapping(
    work.payloads[0].names.map(({ id, stem }) => ({ id, stem: '2026_' + stem })),
  )
  const applied = applyAnswers(input, work, [answer])
  const result = finalNames(applied)
  expect(result.get('1')).toMatchObject({ name: '2026_학교1_계획서.pdf', review: false })
  expect(result.get('2')).toMatchObject({ name: '2026_번호1_사진.pdf', review: false })
  expect(result.get('3')).toMatchObject({
    name: '2026_홍길동 010-1234-5678.pdf',
    review: false,
    adjusted: true,
  })
  expect(result.get('4')).toMatchObject({ review: false, adjusted: true })

  // Still rejects stripped brackets and unsafe characters introduced during restoration.
  const bad = applyAnswers(input, work, [
    mapping([
      { id: '0', stem: '2026_학교1_<이름1>' },
      { id: '3', stem: '2026_<이름1>:010' },
    ]),
  ])
  expect(bad[0]).toMatchObject({ planned: null, reason: 'restore' })
  expect(bad[3]).toMatchObject({ planned: null, reason: 'restore' })
})

it('sends raw unmasked names without blocking when privacy mode is explicitly off', () => {
  const input = rows(
    '가나초등학교_홍길동_010-1234-5678',
    '다라중학교_김철수_test@example.org',
    '한국과학영재학교_이영희_900101-1234567',
  )
  const examples = [
    { id: '0', from: input[0].stem, to: '가나초_홍길동' },
    { id: '1', from: input[1].stem, to: '다라중_김철수' },
  ]
  const work = prepare(input, '학교 약칭_이름으로', examples, undefined, false)
  expect(work.masking).toBe(false)
  expect(work.blocked).toBe(false)
  expect(work.payloads[0].names.map((n) => n.stem)).toEqual(input.map((r) => r.stem))
  expect(work.payloads[0].examples).toEqual([
    { from: input[0].stem, to: '가나초_홍길동' },
    { from: input[1].stem, to: '다라중_김철수' },
  ])
  const res = finalNames(
    applyAnswers(input, work, [
      mapping([
        { id: '0', stem: '가나초_홍길동' },
        { id: '1', stem: '다라중_김철수' },
        { id: '2', stem: '한과영_이영희' },
      ]),
    ]),
  )
  expect(res.get('0')).toMatchObject({ name: '가나초_홍길동.pdf', review: false })
  expect(res.get('1')).toMatchObject({ name: '다라중_김철수.pdf', review: false })
  expect(res.get('2')).toMatchObject({ name: '한과영_이영희.pdf', review: false })
})
