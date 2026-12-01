export interface TransferCell {
  id: string
  value: string
}

export interface TransferRequest {
  requestId: string
  screen: string
  targets: readonly TransferCell[]
}

export interface TransferSnapshot {
  screen: string
  complete: boolean
  cells: TransferCell[]
}

export type TransferPlan = Readonly<{
  requestId: string
  screen: string
  targets: readonly Readonly<TransferCell>[]
  before: readonly Readonly<TransferCell>[]
}>

type ErrorCode =
  | 'invalid-request'
  | 'invalid-snapshot'
  | 'missing-target'
  | 'state-mismatch'
  | 'read-failed'
  | 'write-failed'
  | 'cancelled'
type Status = 'preflight-blocked' | 'verified' | 'rolled-back' | 'recovery-required' | 'cancelled'
export interface TransferResult {
  version: 1
  requestId: string
  status: Status
  code: ErrorCode | 'ok'
  stage: 'preflight' | 'writing' | 'verifying' | 'rollback'
  targetCount: number
  attemptedCount: number
}

const validRequestId = (id: string): boolean =>
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(id)

function indexCells(cells: readonly TransferCell[]): Map<string, string> | undefined {
  const indexed = new Map<string, string>()
  for (const cell of cells) {
    if (
      !cell ||
      typeof cell.id !== 'string' ||
      !cell.id.trim() ||
      typeof cell.value !== 'string' ||
      indexed.has(cell.id)
    )
      return undefined
    indexed.set(cell.id, cell.value)
  }
  return indexed
}

export function validateRequest(
  request: TransferRequest,
): { ok: true } | { ok: false; code: 'invalid-request' } {
  if (
    !request ||
    typeof request.requestId !== 'string' ||
    !validRequestId(request.requestId) ||
    typeof request.screen !== 'string' ||
    !request.screen.trim() ||
    !Array.isArray(request.targets) ||
    !request.targets.length ||
    !indexCells(request.targets)
  )
    return { ok: false, code: 'invalid-request' }
  return { ok: true }
}

function immutableCells(cells: readonly TransferCell[]): readonly Readonly<TransferCell>[] {
  return Object.freeze(cells.map(({ id, value }) => Object.freeze({ id, value })))
}

export function planTransfer(
  request: TransferRequest,
  snapshot: TransferSnapshot,
): { ok: true; plan: TransferPlan } | { ok: false; status: 'preflight-blocked'; code: ErrorCode } {
  if (!validateRequest(request).ok)
    return { ok: false, status: 'preflight-blocked', code: 'invalid-request' }
  const cells =
    snapshot?.complete === true &&
    snapshot.screen === request.screen &&
    Array.isArray(snapshot.cells)
      ? indexCells(snapshot.cells)
      : undefined
  if (!cells) return { ok: false, status: 'preflight-blocked', code: 'invalid-snapshot' }
  if (request.targets.some((target) => !cells.has(target.id)))
    return { ok: false, status: 'preflight-blocked', code: 'missing-target' }
  return {
    ok: true,
    plan: Object.freeze({
      requestId: request.requestId,
      screen: request.screen,
      targets: immutableCells(request.targets),
      before: immutableCells(snapshot.cells),
    }),
  }
}

function matches(plan: TransferPlan, snapshot: TransferSnapshot, completed: number): boolean {
  if (
    snapshot?.complete !== true ||
    snapshot.screen !== plan.screen ||
    !Array.isArray(snapshot.cells)
  )
    return false
  const actual = indexCells(snapshot.cells)
  if (!actual || actual.size !== plan.before.length) return false
  const expected = new Map(plan.before.map((cell) => [cell.id, cell.value]))
  for (const target of plan.targets.slice(0, completed)) expected.set(target.id, target.value)
  return [...expected].every(([id, value]) => actual.get(id) === value)
}

function result(
  plan: TransferPlan,
  status: Status,
  code: TransferResult['code'],
  stage: TransferResult['stage'],
  attemptedCount: number,
): TransferResult {
  return {
    version: 1,
    requestId: validRequestId(plan.requestId) ? plan.requestId : '',
    status,
    code,
    stage,
    targetCount: plan.targets.length,
    attemptedCount,
  }
}

export function verifyTransfer(
  plan: TransferPlan,
  snapshot: TransferSnapshot,
  mode: 'commit' | 'rollback' = 'commit',
  attemptedCount = plan.targets.length,
): TransferResult {
  const rollback = mode === 'rollback'
  const verified = matches(plan, snapshot, rollback ? 0 : plan.targets.length)
  return result(
    plan,
    verified ? (rollback ? 'rolled-back' : 'verified') : 'recovery-required',
    verified ? 'ok' : 'state-mismatch',
    rollback ? 'rollback' : 'verifying',
    attemptedCount,
  )
}

/** The adapter must read a complete, pinned screen and write to that same identity. */
export interface TransferAdapter {
  read(): Promise<TransferSnapshot>
  write(target: Readonly<TransferCell>): Promise<void>
  cancelled?(): boolean
}

/** No automatic retry or rollback: a failed write may already have taken effect. */
export async function executeTransfer(
  plan: TransferPlan,
  adapter: TransferAdapter,
): Promise<TransferResult> {
  let attempted = 0
  let completed = 0
  const stop = (code: ErrorCode, stage: TransferResult['stage']) =>
    result(
      plan,
      attempted ? 'recovery-required' : code === 'cancelled' ? 'cancelled' : 'preflight-blocked',
      code,
      stage,
      attempted,
    )
  for (const target of plan.targets) {
    const stage = attempted ? 'writing' : 'preflight'
    if (adapter.cancelled?.()) return stop('cancelled', stage)
    let snapshot: TransferSnapshot
    try {
      snapshot = await adapter.read()
    } catch {
      return stop('read-failed', stage)
    }
    if (!matches(plan, snapshot, completed)) return stop('state-mismatch', stage)
    if (adapter.cancelled?.()) return stop('cancelled', stage)
    if (snapshot.cells.some((cell) => cell.id === target.id && cell.value === target.value)) {
      completed++
      continue
    }
    attempted++
    try {
      await adapter.write(target)
    } catch {
      return stop('write-failed', 'writing')
    }
    completed++
  }
  try {
    return verifyTransfer(plan, await adapter.read(), 'commit', attempted)
  } catch {
    return stop('read-failed', 'verifying')
  }
}

export const NEIS_BYTE_LIMIT = 1500

/** Existing v1 byte-count convention; field-specific limits still need field evidence. */
export function neisBytes(text: string): number {
  let total = 0
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i)
    if (code === 0x0a) total += 2
    else if (code >= 0xac00 && code <= 0xd7a3) total += 3
    else total += 1
  }
  return total
}

export function validateDirectRecords(
  mode: 'subject' | 'behavior' | 'activity',
  students: readonly { name: string; text: string }[],
): 'invalid-names' | 'byte-limit' | null {
  const names = students.map((student) => student.name.replace(/\s/g, ''))
  if (names.some((name) => !name) || new Set(names).size !== names.length) return 'invalid-names'
  if (mode !== 'activity' && students.some((student) => neisBytes(student.text) > NEIS_BYTE_LIMIT))
    return 'byte-limit'
  return null
}

export * from './neis-v2'

export type RecordDestination =
  | { screen: 'behavior' | 'career' | 'club' | 'autonomy' | 'autonomy-club' }
  | { screen: 'semester' | 'subject'; subject: string }

export function parseRecordDestination(mode: string, raw: unknown): RecordDestination | null {
  if (!raw || typeof raw !== 'object' || !('screen' in raw)) return null
  const screen = raw.screen
  if (mode === 'behavior' && screen === 'behavior') return { screen }
  if (
    mode === 'activity' &&
    (screen === 'career' ||
      screen === 'club' ||
      screen === 'autonomy' ||
      screen === 'autonomy-club')
  )
    return { screen }
  if (
    mode === 'subject' &&
    (screen === 'semester' || screen === 'subject') &&
    'subject' in raw &&
    typeof raw.subject === 'string' &&
    raw.subject.trim() &&
    raw.subject.length <= 200
  )
    return { screen, subject: raw.subject.trim() }
  return null
}

export function makeRecordDestination(mode: string, school: string, area: string, subject: string) {
  if (mode === 'behavior') return { screen: 'behavior' } as const
  if (!['elementary', 'middle', 'high'].includes(school)) return null
  if (
    mode === 'activity' &&
    !(
      school === 'elementary' ? ['career', 'autonomy-club'] : ['career', 'club', 'autonomy']
    ).includes(area)
  )
    return null
  return parseRecordDestination(mode, {
    screen: mode === 'activity' ? area : school === 'elementary' ? 'semester' : 'subject',
    subject,
  })
}
