/**
 * 0.13.5 크롬 확장(background.js journeys + navigateNeis)의 무확장 Playwright 오케스트레이터.
 *
 * 흐름:
 * 1) 교육청 결정 (열린 포털/나이스 탭 → 저장된 교육청 → 마지막 교육청 → 미설정 시 17개 교육청 선택 페이지)
 * 2) 업무포털(onPortal): PIN 잠금 해제 시 ID/PW 자동 입력(1회) → 상단 [나이스] 버튼 클릭 →
 *    5초 내 나이스 탭/인증 창이 안 뜨면 해당 교육청 나이스 주소로 새 탭 직접 오픈(directOpened)
 * 3) 나이스(onNeis): 모든 프레임 inspectScreen0135 폴링 → 인증서 로그인 감지 시 대기 연장 →
 *    메뉴·탭·커스텀 과목 콤보박스·조회 자동 클릭 → 표 준비 완료 시 fill-script(runRecordInFrame0135) 실행
 * 4) 개인정보(학생 이름·본문) 없는 단계 로그와 화면 구조 조사 결과를 진단 객체로 보관
 */
import { randomUUID } from 'node:crypto'
import type { BrowserContext, Frame, Page } from 'playwright-core'
import type { NeisStage } from '../../shared/api'
import type { RecordPackage } from '../../shared/record-package'
import {
  readStopFlag0135,
  runRecordInFrame0135,
  setStopFlag0135,
  showStatusPanel0135,
  type FillFrameOutcome0135,
} from './fill-script'
import {
  SET_STEPS_0135,
  hasVisiblePasswordInput0135,
  inspectScreen0135,
  neisRoute0135,
  portalNeisLauncher0135,
  pressMarked0135,
  signInHere0135,
  surveyNeisScreen0135,
  type InspectAction0135,
  type InspectResult0135,
  type NeisRoute0135,
} from './route-script'
import {
  OFFICES,
  isNeisWork,
  isOffice,
  isPortal,
  neisWorkUrl,
  officeOf,
  portalUrl,
  type NeisSettingsStore,
} from './vault'

export interface JourneyEvent0135 {
  step: string
  outcome: string
  candidateCount?: number
  pressed?: boolean
  detail?: string
  atMs: number
}

export interface JourneyDiagnostic0135 {
  engine: '0.13.5-direct'
  at: string
  office?: string
  screen?: string
  ok: boolean
  reason?: string
  events: JourneyEvent0135[]
  fill?: FillFrameOutcome0135['diagnostic']
}

export type JourneyOutcome0135 =
  | {
      ok: true
      written: number
      next: number
      passed: number
      duplicates: number
      kept: string[]
      message: string
      diagnostic: JourneyDiagnostic0135
    }
  | {
      ok: false
      cancelled?: boolean
      reason: string
      diagnostic: JourneyDiagnostic0135
    }

const POLL_MS = 400
const MAX_TRIES = 3
const SURVEY_AFTER_MS = 20_000
const settleMs = (key: string) => (key.endsWith('-group') ? 2_500 : 6_000)

function pickerPageHtml(): string {
  const links = OFFICES.map(
    ({ name, code }) => `<a href="${portalUrl(code)}">${name}교육청</a>`,
  ).join(' ')
  return `<!doctype html><html lang="ko"><meta charset="utf-8"><title>근무하는 교육청 선택 — 똑딱생기부</title>
<style>body{max-width:44rem;margin:8vh auto;padding:1.5rem;font:16px/1.6 'Apple SD Gothic Neo','Malgun Gothic',sans-serif;color:#1d2433;word-break:keep-all}
.step{display:inline-block;padding:4px 12px;border-radius:999px;background:#eff6ff;color:#2563eb;font-size:13px;font-weight:800;margin-bottom:10px}
h1{font-size:24px;margin:0 0 8px}p{color:#475569;margin:0 0 20px;font-size:15.5px}
nav{display:grid;grid-template-columns:repeat(auto-fill,minmax(130px,1fr));gap:10px}
a{display:flex;align-items:center;justify-content:center;padding:13px 14px;border:1px solid #cbd5e1;border-radius:12px;text-decoration:none;color:#1d2433;font-weight:700;font-size:15.5px;background:#fff}
a:hover{background:#eff6ff;border-color:#2563eb;color:#2563eb}</style>
<span class="step">1/3 단계 · 교육청 선택</span>
<h1>근무하시는 교육청을 골라 주세요</h1><p>한 번만 고르시면 다음부터는 자동으로 기억해요. 업무포털에 로그인하시면 나이스 입력 화면까지 알아서 이동합니다.</p><nav>${links}</nav></html>`
}

export const OFFICE_PICKER_URL =
  'data:text/html;charset=utf-8,' + encodeURIComponent(pickerPageHtml())

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal?.aborted) return resolve()
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', done)
      resolve()
    }, ms)
    const done = () => {
      clearTimeout(timer)
      resolve()
    }
    signal?.addEventListener('abort', done, { once: true })
  })
}

function safeHostname(url: string): string {
  try {
    return new URL(url).hostname
  } catch {
    return ''
  }
}

function openPages(context: BrowserContext): Page[] {
  return context.pages().filter((p) => !p.isClosed())
}

async function tellPage(
  page: Page,
  text: string,
  tone: 'note' | 'warn' | 'done' = 'note',
  stoppable = false,
  label = '똑딱생기부 · 나이스',
): Promise<void> {
  if (page.isClosed()) return
  await page
    .mainFrame()
    .evaluate(showStatusPanel0135, { text, tone, stoppable, label })
    .catch(() => undefined)
}

async function clearStopFlags(context: BrowserContext): Promise<void> {
  for (const page of openPages(context)) {
    for (const frame of page.frames()) {
      await frame.evaluate(setStopFlag0135, false).catch(() => undefined)
    }
  }
}

async function broadcastStopFlag(context: BrowserContext): Promise<void> {
  for (const page of openPages(context)) {
    for (const frame of page.frames()) {
      await frame.evaluate(setStopFlag0135, true).catch(() => undefined)
    }
  }
}

async function anyPageStopped(context: BrowserContext): Promise<boolean> {
  for (const page of openPages(context)) {
    const stopped = await page
      .mainFrame()
      .evaluate(readStopFlag0135)
      .catch(() => false)
    if (stopped) return true
  }
  return false
}

export interface RunJourneyOptions {
  store: NeisSettingsStore
  signal: AbortSignal
  timeoutMs: number
  navTimeoutMs?: number
  pollMs?: number
  portalFallbackMs?: number
  onStage?: (stage: NeisStage, hint?: string) => void
  /** 테스트에서 나이스 확인 패널을 자동으로 승인할지 여부 (기본 false). */
  autoConfirm?: boolean
  /** 전용 브라우저가 아닌 선생님 평소 크롬인지 여부 (true면 열려 있던 무관한 탭을 덮어쓰지 않음). */
  isTeacherBrowser?: boolean
}

function resolveInitialOffice(
  context: BrowserContext,
  store: NeisSettingsStore,
): { office?: string; neisPage?: Page; portalPage?: Page } {
  const pages = openPages(context)
  const settings = store.getSettings()
  const workPages = pages.filter((p) => isNeisWork(p.url()) && Boolean(officeOf(p.url())))
  const portalPages = pages.filter((p) => isPortal(p.url()) && Boolean(officeOf(p.url())))
  const foundOffices = [
    ...new Set([...workPages, ...portalPages].map((p) => officeOf(p.url())).filter(Boolean)),
  ] as string[]

  const configured = isOffice(settings.office) ? settings.office : undefined
  const remembered = isOffice(settings.lastOffice) ? settings.lastOffice : undefined
  const office = configured || (foundOffices.length === 1 ? foundOffices[0] : remembered)

  if (!office) return {}
  const neisPage = workPages.find((p) => officeOf(p.url()) === office)
  const portalPage = portalPages.find((p) => officeOf(p.url()) === office)
  return { office, neisPage, portalPage }
}

/**
 * 0.13.5 전체 나이스 여정 실행:
 * 교육청 결정 → 업무포털 자동 로그인·나이스 열기 → 나이스 메뉴/과목 이동 → 학생 표 입력·검증.
 */
export async function runNeis0135Journey(
  context: BrowserContext,
  pkg: RecordPackage,
  options: RunJourneyOptions,
): Promise<JourneyOutcome0135> {
  const { store, signal } = options
  const started = Date.now()
  const expiresAt = started + options.timeoutMs
  const pollMs = options.pollMs ?? POLL_MS
  const navTimeoutMs = options.navTimeoutMs ?? 45_000
  const portalFallbackMs = options.portalFallbackMs ?? 5_000
  const events: JourneyEvent0135[] = []
  const route: NeisRoute0135 | null = pkg.destination ? neisRoute0135(pkg.destination) : null
  const first = pkg.students[0]?.name || ''
  let activeOffice: string | undefined

  const report = (event: Omit<JourneyEvent0135, 'atMs'>) => {
    events.push({ ...event, atMs: Date.now() - started })
    if (events.length > 100) events.shift()
  }

  const makeDiagnostic = (
    ok: boolean,
    reason?: string,
    fill?: FillFrameOutcome0135['diagnostic'],
  ): JourneyDiagnostic0135 => ({
    engine: '0.13.5-direct',
    at: new Date().toISOString(),
    ...(activeOffice ? { office: activeOffice } : {}),
    ...(pkg.destination ? { screen: pkg.destination.screen } : {}),
    ok,
    ...(reason ? { reason } : {}),
    events: events.slice(-80),
    ...(fill ? { fill } : {}),
  })

  let abortBroadcast: Promise<void> | null = null
  const onAbort = () => {
    abortBroadcast = broadcastStopFlag(context)
  }
  signal.addEventListener('abort', onAbort, { once: true })

  try {
    await clearStopFlags(context)

    // 1. 교육청 및 시작 탭 결정
    const initial = resolveInitialOffice(context, store)
    activeOffice = initial.office
    let targetPage = initial.neisPage ?? initial.portalPage

    if (!targetPage) {
      const startUrl = activeOffice ? portalUrl(activeOffice) : OFFICE_PICKER_URL
      const reusable =
        !options.isTeacherBrowser && openPages(context).find((p) => p.url() === 'about:blank')
      targetPage = reusable || (await context.newPage())
      await targetPage
        .goto(startUrl, { waitUntil: 'domcontentloaded', timeout: 25_000 })
        .catch(() => {
          // 학교 업무망 응답이 느릴 수 있으므로 즉시 중단하지 않고 아래 대기 루프에서 감시한다.
        })
    }
    if (activeOffice) store.rememberOffice(activeOffice)
    await targetPage.bringToFront().catch(() => undefined)

    // 2. 교육청이 미설정이면 사용자가 선택 페이지에서 교육청을 고를 때까지 대기
    if (!activeOffice) {
      options.onStage?.('waiting-login', '전송용 브라우저에서 근무하시는 교육청을 선택해 주세요.')
      while (Date.now() < expiresAt && !signal.aborted) {
        if (!openPages(context).length) {
          const reason = '전송용 브라우저 창을 닫았어요. 다시 보내 주세요.'
          return { ok: false, reason, diagnostic: makeDiagnostic(false, reason) }
        }
        const detected = openPages(context)
          .map((p) => ({ page: p, office: officeOf(p.url()) }))
          .find((entry) => Boolean(entry.office))
        if (detected?.office) {
          activeOffice = detected.office
          targetPage = detected.page
          store.rememberOffice(activeOffice)
          report({ step: `교육청 선택(${activeOffice})`, outcome: 'progressed' })
          break
        }
        await sleep(pollMs, signal)
      }
      if (!activeOffice) {
        const reason = signal.aborted
          ? '나이스 전송을 취소했어요.'
          : '교육청을 선택하지 않아 전송 대기 시간이 지났어요.'
        return {
          ok: false,
          cancelled: signal.aborted,
          reason,
          diagnostic: makeDiagnostic(false, reason),
        }
      }
    }

    // 3. 업무포털 → 나이스 진입 루프 (0.13.5 onPortal 이식)
    let signedIn = false
    let pressedAt = 0
    let directOpened = false
    let loginNotice = false
    const portalStarted = Date.now()
    let neisPage: Page | undefined = openPages(context).find(
      (p) => isNeisWork(p.url()) && officeOf(p.url()) === activeOffice,
    )

    while (!neisPage && Date.now() < expiresAt && !signal.aborted) {
      if (await anyPageStopped(context)) {
        const reason = '나이스 이동을 멈췄어요.'
        return { ok: false, cancelled: true, reason, diagnostic: makeDiagnostic(false, reason) }
      }
      const pages = openPages(context)
      if (!pages.length) {
        const reason = '전송용 브라우저 창을 닫았어요. 다시 보내 주세요.'
        return { ok: false, reason, diagnostic: makeDiagnostic(false, reason) }
      }
      neisPage = pages.find((p) => isNeisWork(p.url()) && officeOf(p.url()) === activeOffice)
      if (neisPage) break

      const portalPage = pages.find((p) => isPortal(p.url()) && officeOf(p.url()) === activeOffice)
      if (!portalPage) {
        options.onStage?.(
          'waiting-login',
          '업무포털 로그인을 기다리고 있어요. 인증이 끝나면 나이스로 이어서 이동해요.',
        )
        await sleep(Math.max(pollMs, 500), signal)
        continue
      }

      if (pressedAt) {
        if (Date.now() - pressedAt >= portalFallbackMs) {
          const idpRegex = new RegExp(`^idp[0-9]*-${activeOffice}\\.neis\\.go\\.kr$`, 'i')
          const authenticating = pages.some((p) => {
            if (p === portalPage) return false
            const host = safeHostname(p.url())
            return host.endsWith('.neis.go.kr') || idpRegex.test(host)
          })
          if (!authenticating && !directOpened) {
            directOpened = true
            report({ step: '나이스 직접 열기', outcome: 'clicked' })
            options.onStage?.('finding-screen', '나이스 업무 화면을 직접 열고 있어요.')
            const direct = await context.newPage()
            await direct
              .goto(neisWorkUrl(activeOffice), { waitUntil: 'domcontentloaded', timeout: 25_000 })
              .catch(() => undefined)
          }
        }
      } else {
        const checks = await Promise.all(
          portalPage.frames().map(async (frame) => {
            const rank = await frame
              .evaluate(portalNeisLauncher0135, { office: activeOffice!, click: 0 })
              .catch(() => 0)
            return { frame, rank }
          }),
        )
        const ranked = checks.filter((c) => c.rank > 0).sort((a, b) => b.rank - a.rank)
        if (ranked.length && ranked[0].rank !== ranked[1]?.rank) {
          pressedAt = Date.now()
          const clicked = await ranked[0].frame
            .evaluate(portalNeisLauncher0135, { office: activeOffice, click: ranked[0].rank })
            .catch(() => 0)
          if (clicked === ranked[0].rank) {
            report({ step: '업무포털 나이스 버튼', outcome: 'clicked', pressed: true })
            options.onStage?.('finding-screen', '업무포털에서 나이스를 열고 있어요.')
            await tellPage(
              portalPage,
              '업무포털에서 나이스를 열고 있어요. 잠시만 기다려 주세요.',
              'note',
              true,
              '2/3 단계 · 화면 이동',
            )
          } else {
            pressedAt = 0
          }
        } else {
          const hasPass = (
            await Promise.all(
              portalPage
                .frames()
                .map((f) => f.evaluate(hasVisiblePasswordInput0135).catch(() => false)),
            )
          ).some(Boolean)
          if (hasPass) {
            if (!loginNotice) {
              loginNotice = true
              const hint =
                '평소처럼 업무포털에 로그인해 주세요. 로그인만 하시면 나이스 입력 화면까지 자동으로 이동해요.'
              options.onStage?.('waiting-login', hint)
              await tellPage(portalPage, hint, 'note', true, '1/3 단계 · 로그인')
            }
            if (!signedIn) {
              const creds = store.openSignIn()
              if (creds) {
                for (const frame of portalPage.frames()) {
                  const res = await frame.evaluate(signInHere0135, creds).catch(() => 'no-form')
                  if (res === 'submitted' || res === 'filled') {
                    signedIn = true
                    report({ step: `PIN 자동 로그인(${res})`, outcome: 'progressed' })
                    break
                  }
                }
              }
            }
          } else if (!loginNotice && Date.now() - portalStarted > 4_000) {
            loginNotice = true
            const hint =
              '업무포털 로그인을 기다리고 있어요. 로그인이 끝나면 나이스를 자동으로 엽니다.'
            options.onStage?.('waiting-login', hint)
            await tellPage(portalPage, hint, 'note', true, '1/3 단계 · 로그인')
          }
        }
      }
      await sleep(Math.max(pollMs, 600), signal)
    }

    if (!neisPage) {
      const reason = signal.aborted
        ? '나이스 전송을 취소했어요.'
        : '업무포털 로그인 또는 나이스 열기 대기 시간이 지났어요.'
      return {
        ok: false,
        cancelled: signal.aborted,
        reason,
        diagnostic: makeDiagnostic(false, reason),
      }
    }

    await neisPage.bringToFront().catch(() => undefined)

    // 4. 나이스 내부 메뉴·탭·과목·조회 탐색 (0.13.5 navigateNeis 이식)
    const navStarted = Date.now()
    let navDeadline = Math.min(expiresAt, navStarted + navTimeoutMs)
    const ticket = randomUUID()
    const seen: string[] = []
    const failedTries = new Map<string, number>()
    const gaveUp = new Set<string>()
    let pending: { frame: Frame; key: string; label: string; at: number } | null = null
    let lastAmbiguous = ''
    let surveyed = false
    let lastHint = ''
    let targetFrame: Frame | null = null
    let orderTicket: string | undefined

    const activeRoute: NeisRoute0135 = route ?? {
      path: [],
      titles: [pkg.title || '나이스'],
      tabs: [],
      headings:
        pkg.mode === 'behavior'
          ? ['행동특성및종합의견']
          : pkg.mode === 'activity'
            ? [
                '자율자치활동특기사항',
                '자율활동특기사항',
                '동아리활동특기사항',
                '진로활동특기사항',
                '특기사항',
              ]
            : ['세부능력및특기사항', '과목별세부능력및특기사항', '학기말종합의견'],
    }
    const reasonText = store.getSettings().reason
    let hint = `나이스 [${activeRoute.titles[0]}] 화면을 자동으로 열고 있어요. 잠깐만 마우스를 놓아 주세요.`
    options.onStage?.('finding-screen', hint)
    await tellPage(neisPage, hint, 'note', true, '2/3 단계 · 화면 이동')
    report({ step: activeRoute.titles[0], outcome: 'started' })

    while (Date.now() < navDeadline && !signal.aborted) {
      if (await anyPageStopped(context)) {
        report({ step: activeRoute.titles[0], outcome: 'stopped' })
        return {
          ok: false,
          cancelled: true,
          reason: '나이스 이동을 멈췄어요.',
          diagnostic: makeDiagnostic(false, '나이스 이동을 멈췄어요.'),
        }
      }
      if (neisPage.isClosed()) {
        // 다른 나이스 탭이 새로 열렸으면 전환
        const fallback = openPages(context).find(
          (p) => isNeisWork(p.url()) && officeOf(p.url()) === activeOffice,
        )
        if (!fallback) {
          const reason = '나이스 탭이 닫혔어요.'
          return { ok: false, reason, diagnostic: makeDiagnostic(false, reason) }
        }
        neisPage = fallback
      }
      const currentUrl = neisPage.url()
      if (!isNeisWork(currentUrl)) {
        const host = safeHostname(currentUrl)
        const loading =
          !currentUrl ||
          currentUrl === 'about:blank' ||
          (await neisPage
            .mainFrame()
            .evaluate(() => document.readyState !== 'complete')
            .catch(() => true))
        const isEducationAuthHost =
          host.endsWith('.neis.go.kr') ||
          host.endsWith('.eduptl.kr') ||
          host.endsWith('.go.kr') ||
          officeOf(currentUrl) === activeOffice
        if (loading || isEducationAuthHost) {
          const authHint = '나이스 인증을 기다리고 있어요. 인증이 끝나면 원래 업무로 이어갑니다.'
          if (authHint !== lastHint) {
            lastHint = authHint
            options.onStage?.('waiting-login', authHint)
          }
          await sleep(1_000, signal)
          navDeadline = Math.min(expiresAt, navDeadline + 1_000)
          continue
        }
        const reason = '나이스 탭이 다른 사이트로 이동했어요.'
        return { ok: false, reason, diagnostic: makeDiagnostic(false, reason) }
      }
      const curOffice = officeOf(currentUrl)
      if (curOffice && curOffice !== activeOffice) {
        const reason = '교육청이 바뀌어 이동을 멈췄어요.'
        return { ok: false, reason, diagnostic: makeDiagnostic(false, reason) }
      }

      const inspectArgs = {
        route: activeRoute,
        seen,
        ticket,
        first,
        reason: reasonText,
        studentClickFailed: gaveUp.has('student'),
      }
      const frames = neisPage.frames()
      const states: { frame: Frame; result: InspectResult0135 | null }[] = await Promise.all(
        frames.map(async (frame) => {
          const result = await frame.evaluate(inspectScreen0135, inspectArgs).catch(() => null)
          return { frame, result }
        }),
      )

      if (states.some((s) => s.result?.authenticating)) {
        const authHint =
          '나이스 인증서 로그인을 기다리고 있어요. 인증이 끝나면 자동으로 이어갑니다.'
        if (authHint !== lastHint) {
          lastHint = authHint
          options.onStage?.('waiting-login', authHint)
          await tellPage(neisPage, authHint, 'note', true)
        }
        await sleep(1_000, signal)
        navDeadline = Math.min(expiresAt, navDeadline + 1_000)
        continue
      }

      const ready = states.filter((s) => s.result?.ready)
      const actions = states
        .filter((s) => Boolean(s.result?.action))
        .sort((a, b) => b.result!.action!.rank - a.result!.action!.rank)
      const next = actions[0]
      const nextKey = next?.result?.action?.key

      if (pending) {
        const progressed =
          ready.length > 0 || nextKey !== pending.key || next?.frame !== pending.frame
        if (progressed) {
          seen.push(pending.key)
          report({ step: pending.label, outcome: 'progressed' })
          pending = null
        } else if (Date.now() - pending.at >= settleMs(pending.key)) {
          const tries = (failedTries.get(pending.key) ?? 0) + 1
          failedTries.set(pending.key, tries)
          report({
            step: pending.label,
            outcome: 'expected-screen-not-seen',
            candidateCount: next?.result?.action?.count,
          })
          if (tries >= MAX_TRIES) {
            gaveUp.add(pending.key)
            report({ step: pending.label, outcome: 'gave-up' })
          }
          pending = null
        }
      }

      if (ready.length === 1) {
        report({ step: activeRoute.titles[0], outcome: 'arrived' })
        targetFrame = ready[0].frame
        orderTicket = ready[0].result?.orderGrid
        break
      }

      const ambiguous = states.find((s) => s.result?.ambiguous)?.result?.ambiguous
      if (ambiguous && `${ambiguous.step}${ambiguous.count}` !== lastAmbiguous) {
        lastAmbiguous = `${ambiguous.step}${ambiguous.count}`
        report({ step: ambiguous.step, outcome: 'ambiguous', candidateCount: ambiguous.count })
      }

      const stuck = Boolean(next && nextKey && gaveUp.has(nextKey))
      if (
        !pending &&
        !stuck &&
        next &&
        nextKey &&
        (!actions[1] || actions[1].result!.action!.rank < next.result!.action!.rank)
      ) {
        const key: string = nextKey
        const label: string = next.result!.action!.label
        const marked: InspectResult0135 | null = await next.frame
          .evaluate(inspectScreen0135, {
            ...inspectArgs,
            execute: key,
            pick: failedTries.get(key) ?? 0,
          })
          .catch(() => null)
        const markedAction: InspectAction0135 | null = marked?.action ?? null
        if (markedAction && markedAction.key === key) {
          if ((SET_STEPS_0135 as readonly string[]).includes(key)) {
            seen.push(key)
            report({ step: label, outcome: 'progressed' })
          } else {
            const pressed = await next.frame.evaluate(pressMarked0135, key).catch(() => false)
            if (pressed && (key === 'subject-pick' || key === 'query')) {
              seen.push(key)
            } else {
              pending = { frame: next.frame, key, label, at: Date.now() }
            }
            report({
              step: label,
              outcome: 'clicked',
              candidateCount: markedAction.count,
              pressed,
            })
          }
        }
      }

      const onScreen = states.some((s) => s.result?.onScreen)
      if (
        !surveyed &&
        (gaveUp.size > 0 || (!onScreen && Date.now() - navStarted > SURVEY_AFTER_MS))
      ) {
        surveyed = true
        const labels = [...new Set([...activeRoute.path.flat(), ...activeRoute.tabs])]
        const surveys = (
          await Promise.all(
            frames.map((frame) => frame.evaluate(surveyNeisScreen0135, labels).catch(() => null)),
          )
        ).filter(Boolean)
        report({
          step: '화면 조사',
          outcome: 'survey',
          detail: JSON.stringify(surveys).slice(0, 40_000),
        })
      }

      hint =
        (stuck && next
          ? `${next.result!.action!.label} 메뉴가 눌리지 않아요. 나이스에서 그 메뉴만 직접 눌러 주시면 이어서 진행해요.`
          : '') ||
        states.find((s) => s.result?.hint)?.result?.hint ||
        (ready.length > 1
          ? '같은 업무 화면이 여러 개예요. 사용할 화면만 남겨 주세요.'
          : pending
            ? `${pending.label} 메뉴를 열고 있어요.`
            : onScreen
              ? `${activeRoute.titles[0]} 화면에서 학급과 입력 칸을 확인하고 있어요.`
              : `나이스에서 ${activeRoute.titles[0]} 메뉴를 찾고 있어요.`)
      if (hint !== lastHint) {
        lastHint = hint
        options.onStage?.('finding-screen', hint)
        await tellPage(neisPage, hint, 'note', true, '2/3 단계 · 화면 이동')
      }
      await sleep(pollMs, signal)
    }

    if (!targetFrame) {
      const reason = signal.aborted
        ? '나이스 전송을 취소했어요.'
        : '자동 이동이 잠시 멈췄어요. 평소처럼 나이스 입력 화면만 직접 열어 두신 뒤, 똑딱생기부에서 [나이스로 보내기]를 한 번 더 누르시면 바로 채워 드려요.'
      if (!signal.aborted && !neisPage.isClosed()) {
        await tellPage(neisPage, reason, 'note', false, '안내')
      }
      return {
        ok: false,
        cancelled: signal.aborted,
        reason,
        diagnostic: makeDiagnostic(false, reason),
      }
    }

    // 5. 나이스 입력 실행 (0.13.5 fill-script 실행)
    if (targetFrame !== neisPage.mainFrame()) {
      await tellPage(neisPage, '')
    }
    await neisPage.bringToFront().catch(() => undefined)
    options.onStage?.(
      orderTicket ? 'waiting-selection' : 'writing',
      orderTicket
        ? '나이스 화면 오른쪽 아래에서 [첫 줄부터 입력]을 눌러 주세요.'
        : '나이스 입력 화면을 확인하고 글을 채우고 있어요.',
    )

    const outcome = await targetFrame.evaluate(runRecordInFrame0135, {
      mode: pkg.mode,
      students: pkg.students,
      destination: pkg.destination,
      orderTicket,
      autoConfirm: options.autoConfirm === true,
    })

    if (!outcome.ok) {
      const reason = outcome.stop?.message || '나이스 입력을 마치지 못했어요.'
      return {
        ok: false,
        cancelled: outcome.cancelled,
        reason,
        diagnostic: makeDiagnostic(false, reason, outcome.diagnostic),
      }
    }

    const summaryParts = [`나이스 입력 화면에 ${outcome.written}명의 글을 채웠어요.`]
    if (outcome.duplicates) {
      summaryParts.push(`끝에 같은 글이 있어 건너뛴 학생 ${outcome.duplicates}명.`)
    }
    if (outcome.kept.length) {
      summaryParts.push(
        `이미 다른 기록이 있어 그대로 둔 학생 ${outcome.kept.length}명(${outcome.kept.join(', ')}).`,
      )
    }
    summaryParts.push('화면에서 내용을 확인한 뒤 [저장]을 직접 눌러 주세요.')
    const message = summaryParts.join(' ')

    return {
      ok: true,
      written: outcome.written,
      next: outcome.next,
      passed: outcome.passed,
      duplicates: outcome.duplicates,
      kept: outcome.kept,
      message,
      diagnostic: makeDiagnostic(true, undefined, outcome.diagnostic),
    }
  } catch (err) {
    const reason = signal.aborted
      ? '나이스 전송을 취소했어요.'
      : '브라우저 연결이 끊겼거나 나이스 화면이 바뀌었어요. 화면에 들어간 내용을 직접 확인해 주세요.'
    report({
      step: '예외',
      outcome: 'error',
      detail: err instanceof Error ? err.message.slice(0, 200) : String(err).slice(0, 200),
    })
    return {
      ok: false,
      cancelled: signal.aborted,
      reason,
      diagnostic: makeDiagnostic(false, reason),
    }
  } finally {
    signal.removeEventListener('abort', onAbort)
    if (abortBroadcast) await abortBroadcast.catch(() => undefined)
  }
}
