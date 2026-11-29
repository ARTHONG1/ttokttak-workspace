import { describe, expect, it } from 'vitest'
import { buildMappedNeisV2, type NeisIdentity } from '../src/neis-v2'

const input = () => ({
  requestId: '00000000-0000-4000-8000-000000000001',
  identity: {
    school: 'fixture-school',
    year: 2026,
    grade: 5,
    classNo: 2,
    schoolLevel: 'elementary',
    term: 2,
    record: 'elementary-subject',
    item: '국어',
  } as NeisIdentity,
  source: [
    { id: 'a', name: '김하늘', text: '첫 글' },
    { id: 'b', name: '김하늘', text: '' },
  ],
  mapping: [
    { id: 'a', number: 8 },
    { id: 'b', number: 3 },
  ],
  roster: [
    { number: 3, name: '김하늘' },
    { number: 8, name: '김하늘' },
  ],
  confirmed: true,
})

describe('명시적 학생 번호 대응', () => {
  it.each(['elementary-subject', 'behavior', 'activity'] as const)(
    '동명이인과 정렬 변경: %s',
    (record) => {
      const p = input()
      p.identity.record = record
      p.identity.item = record === 'behavior' ? '' : record === 'activity' ? 'career' : '국어'
      p.source.reverse()
      const result = buildMappedNeisV2(p)
      expect(result.ok).toBe(true)
      if (result.ok)
        expect(result.pkg.students).toEqual([
          { number: 3, name: '김하늘', text: '' },
          { number: 8, name: '김하늘', text: '첫 글' },
        ])
    },
  )
  it('미확인, 전입·전출, 중복, 이름 불일치, 빈 식별자를 차단한다', () => {
    const changes: ((p: ReturnType<typeof input>) => void)[] = [
      (p) => {
        p.confirmed = false
      },
      (p) => {
        p.source.pop()
      },
      (p) => {
        p.mapping.pop()
      },
      (p) => {
        p.roster.pop()
      },
      (p) => {
        p.roster.push({ number: 9, name: '새 학생' })
      },
      (p) => {
        p.source[1].id = 'a'
      },
      (p) => {
        p.source[0].id = ''
      },
      (p) => {
        p.mapping[1].id = 'a'
      },
      (p) => {
        p.mapping[1].number = 8
      },
      (p) => {
        p.mapping[1].number = 99
      },
      (p) => {
        p.roster[1].number = 3
      },
      (p) => {
        p.roster[1].name = '다른 학생'
      },
      (p) => {
        p.source[0].name = ''
      },
      (p) => {
        p.requestId = 'bad'
      },
      (p) => {
        p.identity.classNo = 0
      },
    ]
    for (const change of changes) {
      const p = input()
      change(p)
      expect(buildMappedNeisV2(p).ok).toBe(false)
    }
  })
})
