import { describe, expect, it } from 'vitest'
import {
  COMPACT_SYSTEM,
  compactExamples,
  compactRequest,
  emptyInfo,
  entryGrammar,
  entryProblems,
  pickEntry,
  sortedNotes,
  type CommonInfo,
  type Student,
} from '../src/renderer/src/record/record-core'
import { compactRewordRequest } from '../src/renderer/src/record/record-similarity'

/**
 * 똑딱AI's own 생기부 request: short rules, model answers sent as earlier turns, and the
 * student's facts with the teacher's notes sorted into what the student does well and what to
 * work on (measured 2026-11-24 on the V7-B adapter against the long instructions).
 */
const student = (fields: Partial<Student>): Student => ({
  id: 's1',
  name: '김하늘',
  level: '상',
  notes: '',
  result: '',
  ...fields,
})
const science: CommonInfo = {
  ...emptyInfo(),
  schoolLevel: 'middle',
  grade: '2',
  subject: '과학',
  unitName: '물질의 구성',
  assignmentDesc: '여러 가지 물질의 밀도를 측정하는 탐구 실험을 설계하고 결과를 보고서로 작성함.',
  achievementStandard:
    '[9과05-03] 밀도를 측정하는 실험을 설계하고 수행하여 물질의 특성으로서 밀도를 설명할 수 있다.',
}

describe("똑딱AI's own 생기부 request", () => {
  it("is a 세특 with its length, its fields and the teacher's request", () => {
    expect(
      compactRequest(
        'subject',
        science,
        'medium',
        '협업 과정을 강조해 줘.',
        student({ notes: '실험 설계를 주도하고 변인 통제를 꼼꼼히 함.' }),
      ),
    ).toBe(
      [
        '[교과 세부능력 및 특기사항] 중학교 2학년 과학 · 분량: 1문장, 150자 안팎',
        '단원: 물질의 구성',
        '과제: 여러 가지 물질의 밀도를 측정하는 탐구 실험을 설계하고 결과를 보고서로 작성함.',
        '성취기준: [9과05-03] 밀도를 측정하는 실험을 설계하고 수행하여 물질의 특성으로서 밀도를 설명할 수 있다.',
        '성취도: 상',
        '관찰:',
        '잘하는 점:',
        '- 실험 설계를 주도하고 변인 통제를 꼼꼼히 함',
        '교사 요청: 협업 과정을 강조해 줘.',
      ].join('\n'),
    )
  })

  // in one line the 2B model turned "잘 찾지만 … 어려워함" into a weakness two times out of three
  it("is an elementary 평어 with a note's strength and concern apart", () => {
    const korean: CommonInfo = {
      ...emptyInfo(),
      schoolLevel: 'elementary',
      grade: '4',
      subject: '국어',
      assignmentDesc: '이야기 속 인물의 마음 짐작하기',
    }
    expect(
      compactRequest(
        'subject',
        korean,
        'short',
        '  ',
        student({ level: '보통', notes: '인물의 마음을 잘 찾지만 근거를 말하는 것을 어려워함' }),
      ),
    ).toBe(
      [
        '[교과 평어] 초등학교 4학년 국어 · 분량: 1문장, 80자 안팎',
        '과제: 이야기 속 인물의 마음 짐작하기',
        '성취도: 보통',
        '관찰:',
        '잘하는 점:',
        '- 인물의 마음을 잘 찾음',
        '보완할 점:',
        '- 근거를 말하는 것을 어려워함',
      ].join('\n'),
    )
  })

  it('is a 행발 with its notes one a line, and says when there are none', () => {
    expect(
      compactRequest(
        'behavior',
        emptyInfo(),
        'medium',
        '',
        student({ notes: '질문을 자주 함.\n\n- 청소 당번을 성실히 하며 교실 화분을 돌봄.' }),
      ),
    ).toBe(
      [
        '[행동특성 및 종합의견] 분량: 5~6문장, 300자 안팎',
        '관찰:',
        '잘하는 점:',
        '- 질문을 자주 함',
        '- 청소 당번을 성실히 하며 교실 화분을 돌봄',
      ].join('\n'),
    )
    expect(
      compactRequest('behavior', emptyInfo(), 'short', '', student({})).split('\n').slice(1),
    ).toEqual(['관찰:', '- 관찰 기록 없음'])
  })

  it('is a 창체 with its area and activity', () => {
    const info: CommonInfo = {
      ...emptyInfo(),
      schoolLevel: 'middle',
      grade: '2',
      area: 'club',
      activityName: '과학탐구반',
      activityContent: '생활 속 과학 원리를 주제로 모둠별 실험을 기획하고 발표함.',
    }
    expect(
      compactRequest(
        'activity',
        info,
        'medium',
        '',
        student({ notes: '모둠장으로 실험 계획을 세우고 역할을 나눔.' }),
      ),
    ).toBe(
      [
        '[창의적 체험활동 특기사항] 중학교 2학년 · 동아리활동 · 분량: 4~5문장, 250자 안팎',
        '활동: 과학탐구반 (생활 속 과학 원리를 주제로 모둠별 실험을 기획하고 발표함.)',
        '학생 역할과 관찰:',
        '잘하는 점:',
        '- 모둠장으로 실험 계획을 세우고 역할을 나눔',
      ].join('\n'),
    )
  })

  it('puts a note with the things to work on only on a plain sign of it', () => {
    expect(
      sortedNotes('책을 많이 읽지만 글씨가 바르지 않음. 친구를 잘 돕는데 가끔 수업 중 떠듦.'),
    ).toEqual({
      good: ['책을 많이 읽음', '친구를 잘 도움'],
      concern: ['글씨가 바르지 않음', '가끔 수업 중 떠듦'],
    })
    expect(sortedNotes('발표는 어려워하지만 글은 잘 씀')).toEqual({
      good: ['글은 잘 씀'],
      concern: ['발표는 어려워함'],
    })
    // a change for the better, and a negation that is praise, stay with what the student does well
    expect(sortedNotes('지각이 잦았는데 2학기에 개선됨\n어려운 문제도 포기하지 않음')).toEqual({
      good: ['지각이 잦았는데 2학기에 개선됨', '어려운 문제도 포기하지 않음'],
      concern: [],
    })
    expect(sortedNotes('발표 목소리가 작고 자신감이 부족함')).toEqual({
      good: [],
      concern: ['발표 목소리가 작고 자신감이 부족함'],
    })
  })

  it('comes with model answers asked the same way, and carries none of the long instructions', () => {
    const heads = {
      subject: '[교과',
      behavior: '[행동특성 및 종합의견]',
      activity: '[창의적 체험활동 특기사항]',
    }
    for (const mode of ['subject', 'behavior', 'activity'] as const) {
      const examples = compactExamples(mode)
      expect(examples.length).toBeGreaterThan(0)
      for (const [request, answer] of examples) {
        expect(request.startsWith(heads[mode])).toBe(true)
        expect(answer).not.toMatch(/습니다|\n/)
      }
    }
    expect(COMPACT_SYSTEM).not.toMatch(/작성하십시오|대원칙|글 번호/)
  })
})

// answers the built-in model gave on 2026-11-24 (record-ai.ts asks again when one is found)
describe("checking 똑딱AI's entry", () => {
  // no length asked for here: only the length check below looks at it
  const request = [
    '[행동특성 및 종합의견]',
    '관찰:',
    '잘하는 점:',
    '- 책을 많이 읽음',
    '보완할 점:',
    '- 글씨가 바르지 않음',
    '- 1학기에는 친구와 자주 다툼',
  ].join('\n')

  it('passes an entry that keeps the concerns as concerns', () => {
    expect(
      entryProblems(
        '책을 많이 읽으며 생각을 넓혀 가는 태도가 돋보임. 글씨를 바르게 쓰는 습관을 기르는 노력이 필요함. 1학기에는 친구와 다툼이 잦아 보임.',
        request,
      ),
    ).toEqual([])
  })

  it('finds a concern written as praise, and one left out', () => {
    expect(
      entryProblems(
        '책을 많이 읽음. 글씨를 세심하게 살피고 꼼꼼히 수정하는 노력은 학급 활동의 질을 높이는 데 기여함.',
        request,
      ),
    ).toEqual(['보완할 점을 칭찬으로 씀', '보완할 점 빠짐'])
  })

  it('finds foreign letters, a broken syllable and a sentence that does not end the record way', () => {
    const fine = ' 글씨를 바르게 쓰는 연습이 필요함. 1학기에는 다툼이 잦았으나 지금은 줄어듦.'
    expect(entryProblems('글씨가 깔끔해져야 할 字迹임.' + fine, request)).toEqual([
      '한자·일본 글자',
    ])
    // "다툜" in place of "다툼": the concern's own word is gone with it
    expect(entryProblems('친구와 자주 다툜음.' + fine, request)).toEqual([
      '깨진 글자',
      '보완할 점을 칭찬으로 씀',
    ])
    expect(entryProblems('책을 많이 읽습니다.' + fine, request)).toEqual(['문장 끝'])
    expect(entryProblems('개념을 이해하고 '.repeat(4) + '이해함.' + fine, request)).toEqual([
      '같은 말 반복',
    ])
    expect(entryProblems('관찰 기록이 없어 책을 많이 읽음.' + fine, request)).toEqual(['요청 문구'])
  })
})

describe("choosing 똑딱AI's entry", () => {
  const request =
    '[행동특성 및 종합의견] 분량: 1~2문장, 40자 안팎\n관찰:\n잘하는 점:\n- 책을 많이 읽음'

  it('keeps the answer with the fewest problems, then the one nearest the length asked for', () => {
    const short = '책을 읽음.'
    const plain = '책을 많이 읽으며 생각을 넓혀 가는 태도가 돋보임.'
    const english = '책을 많이 읽으며 reading 습관이 돋보임.'
    expect(entryProblems(short, request)).toEqual(['분량 부족'])
    expect(pickEntry([short, english, plain], request)).toEqual({ entry: plain, problems: 0 })
  })

  it('holds the answer to the sentences asked for, ending the record way', () => {
    const grammar = entryGrammar(request).split('\n')
    expect(grammar[0]).toBe('root ::= sentence (" " sentence){0,2}')
    expect(grammar[1]).toBe('sentence ::= letter{12,170} ending "."')
    expect(grammar[3]).toContain('함')
    expect(grammar[3]).not.toContain('다')
  })

  it('holds a one-sentence 세특 to one sentence, as the web app writes it', () => {
    const one = '[교과 세부능력 및 특기사항] 중학교 1학년 사회 · 분량: 1문장, 150자 안팎'
    expect(entryGrammar(one).split('\n')[0]).toBe('root ::= sentence (" " sentence){0,0}')
    const concern = one + '\n관찰:\n잘하는 점:\n- 지도를 잘 읽음\n보완할 점:\n- 발표를 어려워함'
    expect(entryGrammar(concern).split('\n')[0]).toBe('root ::= sentence (" " sentence){0,1}')
    const more = '[교과 세부능력 및 특기사항] 중학교 1학년 사회 · 분량: 2~3문장, 300자 안팎'
    expect(entryGrammar(more).split('\n')[0]).toBe('root ::= sentence (" " sentence){1,3}')
  })
})

describe("똑딱AI's rewording request", () => {
  it('is a rewording with the phrases it shares with the others', () => {
    const text = '수업 시간에 적극적으로 참여하며 맡은 역할을 책임감 있게 수행함.'
    const lines = compactRewordRequest(text, ['모둠에서 맡은 역할을 책임감 있게 수행함.'], 1).split(
      '\n',
    )
    expect(lines.slice(0, 3)).toEqual(['[표현 바꾸기]', '글: ' + text, '겹치는 표현:'])
    expect(lines.slice(3, -1).every((l) => l.startsWith('- '))).toBe(true)
    expect(lines.slice(3, -1).join(' ')).toContain('역할을 책임감 있게 수행함')
    expect(lines.at(-1)).toBe('변형: 1')
    expect(compactRewordRequest(text, [], 2).split('\n').slice(2)).toEqual([
      '겹치는 표현:',
      '- 글 전체의 문장 구성',
      '변형: 2',
    ])
  })
})

describe('똑딱AI 한 문장 기록 점검 (2026-12-10)', () => {
  const request = [
    '[교과 평어] 초등학교 4학년 수학 · 분량: 1문장, 120자 안팎',
    '과제: 세 자리 수의 덧셈과 뺄셈',
    '성취도: 보통',
    '잘하는 점:',
    '- 모둠 활동에서 친구를 도움',
  ].join('\n')
  const fine =
    ' 세 자리 수의 덧셈과 뺄셈 원리를 이해하고 모둠 활동에서 친구를 도우며 계산 과정을 차근차근 설명하는 모습을 보임.'

  it('sorts the new concern words and praised negations', () => {
    expect(sortedNotes('수업 중 자주 떠듦').concern).toHaveLength(1)
    expect(sortedNotes('수업 시간에 졸음').concern).toHaveLength(1)
    expect(sortedNotes('친구들의 싸움을 말려 줌').good).toHaveLength(1)
    expect(sortedNotes('수업 시간에 졸지 않음').good).toHaveLength(1)
  })

  it('finds a request word with one final consonant changed', () => {
    expect(entryProblems('세 자리 수의 덧셈과 뺌셈 원리를 이해하고' + fine, request)).toContain(
      '낱말 오타',
    )
    expect(entryProblems(fine.trim(), request)).not.toContain('낱말 오타')
  })

  it('finds a weakness the notes never named', () => {
    expect(
      entryProblems(
        '계산 원리를 이해하나 받아내림 과정에서 어려움이 있어 보완이 필요함.' + fine,
        request,
      ),
    ).toContain('없는 단점')
  })

  it('finds the request school and class words and a noun-phrase ending', () => {
    expect(entryProblems('초등학교 4학급 학생으로' + fine, request)).toContain('요청 문구')
    expect(entryProblems(fine.trim().replace(/보임\.$/u, '보이는 점.'), request)).toContain(
      '문장 끝',
    )
  })
})

describe('cleanReply header (2026-12-10)', () => {
  it('drops the request header said back with 학급 for 학년', async () => {
    const { cleanReply } = await import('../src/renderer/src/record/record-core')
    expect(cleanReply('초등학교 4학급 수학 활동에서 분수를 설명함.')).toBe(
      '수학 활동에서 분수를 설명함.',
    )
  })
})
