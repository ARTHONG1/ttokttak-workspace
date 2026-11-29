import { describe, expect, it } from 'vitest'
import {
  planTransfer,
  verifyTransfer,
  executeTransfer,
  validateRequest,
  validateDirectRecords,
  type TransferSnapshot,
  type TransferRequest,
} from '../src/index'

const request: TransferRequest = {
  requestId: '00000000-0000-4000-8000-000000000001',
  screen: 'screen-a',
  targets: [
    { id: 'a', value: 'new a' },
    { id: 'b', value: 'new b' },
  ],
}
const initial = (): TransferSnapshot => ({
  screen: 'screen-a',
  complete: true,
  cells: [
    { id: 'a', value: 'old a' },
    { id: 'b', value: 'old b' },
    { id: 'c', value: 'untouched' },
  ],
})
function planned() {
  const result = planTransfer(request, initial())
  if (!result.ok) throw Error('expected a plan')
  return result.plan
}

describe('school transfer', () => {
  it('rejects duplicate and empty target IDs', () => {
    expect(
      validateRequest({ ...request, targets: [request.targets[0], request.targets[0]] }).ok,
    ).toBe(false)
    expect(validateRequest({ ...request, targets: [{ id: '', value: 'x' }] }).ok).toBe(false)
  })
  it.each(['missing', 'duplicate', 'incomplete', 'screen'])('blocks a %s snapshot', (kind) => {
    const snapshot = initial()
    if (kind === 'missing') {
      snapshot.cells.pop()
      snapshot.cells.pop()
    }
    if (kind === 'duplicate') snapshot.cells.push(snapshot.cells[0])
    if (kind === 'incomplete') snapshot.complete = false
    if (kind === 'screen') snapshot.screen = 'other'
    expect(planTransfer(request, snapshot).ok).toBe(false)
  })
  it('verifies exact target and non-target values independently of ordering', () => {
    const snapshot = initial()
    snapshot.cells[0].value = 'new a'
    snapshot.cells[1].value = 'new b'
    expect(verifyTransfer(planned(), snapshot).status).toBe('verified')
    snapshot.cells.reverse()
    expect(verifyTransfer(planned(), snapshot).status).toBe('verified')
    snapshot.cells[0].value = 'changed'
    expect(verifyTransfer(planned(), snapshot).status).toBe('recovery-required')
  })
  it('only reports rollback after an explicit rollback check', () => {
    expect(verifyTransfer(planned(), initial()).status).toBe('recovery-required')
    expect(verifyTransfer(planned(), initial(), 'rollback').status).toBe('rolled-back')
  })
  it('blocks stale initial values before any write', async () => {
    const snapshot = initial()
    snapshot.cells[0].value = 'external edit'
    let writes = 0
    const result = await executeTransfer(planned(), {
      read: async () => snapshot,
      write: async () => {
        writes++
      },
    })
    expect(result.status).toBe('preflight-blocked')
    expect(writes).toBe(0)
  })
  it('rechecks every write and stops after a non-target change', async () => {
    const snapshot = initial()
    const writes: string[] = []
    const result = await executeTransfer(planned(), {
      read: async () => snapshot,
      write: async (target) => {
        writes.push(target.id)
        snapshot.cells[0].value = target.value
        snapshot.cells[2].value = 'external edit'
      },
    })
    expect(result.status).toBe('recovery-required')
    expect(writes).toEqual(['a'])
    expect(JSON.stringify(result)).not.toContain('external edit')
  })
  it('completes verified writes without retrying', async () => {
    const snapshot = initial()
    const result = await executeTransfer(planned(), {
      read: async () => snapshot,
      write: async (target) => {
        const cell = snapshot.cells.find((c) => c.id === target.id)
        if (!cell) throw Error('missing cell')
        cell.value = target.value
      },
    })
    expect(result.status).toBe('verified')
  })
  it.each(['normal', 'changed', 'cancelled', 'uncertain'])(
    'handles an already matching target followed by a new target: %s',
    async (mode) => {
      const snapshot = initial()
      snapshot.cells[0].value = 'new a'
      const planned = planTransfer(request, snapshot)
      if (!planned.ok) throw Error('expected a plan')
      const writes: string[] = []
      let reads = 0
      const result = await executeTransfer(planned.plan, {
        read: async () => {
          reads++
          if (reads === 2 && mode === 'changed') snapshot.cells[2].value = 'external edit'
          return snapshot
        },
        cancelled: () => mode === 'cancelled' && reads >= 2,
        write: async (target) => {
          writes.push(target.id)
          snapshot.cells[1].value = target.value
          if (mode === 'uncertain') throw Error('write response lost')
        },
      })
      expect(writes).toEqual(mode === 'normal' || mode === 'uncertain' ? ['b'] : [])
      expect(result.attemptedCount).toBe(writes.length)
      expect(result.status).toBe(
        mode === 'normal'
          ? 'verified'
          : mode === 'changed'
            ? 'preflight-blocked'
            : mode === 'cancelled'
              ? 'cancelled'
              : 'recovery-required',
      )
    },
  )
  it('treats a thrown write as uncertain even when it is the first', async () => {
    const result = await executeTransfer(planned(), {
      read: async () => initial(),
      write: async () => {
        throw Error('private student text')
      },
    })
    expect(result.status).toBe('recovery-required')
    expect(JSON.stringify(result)).not.toContain('private student text')
  })
  it('cancels before any write', async () => {
    const result = await executeTransfer(planned(), {
      read: async () => initial(),
      write: async () => {
        throw Error('unexpected')
      },
      cancelled: () => true,
    })
    expect(result.status).toBe('cancelled')
  })
  it('keeps legacy direct validation consistent', () => {
    expect(
      validateDirectRecords('subject', [
        { name: '가 나', text: 'a' },
        { name: '가나', text: 'b' },
      ]),
    ).toBe('invalid-names')
    expect(validateDirectRecords('subject', [{ name: '가', text: '가'.repeat(501) }])).toBe(
      'byte-limit',
    )
    expect(validateDirectRecords('activity', [{ name: '가', text: '가'.repeat(501) }])).toBe(null)
  })
})
