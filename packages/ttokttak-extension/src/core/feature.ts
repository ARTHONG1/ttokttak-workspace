/**
 * A task of 똑딱작업실 on a school work site (a send button in the extension's popup). Its
 * names live in core/registry.ts; its page part lives in src/features/<id>/ and gets only
 * this context, so a task never reaches into another task or into how the extension passes
 * work around.
 */
import type { Panel } from '../ext/page-ui'

/** the work sites 똑딱작업실 knows; each new site is a deliberate change of the permissions */
export type SiteId = 'edufine' | 'neis'

/** what the teacher calls each site (it: with its object particle) */
export const SITE_NAMES: Readonly<Record<SiteId, { name: string; it: string }>> = {
  edufine: { name: 'K-에듀파인', it: 'K-에듀파인을' },
  neis: { name: '나이스', it: '나이스를' },
}

export interface FeatureInfo {
  /** stable id: work, storage keys and the /go page use it (a-z, 0-9 and -) */
  id: string
  /** what the popup calls the work it holds for this task */
  title: string
  site: SiteId
  /** the popup button that fills the site page open in front */
  send: string
  /** what the teacher does on the site before pressing it */
  before: string
}

export interface FeatureContext {
  panel: Panel
  /** a line for the diagnostic file's log */
  step(s: string): void
  /** the folded 「문제가 있을 때」 part: self-check and diagnostic file */
  trouble(): HTMLElement
}

export interface Feature extends FeatureInfo {
  /** fill the open site page with the work the extension holds (its text) */
  run(ctx: FeatureContext, text: string): Promise<void>
}
