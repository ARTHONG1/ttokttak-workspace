import { expect, it } from 'vitest'
import { aiPayload } from '../src/renderer/src/rename-web/rename-ai'
import { newMaskTable, parseAiAnswer } from '../src/renderer/src/rename-web/rename-core'
import {
  bindExamples,
  prepare,
  applyAnswers,
  finalNames,
} from '../src/renderer/src/rename-web/rename-review'

function rows(n: number) {
  return Array.from({ length: n }, (_, i) => ({
    id: String(i),
    stem: `문서${i}`,
    ext: '.pdf',
    file: new File([], `문서${i}.pdf`),
    manual: null,
    planned: null,
    excluded: false,
  }))
}
const mapping = (items: Array<{ id: string; stem: string }>) => ({
  mode: 'mapping' as const,
  summary: '',
  items,
})

it('masks request text and numbers with underscores', () => {
  const text = JSON.stringify(
    aiPayload('010-1111-2222', [{ id: '1', stem: 'a_010_5555_7777' }], newMaskTable()),
  )
  expect(text).not.toContain('010')
})
it('never assigns a missing example to its replacement and reserves pinned IDs', () => {
  const bound = bindExamples(
    [
      { rowId: '0', to: 'A' },
      { rowId: '1', to: 'B' },
      { rowId: null, to: '' },
    ],
    rows(4).slice(1),
  )
  expect(bound.map((x) => x.slot.to)).toEqual(['', 'B', ''])
  expect(new Set(bound.map((x) => x.row?.id)).size).toBe(3)
  expect(bound[1].row?.id).toBe('1')
})
it('limits plans to their own batch and preserves manual input even on failures', () => {
  const input = rows(151).map((r, i) => ({
    ...r,
    planned: 'old',
    manual: i === 150 ? 'manual' : null,
  }))
  const work = prepare(input, '', [])
  expect(work.payloads.map((p) => p.names.length)).toEqual([50, 50, 50, 1])
  const results = applyAnswers(input, work, [
    mapping([{ id: '1', stem: 'first' }]),
    {
      mode: 'plan',
      summary: '',
      operations: [{ op: 'sequence', position: 'prefix', start: 1, pad: 0, separator: '_' }],
    },
    mapping([{ id: '100', stem: 'third' }]),
    null,
  ])
  expect(results[0].planned).toBeNull()
  expect(results[1].planned).toBe('first')
  expect(results[50].planned).toBe('51_문서50')
  expect(results[100].planned).toBe('third')
  expect(results[150].manual).toBe('manual')
  expect([...finalNames(results).values()].filter((r) => r.review)).toHaveLength(98)
})
it('rejects duplicate, missing, invalid, cross-row and unknown tokens; accepts only owned tokens', () => {
  const input = rows(9)
  input[0].stem = '010-1111-2222'
  input[1].stem = '010-4444-5555'
  const work = prepare(input, '', [])
  const names = ['<전화1>', '<전화1>', '<전화9>', '  ', 'd.pdf', 'e.docx', 'dup', '...']
  const answer = mapping([
    ...names.map((stem, i) => ({ id: String(i), stem })),
    { id: '6', stem: 'other' },
  ])
  const results = applyAnswers(input, work, [answer])
  expect(results.map((r) => r.planned)).toEqual(['010-1111-2222', ...Array(8).fill(null)])
  expect(
    applyAnswers(input, work, [
      mapping([
        { id: '99', stem: 'x' },
        { id: '1', stem: 'x' },
      ]),
    ]).every((r) => r.planned === null),
  ).toBe(true)
  expect(
    parseAiAnswer(
      JSON.stringify(
        mapping([
          { id: '1', stem: 'x' },
          { id: '1', stem: 'x'.repeat(400) },
        ]),
      ),
    ),
  ).toBeNull()
})
it('uses one reviewed name for corrected and duplicate outputs and blocks empty manual names', () => {
  const input = rows(4).map((r, i) => ({ ...r, manual: ['a:b', 'a_b', '  ', '원본.pdf'][i] }))
  const finals = finalNames(input)
  expect(finals.get('0')).toMatchObject({ name: 'a_b.pdf', adjusted: true })
  expect(finals.get('1')).toMatchObject({ name: 'a_b (2).pdf', numbered: true })
  expect(finals.get('2')?.review).toBe(true)
  expect(finals.get('3')?.name).toBe('원본.pdf')
})

it('retries only seven of 300 without renumbering any of the other 293 results', () => {
  const targets = new Set(['0', '4', '8', '50', '112', '206', '299'])
  const input = rows(300).map((r) => ({
    ...r,
    planned: targets.has(r.id) ? null : 'same',
    manual: r.id === '5' ? 'same' : null,
  }))
  const before = finalNames(input)
  const work = prepare(input, 'retry', [], targets)
  expect(work.payloads.flatMap((p) => p.names.map((n) => n.id))).toEqual([...targets])
  const after = applyAnswers(input, work, [
    mapping([...targets].reverse().map((id) => ({ id, stem: 'same' }))),
  ])
  const finals = finalNames(after)
  expect(new Set([...finals.values()].map((f) => f.name)).size).toBe(300)
  for (const [id, result] of before) if (!targets.has(id)) expect(finals.get(id)).toEqual(result)
  expect(finals.get('0')?.name).toBe('same (294).pdf')
  expect(after[5].manual).toBe('same')
  expect(finalNames(applyAnswers(after, prepare(after, 'retry', [], targets), [null]))).toEqual(
    finals,
  )
})
it('uses the original sequence position even after excluding a preceding row', () => {
  const input = rows(51)
  const before = applyAnswers(input, prepare(input, 'seq', []), [null, null])
  before[0].excluded = true
  const work = prepare(before.slice(1), 'seq', [], new Set(['50']))
  expect(work.payloads[0].names).toEqual([{ id: '50', stem: '문서50' }])
  expect(
    applyAnswers(before, work, [
      {
        mode: 'plan',
        summary: '',
        operations: [{ op: 'sequence', position: 'prefix', start: 1, pad: 0, separator: '_' }],
      },
    ])[50].planned,
  ).toBe('51_문서50')
})
it('distinguishes missing evidence, borrowed names, missing answers and exemplar order or punctuation', () => {
  const input = [
    '김가람 해솔초등학교',
    '최보람 은하중학교',
    '김나래',
    '김나래 달빛초등학교',
    '김나래 달빛초등학교',
    '김나래 달빛초등학교',
    '김나래 달빛초등학교',
    '김나래 달빛초등학교',
  ].map((stem, i) => ({ ...rows(8)[i], stem }))
  const examples = [
    { id: '0', from: input[0].stem, to: '해솔초등학교_김가람' },
    { id: '1', from: input[1].stem, to: '은하중학교_최보람' },
  ]
  const work = prepare(input, '학교명과 이름', examples)
  const answer = mapping(
    [
      '해솔초등학교_김나래',
      '달빛초등학교_김가람',
      '김나래_달빛초등학교',
      '달빛초등학교-김나래',
      '달빛초등학교_김나래',
    ].map((stem, i) => ({ id: String(i + 2), stem })),
  )
  const result = applyAnswers(input, work, [answer])
  expect([...finalNames(result).values()].map((r) => r.reason)).toEqual([
    undefined,
    undefined,
    'school',
    'unverified',
    'format',
    'format',
    undefined,
    'missing',
  ])
  expect(result[3].planned).toBeNull()
  expect(result[4].planned).toBe('김나래_달빛초등학교')
  result[4].manual = '확정'
  expect(finalNames(result).get('4')?.review).toBe(false)
})
it('accepts a common suffix and blocks unowned placeholders and invalid response IDs', () => {
  const input = rows(3)
  input[0].stem = '010-1111-2222'
  const work = prepare(input, '모두 끝에 이수증 추가', [])
  const results = applyAnswers(input, work, [
    mapping([
      { id: '1', stem: '문서1_이수증' },
      { id: '2', stem: '<전화1>' },
    ]),
  ])
  expect(finalNames(results).get('1')?.review).toBe(false)
  expect(finalNames(results).get('2')?.reason).toBe('unverified')
  expect(
    finalNames(applyAnswers(input, work, [mapping([{ id: '404', stem: 'x' }])])).get('1')?.reason,
  ).toBe('unverified')
})

it('does not infer a school from ordinary words or treat an example-only person as common text', () => {
  const input = rows(3)
  const examples = [
    { id: '0', from: '김가람', to: '김가람_보고' },
    { id: '1', from: '최보람', to: '최보람_보고' },
  ]
  const work = prepare(input, '모두 끝에 보고 추가', examples)
  const result = applyAnswers(input, work, [mapping([{ id: '2', stem: '문서2_보고' }])])
  expect(finalNames(result).get('2')?.review).toBe(false)
  const wrong = applyAnswers(
    input,
    prepare(input, '', [
      { id: '0', from: '대상자1', to: '김가람_이수증' },
      { id: '1', from: '대상자2', to: '최보람_이수증' },
    ]),
    [mapping([{ id: '2', stem: '김가람_이수증' }])],
  )
  expect(finalNames(wrong).get('2')?.reason).toBe('unverified')
})
