import { describe, expect, it } from 'vitest'
import { parseNeisRoster } from '../src/neis-v2'

describe('independent roster input', () => {
  it('preserves distinct numbers for identical names', () => {
    expect(parseNeisRoster('8\tKim\r\n3\tKim\n')).toEqual([
      { number: 8, name: 'Kim' },
      { number: 3, name: 'Kim' },
    ])
  })
  it.each([
    '',
    '1 Kim',
    '1\t',
    '0\tKim',
    '1.5\tKim',
    '1\tKim\n1\tLee',
    '1\tKim\n\n2\tLee',
    '1\tKim\textra',
    '1\t Kim',
  ])('rejects ambiguous input: %s', (value) => {
    expect(parseNeisRoster(value)).toBeNull()
  })
})
