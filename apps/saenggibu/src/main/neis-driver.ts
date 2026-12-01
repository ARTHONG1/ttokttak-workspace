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
/**
 * 나이스로 보내기 without an extension: the app opens its own Chrome or Edge window (a
 * dedicated profile under the app's user-data folder), the teacher signs in there and selects
 * the first student's row, and fillNeis types the texts and reads them back. No AI, cookies,
 * credentials or external queue cross this boundary; saving in NEIS stays with the teacher.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { BrowserContext, Frame, Page } from 'playwright-core'
import type { NeisResult, NeisStage } from '../shared/api'
import { classResult, readClassInPage, type NeisClassResult } from '../shared/neis-class'
import { parseRecordPackage, type RecordPackage } from '../shared/record-package'
import { fillNeis, pinNeis, probeNeis } from './neis-fill'
import { TEACHER_CONTEXTS, connectTeacherBrowser } from './teacher-browser'

export type DriverResult =
  { ok: true; written: number; next: number; startedFrom?: number } | { ok: false; reason: string }
export interface NeisDriver {
  send(payload: RecordPackage, options?: NeisSendOptions): Promise<DriverResult>
  verify?(payload: NeisV2, options?: NeisSendOptions): Promise<DriverResult>
}

interface NeisSendOptions {
  signal?: AbortSignal
  onStage?: (stage: NeisStage, hint?: string) => void
}

/** Parse the prepared class package and type it into the open NEIS record screen. */
export async function neisRequest(
  text: string,
  driver: NeisDriver,
  options?: NeisSendOptions,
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
    payload = {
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
  const invalid = validateDirectRecords(payload.mode, payload.students)
  if (invalid === 'invalid-names')
    return fail(
      '나이스로 보내려면 모든 학생의 이름이 필요해요. 동명이인은 한 명씩 나누어 보내 주세요.',
    )
  if (invalid === 'byte-limit')
    return fail('1,500바이트를 넘는 학생 글이 있어요. 줄인 뒤 보내 주세요.')
  try {
    const result = await driver.send(payload, options)
    if (!result.ok) return fail(result.reason)
    return {
      ok: true,
      route: 'direct',
      written: result.written,
      next: result.next,
      message: `나이스 입력 화면에 ${result.written}명의 글을 채웠어요. 화면에서 내용을 확인한 뒤 저장하세요.`,
    }
  } catch {
    return fail(
      '브라우저 연결이 끊겼거나 입력을 확인하지 못했어요. 자동 재전송하지 말고 화면에 들어간 내용을 직접 확인해 주세요.',
    )
  }
}

export interface NeisDriverOptions {
  userDataDir: string
  lockDir?: string
  neisUrl?: string
  executablePath?: string
  waitTimeoutMs?: number
  pollMs?: number
}

export function findBrowser(explicit?: string): string | undefined {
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

/** an HTTPS NEIS work host (not the open-data one): the only place texts are typed into */
export function isNeisTarget(address: string): boolean {
  return isNeisWorkUrl(address)
}

function effectiveFrameUrl(frame: Frame): string {
  let cur: Frame | null = frame
  while (cur && (!cur.url() || cur.url() === 'about:blank')) {
    cur = cur.parentFrame()
  }
  return cur?.url() ?? frame.url()
}

const PLACES_FILE = 'neis-place.json'
type OpenResult = { ok: true } | { ok: false; reason: string }
const CANCELLED = '나이스 전송을 취소했어요.'
const WINDOW_CLOSED = '전송용 브라우저 창을 닫았어요. 다시 보내 주세요.'
const TIMEOUT = '나이스 전송 대기 시간이 지났어요.'
const MULTIPLE_SCREENS = '입력 화면이 여러 개예요. 보낼 나이스 화면 하나만 남겨 주세요.'
const MULTIPLE_ROWS =
  '입력할 표나 여러 학생 줄이 선택돼 있어요. 표 하나에서 학생 한 줄만 선택해 주세요.'

/** Only race preparation. An in-flight write keeps exclusive ownership until it settles. */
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

/** Navigation replaces frames; a scan made across such a change is stale. */
function observeBrowser(context: BrowserContext, abort: () => void) {
  let revision = 0
  let wake: (() => void) | undefined
  const pages = new Set<Page>()
  const changed = () => {
    revision++
    wake?.()
  }
  const pageClosed = (page: Page) => {
    pages.delete(page)
    if (context.pages().every((page) => page.isClosed())) abort()
    changed()
  }
  const track = (page: Page) => {
    pages.add(page)
    page.once('close', pageClosed)
    changed()
  }
  context.pages().forEach(track)
  context.on('page', track)
  context.on('framenavigated', changed)
  context.on('framedetached', changed)
  context.on('close', abort)
  return {
    get revision() {
      return revision
    },
    pause(ms: number, signal: AbortSignal) {
      return new Promise<void>((resolve) => {
        const end = () => {
          clearTimeout(timer)
          wake = undefined
          signal.removeEventListener('abort', end)
          resolve()
        }
        const timer = setTimeout(end, ms)
        wake = end
        signal.addEventListener('abort', end, { once: true })
        if (signal.aborted) end()
      })
    },
    dispose() {
      for (const page of pages) page.off('close', pageClosed)
      context.off('page', track)
      context.off('framenavigated', changed)
      context.off('framedetached', changed)
      context.off('close', abort)
    },
  }
}

type Launch = (options: NeisDriverOptions, signal?: AbortSignal) => Promise<BrowserContext>
/** the teacher's logged-in Chrome or Edge when it allows remote debugging, else the app's own window */
async function launchBrowser(
  options: NeisDriverOptions,
  signal?: AbortSignal,
): Promise<BrowserContext> {
  const connection = connectTeacherBrowser(undefined, signal)
  const teacher = signal
    ? await interruptible(connection, signal, (late) => late?.close())
    : await connection
  signal?.throwIfAborted()
  if (teacher) return teacher
  const executablePath = findBrowser(options.executablePath)
  if (!executablePath) throw new Error('Chrome 또는 Edge를 설치한 뒤 다시 보내 주세요.')
  mkdirSync(options.userDataDir, { recursive: true, mode: 0o700 })
  const { chromium } = await import('playwright-core')
  signal?.throwIfAborted()
  return chromium.launchPersistentContext(options.userDataDir, {
    executablePath,
    headless: false,
    chromiumSandbox: true,
    viewport: null,
    args: ['--no-first-run', '--no-default-browser-check'],
  })
}

export class PlaywrightNeisDriver implements NeisDriver {
  private context: BrowserContext | null = null
  private opening: Promise<OpenResult> | null = null
  private readonly pending = new Set<Promise<void>>()
  private sending: AbortController | null = null
  private closed = false
  private busy = false
  constructor(
    private readonly options: NeisDriverOptions,
    private readonly launch: Launch = launchBrowser,
  ) {}

  private track(work: Promise<void>): void {
    const settled = work.catch(() => undefined)
    this.pending.add(settled)
    void settled.then(() => this.pending.delete(settled))
  }

  private prepare<T>(
    work: Promise<T>,
    signal: AbortSignal,
    disposeLate?: (value: T) => void | Promise<void>,
  ): Promise<T> {
    return interruptible(work, signal, disposeLate, (settled) => this.track(settled))
  }

  /** the NEIS origin the teacher used last time (no path or query: no tokens kept) */
  private readSavedOrigin(): string | undefined {
    try {
      const raw = JSON.parse(readFileSync(join(this.options.userDataDir, PLACES_FILE), 'utf8'))
      const candidate = typeof raw?.neis === 'string' ? raw.neis : undefined
      return candidate && isNeisTarget(candidate) ? new URL(candidate).origin : undefined
    } catch {
      return undefined
    }
  }

  private rememberOrigin(address: string): void {
    if (!isNeisTarget(address) || !existsSync(this.options.userDataDir)) return
    try {
      writeFileSync(
        join(this.options.userDataDir, PLACES_FILE),
        JSON.stringify({ neis: new URL(address).origin }),
        { mode: 0o600 },
      )
    } catch {}
  }

  async send(payload: RecordPackage, options: NeisSendOptions = {}): Promise<DriverResult> {
    return this.run(payload.mode, payload, options)
  }

  async verify(payload: NeisV2, options: NeisSendOptions = {}): Promise<DriverResult> {
    const mode =
      payload.identity.record === 'elementary-subject' ? 'subject' : payload.identity.record
    return this.run(mode, null, options)
  }

  private async run(
    mode: RecordPackage['mode'],
    payload: RecordPackage | null,
    options: NeisSendOptions,
  ): Promise<DriverResult> {
    if (this.busy)
      return { ok: false, reason: '다른 입력이 진행 중이에요. 끝난 뒤 다시 보내 주세요.' }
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
    const deadline = Date.now() + timeoutMs
    const timeout = setTimeout(() => controller.abort(TIMEOUT), timeoutMs)
    let browser: ReturnType<typeof observeBrowser> | undefined
    let stopPortalWatch: (() => void) | undefined
    let lastStage: NeisStage | undefined
    let lastHint: string | undefined
    const stage = (value: NeisStage, hint?: string) => {
      if (lastStage === value && lastHint === hint) return
      lastStage = value
      lastHint = hint
      options.onStage?.(value, hint)
    }
    const fail = (reason: string): DriverResult => {
      stage(signal.reason === CANCELLED ? 'cancelled' : 'failed')
      return { ok: false, reason }
    }
    try {
      signal.throwIfAborted()
      stage('browser-opening')
      const opened = await this.open(signal)
      if (!opened.ok) return fail(opened.reason)
      signal.throwIfAborted()
      const context = this.context
      if (!context) return fail(WINDOW_CLOSED)
      browser = observeBrowser(context, () => controller.abort(WINDOW_CLOSED))
      const startPage = await this.showNeis(signal)
      if (startPage?.url() === NEIS_PORTAL_PICKER)
        stopPortalWatch = watchPortalChoice(startPage, () => controller.abort(NEIS_LOAD_ERROR))

      if (payload?.destination) {
        const result = await sendAtDestination(context, payload, payload.destination, {
          signal,
          deadline,
          onStage: stage,
          pollMs: this.options.pollMs,
        })
        if (!result.ok) return fail(result.reason)
        stage('done')
        return result
      }
      type Ready = Extract<Awaited<ReturnType<typeof probeNeis>>, { kind: 'ready' }>
      const scan = async () => {
        signal.throwIfAborted()
        const revision = browser!.revision
        const screens: {
          frame: Frame
          url: string
          state: Ready | { kind: 'selection' | 'multiple' }
        }[] = []
        let onNeis = false
        let scanFailed = false
        for (const page of context.pages()) {
          for (const frame of page.frames()) {
            signal.throwIfAborted()
            const url = effectiveFrameUrl(frame)
            if (page.isClosed() || !isNeisTarget(url)) continue
            const host = new URL(url).hostname
            onNeis ||= host !== 'www.neis.go.kr' && host !== 'neis.go.kr'
            const state = await this.prepare(
              probeNeis(frame, mode).catch(() => null),
              signal,
            )
            if (!state || state.kind === 'changed') {
              scanFailed = true
            } else if (state.kind === 'ready') {
              screens.push({ frame, url, state })
            } else if (state.kind !== 'no-screen') {
              screens.push({ frame, url, state: { kind: state.kind } })
            }
          }
        }
        signal.throwIfAborted()
        return {
          screens,
          onNeis,
          scanFailed: scanFailed || revision !== browser!.revision,
          revision,
        }
      }
      while (true) {
        const { screens, onNeis, scanFailed, revision } = await scan()
        if (revision !== browser.revision) continue
        const [screen] = screens
        if (
          !scanFailed &&
          screens.length === 1 &&
          screen.state.kind === 'ready' &&
          !screen.state.editing
        ) {
          const { frame, state } = screen
          const grid = await this.prepare(
            pinNeis(frame, mode, state.identity).catch(() => null),
            signal,
            (late) => late?.dispose().catch(() => undefined),
          )
          if (grid) {
            try {
              const foreground = await this.prepare(
                frame
                  .page()
                  .bringToFront()
                  .then(
                    () => true,
                    () => false,
                  ),
                signal,
              )
              signal.throwIfAborted()
              if (!foreground || revision !== browser.revision || frame.isDetached()) continue
              const confirmed = await scan()
              const [target] = confirmed.screens
              if (
                confirmed.scanFailed ||
                confirmed.revision !== revision ||
                confirmed.screens.length !== 1 ||
                target.frame !== frame ||
                target.url !== screen.url ||
                effectiveFrameUrl(frame) !== screen.url ||
                target.state.kind !== 'ready' ||
                target.state.editing ||
                target.state.identity !== state.identity ||
                target.state.name !== state.name ||
                target.state.text !== state.text
              )
                continue
              signal.throwIfAborted()
              if (!payload) return fail(NEIS_DIRECT_UNVERIFIED)
              this.rememberOrigin(new URL(target.url).origin)
              stopPortalWatch?.()
              stage('writing')
              const result = await fillNeis(frame, grid, state, payload, {
                signal,
                deadline,
                onVerifying: () => stage('verifying'),
              })
              if (!result.ok) return fail(result.reason)
              stage('done')
              return result
            } finally {
              await grid.dispose().catch(() => undefined)
            }
          }
        }
        if (screens.length > 1) stage('waiting-selection', MULTIPLE_SCREENS)
        else if (screen)
          stage('waiting-selection', screen.state.kind === 'multiple' ? MULTIPLE_ROWS : undefined)
        else stage(onNeis ? 'finding-screen' : 'waiting-login')
        await browser.pause(this.options.pollMs ?? 500, signal)
      }
    } catch (error) {
      if (error instanceof Error && error.message === NEIS_LOAD_ERROR) return fail(NEIS_LOAD_ERROR)
      if (signal.reason === TIMEOUT) {
        const hint =
          lastHint ??
          (lastStage === 'waiting-selection'
            ? '나이스에서 보낼 학생 줄을 선택해 주세요.'
            : '전용 브라우저에서 업무포털 로그인과 나이스 입력 화면을 확인해 주세요.')
        return fail(`${TIMEOUT} ${hint}`)
      }
      return fail(
        signal.aborted
          ? String(signal.reason)
          : '브라우저 연결이 끊겼거나 나이스 화면이 바뀌었어요. 화면을 확인해 주세요.',
      )
    } finally {
      stopPortalWatch?.()
      browser?.dispose()
      clearTimeout(timeout)
      options.signal?.removeEventListener('abort', cancel)
      this.sending = null
      if (lock?.ok && (this.opening || this.pending.size))
        void Promise.allSettled([this.opening, ...this.pending]).then(() => lock.release())
      else lock?.release()
      this.busy = false
    }
  }

  /**
   * 나이스에서 가져오기: the class list (and its 누가기록) of the NEIS screen open in the app's
   * window, read from the screen's data. Nothing in NEIS is changed. Without an open NEIS the
   * window shows it and the teacher is told to sign in and open the 누가기록 screen.
   */
  async readClass(): Promise<NeisClassResult> {
    if (this.busy)
      return { ok: false, message: '다른 나이스 작업이 진행 중이에요. 끝난 뒤 다시 해 주세요.' }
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
      for (const page of this.context.pages()) {
        for (const frame of page.frames()) {
          const url = effectiveFrameUrl(frame)
          if (!isNeisTarget(url)) continue
          onNeis = true
          this.rememberOrigin(url)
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
      // a screen of another class anywhere: which to read is the teacher's to say
      if (unclear) return classResult({ ok: false, kind: unclear })
      if (read.size > 1) return classResult({ ok: false, kind: 'many-lists' })
      const [result] = read.values()
      if (result) return result
      if (!onNeis) {
        await this.showNeis()
        return {
          ok: false,
          message:
            '전용 브라우저에서 업무포털에 로그인하고 나이스의 [학급담임 → 행동특성및종합의견 → 누가기록] 화면을 연 뒤, 앱에서 다시 눌러 주세요.',
        }
      }
      return classResult({ ok: false, kind: 'no-class' })
    } catch (error) {
      if (error instanceof Error && error.message === NEIS_LOAD_ERROR)
        return { ok: false, message: NEIS_LOAD_ERROR }
      return {
        ok: false,
        message: '브라우저 연결이 끊겼거나 나이스 화면을 읽지 못했어요. 다시 해 주세요.',
      }
    } finally {
      lock?.release()
      this.busy = false
    }
  }

  /** the app's own browser window, opened once (and again after the teacher closed it) */
  private async open(signal?: AbortSignal): Promise<OpenResult> {
    // A cancelled launch can still be starting at the OS level. Let it release the
    // persistent profile before another operation tries to acquire it.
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
    const opening = this.launchContext(signal).finally(() => {
      this.opening = null
    })
    this.opening = opening
    return signal ? interruptible(opening, signal) : opening
  }

  private async launchContext(signal?: AbortSignal): Promise<OpenResult> {
    let context: BrowserContext
    try {
      context = await this.launch(this.options, signal)
    } catch (err) {
      const msg = String((err as Error)?.message ?? err)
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
    if (this.closed || signal?.aborted) {
      await context.close().catch(() => undefined)
      return { ok: false, reason: WINDOW_CLOSED }
    }
    this.context = context
    context.on('close', () => {
      if (this.context === context) this.context = null
    })
    context.setDefaultTimeout(3_000)
    return { ok: true }
  }

  /** NEIS in the window, in front (the place used last time, or the national portal) */
  private async showNeis(signal?: AbortSignal): Promise<Page | undefined> {
    signal?.throwIfAborted()
    const context = this.context
    if (!context) return
    const saved = this.options.neisUrl || this.readSavedOrigin() || ''
    const url = isNeisWorkUrl(saved) || isOfficePortal(saved) ? saved : NEIS_PORTAL_PICKER
    const pages = context.pages().filter((p) => !hasFailedStart(p))
    let page =
      pages.find((p) => p.frames().some((f) => isNeisTarget(effectiveFrameUrl(f)))) ??
      pages.find((p) => isOfficePortal(p.url()) || p.url() === NEIS_PORTAL_PICKER)
    if (!page) {
      // the teacher's own browser gets a new tab: their open tabs are left as they are
      page = TEACHER_CONTEXTS.has(context)
        ? undefined
        : pages.find((p) => p.url() === 'about:blank')
      if (!page) {
        const newPage = context.newPage()
        page = signal
          ? await this.prepare(newPage, signal, (late) => late.close().catch(() => undefined))
          : await newPage
      }
      signal?.throwIfAborted()
      if (page.url() === 'about:blank') {
        const navigation = openNeisStart(page, url)
        if (signal) await this.prepare(navigation, signal)
        else await navigation
      }
    }
    signal?.throwIfAborted()
    const foreground = page.bringToFront()
    if (signal)
      await this.prepare(
        foreground.catch(() => undefined),
        signal,
      )
    else await foreground
    return page
  }

  async focusSendWindow(): Promise<void> {
    if (!this.sending || this.sending.signal.aborted) return
    const pages = this.context?.pages().filter((page) => !page.isClosed())
    const page =
      pages?.find((page) =>
        page.frames().some((frame) => isNeisTarget(effectiveFrameUrl(frame))),
      ) ?? pages?.at(-1)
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

export function createNeisDriver(userDataDir: string): PlaywrightNeisDriver {
  return new PlaywrightNeisDriver({
    userDataDir: join(userDataDir, 'neis-browser'),
    lockDir: sharedTransferLockDir,
    ...(process.env.SAENGGIBU_NEIS_URL ? { neisUrl: process.env.SAENGGIBU_NEIS_URL } : {}),
  })
}
