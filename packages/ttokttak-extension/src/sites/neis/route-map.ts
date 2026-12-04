/**
 * Where a teacher's NEIS is and the way to each of its screens. The way to each 생기부 screen
 * comes from @genoffice/school-transfer (the desktop app goes the same way); the 화면 이름표
 * the web app serves (screen-map.json, its optional "neis" block) can change any of them for
 * every installed extension at once, so a 교육청 whose menus read differently is fixed without a
 * new extension. The roster's way is a first guess until a 화면 구조 기록 from a school confirms it.
 */
import { neisRoute, type Route } from '@genoffice/school-transfer/neis-route'
import type { RecordDestination } from '@genoffice/school-transfer'

/** the 17 교육청 and the code of their 업무포털 (https://<code>.eduptl.kr) and NEIS */
export const OFFICES: readonly { code: string; name: string }[] = [
  { code: 'sen', name: '서울' },
  { code: 'pen', name: '부산' },
  { code: 'dge', name: '대구' },
  { code: 'ice', name: '인천' },
  { code: 'gen', name: '광주' },
  { code: 'dje', name: '대전' },
  { code: 'use', name: '울산' },
  { code: 'sje', name: '세종' },
  { code: 'goe', name: '경기' },
  { code: 'gwe', name: '강원' },
  { code: 'cbe', name: '충북' },
  { code: 'cne', name: '충남' },
  { code: 'jbe', name: '전북' },
  { code: 'jne', name: '전남' },
  { code: 'gbe', name: '경북' },
  { code: 'gne', name: '경남' },
  { code: 'jje', name: '제주' },
]

export const isOffice = (code: unknown): code is string =>
  typeof code === 'string' && OFFICES.some((o) => o.code === code)

/** the 업무포털 a teacher signs in to before NEIS */
export const portalUrl = (code: string): string => 'https://' + code + '.eduptl.kr/'

export function isPortalHost(hostname: string): boolean {
  return /^[a-z]+\.eduptl\.kr$/.test(hostname)
}

/**
 * The class roster (명렬표), downloaded as a spreadsheet. A guess at the menu and button names
 * until a school's 화면 구조 기록 shows them; the 화면 이름표 corrects it.
 */
export const ROSTER_ROUTE: Route = {
  path: [
    ['전체메뉴', '업무메뉴'],
    ['학급담임'],
    ['학적'],
    ['학급명렬표', '명렬표', '학생명렬표', '학급별명렬표', '반별명렬표', '학생명부'],
  ],
  titles: ['학급명렬표', '명렬표', '학생명렬표', '학급별명렬표', '반별명렬표', '학생명부'],
  tabs: [],
  headings: ['성명'],
  download: ['엑셀', '엑셀저장', '엑셀다운로드', '엑셀내려받기', 'Excel', '내려받기', '다운로드'],
}

/** the parts of a way the 화면 이름표 may replace */
export type RouteChange = Partial<Pick<Route, 'path' | 'titles' | 'tabs' | 'headings' | 'download'>>

/** the "neis" block of the 화면 이름표: changes to the ways, by screen (and 'roster') */
export interface NeisRoutes {
  revision: string
  routes: Record<string, RouteChange>
}

const isNames = (v: unknown): v is string[] =>
  Array.isArray(v) &&
  v.length > 0 &&
  v.every((s) => typeof s === 'string' && s.trim() && s.length <= 40)

/** the "neis" block when it is one this version reads, else null */
export function parseNeisRoutes(raw: unknown): NeisRoutes | null {
  const block = raw as { revision?: unknown; routes?: unknown } | null
  if (!block || typeof block !== 'object' || typeof block.revision !== 'string') return null
  if (!block.routes || typeof block.routes !== 'object') return null
  const routes: Record<string, RouteChange> = {}
  for (const [screen, change] of Object.entries(block.routes as Record<string, unknown>)) {
    if (!/^[a-z-]{2,30}$/.test(screen) || !change || typeof change !== 'object') return null
    const c = change as Record<string, unknown>
    const out: RouteChange = {}
    if (c.path !== undefined) {
      if (!Array.isArray(c.path) || !c.path.length || !c.path.every(isNames)) return null
      out.path = c.path as string[][]
    }
    for (const key of ['titles', 'tabs', 'headings', 'download'] as const) {
      if (c[key] === undefined) continue
      if (key === 'tabs' ? !Array.isArray(c[key]) : !isNames(c[key])) return null
      out[key] = c[key] as string[]
    }
    routes[screen] = out
  }
  return { revision: block.revision, routes }
}

/** the way to a 생기부 screen ('roster': the class roster), with the 화면 이름표's changes */
export function routeTo(target: RecordDestination | 'roster', changes?: NeisRoutes | null): Route {
  const base = target === 'roster' ? ROSTER_ROUTE : neisRoute(target)
  const change = changes?.routes[target === 'roster' ? 'roster' : target.screen]
  return change ? { ...base, ...change } : base
}
