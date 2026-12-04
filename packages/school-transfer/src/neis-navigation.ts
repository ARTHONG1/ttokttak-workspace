import type { BrowserContext, Frame } from 'playwright-core'
import type { RecordDestination } from './index'
import { isNeisWorkUrl } from './neis-portal'
import { probeNeis, pinNeis, fillNeis } from './neis-fill'
import { inspectScreen, neisRoute, SET_STEPS } from './neis-route'
import { surveyNeisScreen } from './neis-survey'

export { neisRoute } from './neis-route'

function readUntil<T>(work: Promise<T>, signal: AbortSignal, deadline: number): Promise<T> {
  return new Promise((resolve, reject) => {
    const stop = () => {
      cleanup()
      reject(new Error('neis-navigation-stopped'))
    }
    const timer = setTimeout(stop, Math.max(0, deadline - Date.now()))
    signal.addEventListener('abort', stop, { once: true })
    work.then(resolve, reject)
    const cleanup = () => {
      clearTimeout(timer)
      signal.removeEventListener('abort', stop)
    }
    if (signal.aborted) stop()
    work.then(cleanup, cleanup)
  })
}

type Stage = 'waiting-login' | 'finding-screen' | 'waiting-selection' | 'writing' | 'verifying'

/**
 * One step of the way to the input screen, for the app's 진단 복사. Only menu and button labels
 * from the route and counts: no account, student, record text or page content.
 */
export interface NavigationEvent {
  step: string
  outcome:
    | 'started'
    | 'clicked'
    | 'progressed'
    | 'expected-screen-not-seen'
    | 'gave-up'
    | 'ambiguous'
    | 'arrived'
    | 'survey'
  candidateCount?: number
  clickAttempted?: boolean
  /** mouse: a real (trusted) click; events: the mouse events dispatched on the element */
  method?: 'mouse' | 'events' | 'failed'
  /** 화면 조사 (surveyNeisScreen) of every NEIS frame, as JSON */
  detail?: string
  atMs: number
}

/** Press the control inspectScreen marked, as a person would, and clear the mark. */
async function clickMarked(frame: Frame, key: string): Promise<'mouse' | 'events' | 'failed'> {
  const target = frame.locator('[data-ttokttak-click="' + key + '"]').first()
  try {
    await target.click({ timeout: 3_000 })
    return 'mouse'
  } catch {
    // covered or still animating: send the mouse sequence to the element itself
    const sent = await target
      .evaluate(
        (el) => {
          const box = el.getBoundingClientRect()
          const at = {
            bubbles: true,
            cancelable: true,
            view: window,
            clientX: box.x + box.width / 2,
            clientY: box.y + box.height / 2,
          }
          el.dispatchEvent(new PointerEvent('pointerdown', at))
          el.dispatchEvent(new MouseEvent('mousedown', at))
          el.dispatchEvent(new PointerEvent('pointerup', at))
          el.dispatchEvent(new MouseEvent('mouseup', at))
          el.dispatchEvent(new MouseEvent('click', at))
          return true
        },
        undefined,
        { timeout: 1_000 },
      )
      .catch(() => false)
    return sent ? 'events' : 'failed'
  } finally {
    await target
      .evaluate((el) => el.removeAttribute('data-ttokttak-click'), undefined, { timeout: 500 })
      .catch(() => undefined)
  }
}

/** how long a press may take to show its effect before it counts as not taken */
const settleMs = (key: string) => (key.endsWith('-group') ? 2_500 : 6_000)
const MAX_TRIES = 3

export async function sendAtDestination(
  context: BrowserContext,
  pkg: { mode: 'subject' | 'behavior' | 'activity'; students: { name: string; text: string }[] },
  destination: RecordDestination,
  options: {
    signal: AbortSignal
    deadline: number
    onStage?: (stage: Stage, hint?: string, event?: NavigationEvent) => void
    pollMs?: number
  },
) {
  const { signal, deadline, onStage } = options
  const route = neisRoute(destination)
  const seen = new WeakMap<Frame, string[]>()
  const first = pkg.students[0]?.name || ''
  const started = Date.now()
  let hint = route.titles[0] + ' 화면을 찾고 있어요.'
  // a press waiting for its effect: the same step still being next means it did not take
  let pending: { frame: Frame; key: string; label: string; at: number; pages: number } | null = null
  const failedTries = new Map<string, number>()
  const gaveUp = new Set<string>()
  let lastAmbiguous = ''
  let surveyed = false
  const report = (event: Omit<NavigationEvent, 'atMs'>) =>
    onStage?.('finding-screen', hint, { ...event, atMs: Date.now() - started })
  report({ step: destination.screen + ' ' + route.titles[0], outcome: 'started' })
  try {
    while (Date.now() < deadline && !signal.aborted) {
      if (!context.pages().some((p) => !p.isClosed()))
        return { ok: false as const, reason: '나이스 창을 닫았어요.' }
      const frames = context
        .pages()
        .flatMap((p) => p.frames())
        .filter((f) => isNeisWorkUrl(f.url()))
      const states = await readUntil(
        Promise.all(
          frames.map(async (frame) => {
            const args = { route, first, seen: seen.get(frame) || [] }
            const result = await frame.evaluate(inspectScreen, args).catch(() => null)
            return { frame, args, result }
          }),
        ),
        signal,
        deadline,
      )
      signal.throwIfAborted()
      const ready = states.filter((s) => s.result?.ready)
      const actions = states
        .filter((s) => s.result?.action)
        .sort((a, b) => b.result!.action!.rank - a.result!.action!.rank)
      const next = actions[0]
      const nextKey = next?.result?.action?.key

      if (pending) {
        const progressed =
          ready.length > 0 ||
          nextKey !== pending.key ||
          next?.frame !== pending.frame ||
          context.pages().length !== pending.pages
        if (progressed) {
          seen.set(pending.frame, [...(seen.get(pending.frame) ?? []), pending.key])
          report({ step: pending.label, outcome: 'progressed' })
          pending = null
        } else if (Date.now() - pending.at >= settleMs(pending.key)) {
          const tries = (failedTries.get(pending.key) ?? 0) + 1
          failedTries.set(pending.key, tries)
          report({
            step: pending.label,
            outcome: 'expected-screen-not-seen',
            candidateCount: next?.result?.action?.count,
            clickAttempted: true,
          })
          if (tries >= MAX_TRIES) {
            gaveUp.add(pending.key)
            report({ step: pending.label, outcome: 'gave-up' })
          }
          pending = null
        }
      }

      if (ready.length === 1 && states.every((s) => s.result)) {
        const { frame, args } = ready[0]
        const row = await probeNeis(frame, pkg.mode, route.headings)
        if (row.kind === 'ready' && !row.editing) {
          const grid = await pinNeis(frame, pkg.mode, row.identity, route.headings)
          if (grid) {
            try {
              await frame.page().bringToFront()
              signal.throwIfAborted()
              report({ step: route.titles[0], outcome: 'arrived' })
              onStage?.('writing')
              return await fillNeis(frame, grid, row, pkg, {
                signal,
                deadline,
                headings: route.headings,
                checkScreen: async () =>
                  isNeisWorkUrl(frame.url()) &&
                  (await frame.evaluate(inspectScreen, { ...args, writing: true })).ready,
                onVerifying: () => onStage?.('verifying'),
              })
            } finally {
              await grid.dispose().catch(() => undefined)
            }
          }
        }
      }

      const ambiguous = states.find((s) => s.result?.ambiguous)?.result?.ambiguous
      if (ambiguous && ambiguous.step + ambiguous.count !== lastAmbiguous) {
        lastAmbiguous = ambiguous.step + ambiguous.count
        report({ step: ambiguous.step, outcome: 'ambiguous', candidateCount: ambiguous.count })
      }

      const stuck = next && gaveUp.has(nextKey!)
      if (
        !pending &&
        !stuck &&
        states.every((state) => state.result) &&
        !ready.length &&
        next &&
        (!actions[1] || actions[1].result!.action!.rank < next.result!.action!.rank)
      ) {
        const key: string = nextKey!
        const label: string = next.result!.action!.label
        signal.throwIfAborted()
        const marked: ReturnType<typeof inspectScreen> | null = await next.frame
          .evaluate(inspectScreen, { ...next.args, execute: key, pick: failedTries.get(key) ?? 0 })
          .catch(() => null)
        if (marked?.action?.key === key) {
          if (SET_STEPS.includes(key)) {
            // the select was changed inside the page; the query button follows
            seen.set(next.frame, [...next.args.seen, key])
          } else {
            const pages = context.pages().length
            const method = await clickMarked(next.frame, key)
            pending = { frame: next.frame, key, label, at: Date.now(), pages }
            report({
              step: label,
              outcome: 'clicked',
              candidateCount: marked?.action?.count,
              clickAttempted: method !== 'failed',
              method,
            })
          }
        }
      }

      const onScreen = states.some((s) => s.result?.onScreen)
      // once the way stalls, record what the menus really look like for the next fix
      if (!surveyed && (gaveUp.size > 0 || (!onScreen && Date.now() - started > 20_000))) {
        surveyed = true
        const labels = [...new Set([...route.path.flat(), ...route.tabs])]
        const surveys = await readUntil(
          Promise.all(
            frames.map((frame) => frame.evaluate(surveyNeisScreen, labels).catch(() => null)),
          ),
          signal,
          deadline,
        )
        report({
          step: '화면 조사',
          outcome: 'survey',
          detail: JSON.stringify(surveys.filter(Boolean)).slice(0, 40_000),
        })
      }
      hint =
        (stuck && next
          ? next.result!.action!.label +
            ' 메뉴를 열지 못했어요. 나이스에서 직접 눌러 주시면 이어서 진행해요.'
          : '') ||
        states.find((s) => s.result?.hint)?.result?.hint ||
        (ready.length > 1
          ? '같은 업무 화면이 여러 개예요. 사용할 화면만 남겨 주세요.'
          : pending
            ? pending.label + ' 메뉴를 열고 있어요.'
            : onScreen
              ? route.titles[0] + ' 화면에서 학급과 입력 항목을 확인하고 있어요.'
              : '나이스에서 ' + route.titles[0] + ' 메뉴를 찾고 있어요.')
      onStage?.(
        frames.length ? 'finding-screen' : 'waiting-login',
        frames.length ? hint : undefined,
      )
      await new Promise((resolve) => setTimeout(resolve, options.pollMs ?? 350))
    }
  } catch {
    if (!signal.aborted)
      return {
        ok: false as const,
        reason: '나이스 업무 화면이 바뀌었어요. 입력 화면을 확인해 주세요.',
      }
  }
  return { ok: false as const, reason: signal.aborted ? String(signal.reason) : hint }
}
