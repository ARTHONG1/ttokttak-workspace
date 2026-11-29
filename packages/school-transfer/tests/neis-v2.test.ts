import { describe, expect, it } from 'vitest'
import {
  parseNeisV2,
  planNeisV2,
  executeNeisV2,
  executeNeisVerified,
  type NeisV2,
  type NeisSnapshot,
} from '../src/neis-v2'

const request = (): NeisV2 => ({
  kind: 'ttokttak.neis-record',
  version: 2,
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
  },
  students: [
    { number: 1, name: '김하늘', text: '새 글' },
    { number: 2, name: '이하늘', text: '' },
  ],
})
const snapshot = (p = request()): NeisSnapshot => ({
  identity: { ...p.identity },
  complete: true,
  binding: 'fixture-binding',
  roster: [
    { number: 2, name: '이하늘', cellId: 'b' },
    { number: 1, name: '김하늘', cellId: 'a' },
  ],
  cells: [
    { id: 'a', value: '' },
    { id: 'b', value: '유지' },
    { id: 'other', value: '유지' },
  ],
})
describe('나이스 전송 v2', () => {
  it.each(['elementary-subject', 'behavior', 'activity'] as const)(
    '전체 학급과 %s 대조',
    (record) => {
      const p = request()
      p.identity.record = record
      p.identity.item =
        record === 'behavior' ? '' : record === 'activity' ? 'autonomy-club' : '국어'
      expect(parseNeisV2(JSON.stringify(p)).ok).toBe(true)
      const result = planNeisV2(p, snapshot(p), 'fixture-binding')
      expect(result.ok).toBe(true)
      if (result.ok) expect(result.plan.targets).toEqual([{ id: 'a', value: '새 글' }])
    },
  )
  it('구형 데이터와 없는 번호를 거절한다', () => {
    expect(parseNeisV2(JSON.stringify({ ...request(), version: 1 })).ok).toBe(false)
    const p = request()
    p.students[0].number = 0
    expect(parseNeisV2(JSON.stringify(p)).ok).toBe(false)
  })
  it.each(['year', 'grade', 'classNo', 'school', 'term', 'item', 'record'] as const)(
    '%s 불일치 차단',
    (field) => {
      const s = snapshot()
      Object.assign(s.identity, { [field]: '다른 값' })
      expect(planNeisV2(request(), s, 'fixture-binding').ok).toBe(false)
    },
  )
  it('누락, 중복 번호, 다른 이름, 셀 중복, 미확인 바인딩 및 기존 값 충돌 차단', () => {
    const changes: ((s: NeisSnapshot) => void)[] = [
      (s) => {
        s.roster.pop()
      },
      (s) => {
        s.roster[0].number = 1
      },
      (s) => {
        s.roster[0].name = '다른 이름'
      },
      (s) => {
        s.roster[0].cellId = 'a'
      },
      (s) => {
        s.complete = false
      },
      (s) => {
        s.binding = 'other'
      },
      (s) => {
        s.cells[0].value = '기존 글'
      },
    ]
    for (const change of changes) {
      const s = snapshot()
      change(s)
      expect(planNeisV2(request(), s, 'fixture-binding').ok).toBe(false)
    }
  })
  it('동명이인은 번호로 구별하고 비대상 값을 보존한다', async () => {
    const p = request()
    p.students[1].name = p.students[0].name
    const s = snapshot(p)
    s.roster[0].name = p.students[0].name
    let writes = 0
    const result = await executeNeisV2(p, {
      binding: 'fixture-binding',
      read: async () => structuredClone(s),
      compareAndWrite: async (expected, target) => {
        expect(expected.cells).toEqual(s.cells)
        writes++
        s.cells.find((c) => c.id === target.id)!.value = target.value
      },
    })
    expect(result.status).toBe('verified')
    expect(writes).toBe(1)
    expect(s.cells[1].value).toBe('유지')
    expect(s.cells[2].value).toBe('유지')
  })
  it('쓰기 중 학급이 달라지면 복구 필요 상태로 멈춘다', async () => {
    const p = request()
    p.students[1].text = '둘째 글'
    const s = snapshot(p)
    s.cells[1].value = ''
    let writes = 0
    const result = await executeNeisV2(p, {
      binding: 'fixture-binding',
      read: async () => structuredClone(s),
      compareAndWrite: async (_, target) => {
        writes++
        s.cells.find((c) => c.id === target.id)!.value = target.value
        s.identity.classNo = 3
      },
    })
    expect(result.status).toBe('recovery-required')
    expect(writes).toBe(1)
  })
  it.each([
    { school: 'other-school' },
    { year: 2025 },
    { grade: 4 },
    { classNo: 3 },
    { term: 1 },
    { item: '수학' },
    { record: 'behavior', item: '' },
  ] as const)('유효하지만 다른 학급 또는 기록 항목 차단: %o', (identity) => {
    const s = snapshot()
    Object.assign(s.identity, identity)
    expect(planNeisV2(request(), s, 'fixture-binding').ok).toBe(false)
  })
  it('같은 번호의 학생이 중복되면 요청을 거부한다', () => {
    const p = request()
    p.students[1].number = p.students[0].number
    expect(parseNeisV2(JSON.stringify(p)).ok).toBe(false)
  })
  it.each(['middle', 'high'] as const)('%s 교과 기록 계약', (schoolLevel) => {
    const p = request()
    Object.assign(p.identity, { schoolLevel, grade: 2, record: 'subject' })
    expect(planNeisV2(p, snapshot(p), 'fixture-binding').ok).toBe(true)
  })
  it.each([
    ['elementary', 'autonomy-club', true],
    ['elementary', 'career', true],
    ['elementary', 'autonomy', false],
    ['elementary', 'club', false],
    ['middle', 'autonomy', true],
    ['middle', 'club', true],
    ['middle', 'career', true],
    ['high', 'autonomy', true],
    ['high', 'club', true],
    ['high', 'career', true],
    ['high', 'autonomy-club', false],
    ['elementary', 'volunteer', false],
  ])('창체 %s %s 항목 계약', (schoolLevel, item, valid) => {
    const p = request()
    Object.assign(p.identity, { schoolLevel, grade: 2, record: 'activity', item })
    expect(planNeisV2(p, snapshot(p), 'fixture-binding').ok).toBe(valid)
  })
  it('학생 번호와 셀의 대응이 바뀌면 값이 같아도 입력하지 않는다', async () => {
    const p = request()
    const s = snapshot(p)
    s.cells[1].value = ''
    let reads = 0
    let writes = 0
    const result = await executeNeisV2(p, {
      binding: s.binding,
      read: async () => {
        if (++reads === 2) {
          s.roster[0].cellId = 'a'
          s.roster[1].cellId = 'b'
        }
        return structuredClone(s)
      },
      compareAndWrite: async () => {
        writes++
      },
    })
    expect(result.status).toBe('preflight-blocked')
    expect(writes).toBe(0)
  })
  it('정렬만 바뀌면 고정된 학생 번호와 셀 대응으로 안전하게 검증한다', async () => {
    const p = request()
    const s = snapshot(p)
    const result = await executeNeisV2(p, {
      binding: s.binding,
      read: async () => {
        s.roster.reverse()
        s.cells.reverse()
        return structuredClone(s)
      },
      compareAndWrite: async (_, target) => {
        s.cells.find((c) => c.id === target.id)!.value = target.value
      },
    })
    expect(result.status).toBe('verified')
  })
  it('비대상 값이 변경되면 최종 성공으로 표시하지 않는다', async () => {
    const s = snapshot()
    const result = await executeNeisV2(request(), {
      binding: s.binding,
      read: async () => structuredClone(s),
      compareAndWrite: async (_, target) => {
        s.cells.find((c) => c.id === target.id)!.value = target.value
        s.cells.find((c) => c.id === 'other')!.value = '변경'
      },
    })
    expect(result.status).toBe('recovery-required')
  })
  it('취소한 요청은 읽거나 쓰지 않는다', async () => {
    const result = await executeNeisV2(request(), {
      binding: 'fixture-binding',
      cancelled: () => true,
      read: async () => {
        throw new Error('unexpected read')
      },
      compareAndWrite: async () => {
        throw new Error('unexpected write')
      },
    })
    expect(result).toEqual({ status: 'cancelled', attemptedCount: 0 })
  })
  it('반영 여부가 불확실한 쓰기는 반복하지 않는다', async () => {
    const s = snapshot()
    let writes = 0
    const result = await executeNeisV2(request(), {
      binding: s.binding,
      read: async () => structuredClone(s),
      compareAndWrite: async () => {
        writes++
        throw new Error('uncertain write')
      },
    })
    expect(result.status).toBe('recovery-required')
    expect(writes).toBe(1)
  })
  it('기존 1500바이트 계산의 경계와 창체 제한 미확정 상태를 유지한다', () => {
    const p = request()
    p.students[0].text = '가'.repeat(500)
    expect(parseNeisV2(JSON.stringify(p)).ok).toBe(true)
    p.students[0].text += 'a'
    expect(parseNeisV2(JSON.stringify(p)).ok).toBe(false)
    Object.assign(p.identity, { record: 'activity', item: 'autonomy-club' })
    expect(parseNeisV2(JSON.stringify(p)).ok).toBe(true)
  })
})

describe('독립 화면 및 데이터 명단 검증', () => {
  it.each(['elementary-subject', 'behavior', 'activity'] as const)(
    '%s 양쪽 확인 후 입력',
    async (record) => {
      const p = request()
      p.identity.record = record
      p.identity.item =
        record === 'behavior' ? '' : record === 'activity' ? 'autonomy-club' : '국어'
      const data = snapshot(p)
      const screen = structuredClone(data)
      screen.roster.reverse()
      let writes = 0
      const result = await executeNeisVerified(p, {
        binding: data.binding,
        readBoth: async () => ({
          data: structuredClone(data),
          screen: structuredClone(screen),
          uniqueContext: true,
        }),
        compareAndWriteBoth: async (_, target) => {
          writes++
          for (const s of [data, screen])
            s.cells.find((c) => c.id === target.id)!.value = target.value
        },
      })
      expect(result.status).toBe('verified')
      expect(writes).toBe(1)
    },
  )
  it.each(['partial', 'name', 'mapping', 'value', 'context', 'identity'] as const)(
    '%s 불일치 시 쓰기 금지',
    async (failure) => {
      const p = request()
      const data = snapshot(p)
      const screen = structuredClone(data)
      if (failure === 'partial') screen.roster.pop()
      if (failure === 'name') screen.roster[0].name = ''
      if (failure === 'mapping')
        [screen.roster[0].cellId, screen.roster[1].cellId] = [
          screen.roster[1].cellId,
          screen.roster[0].cellId,
        ]
      if (failure === 'value') screen.cells[0].value = '다른 기록'
      if (failure === 'identity') screen.identity.classNo++
      let writes = 0
      const result = await executeNeisVerified(p, {
        binding: data.binding,
        readBoth: async () => ({ data, screen, uniqueContext: failure !== 'context' }),
        compareAndWriteBoth: async () => {
          writes++
        },
      })
      expect(result.status).toBe('preflight-blocked')
      expect(writes).toBe(0)
    },
  )
  it('데이터에만 반영된 경우 자동 재전송하지 않는다', async () => {
    const p = request()
    const data = snapshot(p)
    const screen = structuredClone(data)
    let writes = 0
    const result = await executeNeisVerified(p, {
      binding: data.binding,
      readBoth: async () => ({ data, screen, uniqueContext: true }),
      compareAndWriteBoth: async (_, target) => {
        writes++
        data.cells.find((c) => c.id === target.id)!.value = target.value
      },
    })
    expect(result.status).toBe('recovery-required')
    expect(writes).toBe(1)
  })
})

describe('합성 명부 및 재전송 회귀', () => {
  const cases = (['elementary-subject', 'behavior', 'activity'] as const).flatMap((record) =>
    Array.from({ length: 4 }, (_, seed) =>
      (['normal', 'mapping', 'collision', 'partial-write', 'identity', 'retry'] as const).map(
        (mode) => ({ record, seed, mode }),
      ),
    ).flat(),
  )

  it.each(cases)('$record $seed $mode', async ({ record, seed, mode }) => {
    const p = request()
    p.identity.record = record
    p.identity.item = record === 'behavior' ? '' : record === 'activity' ? 'autonomy-club' : '국어'
    p.identity.classNo = seed + 1
    p.students[0].text = '합성 기록 ' + seed
    const data = snapshot(p)
    const screen = structuredClone(data)
    if (seed % 2 === 0) screen.roster.reverse()
    if (mode === 'mapping') screen.roster[0].cellId = screen.roster[1].cellId
    if (mode === 'collision') screen.cells[0].value = '기존 기록'
    if (mode === 'identity') screen.identity.classNo++
    const initial = structuredClone(data)
    const screenInitial = structuredClone(screen)
    const targets: string[] = []
    const run = () =>
      executeNeisVerified(p, {
        binding: data.binding,
        readBoth: async () => ({
          data: structuredClone(data),
          screen: structuredClone(screen),
          uniqueContext: true,
        }),
        compareAndWriteBoth: async (_, target) => {
          targets.push(target.id)
          data.cells.find((c) => c.id === target.id)!.value = target.value
          if (mode !== 'partial-write')
            screen.cells.find((c) => c.id === target.id)!.value = target.value
        },
      })
    const result = await run()
    if (mode === 'mapping' || mode === 'collision' || mode === 'identity') {
      expect(result.status).toBe('preflight-blocked')
      expect(targets).toEqual([])
      expect(data).toEqual(initial)
      expect(screen).toEqual(screenInitial)
      return
    }
    expect(targets).toEqual(['a'])
    expect(data.cells.find((c) => c.id === 'a')?.value).toBe(p.students[0].text)
    if (mode === 'partial-write') {
      expect(result.status).toBe('recovery-required')
      expect((await run()).status).toBe('preflight-blocked')
      expect(screen).toEqual(screenInitial)
    } else {
      expect(result.status).toBe('verified')
      expect(screen.cells.find((c) => c.id === 'a')?.value).toBe(p.students[0].text)
      if (mode === 'retry') expect((await run()).status).toBe('verified')
    }
    expect(targets).toEqual(['a'])
    for (const observation of [data, screen])
      expect(observation.cells.filter((c) => c.id !== 'a')).toEqual(
        initial.cells.filter((c) => c.id !== 'a'),
      )
  })
})
