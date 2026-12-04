import { describe, expect, it } from 'vitest'
import {
  ROSTER_ROUTE,
  isPortalHost,
  parseNeisRoutes,
  portalUrl,
  routeTo,
} from '../../../src/sites/neis/route-map'
import { parseScreenMap, DEFAULT_SCREEN_MAP } from '../../../src/sites/edufine/screen-map'

describe('the way to NEIS screens', () => {
  it('opens each 교육청 업무포털 and knows its pages', () => {
    expect(portalUrl('ice')).toBe('https://ice.eduptl.kr/')
    expect(isPortalHost('ice.eduptl.kr')).toBe(true)
    expect(isPortalHost('ice.eduptl.kr.example.com')).toBe(false)
  })

  it('goes the desktop way to 행발, and ends the roster with its download', () => {
    const behavior = routeTo({ screen: 'behavior' })
    expect(behavior.titles).toEqual(['행동특성및종합의견'])
    expect(behavior.path.at(-2)).toEqual(['학생생활'])
    expect(behavior.download).toBeUndefined()
    expect(routeTo('roster')).toBe(ROSTER_ROUTE)
    expect(ROSTER_ROUTE.download?.length).toBeGreaterThan(0)
  })

  it('takes the 화면 이름표 changes, and leaves a broken NEIS block out', () => {
    const changes = parseNeisRoutes({
      revision: '2026-12-05 인천',
      routes: { roster: { path: [['학급담임'], ['학급명렬표']], titles: ['학급명렬표'] } },
    })
    expect(changes?.routes.roster.titles).toEqual(['학급명렬표'])
    const roster = routeTo('roster', changes)
    expect(roster.path).toEqual([['학급담임'], ['학급명렬표']])
    expect(roster.download).toEqual(ROSTER_ROUTE.download)
    expect(routeTo({ screen: 'behavior' }, changes).titles).toEqual(['행동특성및종합의견'])
    expect(parseNeisRoutes({ revision: 'x', routes: { roster: { titles: [''] } } })).toBeNull()

    const table = JSON.stringify({
      ...DEFAULT_SCREEN_MAP,
      neis: { revision: 'x', routes: { roster: { titles: 5 } } },
    })
    const map = parseScreenMap(table)
    expect(map?.pumui.grid).toBe(DEFAULT_SCREEN_MAP.pumui.grid)
    expect(map?.neis).toBeUndefined()
    const good = parseScreenMap(
      JSON.stringify({ ...DEFAULT_SCREEN_MAP, neis: { revision: 'x', routes: {} } }),
    )
    expect(good?.neis?.revision).toBe('x')
  })
})
