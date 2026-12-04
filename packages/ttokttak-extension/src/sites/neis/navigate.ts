/**
 * The extension's way through NEIS to a screen, run from the background over the teacher's own
 * NEIS tab. Each turn it looks at every frame of the tab with inspectScreen (the same check the
 * desktop app uses), presses the one next step the way a teacher's click does, and moves on only
 * once the screen shows that the press took. A press that does not take is tried again on the
 * next same-named control, three times at most; then the teacher is asked to press that one step
 * and the way goes on from there. Nothing is saved on NEIS on the way.
 */
import { inspectScreen, SET_STEPS, type Route } from '@genoffice/school-transfer/neis-route'
import { surveyNeisScreen } from '@genoffice/school-transfer/neis-survey'

/** one step of the way, for the 화면 구조 기록: menu labels and counts, never page content */
export interface NavEvent {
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
    | 'stopped'
  candidateCount?: number
  /** whether the press found the control it was to press */
  pressed?: boolean
  /** 화면 조사 of the NEIS frames, as JSON */
  detail?: string
  atMs: number
}

export type NavResult = { ok: true; frameId: number } | { ok: false; reason: string }

type Inspected = ReturnType<typeof inspectScreen>

/** how long a press may take to show its effect (a menu group opens sooner than a screen) */
const settleMs = (key: string): number => (key.endsWith('-group') ? 2_500 : 6_000)
const MAX_TRIES = 3
const POLL_MS = 400
/** after this long without reaching the screen, the menus are surveyed once for the record */
const SURVEY_AFTER_MS = 20_000

const wait = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))

/** a teacher's click on the control inspectScreen marked (runs in the page); false when it is gone */
function pressMarked(key: string): boolean {
  const el = document.querySelector<HTMLElement>('[data-ttokttak-click="' + key + '"]')
  if (!el) return false
  el.removeAttribute('data-ttokttak-click')
  el.scrollIntoView({ block: 'nearest' })
  const box = el.getBoundingClientRect()
  const at = {
    bubbles: true,
    cancelable: true,
    view: window,
    clientX: box.x + box.width / 2,
    clientY: box.y + box.height / 2,
  }
  el.dispatchEvent(new PointerEvent('pointerover', at))
  el.dispatchEvent(new MouseEvent('mouseover', at))
  el.dispatchEvent(new PointerEvent('pointerdown', at))
  el.dispatchEvent(new MouseEvent('mousedown', at))
  el.dispatchEvent(new PointerEvent('pointerup', at))
  el.dispatchEvent(new MouseEvent('mouseup', at))
  el.dispatchEvent(new MouseEvent('click', at))
  return true
}

export interface NavOptions {
  /** the first student's name: the way to a 생기부 screen ends with that student's row picked */
  first: string
  /** what to write in the 다운로드 사유 box of a download way */
  reason?: string
  timeoutMs: number
  /** what the teacher should see now */
  onHint(hint: string): void
  onEvent(event: NavEvent): void
  stopped(): boolean
}

export async function navigateNeis(
  tabId: number,
  route: Route,
  options: NavOptions,
): Promise<NavResult> {
  const started = Date.now()
  const seen: string[] = []
  const failedTries = new Map<string, number>()
  const gaveUp = new Set<string>()
  let pending: { frameId: number; key: string; label: string; at: number } | null = null
  let lastAmbiguous = ''
  let surveyed = false
  let hint = '나이스에서 ' + route.titles[0] + ' 메뉴를 찾고 있어요.'
  const report = (event: Omit<NavEvent, 'atMs'>): void =>
    options.onEvent({ ...event, atMs: Date.now() - started })
  report({ step: route.titles[0], outcome: 'started' })
  while (Date.now() - started < options.timeoutMs) {
    if (options.stopped()) {
      report({ step: route.titles[0], outcome: 'stopped' })
      return { ok: false, reason: '이동을 멈췄어요.' }
    }
    const args = { route, seen, first: options.first, reason: options.reason }
    let states: { frameId: number; result: Inspected | null }[]
    try {
      const results = await chrome.scripting.executeScript({
        target: { tabId, allFrames: true },
        func: inspectScreen,
        args: [args],
      })
      states = results.map((r: { frameId: number; result?: unknown }) => ({
        frameId: r.frameId,
        result: (r.result ?? null) as Inspected | null,
      }))
    } catch {
      return { ok: false, reason: '나이스 탭을 닫았거나 화면을 읽지 못했어요.' }
    }
    const ready = states.filter((s) => s.result?.ready)
    const actions = states
      .filter((s) => s.result?.action)
      .sort((a, b) => b.result!.action!.rank - a.result!.action!.rank)
    const next = actions[0]
    const nextKey = next?.result?.action?.key

    if (pending) {
      const progressed =
        ready.length > 0 || nextKey !== pending.key || next?.frameId !== pending.frameId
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
      report({ step: route.titles[0], outcome: 'arrived' })
      return { ok: true, frameId: ready[0].frameId }
    }

    const ambiguous = states.find((s) => s.result?.ambiguous)?.result?.ambiguous
    if (ambiguous && ambiguous.step + ambiguous.count !== lastAmbiguous) {
      lastAmbiguous = ambiguous.step + ambiguous.count
      report({ step: ambiguous.step, outcome: 'ambiguous', candidateCount: ambiguous.count })
    }

    const stuck = Boolean(next && gaveUp.has(nextKey!))
    if (
      !pending &&
      !stuck &&
      next &&
      states.every((s) => s.result) &&
      (!actions[1] || actions[1].result!.action!.rank < next.result!.action!.rank)
    ) {
      const key: string = nextKey!
      const label: string = next.result!.action!.label
      const marked: Inspected | null = await chrome.scripting
        .executeScript({
          target: { tabId, frameIds: [next.frameId] },
          func: inspectScreen,
          args: [{ ...args, execute: key, pick: failedTries.get(key) ?? 0 }],
        })
        .then((r: { result?: unknown }[]) => (r[0]?.result ?? null) as Inspected | null)
        .catch(() => null)
      if (marked?.action?.key === key) {
        if (SET_STEPS.includes(key)) {
          // a select or a text box inspectScreen filled itself
          seen.push(key)
          report({ step: label, outcome: 'progressed' })
        } else {
          const pressed = await chrome.scripting
            .executeScript({
              target: { tabId, frameIds: [next.frameId] },
              func: pressMarked,
              args: [key],
            })
            .then((r: { result?: unknown }[]) => r[0]?.result === true)
            .catch(() => false)
          pending = { frameId: next.frameId, key, label, at: Date.now() }
          report({ step: label, outcome: 'clicked', candidateCount: marked.action.count, pressed })
        }
      }
    }

    const onScreen = states.some((s) => s.result?.onScreen)
    // once the way stalls, record what the menus really look like for the next fix
    if (!surveyed && (gaveUp.size > 0 || (!onScreen && Date.now() - started > SURVEY_AFTER_MS))) {
      surveyed = true
      const labels = [...new Set([...route.path.flat(), ...route.tabs, ...(route.download ?? [])])]
      const surveys = await chrome.scripting
        .executeScript({
          target: { tabId, allFrames: true },
          world: 'MAIN',
          func: surveyNeisScreen,
          args: [labels],
        })
        .then((r: { result?: unknown }[]) => r.map((x) => x.result).filter(Boolean))
        .catch(() => [])
      report({
        step: '화면 조사',
        outcome: 'survey',
        detail: JSON.stringify(surveys).slice(0, 40_000),
      })
    }

    hint =
      (stuck && next
        ? next.result!.action!.label +
          ' 메뉴가 눌리지 않아요. 나이스에서 그 메뉴만 직접 눌러 주시면 이어서 진행해요.'
        : '') ||
      states.find((s) => s.result?.hint)?.result?.hint ||
      (ready.length > 1
        ? '같은 업무 화면이 여러 개예요. 사용할 화면만 남겨 주세요.'
        : pending
          ? pending.label + ' 메뉴를 열고 있어요.'
          : onScreen
            ? route.titles[0] + ' 화면에서 학급과 입력 칸을 확인하고 있어요.'
            : '나이스에서 ' + route.titles[0] + ' 메뉴를 찾고 있어요.')
    options.onHint(hint)
    await wait(POLL_MS)
  }
  return { ok: false, reason: hint }
}
