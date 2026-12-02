export type DirectFeature = 'neis-record' | 'edufine-pumui'
export type DirectTransferStage =
  | 'browser-opening'
  | 'waiting-login'
  | 'finding-screen'
  | 'waiting-selection'
  | 'writing'
  | 'verifying'
  | 'done'
  | 'failed'
  | 'cancelled'
export interface DirectTransferProgress {
  requestId: string
  feature: DirectFeature
  stage: DirectTransferStage
  hint?: string
  elapsedMs: number
  appVersion?: string
  /** the steps taken toward the input screen, for 진단 복사 (labels and counts only) */
  events?: DirectTransferEvent[]
}
/**
 * One step toward the input screen: which browser was used, a menu pressed, whether the
 * expected screen followed. Never an account, a student, record text or page content.
 */
export interface DirectTransferEvent {
  step: string
  outcome: string
  candidateCount?: number
  clickAttempted?: boolean
  method?: string
  /** 화면 조사 as JSON: menu labels, element kinds and screen-engine control names only */
  detail?: string
  atMs: number
}
export type DirectTransferResult =
  | {
      ok: true
      route: 'direct'
      message: string
      written: number
      next: number
      startedFrom?: number
    }
  | { ok: false; route: 'direct'; message: string }

export type DirectTransfer = (
  feature: string,
  text: string,
  requestId?: string,
) => Promise<DirectTransferResult>
