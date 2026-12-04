import { describe, expect, it } from 'vitest'
import { FEATURES, featureInfo, featuresOf } from '../../src/core/registry'

describe('the feature list', () => {
  it('has 품의 on K-에듀파인', () => {
    expect(featuresOf('edufine')).toEqual([
      expect.objectContaining({ id: 'edufine-pumui', title: '품의', site: 'edufine' }),
    ])
  })

  it('finds a feature by id and nothing for an unknown one', () => {
    expect(featureInfo('edufine-pumui')?.send).toBe('K-에듀파인으로 보내기')
    expect(featureInfo('x')).toBeUndefined()
  })

  it('has 생기부 on NEIS, first in the popup', () => {
    expect(featuresOf('neis')).toEqual([
      expect.objectContaining({ id: 'neis-record', title: '생기부', site: 'neis' }),
    ])
    expect(FEATURES[0].send).toBe('나이스로 보내기')
  })

  it('keeps ids unique, in the allowed form, with a title, a send button and what comes first', () => {
    const ids = FEATURES.map((f) => f.id)
    expect(new Set(ids).size).toBe(ids.length)
    for (const f of FEATURES) {
      expect(f.id).toMatch(/^[a-z0-9-]{1,40}$/)
      expect(f.title.trim()).not.toBe('')
      expect(f.send.trim()).not.toBe('')
      expect(f.before.trim()).not.toBe('')
    }
  })
})
