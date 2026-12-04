import { describe, expect, it } from 'vitest'
import { isSealed, pinProblem, seal, unseal } from '../../src/core/vault'

/** few rounds: the tests check the sealing, not its slowness */
const FAST = 1_000

describe('the sign-in vault', () => {
  it('opens with the PIN it was locked with, and only with it', async () => {
    const sealed = await seal({ id: 'teacher01', password: 'pw!234' }, '482913', FAST)
    expect(isSealed(sealed)).toBe(true)
    expect(JSON.stringify(sealed)).not.toContain('pw!234')
    expect(JSON.stringify(sealed)).not.toContain('teacher01')
    expect(await unseal(sealed, '482913')).toEqual({ id: 'teacher01', password: 'pw!234' })
    expect(await unseal(sealed, '482914')).toBeNull()
  })

  it('seals the same sign-in differently each time', async () => {
    const a = await seal({ id: '', password: 'same' }, '482913', FAST)
    const b = await seal({ id: '', password: 'same' }, '482913', FAST)
    expect(a.data).not.toBe(b.data)
    expect(a.salt).not.toBe(b.salt)
  })

  it('turns down a damaged seal and weak PINs', async () => {
    const sealed = await seal({ id: '', password: 'x' }, '482913', FAST)
    expect(await unseal({ ...sealed, data: sealed.data.slice(4) }, '482913')).toBeNull()
    expect(isSealed({ v: 1 })).toBe(false)
    expect(pinProblem('12345')).toMatch('6자 이상')
    expect(pinProblem('111111')).toMatch('쓸 수 없어요')
    expect(pinProblem('123456')).toMatch('쓸 수 없어요')
    expect(pinProblem('482913')).toBeNull()
  })
})
