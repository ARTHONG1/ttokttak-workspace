/**
 * 똑딱생기부 무확장 나이스 전송 드라이버 (0.13.9 이식 엔진).
 * - 평소 Chrome/Edge 원격 디버깅 우선 연결, 미설정 시 순정 Chrome/Edge 전용 프로필 CDP 연결
 * - 업무포털 PIN 잠금 로그인·나이스 자동 열기·메뉴/과목/조회 이동·확인 대기 없는 즉시 첫 줄 입력·eXBuilder6 입력·Byte 검증
 * - SAENGGIBU_NEIS_ENGINE=legacy 환경변수로 기존 PlaywrightNeisDriver로 즉시 롤백 가능
 */
import {
  makeRecordDestination,
  parseNeisV2,
  validateDirectRecords,
} from '@genoffice/school-transfer'
import {
  acquireTransferLock,
  sharedTransferLockDir,
} from '@genoffice/school-transfer/transfer-lock'
import { join } from 'node:path'
import type { BrowserContext, Frame } from 'playwright-core'
import type { NeisResult, NeisStage } from '../../shared/api'
import { classResult, readClassInPage, type NeisClassResult } from '../../shared/neis-class'
import { parseRecordPackage, type RecordPackage } from '../../shared/record-package'
import {
  createNeisDriver,
  type DriverResult,
  type NeisDriver,
  type PlaywrightNeisDriver,
} from '../neis-driver'
import {
  TEACHER_CONTEXTS,
  connectOrLaunchNeisBrowser,
  probeTeacherBrowserStatus,
  type BrowserStatus,
} from './browser-connect'
import { OFFICE_PICKER_URL, runNeis0135Journey, type JourneyDiagnostic0135 } from './journey'
import {
  NeisSettingsStore,
  OFFICES,
  isNeisWork,
  isOffice,
  isPortal,
  officeOf,
  portalUrl,
  type ActionReply,
  type NeisSettingsData,
  type NeisVaultStatus,
} from './vault'

export type { ActionReply, BrowserStatus, JourneyDiagnostic0135, NeisSettingsData, NeisVaultStatus }
export { NeisSettingsStore, OFFICES, probeTeacherBrowserStatus }

export type Neis0135DriverResult =
  | { ok: true; written: number; next: number; startedFrom?: number; message?: string }
  | { ok: false; reason: string }

export interface Neis0135SendOptions {
  signal?: AbortSignal
  onStage?: (stage: NeisStage, hint?: string) => void
}

export interface SaenggibuNeisDriver extends NeisDriver {
  send(payload: RecordPackage, options?: Neis0135SendOptions): Promise<Neis0135DriverResult>
  readClass(): Promise<NeisClassResult>
  focusSendWindow(): Promise<void>
  close(): Promise<void>
  getLastDiagnostic?(): JourneyDiagnostic0135 | null
}

export interface Neis0135DriverOptions {
  /** 전송용 브라우저 전용 프로필 경로 (예: <userData>/neis-browser) */
  userDataDir: string
  /** neis-settings.json 저장 경로 (예: <userData>) */
  settingsDir: string
  store?: NeisSettingsStore
  lockDir?: string
  executablePath?: string
  waitTimeoutMs?: number
  navTimeoutMs?: number
  pollMs?: number
  portalFallbackMs?: number
  autoConfirm?: boolean
}

type Launch0135 = (
  options: Neis0135DriverOptions,
  signal?: AbortSignal,
  onTeacherApprovalWait?: (browser: 'chrome' | 'edge') => void,
) => Promise<BrowserContext>

const CANCELLED = '나이스 전송을 취소했어요.'
const WINDOW_CLOSED = '전송용 브라우저 창을 닫았어요. 다시 보내 주세요.'
const TIMEOUT = '나이스 전송 대기 시간이 지났어요.'

function effectiveFrameUrl(frame: Frame): string {
  let cur: Frame | null = frame
  while (cur && (!cur.url() || cur.url() === 'about:blank')) {
    cur = cur.parentFrame()
  }
  return cur?.url() ?? frame.url()
}

function interruptible<T>(
  work: Promise<T>,
  signal: AbortSignal,
  disposeLate?: (value: T) => void | Promise<void>,
  track?: (work: Promise<void>) => void,
): Promise<T> {
  return new Promise((resolve, reject) => {
    const stop = () => reject(signal.reason)
    signal.addEventListener('abort', stop, { once: true })
    const settlement = work.then(
      async (value) => {
        signal.removeEventListener('abort', stop)
        if (signal.aborted) await disposeLate?.(value)
        else resolve(value)
      },
      (error) => {
        signal.removeEventListener('abort', stop)
        reject(error)
      },
    )
    track?.(settlement.catch(() => undefined))
    if (signal.aborted) stop()
  })
}

async function defaultLaunch0135(
  options: Neis0135DriverOptions,
  signal?: AbortSignal,
  onTeacherApprovalWait?: (browser: 'chrome' | 'edge') => void,
): Promise<BrowserContext> {
  return connectOrLaunchNeisBrowser({
    userDataDir: options.userDataDir,
    executablePath: options.executablePath,
    signal,
    onTeacherApprovalWait,
  })
}

/**
 * 0.13.9 전용 요청 진입점:
 * 빈 이름·동명이인도 0.13.9의 표 첫 줄 순차 입력 흐름으로 바로 넘기되,
 * 패키지 구조·글 유무·모드별 바이트 제한(validateDirectRecords)은 엄격히 검사한다.
 */
export async function neis0135Request(
  text: string,
  driver: SaenggibuNeisDriver | NeisDriver,
  options?: Neis0135SendOptions,
): Promise<NeisResult> {
  const fail = (message: string): NeisResult => ({ ok: false, route: 'direct', message })
  if (text.length > 100_000) return fail('보낼 내용이 너무 커요.')
  const parsed = parseRecordPackage(text)
  let payload: RecordPackage
  if (parsed.ok) {
    payload = parsed.pkg
  } else {
    const mapped = parseNeisV2(text)
    if (!mapped.ok) return fail(parsed.reason)
    const { identity, students } = mapped.pkg
    const mode = identity.record === 'elementary-subject' ? 'subject' : identity.record
    payload = {
      kind: 'ttokttak.neis-record',
      version: 1,
      createdAt: new Date().toISOString(),
      mode,
      title: identity.item,
      destination:
        makeRecordDestination(mode, identity.schoolLevel, identity.item, identity.item) ??
        undefined,
      students: students.map(({ name, text: body }) => ({ name, text: body })),
    }
  }
  // 이름 누락/동명이인은 0.13.5의 순서 입력 확인으로 처리하므로, 바이트 제한만 모드별로 검증한다.
  const byteCheck = validateDirectRecords(
    payload.mode,
    payload.students.map((s, idx) => ({ name: `학생${idx + 1}`, text: s.text })),
  )
  if (byteCheck === 'byte-limit') {
    return fail('1,500바이트를 넘는 학생 글이 있어요. 줄인 뒤 보내 주세요.')
  }
  try {
    const result = (await driver.send(payload, options)) as Neis0135DriverResult
    if (!result.ok) return fail(result.reason)
    return {
      ok: true,
      route: 'direct',
      written: result.written,
      next: result.next,
      message:
        result.message ??
        `나이스 입력 화면에 ${result.written}명의 글을 채웠어요. 화면에서 내용을 확인한 뒤 저장하세요.`,
    }
  } catch {
    return fail(
      '브라우저 연결이 끊겼거나 입력을 확인하지 못했어요. 자동 재전송하지 말고 화면에 들어간 내용을 직접 확인해 주세요.',
    )
  }
}

export class Neis0135Driver implements SaenggibuNeisDriver {
  private context: BrowserContext | null = null
  private opening: Promise<{ ok: true } | { ok: false; reason: string }> | null = null
  private readonly pending = new Set<Promise<void>>()
  private sending: AbortController | null = null
  private closed = false
  private busy = false
  private lastDiagnostic: JourneyDiagnostic0135 | null = null
  private readonly store: NeisSettingsStore

  constructor(
    private readonly options: Neis0135DriverOptions,
    private readonly launch: Launch0135 = defaultLaunch0135,
  ) {
    this.store = options.store ?? new NeisSettingsStore(options.settingsDir)
  }

  getStore(): NeisSettingsStore {
    return this.store
  }

  getLastDiagnostic(): JourneyDiagnostic0135 | null {
    return this.lastDiagnostic
  }

  getBrowserStatus(): Promise<BrowserStatus> {
    return probeTeacherBrowserStatus(undefined, this.options.executablePath)
  }

  private track(work: Promise<void>): void {
    const settled = work.catch(() => undefined)
    this.pending.add(settled)
    void settled.then(() => this.pending.delete(settled))
  }

  async send(
    payload: RecordPackage,
    options: Neis0135SendOptions = {},
  ): Promise<Neis0135DriverResult> {
    if (this.busy) {
      return { ok: false, reason: '다른 입력이 진행 중이에요. 끝난 뒤 다시 보내 주세요.' }
    }
    const lock = this.options.lockDir ? acquireTransferLock(this.options.lockDir) : undefined
    if (lock && !lock.ok) return { ok: false, reason: lock.reason }

    this.busy = true
    const controller = new AbortController()
    this.sending = controller
    const { signal } = controller
    const cancel = () => controller.abort(CANCELLED)
    options.signal?.addEventListener('abort', cancel, { once: true })
    if (options.signal?.aborted || this.closed) cancel()

    const timeoutMs = this.options.waitTimeoutMs ?? 600_000
    const timeout = setTimeout(() => controller.abort(TIMEOUT), timeoutMs)
    let lastStage: NeisStage | undefined
    let lastHint: string | undefined
    const stage = (value: NeisStage, hint?: string) => {
      if (lastStage === value && lastHint === hint) return
      lastStage = value
      lastHint = hint
      options.onStage?.(value, hint)
    }

    try {
      signal.throwIfAborted()
      stage('browser-opening')
      const opened = await this.open(signal, (browser) => {
        const name = browser === 'edge' ? 'Edge' : 'Chrome'
        stage(
          'browser-opening',
          `평소 쓰시는 ${name} 창에 연결 허용 창이 뜨면 [허용]을 눌러 주세요.`,
        )
      })
      if (!opened.ok) {
        stage('failed')
        return { ok: false, reason: opened.reason }
      }
      signal.throwIfAborted()
      const context = this.context
      if (!context) {
        stage('failed')
        return { ok: false, reason: WINDOW_CLOSED }
      }

      const outcome = await runNeis0135Journey(context, payload, {
        store: this.store,
        signal,
        timeoutMs,
        navTimeoutMs: this.options.navTimeoutMs,
        pollMs: this.options.pollMs,
        portalFallbackMs: this.options.portalFallbackMs,
        onStage: stage,
        autoConfirm: this.options.autoConfirm,
        isTeacherBrowser: TEACHER_CONTEXTS.has(context),
      })
      this.lastDiagnostic = outcome.diagnostic

      if (!outcome.ok) {
        stage(outcome.cancelled || signal.reason === CANCELLED ? 'cancelled' : 'failed')
        return { ok: false, reason: outcome.reason }
      }
      stage('done')
      return {
        ok: true,
        written: outcome.written,
        next: outcome.next,
        message: outcome.message,
      }
    } catch {
      const cancelled = signal.reason === CANCELLED
      stage(cancelled ? 'cancelled' : 'failed')
      if (signal.reason === TIMEOUT) {
        return {
          ok: false,
          reason: `${TIMEOUT} 브라우저에서 업무포털 로그인과 나이스 입력 화면을 확인해 주세요.`,
        }
      }
      return {
        ok: false,
        reason: signal.aborted
          ? String(signal.reason)
          : '브라우저 연결이 끊겼거나 나이스 화면이 바뀌었어요. 화면을 확인해 주세요.',
      }
    } finally {
      clearTimeout(timeout)
      options.signal?.removeEventListener('abort', cancel)
      this.sending = null
      if (lock?.ok && (this.opening || this.pending.size)) {
        void Promise.allSettled([this.opening, ...this.pending]).then(() => lock.release())
      } else {
        lock?.release()
      }
      this.busy = false
    }
  }

  /** 나이스에서 가져오기(읽기 전용): 열린 나이스 화면의 학급 명단·누가기록을 읽는다. */
  async readClass(): Promise<NeisClassResult> {
    if (this.busy) {
      return { ok: false, message: '다른 나이스 작업이 진행 중이에요. 끝난 뒤 다시 해 주세요.' }
    }
    const lock = this.options.lockDir ? acquireTransferLock(this.options.lockDir) : undefined
    if (lock && !lock.ok) return { ok: false, message: lock.reason }
    this.busy = true
    try {
      const opened = await this.open()
      if (!opened.ok) return { ok: false, message: opened.reason }
      if (!this.context) return { ok: false, message: '전용 브라우저를 열지 못했어요.' }

      let onNeis = false
      let unclear: 'many-lists' | 'many-classes' | null = null
      const read = new Map<string, ReturnType<typeof classResult>>()
      for (const page of this.context.pages().filter((p) => !p.isClosed())) {
        for (const frame of page.frames()) {
          const url = effectiveFrameUrl(frame)
          if (!isNeisWork(url)) continue
          onNeis = true
          const office = officeOf(url)
          if (office) this.store.rememberOffice(office)
          const got = await frame.evaluate(readClassInPage).catch(() => null)
          if (!got) continue
          if (got.ok) {
            const result = classResult(got)
            read.set(JSON.stringify(result), result)
          } else if (got.kind === 'many-lists' || got.kind === 'many-classes') {
            unclear = unclear === 'many-lists' ? unclear : got.kind
          }
        }
      }
      if (unclear) return classResult({ ok: false, kind: unclear })
      if (read.size > 1) return classResult({ ok: false, kind: 'many-lists' })
      const [result] = read.values()
      if (result) return result
      if (!onNeis) {
        await this.openStartTab()
        return {
          ok: false,
          message:
            '브라우저에서 업무포털에 로그인하고 나이스의 [학급담임 → 행동특성및종합의견 → 누가기록] 화면을 연 뒤, 앱에서 다시 눌러 주세요.',
        }
      }
      return classResult({ ok: false, kind: 'no-class' })
    } catch {
      return {
        ok: false,
        message: '브라우저 연결이 끊겼거나 나이스 화면을 읽지 못했어요. 다시 해 주세요.',
      }
    } finally {
      lock?.release()
      this.busy = false
    }
  }

  private async openStartTab(): Promise<void> {
    const context = this.context
    if (!context) return
    const pages = context.pages().filter((p) => !p.isClosed())
    const existing = pages.find((p) => isNeisWork(p.url())) ?? pages.find((p) => isPortal(p.url()))
    if (existing) {
      await existing.bringToFront().catch(() => undefined)
      return
    }
    const settings = this.store.getSettings()
    const office = isOffice(settings.office)
      ? settings.office
      : isOffice(settings.lastOffice)
        ? settings.lastOffice
        : undefined
    const startUrl = office ? portalUrl(office) : OFFICE_PICKER_URL
    const reusable = !TEACHER_CONTEXTS.has(context) && pages.find((p) => p.url() === 'about:blank')
    const page = reusable || (await context.newPage())
    await page
      .goto(startUrl, { waitUntil: 'domcontentloaded', timeout: 25_000 })
      .catch(() => undefined)
    await page.bringToFront().catch(() => undefined)
  }

  private async open(
    signal?: AbortSignal,
    onTeacherApprovalWait?: (browser: 'chrome' | 'edge') => void,
  ): Promise<{ ok: true } | { ok: false; reason: string }> {
    if (this.pending.size) {
      const pending = Promise.all([...this.pending])
      if (signal) await interruptible(pending, signal)
      else await pending
    }
    if (this.opening) {
      if (signal) await interruptible(this.opening, signal)
      else await this.opening
    }
    signal?.throwIfAborted()
    if (this.closed) return { ok: false, reason: WINDOW_CLOSED }
    if (this.context) return { ok: true }
    const opening = this.launchContext(signal, onTeacherApprovalWait).finally(() => {
      this.opening = null
    })
    this.opening = opening
    return signal ? interruptible(opening, signal) : opening
  }

  private async launchContext(
    signal?: AbortSignal,
    onTeacherApprovalWait?: (browser: 'chrome' | 'edge') => void,
  ): Promise<{ ok: true } | { ok: false; reason: string }> {
    let context: BrowserContext
    try {
      context = await this.launch(this.options, signal, onTeacherApprovalWait)
    } catch (err) {
      const msg = String((err as Error)?.message ?? err)
      if (/Chrome 또는 Edge를 설치/i.test(msg)) {
        return { ok: false, reason: 'Chrome 또는 Edge를 설치한 뒤 다시 보내 주세요.' }
      }
      if (/SingletonLock|ProcessSingleton|profile.*in use|already in use/i.test(msg)) {
        return {
          ok: false,
          reason:
            '이미 열려 있는 전송용 브라우저 창이 프로필을 사용 중이에요. 열려 있는 전송용 Chrome 또는 Edge 창을 닫은 뒤 다시 보내 주세요.',
        }
      }
      return {
        ok: false,
        reason:
          '전송용 브라우저를 열지 못했어요. Chrome 또는 Edge 설치와 열려 있는 창을 확인해 주세요.',
      }
    }
    if (this.closed || signal?.aborted) {
      await context.close().catch(() => undefined)
      return { ok: false, reason: WINDOW_CLOSED }
    }
    this.context = context
    context.on('close', () => {
      if (this.context === context) this.context = null
    })
    context.setDefaultTimeout(5_000)
    return { ok: true }
  }

  async focusSendWindow(): Promise<void> {
    if (!this.sending || this.sending.signal.aborted) return
    const pages = this.context?.pages().filter((p) => !p.isClosed())
    const page =
      pages?.find((p) => p.frames().some((f) => isNeisWork(effectiveFrameUrl(f)))) ??
      pages?.find((p) => isPortal(p.url())) ??
      pages?.at(-1)
    if (page) {
      const foreground = page.bringToFront().catch(() => undefined)
      this.track(foreground)
      await foreground
    }
  }

  async close(): Promise<void> {
    this.closed = true
    this.sending?.abort(WINDOW_CLOSED)
    const context = this.context
    this.context = null
    if (context) {
      const closing = context.close()
      this.track(closing)
      await closing
    }
    await this.opening
    await Promise.all([...this.pending])
  }
}

export function isLegacyNeisEngine(): boolean {
  return process.env.SAENGGIBU_NEIS_ENGINE === 'legacy'
}

export function createSaenggibuNeisDriver(
  userDataDir: string,
  store?: NeisSettingsStore,
): SaenggibuNeisDriver {
  if (isLegacyNeisEngine()) {
    return createNeisDriver(userDataDir) as PlaywrightNeisDriver
  }
  return new Neis0135Driver({
    userDataDir: join(userDataDir, 'neis-browser'),
    settingsDir: userDataDir,
    lockDir: sharedTransferLockDir,
    store,
  })
}

export const Neis0139Driver = Neis0135Driver
export const neis0139Request = neis0135Request

export type { DriverResult }
