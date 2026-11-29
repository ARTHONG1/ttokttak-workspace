import {
  executeTransfer,
  planTransfer,
  neisBytes,
  NEIS_BYTE_LIMIT,
  type TransferCell,
  type TransferSnapshot,
} from './index'

export interface NeisIdentity {
  school: string
  year: number
  grade: number
  classNo: number
  schoolLevel: 'elementary' | 'middle' | 'high'
  term: 1 | 2
  record: 'elementary-subject' | 'subject' | 'behavior' | 'activity'
  item: string
}
export interface NeisV2 {
  kind: 'ttokttak.neis-record'
  version: 2
  requestId: string
  identity: NeisIdentity
  students: { number: number; name: string; text: string }[]
}
export interface NeisSnapshot {
  identity: NeisIdentity
  complete: boolean
  binding: string
  roster: { number: number; name: string; cellId: string }[]
  cells: TransferCell[]
}
export interface NeisAdapter {
  /** Identifier of an independently verified field binding. */
  binding: string
  read(): Promise<NeisSnapshot>
  /** Compare the complete expected state and perform one write in the same operation. */
  compareAndWrite(expected: NeisSnapshot, target: Readonly<TransferCell>): Promise<void>
  cancelled?(): boolean
}

const boundedInteger = (value: unknown, min: number, max: number): value is number =>
  typeof value === 'number' && Number.isInteger(value) && value >= min && value <= max
const label = (value: unknown): value is string =>
  typeof value === 'string' && value.length > 0 && value.length <= 200 && value === value.trim()
const object = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

function validIdentity(i: unknown): i is NeisIdentity {
  if (
    !object(i) ||
    !label(i.school) ||
    !boundedInteger(i.year, 1900, 2200) ||
    !boundedInteger(i.classNo, 1, 999) ||
    !boundedInteger(i.term, 1, 2)
  )
    return false
  if (i.schoolLevel !== 'elementary' && i.schoolLevel !== 'middle' && i.schoolLevel !== 'high')
    return false
  if (!boundedInteger(i.grade, 1, i.schoolLevel === 'elementary' ? 6 : 3)) return false
  switch (i.record) {
    case 'elementary-subject':
      return i.schoolLevel === 'elementary' && label(i.item)
    case 'subject':
      return i.schoolLevel !== 'elementary' && label(i.item)
    case 'behavior':
      return i.item === ''
    case 'activity':
      return i.schoolLevel === 'elementary'
        ? i.item === 'autonomy-club' || i.item === 'career'
        : i.item === 'autonomy' || i.item === 'club' || i.item === 'career'
    default:
      return false
  }
}
function validRequest(p: unknown): p is NeisV2 {
  if (
    !object(p) ||
    p.kind !== 'ttokttak.neis-record' ||
    p.version !== 2 ||
    typeof p.requestId !== 'string' ||
    !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(p.requestId) ||
    !validIdentity(p.identity) ||
    !Array.isArray(p.students) ||
    !p.students.length ||
    p.students.length > 60
  )
    return false
  const numbers = new Set<number>()
  for (const s of p.students) {
    if (
      !object(s) ||
      !boundedInteger(s.number, 1, 999) ||
      !label(s.name) ||
      typeof s.text !== 'string' ||
      numbers.has(s.number)
    )
      return false
    if (p.identity.record !== 'activity' && neisBytes(s.text) > NEIS_BYTE_LIMIT) return false
    numbers.add(s.number)
  }
  return p.students.some((s) => s.text.trim().length > 0)
}
export function parseNeisV2(
  text: string,
): { ok: true; pkg: NeisV2 } | { ok: false; reason: string } {
  const fail = {
    ok: false,
    reason: '학교·학년도·학급·학생 번호와 기록 항목을 확인한 전송 자료가 필요해요.',
  } as const
  if (text.length > 100_000) return fail
  try {
    const p: unknown = JSON.parse(text)
    return validRequest(p) ? { ok: true, pkg: p } : fail
  } catch {
    return fail
  }
}

export interface NeisMappingInput {
  requestId: string
  identity: NeisIdentity
  source: { id: string; name: string; text: string }[]
  mapping: { id: string; number: number }[]
  roster: { number: number; name: string }[]
  confirmed: boolean
}

/** A separately obtained class roster, one number and name per tab-separated line. */
export function parseNeisRoster(value: string): NeisMappingInput['roster'] | null {
  const lines = value.replace(/\r\n/g, '\n').replace(/\n$/, '').split('\n')
  if (lines.length > 60) return null
  const roster: NeisMappingInput['roster'] = []
  const used = new Set<number>()
  for (const line of lines) {
    const match = /^([1-9]\d{0,2})\t([^\t\r\n]+)$/.exec(line)
    if (!match || !label(match[2])) return null
    const number = Number(match[1])
    if (used.has(number)) return null
    used.add(number)
    roster.push({ number, name: match[2] })
  }
  return roster
}

/** Explicit, complete teacher mapping. A separately read screen must still be checked. */
export function buildMappedNeisV2(input: NeisMappingInput): ReturnType<typeof parseNeisV2> {
  const fail = {
    ok: false,
    reason: '전체 학급의 학생 번호와 이름을 일대일로 확인해 주세요.',
  } as const
  if (
    !input ||
    input.confirmed !== true ||
    !validIdentity(input.identity) ||
    !Array.isArray(input.source) ||
    !Array.isArray(input.mapping) ||
    !Array.isArray(input.roster) ||
    input.source.length === 0 ||
    input.source.length > 60 ||
    input.source.length !== input.mapping.length ||
    input.source.length !== input.roster.length
  )
    return fail
  const sources = new Map<string, NeisMappingInput['source'][number]>()
  const roster = new Map<number, string>()
  for (const s of input.source) {
    if (!s || !label(s.id) || !label(s.name) || typeof s.text !== 'string' || sources.has(s.id))
      return fail
    sources.set(s.id, s)
  }
  for (const r of input.roster) {
    if (!r || !boundedInteger(r.number, 1, 999) || !label(r.name) || roster.has(r.number))
      return fail
    roster.set(r.number, r.name)
  }
  const usedIds = new Set<string>()
  const usedNumbers = new Set<number>()
  const students: NeisV2['students'] = []
  for (const m of input.mapping) {
    if (
      !m ||
      !label(m.id) ||
      !boundedInteger(m.number, 1, 999) ||
      usedIds.has(m.id) ||
      usedNumbers.has(m.number)
    )
      return fail
    const s = sources.get(m.id)
    if (!s || roster.get(m.number) !== s.name) return fail
    usedIds.add(m.id)
    usedNumbers.add(m.number)
    students.push({ number: m.number, name: s.name, text: s.text })
  }
  students.sort((a, b) => a.number - b.number)
  return parseNeisV2(
    JSON.stringify({
      kind: 'ttokttak.neis-record',
      version: 2,
      requestId: input.requestId,
      identity: input.identity,
      students,
    }),
  )
}
function screenKey(i: NeisIdentity, binding: string): string {
  return JSON.stringify([
    i.school,
    i.year,
    i.grade,
    i.classNo,
    i.schoolLevel,
    i.term,
    i.record,
    i.item,
    binding,
  ])
}
function checkedSnapshot(
  p: NeisV2,
  s: NeisSnapshot,
  binding: string,
): TransferSnapshot | undefined {
  if (
    !s ||
    !validIdentity(s.identity) ||
    s.complete !== true ||
    !label(binding) ||
    s.binding !== binding ||
    screenKey(s.identity, s.binding) !== screenKey(p.identity, binding) ||
    !Array.isArray(s.roster) ||
    s.roster.length !== p.students.length ||
    !Array.isArray(s.cells)
  )
    return undefined
  const numbers = new Set<number>()
  const cellIds = new Set<string>()
  const cells = new Map<string, string>()
  for (const c of s.cells) {
    if (!c || !label(c.id) || typeof c.value !== 'string' || cells.has(c.id)) return undefined
    cells.set(c.id, c.value)
  }
  for (const row of s.roster) {
    if (
      !row ||
      !boundedInteger(row.number, 1, 999) ||
      !label(row.cellId) ||
      !label(row.name) ||
      numbers.has(row.number) ||
      cellIds.has(row.cellId) ||
      !cells.has(row.cellId) ||
      !p.students.some((student) => student.number === row.number && student.name === row.name)
    )
      return undefined
    numbers.add(row.number)
    cellIds.add(row.cellId)
  }
  // Include number-to-cell mapping in the pinned screen identity, even when sorting changes.
  const mapping = [...s.roster]
    .sort((a, b) => a.number - b.number)
    .map((r) => [r.number, r.name, r.cellId])
  return {
    screen: JSON.stringify([screenKey(s.identity, binding), mapping]),
    complete: true,
    cells: s.cells,
  }
}
export function planNeisV2(p: NeisV2, s: NeisSnapshot, binding: string) {
  const fail = { ok: false, status: 'preflight-blocked', code: 'invalid-snapshot' } as const
  if (!validRequest(p)) return fail
  const snapshot = checkedSnapshot(p, s, binding)
  if (!snapshot) return fail
  const targets: TransferCell[] = []
  for (const student of p.students) {
    if (!student.text.trim()) continue
    const row = s.roster.find((r) => r.number === student.number)!
    const old = s.cells.find((c) => c.id === row.cellId)!.value
    // Existing text requires a separate explicitly confirmed overwrite workflow.
    if (old !== '' && old !== student.text) return fail
    targets.push({ id: row.cellId, value: student.text })
  }
  return planTransfer({ requestId: p.requestId, screen: snapshot.screen, targets }, snapshot)
}
export async function executeNeisV2(input: NeisV2, adapter: NeisAdapter) {
  const blocked = { status: 'preflight-blocked', attemptedCount: 0 } as const
  if (!validRequest(input)) return blocked
  const p = structuredClone(input)
  if (adapter.cancelled?.()) return { status: 'cancelled', attemptedCount: 0 } as const
  const binding = adapter.binding
  let first: NeisSnapshot
  try {
    first = structuredClone(await adapter.read())
  } catch {
    return blocked
  }
  const planned = planNeisV2(p, first, binding)
  if (!planned.ok) return blocked
  let expected = first
  return executeTransfer(planned.plan, {
    read: async () => {
      expected = structuredClone(await adapter.read())
      return checkedSnapshot(p, expected, binding) ?? { screen: '', complete: false, cells: [] }
    },
    write: (target) => adapter.compareAndWrite(structuredClone(expected), target),
    cancelled: () => adapter.cancelled?.() ?? false,
  })
}

/** Independent observations from the same uniquely identified screen context. */
export interface NeisObservations {
  data: NeisSnapshot
  screen: NeisSnapshot
  uniqueContext: boolean
}

export interface NeisVerifiedAdapter {
  binding: string
  readBoth(): Promise<NeisObservations>
  /** Recheck both observations and write in one guarded operation, or throw without writing.
   * The concrete binding must prevent changes between comparison and write.
   */
  compareAndWriteBoth(expected: NeisObservations, target: Readonly<TransferCell>): Promise<void>
  cancelled?(): boolean
}

function verifyObservations(
  p: NeisV2,
  observations: NeisObservations,
  binding: string,
): NeisSnapshot {
  if (observations.uniqueContext !== true || observations.data === observations.screen) {
    throw new Error('Ambiguous NEIS context')
  }
  const data = checkedSnapshot(p, observations.data, binding)
  const screen = checkedSnapshot(p, observations.screen, binding)
  if (
    !data ||
    !screen ||
    data.screen !== screen.screen ||
    data.cells.length !== screen.cells.length
  ) {
    throw new Error('NEIS roster or context mismatch')
  }
  const screenCells = new Map(screen.cells.map((cell) => [cell.id, cell.value]))
  if (data.cells.some((cell) => screenCells.get(cell.id) !== cell.value)) {
    throw new Error('NEIS screen and dataset values differ')
  }
  return observations.data
}

/** Shared verification contract. Production callers require a field-verified binding. */
export async function executeNeisVerified(input: NeisV2, adapter: NeisVerifiedAdapter) {
  const p = structuredClone(input)
  const binding = adapter.binding
  let expected: NeisObservations | undefined
  return executeNeisV2(p, {
    binding,
    read: async () => {
      const observations = structuredClone(await adapter.readBoth())
      const snapshot = verifyObservations(p, observations, binding)
      expected = observations
      return snapshot
    },
    compareAndWrite: async (_, target) => {
      if (!expected) throw new Error('Missing NEIS observations')
      await adapter.compareAndWriteBoth(structuredClone(expected), target)
    },
    cancelled: () => adapter.cancelled?.() ?? false,
  })
}

/** No production binding has been verified against the real NEIS screen and dataset. */
export const NEIS_DIRECT_UNVERIFIED =
  '나이스 직접 전송은 실제 학급·기록 항목과 입력 필드 검증이 끝나면 사용할 수 있어요. 지금은 글을 복사하거나 CSV로 내려받아 확인 후 입력해 주세요.'
