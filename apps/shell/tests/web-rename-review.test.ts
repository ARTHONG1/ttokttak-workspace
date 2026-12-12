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
