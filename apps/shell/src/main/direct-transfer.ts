import { sendAtDestination } from '@genoffice/school-transfer/neis-navigation'
import {
  NEIS_LOAD_ERROR,
  NEIS_PORTAL_PICKER,
  isNeisWorkUrl,
  isOfficePortal,
  hasFailedStart,
  openNeisStart,
  watchPortalChoice,
} from '@genoffice/school-transfer/neis-portal'
import {
  NEIS_DIRECT_UNVERIFIED,
  parseNeisV2,
  makeRecordDestination,
  validateDirectRecords,
  type NeisV2,
} from '@genoffice/school-transfer'
import {
  acquireTransferLock,
  sharedTransferLockDir,
} from '@genoffice/school-transfer/transfer-lock'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { BrowserContext, Frame } from 'playwright-core'
import { parsePumuiPackage, type PumuiPackage } from '@genoffice/ttokttak-extension/package'
import { parseRecordPackage, type RecordPackage } from '@genoffice/ttokttak-extension/record'
import { DEFAULT_SCREEN_MAP } from '@genoffice/ttokttak-extension/screen-map'
import { UNIT_ALIASES } from '@genoffice/ttokttak-extension/units'
import type {
  DirectFeature,
  DirectTransferEvent,
  DirectTransferResult,
  DirectTransferStage,
} from '../shared/direct-transfer-api'
import { edufinePage, edufineProbe } from './direct-transfer-edufine'
import { fillNeis, readSelection } from './direct-transfer-neis'
import { waitForTransferFrame, type ReadyFrame } from './direct-transfer-wait'
import { TEACHER_CONTEXTS, connectTeacherBrowser } from './teacher-browser'

export type { DirectFeature, DirectTransferResult }
export type DriverResult =
  | { ok: true; written: number; next: number; startedFrom?: number; alreadyApplied?: boolean }
  | { ok: false; reason: string }
export interface DirectSendOptions {
  signal?: AbortSignal
  onStage?: (stage: DirectTransferStage, hint?: string, event?: DirectTransferEvent) => void
}
export interface DirectTransferDriver {
  send(
    feature: DirectFeature,
    payload: RecordPackage | PumuiPackage,
    options?: DirectSendOptions,
  ): Promise<DriverResult>
  verify?(payload: NeisV2, options?: DirectSendOptions): Promise<DriverResult>
}

/** No AI, cookies, credentials or external queue cross this boundary. */
export async function directTransferRequest(
  feature: string,
  text: string,
  driver: DirectTransferDriver,
  options?: DirectSendOptions,
): Promise<DirectTransferResult> {
  const fail = (message: string): DirectTransferResult => ({ ok: false, route: 'direct', message })
  if (text.length > 100_000) return fail('보낼 내용이 너무 커요.')
  if (feature === 'neis-record') {
    const parsed = parseRecordPackage(text)
    let record: RecordPackage
    if (parsed.ok) {
      record = parsed.pkg
    } else {
      const mapped = parseNeisV2(text)
      if (!mapped.ok) return fail(parsed.reason)
      const { identity, students } = mapped.pkg
      record = {
        kind: 'ttokttak.neis-record',
        version: 1,
        createdAt: new Date().toISOString(),
        mode: identity.record === 'elementary-subject' ? 'subject' : identity.record,
        title: identity.item,
        destination:
          makeRecordDestination(
            identity.record === 'elementary-subject' ? 'subject' : identity.record,
            identity.schoolLevel,
            identity.item,
            identity.item,
          ) ?? undefined,
        students: students.map(({ name, text }) => ({ name, text })),
      }
    }
    const invalid = validateDirectRecords(record.mode, record.students)
    if (invalid === 'invalid-names')
      return fail(
        '나이스로 보내려면 모든 학생의 이름이 필요해요. 동명이인은 한 명씩 나누어 보내 주세요.',
      )
    if (invalid === 'byte-limit')
      return fail('1,500바이트를 넘는 학생 글이 있어요. 줄인 뒤 보내 주세요.')
    try {
      const result = await driver.send(feature, record, options)
      if (!result.ok) return fail(result.reason)
      return {
        ok: true,
        route: 'direct',
        written: result.written,
        next: result.next,
        ...(result.startedFrom !== undefined ? { startedFrom: result.startedFrom } : {}),
        message: `나이스 입력 화면에 ${result.written}명의 글을 채웠어요. 화면에서 내용을 확인한 뒤 저장하세요.`,
      }
    } catch {
      return fail(
        '브라우저 연결이 끊겼거나 입력을 확인하지 못했어요. 자동 재전송하지 말고 화면에 들어간 내용을 직접 확인해 주세요.',
      )
    }
  }
  if (feature !== 'edufine-pumui') return fail('지원하지 않는 직접 전송 업무예요.')
  const parsed = parsePumuiPackage(text)
  if (!parsed.ok) return fail(parsed.reason)
  const payload = parsed.pkg
  try {
    const result = await driver.send(feature, payload, options)
    if (!result.ok) return fail(result.reason)
    return {
      ok: true,
      route: 'direct',
      written: result.written,
      next: result.next,
      ...(result.startedFrom !== undefined ? { startedFrom: result.startedFrom } : {}),
      message: result.alreadyApplied
        ? '화면의 제목·개요와 품목이 이미 일치해 추가 입력하지 않았어요. 예산 연결과 금액을 확인한 뒤 저장하세요.'
        : `K-에듀파인 입력 화면에 ${result.written}개 품목을 채웠어요. 예산 연결과 금액을 확인한 뒤 저장하세요.`,
    }
  } catch {
    return fail(
      '브라우저 연결이 끊겼거나 입력을 확인하지 못했어요. 자동 재전송하지 말고 화면에 들어간 내용을 직접 확인해 주세요.',
    )
  }
}

export interface DirectTransferOptions {
  userDataDir: string
  lockDir?: string
  neisUrl?: string
  edufineUrl?: string
  executablePath?: string
  waitTimeoutMs?: number
  pollMs?: number
}

export function findDirectBrowser(explicit?: string): string | undefined {
  const candidates = [
    explicit,
    process.env.CHROME_PATH,
    process.env.EDGE_PATH,
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
    ...[process.env.LOCALAPPDATA, process.env.PROGRAMFILES, process.env['PROGRAMFILES(X86)']]
      .filter((p): p is string => Boolean(p))
      .flatMap((p) => [
        join(p, 'Google/Chrome/Application/chrome.exe'),
        join(p, 'Microsoft/Edge/Application/msedge.exe'),
      ]),
    '/usr/bin/google-chrome',
    '/usr/bin/google-chrome-stable',
    '/usr/bin/microsoft-edge',
    '/usr/bin/chromium',
  ]
  return candidates.find((p): p is string => typeof p === 'string' && existsSync(p))
}

export function isDirectTarget(feature: DirectFeature, address: string): boolean {
  try {
    const url = new URL(address)
    if (url.protocol !== 'https:' || url.username || url.password) return false
    const host = url.hostname.toLowerCase()
    const isNeis = host === 'neis.go.kr' || host.endsWith('.neis.go.kr')
    return feature === 'neis-record' ? isNeisWorkUrl(address) : host.endsWith('.go.kr') && !isNeis
  } catch {
    return false
  }
}

function startOrigin(feature: DirectFeature, address: string): string | null {
  if (isDirectTarget(feature, address)) return new URL(address).origin
  if (feature === 'neis-record') return isOfficePortal(address) ? new URL(address).origin : null
  try {
    const url = new URL(address)
    if (
      url.protocol === 'https:' &&
      !url.username &&
      !url.password &&
      url.hostname.endsWith('.eduptl.kr')
    )
      return url.origin
  } catch {}
  return null
}

function effectiveFrameUrl(frame: Frame): string {
  let cur: Frame | null = frame
  while (cur && (!cur.url() || cur.url() === 'about:blank')) {
    cur = cur.parentFrame()
  }
  return cur?.url() ?? frame.url()
}

const PLACES_FILE = 'ttokttak-places.json'

type Launch = (
  options: DirectTransferOptions,
  allowDedicated: boolean,
  signal: AbortSignal,
) => Promise<BrowserContext | null>
/** the teacher's logged-in Chrome or Edge when it allows remote debugging, else the app's own window */
async function launchBrowser(
  options: DirectTransferOptions,
  allowDedicated: boolean,
  signal: AbortSignal,
): Promise<BrowserContext | null> {
  const teacher = await awaitPreparation(
    connectTeacherBrowser(undefined, signal),
    signal,
    (late) => void late?.close().catch(() => undefined),
  )
  signal.throwIfAborted()
  if (teacher || !allowDedicated) return teacher
  const executablePath = findDirectBrowser(options.executablePath)
  if (!executablePath) throw new Error('Chrome 또는 Edge를 설치한 뒤 다시 보내 주세요.')
  mkdirSync(options.userDataDir, { recursive: true, mode: 0o700 })
  const { chromium } = await import('playwright-core')
  signal.throwIfAborted()
  return chromium.launchPersistentContext(options.userDataDir, {
    executablePath,
    headless: false,
    chromiumSandbox: true,
    viewport: null,
    args: ['--no-first-run', '--no-default-browser-check'],
  })
}

/** Cancellation must win over an OS browser launch or a hung browser command.
 * A result that arrives after cancellation is disposed of without taking ownership. */
function awaitPreparation<T>(
  work: Promise<T>,
  signal: AbortSignal,
  disposeLate: (value: T) => void = () => {},
): Promise<T | null> {
  return new Promise((resolve, reject) => {
    let settled = false
    const onAbort = () => {
      if (settled) return
      settled = true
      signal.removeEventListener('abort', onAbort)
      resolve(null)
    }
    signal.addEventListener('abort', onAbort, { once: true })
    work.then(
      (value) => {
        if (settled) {
          if (signal.aborted) disposeLate(value)
          return
        }
        settled = true
        signal.removeEventListener('abort', onAbort)
        resolve(value)
      },
      (error) => {
        if (settled) return
        settled = true
        signal.removeEventListener('abort', onAbort)
        reject(error)
      },
    )
    if (signal.aborted) onAbort()
  })
}

export class PlaywrightDirectTransferDriver implements DirectTransferDriver {
  private context: BrowserContext | null = null
  private cleanup: Promise<void> | null = null
  private busy = false
  private activeCancel: AbortController | null = null
  constructor(
    private readonly options: DirectTransferOptions,
    private readonly launch: Launch = launchBrowser,
  ) {}

  private trackCleanup(work: Promise<unknown>): Promise<void> {
    const cleanup = Promise.all([
      this.cleanup,
      work.then(
        () => undefined,
        () => undefined,
      ),
    ]).then(() => undefined)
    this.cleanup = cleanup
    void cleanup.then(() => {
      if (this.cleanup === cleanup) this.cleanup = null
    })
    return cleanup
  }

  private readSavedOrigin(feature: DirectFeature): string | undefined {
    try {
      const raw = JSON.parse(readFileSync(join(this.options.userDataDir, PLACES_FILE), 'utf8'))
      const candidate = typeof raw?.[feature] === 'string' ? raw[feature] : undefined
      return candidate ? (startOrigin(feature, candidate) ?? undefined) : undefined
    } catch {
      return undefined
    }
  }

  getStartOrigin(feature: DirectFeature): string | null {
    const configured = feature === 'edufine-pumui' ? this.options.edufineUrl : this.options.neisUrl
    return this.readSavedOrigin(feature) ?? (configured ? startOrigin(feature, configured) : null)
  }

  setStartOrigin(feature: DirectFeature, address: string | null): boolean {
    const origin = address === null ? null : startOrigin(feature, address)
    if (address !== null && origin === null) return false
    try {
      mkdirSync(this.options.userDataDir, { recursive: true, mode: 0o700 })
      const file = join(this.options.userDataDir, PLACES_FILE)
      let stored: Record<string, string> = {}
      try {
        stored = JSON.parse(readFileSync(file, 'utf8')) ?? {}
      } catch {}
      if (origin === null) delete stored[feature]
      else stored[feature] = origin
      writeFileSync(file, JSON.stringify(stored), { mode: 0o600 })
      return true
    } catch {
      return false
    }
  }

  private rememberOrigin(feature: DirectFeature, address: string): void {
    if (!isDirectTarget(feature, address) || !existsSync(this.options.userDataDir)) return
    if (feature === 'edufine-pumui' && this.getStartOrigin(feature)) return
    try {
      const file = join(this.options.userDataDir, PLACES_FILE)
      let stored: Record<string, string> = {}
      try {
        stored = JSON.parse(readFileSync(file, 'utf8')) ?? {}
      } catch {}
      stored[feature] = new URL(address).origin
      writeFileSync(file, JSON.stringify(stored), { mode: 0o600 })
    } catch {}
  }

  async send(
    feature: DirectFeature,
    payload: RecordPackage | PumuiPackage,
    options: DirectSendOptions = {},
  ): Promise<DriverResult> {
    return this.run(feature, payload, options)
  }

  async verify(_payload: NeisV2, options: DirectSendOptions = {}): Promise<DriverResult> {
    return this.run('neis-record', null, options)
  }

  private async run(
    feature: DirectFeature,
    payload: RecordPackage | PumuiPackage | null,
    options: DirectSendOptions,
  ): Promise<DriverResult> {
    if (this.busy)
      return { ok: false, reason: '다른 입력이 진행 중이에요. 끝난 뒤 다시 보내 주세요.' }
    const lock = this.options.lockDir ? acquireTransferLock(this.options.lockDir) : undefined
    if (lock && !lock.ok) return { ok: false, reason: lock.reason }
    this.busy = true
    const internalCancel = new AbortController()
    this.activeCancel = internalCancel
    const signal = options.signal
      ? AbortSignal.any([options.signal, internalCancel.signal])
      : internalCancel.signal
    let stopPortalWatch: (() => void) | undefined
    let preparingBrowser = true
    try {
      const cancelled = () => signal.aborted
      const cancelResult = (): DriverResult => {
        options.onStage?.('cancelled')
        return { ok: false, reason: '전송을 취소했어요.' }
      }
      if (cancelled()) return cancelResult()
      if (
        this.cleanup &&
        (await awaitPreparation(
          this.cleanup.then(() => true),
          signal,
        )) === null
      )
        return cancelResult()
      if (cancelled()) return cancelResult()
      const startUrl =
        this.getStartOrigin(feature) || (feature === 'neis-record' ? NEIS_PORTAL_PICKER : undefined)
      const probeEdufine = async (frame: Frame) => {
        const probeSignal = AbortSignal.any([signal, AbortSignal.timeout(750)])
        const probe = await awaitPreparation(
          frame
            .evaluate(edufineProbe, { map: DEFAULT_SCREEN_MAP, tryOpenMenu: false })
            .catch(() => null),
          probeSignal,
        )
        return probe ?? { state: 'no-app' as const }
      }
      const hasTargetPage = async (context: BrowserContext) => {
        const frames = context.pages().flatMap((page) => page.frames())
        const targets = frames.filter((frame) => isDirectTarget(feature, effectiveFrameUrl(frame)))
        if (feature === 'neis-record')
          return frames.some(
            (frame) =>
              !hasFailedStart(frame.page()) &&
              (isNeisWorkUrl(effectiveFrameUrl(frame)) ||
                isOfficePortal(effectiveFrameUrl(frame)) ||
                frame.url() === NEIS_PORTAL_PICKER),
          )
        const hasPortal = frames.some((frame) => {
          const origin = startOrigin(feature, effectiveFrameUrl(frame))
          return origin && (origin === startUrl || new URL(origin).hostname.endsWith('.eduptl.kr'))
        })
        if (hasPortal) return true
        const probes = await Promise.all(targets.map(probeEdufine))
        return probes.some((probe) => probe.state !== 'no-app')
      }
      const missingEdufineStart = (): DriverResult => {
        options.onStage?.('failed')
        return {
          ok: false,
          reason:
            '연결한 브라우저에 K-에듀파인 탭이 없어요. 로그인한 탭을 열고 브라우저 연결을 허용하거나, 전용 창에서 시작할 업무포털 주소를 등록해 주세요.',
        }
      }
      options.onStage?.('browser-opening')
      if (!this.context) {
        try {
          const launch = this.launch(this.options, Boolean(startUrl), signal)
          const opened = await awaitPreparation(
            launch.then((context) => ({ context })),
            signal,
          )
          if (!opened) {
            this.trackCleanup(launch.then((late) => late?.close()))
            return cancelResult()
          }
          if (!opened.context) return missingEdufineStart()
          this.context = opened.context
        } catch (err) {
          if (cancelled()) return cancelResult()
          const msg = String((err as Error)?.message ?? err)
          options.onStage?.('failed')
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
              '전용 브라우저를 열지 못했어요. Chrome 또는 Edge 설치와 열려 있는 전송용 창을 확인해 주세요.',
          }
        }
        const context = this.context
        context.on('close', () => {
          if (this.context === context) this.context = null
        })
        context.setDefaultTimeout(3_000)
      }

      if (cancelled()) return cancelResult()
      const context = this.context
      const hasWorkPage = await hasTargetPage(context)
      if (cancelled()) return cancelResult()
      if (hasWorkPage && feature === 'neis-record') {
        const picker = context
          .pages()
          .find((p) => p.url() === NEIS_PORTAL_PICKER && !hasFailedStart(p))
        if (picker)
          stopPortalWatch = watchPortalChoice(picker, () => internalCancel.abort(NEIS_LOAD_ERROR))
      }
      if (!hasWorkPage) {
        if (!startUrl) return missingEdufineStart()
        // Open a new tab unless the app already owns an empty one.
        const page =
          (TEACHER_CONTEXTS.has(context)
            ? undefined
            : context
                .pages()
                .find((page) => !hasFailedStart(page) && page.url() === 'about:blank')) ??
          (await awaitPreparation(context.newPage(), signal, (late) => {
            void late.close().catch(() => undefined)
          }))
        if (!page) return cancelResult()
        if (cancelled()) return cancelResult()
        if (page.url() === 'about:blank') {
          try {
            await awaitPreparation(
              feature === 'neis-record'
                ? openNeisStart(page, startUrl).then(() => true)
                : page
                    .goto(startUrl, { timeout: 20_000, waitUntil: 'domcontentloaded' })
                    .then(() => true),
              signal,
            )
          } catch {
            if (cancelled()) return cancelResult()
            options.onStage?.('failed')
            return {
              ok: false,
              reason:
                feature === 'neis-record'
                  ? NEIS_LOAD_ERROR
                  : '교육청 업무포털을 불러오지 못했어요. 주소와 연결 상태를 확인해 주세요.',
            }
          }
          if (startUrl === NEIS_PORTAL_PICKER && !cancelled())
            stopPortalWatch = watchPortalChoice(page, () => internalCancel.abort(NEIS_LOAD_ERROR))
        }
        if (cancelled()) return cancelResult()
        if (
          (await awaitPreparation(
            page.bringToFront().then(() => true),
            signal,
          )) === null
        )
          return cancelResult()
      }
      if (cancelled()) return cancelResult()
      preparingBrowser = false
      // A new teacher can navigate to the school's portal while this request waits.
      // Remember only its origin when they arrive, never a path or credential.
      // 품의등록 menu calls per K-에듀파인 frame: a call counts only once the screen follows
      const menuOpened = new WeakMap<Frame, { at: number; tries: number }>()
      let pumuiArrived = false
      const navStarted = Date.now()
      const navEvent = (event: Omit<DirectTransferEvent, 'atMs'>) =>
        options.onStage?.('finding-screen', undefined, {
          ...event,
          atMs: Date.now() - navStarted,
        })
      const until = Date.now() + (this.options.waitTimeoutMs ?? 600_000)
      options.onStage?.('finding-screen', undefined, {
        step: TEACHER_CONTEXTS.has(context) ? '연결한 기존 브라우저' : '앱 전용 창',
        outcome: 'connected',
        atMs: 0,
      })
      if (feature === 'neis-record' && payload && 'destination' in payload && payload.destination) {
        const result = await sendAtDestination(context, payload, payload.destination, {
          signal,
          deadline: until,
          onStage: options.onStage,
          pollMs: this.options.pollMs,
        })
        options.onStage?.(result.ok ? 'done' : signal.aborted ? 'cancelled' : 'failed')
        return result
      }
      const inspect = async (
        isActive: () => boolean,
        allowMenu: boolean,
      ): Promise<ReadyFrame[]> => {
        const found: ReadyFrame[] = []
        const frames = context.pages().flatMap((page) => page.frames())
        const targets = frames.filter((frame) => isDirectTarget(feature, effectiveFrameUrl(frame)))
        if (feature === 'neis-record') {
          for (const frame of targets) {
            if (!isActive()) return []
            const selection = await frame.evaluate(readSelection).catch(() => null)
            if (!isActive()) return []
            if (selection?.ok) found.push({ frame })
            else if (selection && (selection.hasGrid || selection.kind !== 'none')) {
              found.push({
                frame,
                stage: 'waiting-selection',
                ...(selection.kind === 'multi-row'
                  ? {
                      reason: '나이스 표에서 여러 학생 줄이 선택돼 있어요. 한 줄만 선택해 주세요.',
                    }
                  : selection.kind === 'ambiguous-grid'
                    ? { reason: '선택된 나이스 표가 여러 개예요. 하나만 선택해 주세요.' }
                    : {}),
              })
            }
          }
        } else {
          const probes = await Promise.all(targets.map(probeEdufine))
          if (!isActive()) return []
          for (const [index, frame] of targets.entries()) {
            const probe = probes[index]
            if (probe.state === 'no-app') continue
            if (probe.state === 'pumui') {
              if (!pumuiArrived) {
                pumuiArrived = true
                navEvent({ step: '품의등록', outcome: 'arrived' })
              }
              found.push({
                frame,
                ...(probe.ready ? {} : { stage: 'waiting-selection' as const }),
              })
            } else {
              found.push({ frame, stage: 'finding-screen' })
            }
          }
        }
        const candidate = found.length === 1 ? found[0] : undefined
        if (allowMenu && candidate?.stage === 'finding-screen' && isActive()) {
          const frame = candidate.frame
          const opened = menuOpened.get(frame)
          const retry = opened && opened.tries < 3 && Date.now() - opened.at >= 8_000
          if ((!opened || retry) && isDirectTarget(feature, effectiveFrameUrl(frame))) {
            if (opened)
              navEvent({
                step: '품의등록',
                outcome: 'expected-screen-not-seen',
                clickAttempted: true,
              })
            const opening = await frame
              .evaluate(edufineProbe, {
                map: DEFAULT_SCREEN_MAP,
                tryOpenMenu: true,
              })
              .catch(() => null)
            if (!isActive()) return []
            if (opening?.state === 'other-screen' && opening.openedMenu) {
              const tries = (opened?.tries ?? 0) + 1
              menuOpened.set(frame, { at: Date.now(), tries })
              navEvent({ step: '품의등록', outcome: 'clicked', clickAttempted: true })
            }
          }
        }
        return found
      }
      while (Date.now() < until) {
        const remaining = until - Date.now()
        const ready = await waitForTransferFrame(context, (isActive) => inspect(isActive, true), {
          signal,
          timeoutMs: Math.max(0, remaining),
          pollMs: this.options.pollMs ?? 350,
          onStage: (stage) =>
            options.onStage?.(signal.reason === NEIS_LOAD_ERROR ? 'failed' : stage),
        })
        if (!('frame' in ready))
          return {
            ok: false,
            reason: signal.reason === NEIS_LOAD_ERROR ? NEIS_LOAD_ERROR : ready.reason,
          }
        if (cancelled()) return cancelResult()
        stopPortalWatch?.()
        const readyUrl = effectiveFrameUrl(ready.frame)
        preparingBrowser = true
        if (
          (await awaitPreparation(
            ready.frame
              .page()
              .bringToFront()
              .then(() => true),
            signal,
          )) === null
        )
          return cancelResult()
        if (cancelled()) return cancelResult()
        preparingBrowser = false
        const confirmed = await waitForTransferFrame(
          context,
          (isActive) => inspect(isActive, false),
          {
            signal,
            timeoutMs: Math.max(0, until - Date.now()),
            pollMs: this.options.pollMs ?? 350,
            onStage: (stage) =>
              options.onStage?.(signal.reason === NEIS_LOAD_ERROR ? 'failed' : stage),
          },
        )
        if (!('frame' in confirmed)) return { ok: false, reason: confirmed.reason }
        if (cancelled()) return cancelResult()
        if (
          confirmed.frame !== ready.frame ||
          effectiveFrameUrl(ready.frame) !== readyUrl ||
          !isDirectTarget(feature, readyUrl)
        )
          continue
        if (!payload) {
          options.onStage?.('failed')
          return { ok: false, reason: NEIS_DIRECT_UNVERIFIED }
        }
        this.rememberOrigin(feature, readyUrl)
        options.onStage?.('writing')
        if (feature === 'neis-record') {
          const result = await fillNeis(ready.frame, payload as RecordPackage, {
            signal,
            onVerifying: () => options.onStage?.('verifying'),
          })
          options.onStage?.(result.ok ? 'done' : cancelled() ? 'cancelled' : 'failed')
          return result
        }
        if (cancelled()) return cancelResult()
        const result = await ready.frame
          .evaluate(edufinePage, {
            map: DEFAULT_SCREEN_MAP,
            pkg: payload as PumuiPackage,
            unitAliases: UNIT_ALIASES,
          })
          .catch(() => ({
            ok: false as const,
            reason: '입력 화면이 바뀌었어요. 화면의 입력 내용을 확인해 주세요.',
          }))
        if (result.ok) options.onStage?.('verifying')
        // A failed write may already have called the form's add-row handler.
        // Returning its exact reason prevents a retry from adding duplicate rows.
        // The synchronous page script may have finished before the cancellation
        // arrived. Report that verified outcome to prevent an unsafe repeat.
        options.onStage?.(result.ok ? 'done' : cancelled() ? 'cancelled' : 'failed')
        return result
      }
      options.onStage?.('failed')
      return {
        ok: false,
        reason: '화면 준비 대기 시간이 지났어요. 화면을 확인한 뒤 다시 보내 주세요.',
      }
    } finally {
      stopPortalWatch?.()
      if (preparingBrowser && signal.aborted && this.context) {
        const context = this.context
        this.context = null
        this.trackCleanup(context.close())
      }
      if (this.activeCancel === internalCancel) this.activeCancel = null
      if (lock?.ok && this.cleanup) void this.cleanup.then(() => lock.release())
      else lock?.release()
      this.busy = false
    }
  }

  async close(): Promise<void> {
    this.activeCancel?.abort()
    const context = this.context
    this.context = null
    if (context) await this.trackCleanup(context.close())
    else await this.cleanup
  }
}

export function createDirectTransferDriver(userDataDir: string): PlaywrightDirectTransferDriver {
  return new PlaywrightDirectTransferDriver({
    userDataDir: join(userDataDir, 'direct-transfer-browser'),
    lockDir: sharedTransferLockDir,
    neisUrl: process.env.TTOKTTAK_NEIS_URL,
    edufineUrl: process.env.TTOKTTAK_EDUFINE_URL,
  })
}
