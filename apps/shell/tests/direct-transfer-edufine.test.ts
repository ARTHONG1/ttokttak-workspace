import { afterEach, describe, expect, it, vi } from 'vitest'
import { edufinePage, type EdufinePageInput } from '../src/main/direct-transfer-edufine'

type Row = Record<string, unknown>
const item = {
  description: '공책',
  specification: 'A4',
  unit: '개',
  quantity: 2,
  unitPrice: 1000,
  amount: 2000,
}
const matched = { name: '공책', spec: 'A4', unit: 'EA', qty: 2, price: 1000 }
const columns = ['name', 'spec', 'unit', 'qty', 'price']
function dataset(rows: Row[], keys: string[]) {
  return {
    rows,
    rowposition: 0,
    get rowcount() {
      return rows.length
    },
    getColCount: () => keys.length,
    getColID: (i: number) => keys[i],
    getColumn: (i: number, col: string) => rows[i]?.[col],
    setColumn: (i: number, col: string, value: unknown) => {
      rows[i]![col] = value
    },
    deleteRow: vi.fn((i: number) => {
      rows.splice(i, 1)
    }),
  }
}
function fixture(rows: Row[] = []) {
  const ds = dataset(rows, columns)
  const budget = dataset([{ id: 'budget-1' }, { id: 'budget-2' }], ['id'])
  const units = dataset([{ code: 'EA', name: '개' }], ['code', 'name'])
  const field = () => ({
    value: '',
    set_value(value: string) {
      this.value = value
    },
  })
  const form = {
    grid: { getBindDataset: () => ds },
    budget,
    units,
    title: field(),
    summary: field(),
    button: {},
    add: () => {
      rows.push({})
    },
  }
  const app = { frame: { getActiveFrame: () => ({ form }) } }
  vi.stubGlobal('window', { nexacro: { getApplication: () => app } })
  const input: EdufinePageInput = {
    map: {
      version: 1,
      revision: 'test',
      workFramePath: 'frame',
      workFormPath: 'form',
      pumui: {
        title: 'title',
        summary: 'summary',
        grid: 'grid',
        budget: 'budget',
        rowAddButton: 'button',
        rowAddHandler: 'add',
        unitTables: ['units'],
        unitCode: 'code',
        unitName: 'name',
        columns: { name: 'name', spec: 'spec', unit: 'unit', qty: 'qty', price: 'price' },
      },
    } as EdufinePageInput['map'],
    pkg: {
      kind: 'ttokttak.pumui',
      version: 1,
      createdAt: '2026-11-28T00:00:00Z',
      title: '학급 물품 구입',
      summary: '학습 준비',
      items: [item],
      total: 2000,
    },
    unitAliases: {},
  }
  return { ds, budget, units, form, input }
}
afterEach(() => vi.unstubAllGlobals())
describe('직접 품의 입력', () => {
  it('정상 입력을 검증한다', () => {
    const f = fixture()
    expect(edufinePage(f.input)).toMatchObject({ ok: true, written: 1 })
    expect(f.ds.rows).toEqual([matched])
  })
  it('첫 추가에서 두 행이 생기면 소유 불명 행을 삭제하지 않고 복구 필요를 알린다', () => {
    const f = fixture()
    f.form.add = () => {
      f.ds.rows.push({}, { name: '다른 행' })
    }
    expect(edufinePage(f.input)).toMatchObject({
      ok: false,
      reason: expect.stringContaining('복구'),
    })
    expect(f.ds.deleteRow).not.toHaveBeenCalled()
  })
  it('행 추가가 없으면 실패하고 삭제하지 않는다', () => {
    const f = fixture()
    f.form.add = () => {}
    expect(edufinePage(f.input).ok).toBe(false)
    expect(f.ds.deleteRow).not.toHaveBeenCalled()
  })
  it('기존 행이 바뀌면 성공하거나 소유 불명 행을 삭제하지 않는다', () => {
    const f = fixture([{ name: '기존' }])
    f.form.add = () => {
      f.ds.rows[0]!.name = '변경'
      f.ds.rows.push({})
    }
    expect(edufinePage(f.input).ok).toBe(false)
    expect(f.ds.deleteRow).not.toHaveBeenCalled()
  })
  it('예산 선택이 바뀌면 중단한다', () => {
    const f = fixture()
    f.form.add = () => {
      f.budget.rowposition = 1
      f.ds.rows.push({})
    }
    expect(edufinePage(f.input).ok).toBe(false)
  })
  it('부분 중복을 추가하지 않는다', () => {
    const f = fixture([matched])
    f.input.pkg.items = [item, { ...item, description: '연필' }]
    f.input.pkg.total = 4000
    expect(edufinePage(f.input).ok).toBe(false)
    expect(f.ds.rows).toEqual([matched])
  })
  it('완전 일치한 화면은 다시 입력하지 않는다', () => {
    const f = fixture([matched])
    f.form.title.value = f.input.pkg.title
    f.form.summary.value = f.input.pkg.summary
    expect(edufinePage(f.input)).toMatchObject({ ok: true, written: 0, alreadyApplied: true })
    expect(f.ds.rows).toEqual([matched])
  })
  it('추가 중 예외로 생긴 소유 불명 행을 삭제하지 않는다', () => {
    const f = fixture()
    f.form.add = () => {
      f.ds.rows.push({ name: '소유 불명' })
      throw Error('add')
    }
    expect(edufinePage(f.input)).toMatchObject({
      ok: false,
      reason: expect.stringContaining('복구'),
    })
    expect(f.ds.deleteRow).not.toHaveBeenCalled()
  })
  it('두 번째 추가 실패 시 확인된 첫 행만 복구한다', () => {
    const f = fixture([{ name: '기존' }])
    f.input.pkg.items = [item, { ...item, description: '연필' }]
    f.input.pkg.total = 4000
    let calls = 0
    f.form.add = () => {
      if (++calls === 1) f.ds.rows.push({})
    }
    expect(edufinePage(f.input).ok).toBe(false)
    expect(f.ds.rows).toEqual([{ name: '기존' }])
    expect(f.ds.deleteRow).toHaveBeenCalledTimes(1)
    expect(f.form.title.value).toBe('')
    expect(f.form.summary.value).toBe('')
  })
  it('복구 삭제 실패를 성공으로 표시하지 않는다', () => {
    const f = fixture()
    f.input.pkg.items = [item, { ...item, description: '연필' }]
    f.input.pkg.total = 4000
    let calls = 0
    f.form.add = () => {
      if (++calls === 1) f.ds.rows.push({})
    }
    f.ds.deleteRow.mockImplementation(() => {
      throw Error('delete')
    })
    expect(edufinePage(f.input)).toMatchObject({
      ok: false,
      reason: expect.stringContaining('복구'),
    })
    expect(f.ds.rows).toEqual([matched])
  })
  it.each([false, true])('셀 쓰기 예외 전후 상태를 판별한다 (%s)', (mutates) => {
    const f = fixture()
    const original = f.ds.setColumn
    f.ds.setColumn = (i, col, value) => {
      if (col !== 'qty' || mutates) original(i, col, value)
      if (col === 'qty') throw Error('write')
    }
    expect(edufinePage(f.input).ok).toBe(false)
    expect(f.ds.rows).toHaveLength(mutates ? 1 : 0)
  })
  it('단위표 변경 시 추가 행을 함부로 삭제하지 않는다', () => {
    const f = fixture()
    f.form.add = () => {
      f.units.rows[0]!.code = 'OTHER'
      f.ds.rows.push({})
    }
    expect(edufinePage(f.input).ok).toBe(false)
    expect(f.ds.deleteRow).not.toHaveBeenCalled()
  })
  it('비대상 예산행 변경도 실패로 판정한다', () => {
    const f = fixture()
    f.form.add = () => {
      f.budget.rows[1]!.id = 'changed'
      f.ds.rows.push({})
    }
    expect(edufinePage(f.input).ok).toBe(false)
    expect(f.ds.deleteRow).not.toHaveBeenCalled()
  })
  it.each([
    { quantity: 0 },
    { unitPrice: -1000, amount: -2000 },
    { amount: 1999 },
    { quantity: Infinity },
    { amount: Number.MAX_SAFE_INTEGER + 1 },
  ])('잘못된 품목 금액 또는 수량을 입력 전에 거절한다 (%j)', (change) => {
    const f = fixture()
    f.input.pkg.items = [{ ...item, ...change }]
    expect(edufinePage(f.input).ok).toBe(false)
    expect(f.ds.rows).toEqual([])
    expect(f.form.title.value).toBe('')
  })
  it('합계 불일치를 입력 전에 거절한다', () => {
    const f = fixture()
    f.input.pkg.total = 1999
    expect(edufinePage(f.input).ok).toBe(false)
    expect(f.ds.rows).toEqual([])
  })
  it('동일 이름의 단위 코드가 여럿이면 입력하지 않는다', () => {
    const f = fixture()
    f.units.rows.push({ code: 'OTHER', name: '개' })
    expect(edufinePage(f.input).ok).toBe(false)
    expect(f.ds.rows).toEqual([])
  })
})

describe('합성 품의 금액·복구·재시도 회귀', () => {
  const cases = Array.from({ length: 12 }, (_, seed) =>
    (['normal', 'duplicate', 'amount', 'rollback', 'uncertain', 'existing'] as const).map(
      (mode) => ({ seed, mode }),
    ),
  ).flat()

  it.each(cases)('$seed $mode', ({ seed, mode }) => {
    const first = {
      ...item,
      description: '합성 품목 ' + seed,
      quantity: seed + 1,
      unitPrice: 1000 + seed * 17,
      amount: (seed + 1) * (1000 + seed * 17),
    }
    const second = { ...first, description: first.description + ' B' }
    const expected = {
      ...matched,
      name: first.description,
      qty: first.quantity,
      price: first.unitPrice,
    }
    const expectedSecond = { ...expected, name: second.description }
    const existing = { name: '기존 품목' }
    const f = fixture(mode === 'duplicate' ? [expected] : mode === 'existing' ? [existing] : [])
    f.input.pkg.items = [first, second]
    f.input.pkg.total = first.amount + second.amount
    if (mode === 'amount') f.input.pkg.total++
    if (mode === 'rollback') {
      let calls = 0
      f.form.add = () => {
        if (++calls === 1) f.ds.rows.push({})
      }
    }
    if (mode === 'uncertain')
      f.form.add = () => {
        f.ds.rows.push({}, { name: '소유 불명' })
      }
    const result = edufinePage(f.input)
    if (mode === 'amount' || mode === 'duplicate') {
      expect(result.ok).toBe(false)
      expect(f.ds.rows).toEqual(mode === 'duplicate' ? [expected] : [])
      expect(f.form.title.value).toBe('')
      expect(f.ds.deleteRow).not.toHaveBeenCalled()
      return
    }
    if (mode === 'uncertain') {
      expect(result.ok).toBe(false)
      expect(f.ds.rows).toEqual([{}, { name: '소유 불명' }])
      expect(f.ds.deleteRow).not.toHaveBeenCalled()
      return
    }
    if (mode === 'rollback') {
      expect(result.ok).toBe(false)
      expect(f.ds.rows).toEqual([])
      expect(f.form.title.value).toBe('')
      expect(f.form.summary.value).toBe('')
      expect(f.ds.deleteRow).toHaveBeenCalledTimes(1)
      f.form.add = () => {
        f.ds.rows.push({})
      }
      expect(edufinePage(f.input)).toMatchObject({ ok: true, written: 2 })
    } else {
      expect(result).toMatchObject({ ok: true, written: 2 })
    }
    expect(f.ds.rows).toEqual(
      mode === 'existing' ? [existing, expected, expectedSecond] : [expected, expectedSecond],
    )
    if (mode !== 'existing') {
      expect(edufinePage(f.input)).toMatchObject({ ok: true, written: 0, alreadyApplied: true })
      expect(f.ds.rows).toEqual([expected, expectedSecond])
    }
  })
})
