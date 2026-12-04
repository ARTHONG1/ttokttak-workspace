/**
 * What crosses between a site page, the bridge, the popup and the extension background. The
 * bridge forwards only PAGE_REQUESTS; everything else is dropped. The page, the popup and
 * the background ship together, so these names change freely; what the web app and the
 * desktop app send keeps its old names too (see background.ts). Nothing is set by the
 * teacher.
 */
export const PAGE_REQUESTS = [
  'map:get',
  /** { feature }: the work the popup's send asked this tab to fill ({ ok, text }) */
  'run:take',
  'desktop:ping',
  'web:state',
  /** { site }: the page found that site running; remember the address and tab */
  'site:seen',
  /** [멈추기] on the page panel while the way to a NEIS screen runs */
  'journey:stop',
] as const
export type PageRequest = (typeof PAGE_REQUESTS)[number]

/** requests only the extension popup may make */
export const POPUP_REQUESTS = [
  /** the work held for each task, as the popup lists it (PopupState) */
  'popup:state',
  /** { tabId }: take the work the 똑딱작업실 web app in that tab has ready */
  'web:pull',
  /** { text }: keep work the teacher pasted or opened from a file */
  'paste:keep',
  /** { feature, tabId }: fill the site page in that tab with the task's work */
  'run:start',
  /** forget all held work */
  'inbox:clear',
  /** { kind: 'record' | 'roster', tabId }: the whole way to the NEIS screen (journey.ts) */
  'journey:start',
  /** { tabId }: the 화면 구조 기록 of that tab, as a file's text */
  'survey:record',
  /** the kept 업무포털 sign-in: whether there is one and whether it is open */
  'vault:state',
  /** { id, password, pin }: keep a sign-in, locked with the PIN */
  'vault:save',
  /** { pin }: open the kept sign-in until Chrome closes */
  'vault:open',
  'vault:lock',
  'vault:clear',
  /** the 교육청 and the 다운로드 사유 (NeisSettings) */
  'settings:get',
  /** { office?, reason? } */
  'settings:set',
] as const

export const PAGE_TAG = '__ttokEdufine'

/** the work held for a task, as the popup shows it */
export interface HeldWork {
  summary: string
  from: 'web' | 'desktop' | 'paste'
  receivedAt: number
}

/** popup:state: each task's held work, by task id (null: none) */
export type PopupState = Record<string, HeldWork | null>

export type PopupReply = { ok: true; message: string } | { ok: false; reason: string }

/** what [K-에듀파인으로 보내기] did with the browser */
export type Moved = 'focused' | 'opened' | 'unknown'

export type NativeReply =
  | { ok: true; text?: string | null; version?: string }
  | { ok: false; state: 'off' | 'missing'; reason: string }
