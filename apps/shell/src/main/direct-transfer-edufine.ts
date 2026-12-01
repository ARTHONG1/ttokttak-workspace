import type { PumuiPackage } from '@genoffice/ttokttak-extension/package'
import type { ScreenMap } from '@genoffice/ttokttak-extension/screen-map'

export interface EdufineProbeInput {
  map: ScreenMap
  tryOpenMenu: boolean
}

export type EdufineProbeResult =
  | { state: 'no-app' }
  | { state: 'other-screen'; openedMenu: boolean }
  | { state: 'pumui'; ready: boolean }

/** Checks whether this frame hosts a running Nexacro K-Edufine app and optionally opens 품의등록. */
export function edufineProbe({ map, tryOpenMenu }: EdufineProbeInput): EdufineProbeResult {
  const path = (root: any, value: string): any =>
    value.split('.').reduce((cur, key) => cur?.[key], root)
  let app: any
  try {
    app = (window as any).nexacro?.getApplication?.()
  } catch {
    return { state: 'no-app' }
  }
  if (!app) return { state: 'no-app' }
  const frame = path(app, map.workFramePath)
  if (typeof frame?.getActiveFrame !== 'function') return { state: 'no-app' }
  const form = path(frame?.getActiveFrame?.(), map.workFormPath)
  const p = map.pumui
  const ds = path(form, p.grid)?.getBindDataset?.()
  const add = path(form, p.rowAddHandler)
  const title = path(form, p.title)
  const summary = path(form, p.summary)
  const budget = path(form, p.budget)
  const isPumui = Boolean(
    form &&
    ds &&
    typeof ds.setColumn === 'function' &&
    typeof ds.getColumn === 'function' &&
    typeof ds.deleteRow === 'function' &&
    typeof add === 'function' &&
    title?.set_value &&
    summary?.set_value &&
    budget &&
    typeof budget.rowcount === 'number',
  )
  if (isPumui) {
    // This probe must remain read-only. In particular, never try the add-row handler
    // to discover whether a budget was selected: the handler can mutate the form.
    const budgetRows = Number(budget.rowcount)
    const budgetPosition = Number(budget.rowposition ?? -1)
    const budgetSelected = budgetRows > 0 && budgetPosition >= 0 && budgetPosition < budgetRows
    const unitsReady = p.unitTables.some((unitPath) => {
      const owner = unitPath.includes('.') ? path(form, unitPath.split('.')[0]) : null
      if (owner?.visible === false) return false
      const table = path(form, unitPath)
      if (!table || typeof table.getColumn !== 'function') return false
      for (let row = 0; row < Number(table.rowcount ?? 0); row++) {
        if (
          String(table.getColumn(row, p.unitCode) ?? '').trim() &&
          String(table.getColumn(row, p.unitName) ?? '').trim()
        )
          return true
      }
      return false
    })
    return { state: 'pumui', ready: budgetSelected && unitsReady }
  }
  let openedMenu = false
  if (tryOpenMenu && map.menu && /^[A-Za-z0-9_]{1,40}$/.test(map.menu.pumuiMenuId)) {
    try {
      const opener = path(app, map.menu.openerPath)
      const fn = opener?.[map.menu.openFn]
      const menus = path(app, map.menu.menuList)
      const ready = !menus || typeof menus.rowcount !== 'number' || menus.rowcount > 0
      if (typeof fn === 'function' && ready) {
        fn.call(opener, map.menu.pumuiMenuId)
        openedMenu = true
      }
    } catch {
      openedMenu = false
    }
  }
  return { state: 'other-screen', openedMenu }
}

export interface EdufinePageInput {
  map: ScreenMap
  pkg: PumuiPackage
  unitAliases: Readonly<Record<string, readonly string[]>>
}

/** Runs in the Nexacro page's main world. It only edits the bound form dataset. */
export function edufinePage({
  map,
  pkg,
  unitAliases,
}: EdufinePageInput):
  | { ok: true; written: number; next: number; alreadyApplied?: boolean }
  | { ok: false; reason: string } {
  const path = (root: any, value: string): any =>
    value.split('.').reduce((cur, key) => cur?.[key], root)
  const normText = (value: unknown): string => String(value ?? '').replace(/\r\n/g, '\n')
  const app = (window as any).nexacro?.getApplication?.()
  if (!app) return { ok: false, reason: 'K-에듀파인 화면의 프로그램 객체를 찾지 못했어요.' }
  const frame = path(app, map.workFramePath)
  const form = path(frame?.getActiveFrame?.(), map.workFormPath)
  const p = map.pumui
  const grid = path(form, p.grid)
  const ds = grid?.getBindDataset?.()
  const add = path(form, p.rowAddHandler)
  const button = path(form, p.rowAddButton)
  const title = path(form, p.title)
  const summary = path(form, p.summary)
  const budget = path(form, p.budget)
  if (
    !form ||
    !ds ||
    typeof ds.setColumn !== 'function' ||
    typeof ds.getColumn !== 'function' ||
    typeof ds.deleteRow !== 'function' ||
    typeof add !== 'function' ||
    !title?.set_value ||
    !summary?.set_value
  )
    return { ok: false, reason: 'K-에듀파인 품의등록 화면을 열어 주세요.' }
  const budgetRows = Number(budget?.rowcount ?? 0)
  const budgetPosition = Number(budget?.rowposition ?? -1)
  if (budgetRows <= 0 || budgetPosition < 0 || budgetPosition >= budgetRows)
    return { ok: false, reason: '예산 내역에서 사용할 예산 줄을 먼저 선택해 주세요.' }
  const c = p.columns
  const fail = (reason: string) => ({ ok: false as const, reason })
  const uncertain = (reason: string) =>
    fail(reason + ' 화면을 직접 확인하고 복구해 주세요. 자동 재전송하지 마세요.')
  const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b)
  const cell = (value: unknown) => {
    if (value === undefined) return ['undefined']
    if (value === null) return ['null']
    if (
      typeof value === 'string' ||
      typeof value === 'boolean' ||
      (typeof value === 'number' && Number.isFinite(value))
    )
      return [typeof value, value]
    throw Error('unsupported cell')
  }
  const snapshot = (table: any) => {
    const count = table?.getColCount?.()
    const rows = table?.rowcount
    if (!Number.isSafeInteger(count) || count <= 0 || !Number.isSafeInteger(rows) || rows < 0)
      throw Error('invalid dataset')
    const keys: string[] = Array.from({ length: count }, (_, i) => table.getColID(i))
    if (keys.some((key) => typeof key !== 'string' || !key) || new Set(keys).size !== keys.length)
      throw Error('invalid columns')
    return {
      keys,
      rows: Array.from({ length: rows }, (_, i) =>
        keys.map((key) => cell(table.getColumn(i, key))),
      ),
    }
  }
  const readUnits = () => {
    for (const unitPath of p.unitTables) {
      const owner = unitPath.includes('.') ? path(form, unitPath.split('.')[0]) : null
      if (owner?.visible === false) continue
      const table = path(form, unitPath)
      if (!table || typeof table.getColumn !== 'function') continue
      const units: { code: string; name: string }[] = []
      for (let row = 0; row < Number(table.rowcount ?? 0); row++) {
        const code = String(table.getColumn(row, p.unitCode) ?? '').trim()
        const name = String(table.getColumn(row, p.unitName) ?? '').trim()
        if (code && name) units.push({ code, name })
      }
      if (units.length) return { table, units, data: snapshot(table) }
    }
    throw Error('missing units')
  }
  const heading = () =>
    [title.value, summary.value].map((value) => {
      if (value !== null && value !== undefined && typeof value !== 'string')
        throw Error('invalid heading')
      return value ?? ''
    }) as [string, string]
  const validAmounts =
    pkg.items.length > 0 &&
    pkg.items.every(
      (item) =>
        Number.isFinite(item.quantity) &&
        item.quantity > 0 &&
        Number.isFinite(item.unitPrice) &&
        item.unitPrice >= 0 &&
        Number.isSafeInteger(item.amount) &&
        item.amount >= 0 &&
        Math.round(item.quantity * item.unitPrice) === item.amount,
    )
  if (
    !validAmounts ||
    !Number.isSafeInteger(pkg.total) ||
    pkg.total < 0 ||
    pkg.items.reduce((sum, item) => sum + item.amount, 0) !== pkg.total
  )
    return fail('품목 수량·단가·금액 또는 합계를 확인해 주세요.')
  try {
    const original = snapshot(ds)
    if (Object.values(c).some((key) => !original.keys.includes(key)))
      return fail('품목 열 구성을 확인하지 못했어요.')
    const originalBudget = snapshot(budget)
    const originalUnits = readUnits()
    const oldHeading = heading()
    const targetHeading = [pkg.title, pkg.summary].map(normText)
    if (oldHeading.some((value, i) => value && normText(value) !== targetHeading[i]))
      return fail('화면에 다른 제목이나 개요가 있어요. 새 품의등록 화면에서 보내 주세요.')
    const norm = (value: string) => value.replace(/\s/g, '').toUpperCase()
    const codes = pkg.items.map((item) => {
      const wanted = norm(item.unit)
      const names = [wanted, ...(unitAliases[wanted] ?? []).map(norm)]
      const matches = new Set(
        originalUnits.units.filter((u) => names.includes(norm(u.name))).map((u) => u.code),
      )
      return matches.size === 1 ? [...matches][0] : undefined
    })
    if (codes.some((code) => !code)) return fail('품목 단위를 유일하게 확인하지 못했어요.')
    const start = original.rows.length
    let expected = original
    let expectedHeading = oldHeading
    const contextMatches = () => {
      const currentApp = (window as any).nexacro?.getApplication?.()
      const currentForm = path(
        path(currentApp, map.workFramePath)?.getActiveFrame?.(),
        map.workFormPath,
      )
      if (
        currentApp !== app ||
        currentForm !== form ||
        path(form, p.grid)?.getBindDataset?.() !== ds ||
        path(form, p.budget) !== budget ||
        path(form, p.title) !== title ||
        path(form, p.summary) !== summary ||
        path(form, p.rowAddHandler) !== add ||
        path(form, p.rowAddButton) !== button ||
        Number(budget.rowposition) !== budgetPosition ||
        !same(snapshot(budget), originalBudget)
      )
        return false
      const currentUnits = readUnits()
      return (
        currentUnits.table === originalUnits.table && same(currentUnits.data, originalUnits.data)
      )
    }
    const stateMatches = () =>
      contextMatches() && same(snapshot(ds), expected) && same(heading(), expectedHeading)
    const matchesItem = (row: number, index: number) => {
      const item = pkg.items[index]!
      return (
        String(ds.getColumn(row, c.name) ?? '') === item.description &&
        String(ds.getColumn(row, c.spec) ?? '') === item.specification &&
        String(ds.getColumn(row, c.unit) ?? '') === codes[index] &&
        ds.getColumn(row, c.qty) != null &&
        ds.getColumn(row, c.price) != null &&
        String(ds.getColumn(row, c.qty)).trim() !== '' &&
        String(ds.getColumn(row, c.price)).trim() !== '' &&
        Number(ds.getColumn(row, c.qty)) === item.quantity &&
        Number(ds.getColumn(row, c.price)) === item.unitPrice
      )
    }
    if (!stateMatches()) return fail('입력 준비 중 화면이 바뀌었어요.')
    if (
      start === pkg.items.length &&
      same(oldHeading.map(normText), targetHeading) &&
      pkg.items.every((_, i) => matchesItem(i, i))
    )
      return { ok: true, written: 0, next: start, alreadyApplied: true }
    const names = new Set(pkg.items.map((item) => item.description.trim()))
    for (let row = 0; row < start; row++) {
      if (names.has(String(ds.getColumn(row, c.name) ?? '').trim()))
        return fail('같거나 일부 일치하는 품목이 있어요. 중복 입력을 중지했어요.')
    }
    const rollback = (reason: string) => {
      try {
        if (!stateMatches()) return uncertain(reason)
        while (expected.rows.length > start) {
          const remaining = { keys: expected.keys, rows: expected.rows.slice(0, -1) }
          ds.deleteRow(expected.rows.length - 1)
          if (
            !contextMatches() ||
            !same(snapshot(ds), remaining) ||
            !same(heading(), expectedHeading)
          )
            return uncertain(reason)
          expected = remaining
        }
        for (const [i, field] of [title, summary].entries()) {
          if (expectedHeading[i] === oldHeading[i]) continue
          const restored = [...expectedHeading] as [string, string]
          restored[i] = oldHeading[i]!
          field.set_value(restored[i])
          if (!contextMatches() || !same(snapshot(ds), expected) || !same(heading(), restored))
            return uncertain(reason)
          expectedHeading = restored
        }
        return fail(reason + ' 이번 입력을 되돌렸어요.')
      } catch {
        return uncertain(reason)
      }
    }
    try {
      for (const [index, item] of pkg.items.entries()) {
        if (!stateMatches()) return uncertain('입력 전 화면이 바뀌었어요.')
        add.call(form, button, {})
        const appended = snapshot(ds)
        if (!contextMatches() || !same(heading(), expectedHeading))
          return uncertain('행 추가 중 화면이나 예산이 바뀌었어요.')
        if (same(appended, expected))
          return rollback('품목 행을 추가하지 못했어요. 예산 선택 여부를 확인해 주세요.')
        if (
          !same(appended.keys, expected.keys) ||
          appended.rows.length !== expected.rows.length + 1 ||
          !same(appended.rows.slice(0, -1), expected.rows)
        )
          return uncertain('추가된 행을 안전하게 식별하지 못했어요.')
        expected = appended
        const row = expected.rows.length - 1
        for (const [key, value] of [
          [c.name, item.description],
          [c.spec, item.specification],
          [c.unit, codes[index]!],
          [c.qty, item.quantity],
          [c.price, item.unitPrice],
        ] as const) {
          if (!stateMatches()) return uncertain('품목 입력 전 화면이 바뀌었어요.')
          ds.setColumn(row, key, value)
          const changed = snapshot(ds)
          if (
            !contextMatches() ||
            !same(heading(), expectedHeading) ||
            !same(changed.keys, expected.keys) ||
            changed.rows.length !== expected.rows.length ||
            !same(changed.rows.slice(0, row), expected.rows.slice(0, row))
          )
            return uncertain('품목 입력 중 다른 행이나 예산이 바뀌었어요.')
          expected = changed
        }
        if (!matchesItem(row, index)) return rollback('품목 입력값을 다시 확인하지 못했어요.')
      }
      for (const [i, field] of [title, summary].entries()) {
        if (!stateMatches()) return uncertain('제목·개요 입력 전 화면이 바뀌었어요.')
        const desired = [pkg.title, pkg.summary][i]!
        const changed = [...expectedHeading] as [string, string]
        field.set_value(desired)
        const observed = heading()
        changed[i] = observed[i]!
        if (!contextMatches() || !same(snapshot(ds), expected) || !same(observed, changed))
          return uncertain('제목·개요 입력 중 다른 값이 바뀌었어요.')
        expectedHeading = changed
        if (normText(observed[i]) !== targetHeading[i])
          return rollback('제목·개요 입력값이 달라요.')
      }
      if (!stateMatches() || !pkg.items.every((_, i) => matchesItem(start + i, i)))
        return uncertain('최종 입력값을 다시 확인하지 못했어요.')
      const total = pkg.items.reduce(
        (sum, _, i) =>
          sum +
          Math.round(
            Number(ds.getColumn(start + i, c.qty)) * Number(ds.getColumn(start + i, c.price)),
          ),
        0,
      )
      if (total !== pkg.total) return rollback('입력 금액 합계가 달라요.')
      return { ok: true, written: pkg.items.length, next: pkg.items.length }
    } catch {
      return rollback('K-에듀파인 입력 중 오류가 났어요.')
    }
  } catch {
    return fail('입력 전에 화면 데이터나 단위 목록을 안전하게 읽지 못했어요.')
  }
}
