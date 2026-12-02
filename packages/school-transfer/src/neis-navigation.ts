import type { BrowserContext, Frame } from 'playwright-core'
import type { RecordDestination } from './index'
import { isNeisWorkUrl } from './neis-portal'
import { probeNeis, pinNeis, fillNeis } from './neis-fill'
import { surveyNeisScreen } from './neis-survey'

interface Route {
  path: string[][]
  titles: string[]
  tabs: string[]
  headings: string[]
  subject?: string
}

export function neisRoute(target: RecordDestination): Route {
  const activity = [['학급담임'], ['학생생활'], ['창의적체험활동']]
  const recordTabs = ['학생부자료기록', '학생부자료']
  const route = (
    parents: string[][],
    titles: string[],
    tabs: string[],
    headings: string[],
  ): Route => ({ path: [['전체메뉴', '업무메뉴'], ...parents, titles], titles, tabs, headings })
  switch (target.screen) {
    case 'behavior':
      return route([['학급담임'], ['학생생활']], ['행동특성및종합의견'], recordTabs, [
        '행동특성및종합의견',
      ])
    case 'semester':
      return {
        ...route(
          [['학급담임', '교과담임'], ['성적'], ['학생평가']],
          ['학기말종합의견'],
          [],
          ['학기말종합의견', '1학기말종합의견', '2학기말종합의견'],
        ),
        subject: target.subject,
      }
    case 'subject':
      return {
        ...route(
          [['교과담임'], ['성적'], ['성적처리']],
          ['과목별세부능력및특기사항'],
          [],
          ['세부능력및특기사항', '과목별세부능력및특기사항'],
        ),
        subject: target.subject,
      }
    case 'club':
      return route([['동아리담임'], ...activity.slice(1)], ['동아리활동관리'], recordTabs, [
        '동아리활동특기사항',
        '특기사항',
      ])
    case 'career':
      return route(activity, ['진로활동관리'], recordTabs, ['진로활동특기사항', '특기사항'])
    default:
      return route(
        activity,
        ['자율·자치활동관리', '자율활동관리', '자율·자치활동(자율활동)관리'],
        recordTabs,
        [
          '자율자치활동특기사항',
          '자율활동특기사항',
          '특기사항',
          ...(target.screen === 'autonomy-club' ? ['자율자치활동및동아리활동특기사항'] : []),
        ],
      )
  }
}

type Action = { key: string; rank: number; label: string; count: number }
interface Inspect {
  route: Route
  seen: string[]
  execute?: string
  /** which of several same-named menu entries to try (one per failed attempt) */
  pick?: number
  first: string
  writing?: boolean
}
// Serializable. Discover controls by their visible NEIS labels and recheck before clicking.
// It never clicks: the control to press is marked with data-ttokttak-click and pressed from
// outside with a real mouse click (the 4th-generation NEIS menus ignore a DOM el.click()).
function inspectScreen({ route, seen, execute, pick, first, writing }: Inspect) {
  const norm = (s: string) => s.replace(/[\s·ㆍ･∙]/g, '')
  const equal = (s: string, choices: string[]) => choices.some((c) => norm(c) === norm(s))
  const visible = (el: Element) =>
    el.getClientRects().length > 0 && getComputedStyle(el).visibility === 'visible'
  let screenRoot: ParentNode = document
  const all = (sel: string, scope: ParentNode = screenRoot) =>
    Array.from(scope.querySelectorAll<HTMLElement>(sel)).filter(visible)
  const name = (el: HTMLElement) => el.getAttribute('aria-label') || el.innerText || el.title
  const blocked = {
    ready: false,
    action: null as Action | null,
    hint: '',
    onScreen: false,
    ambiguous: null as { step: string; count: number } | null,
  }
  if (
    location.protocol !== 'https:' ||
    !location.hostname.endsWith('.neis.go.kr') ||
    ['www.neis.go.kr', 'open.neis.go.kr'].includes(location.hostname)
  )
    return blocked
  const controls =
    'a,button,[role=tab],[role=menuitem],[role=treeitem],[role=button],.cl-menu-item,.cl-tree-item,.cl-tabfolder-header,.cl-button'
  const matching = (sel: string, names: string[]) =>
    all(sel)
      .filter((el) => equal(name(el), names))
      .filter((el, _, items) => !items.some((other) => other !== el && el.contains(other)))
  // Menu entries may appear twice (top menu and tree): those are tried in turn and each try is
  // checked for an effect. Tabs, buttons and students must be exactly one.
  const action = (
    key: string,
    rank: number,
    label: string,
    els: HTMLElement[],
    several = false,
  ) => {
    if (!els.length || seen.includes(key)) return blocked
    if (els.length > 1 && !several)
      return {
        ...blocked,
        hint: label + ' 항목이 여러 개라 고르지 못했어요. 나이스에서 직접 눌러 주세요.',
        ambiguous: { step: label, count: els.length },
      }
    const el = els[(pick ?? 0) % els.length]
    if (el.matches(':disabled,[aria-disabled=true]')) return blocked
    if (execute === key) {
      document
        .querySelectorAll('[data-ttokttak-click]')
        .forEach((old) => old.removeAttribute('data-ttokttak-click'))
      el.setAttribute('data-ttokttak-click', key)
    }
    return { ...blocked, action: { key, rank, label, count: els.length } }
  }
  const titles = matching(
    'h1,h2,h3,[role=heading],[role=tab][aria-selected=true],.cl-tabfolder-header.cl-selected,.cl-output,.cl-breadcrumb',
    route.titles,
  ).filter(
    (el) =>
      !el.closest(
        'nav,a,button,[role=tree],[role=menu],[role=menuitem],[role=treeitem],.cl-tree-item,.cl-menu-item',
      ),
  )
  if (!titles.length) {
    for (let i = route.path.length - 1; i >= 0; i--) {
      const items = matching(controls, route.path[i]).filter(
        (el) => el.getAttribute('aria-expanded') !== 'true',
      )
      if (!items.length) continue
      // Parent and leaf can have the same label in the navigation tree.
      const leaves = items.filter((el) => !el.hasAttribute('aria-expanded'))
      const candidates = leaves.length ? leaves : items
      const key = 'menu-' + i + (leaves.length ? '-leaf' : '-group')
      if (!seen.includes(key)) return action(key, i, route.path[i][0], candidates, true)
      if (i === route.path.length - 1 && leaves.length) return blocked
    }
    return blocked
  }
  const arrived = { ...blocked, onScreen: true }
  const panels = new Set(
    titles.map((el) => el.closest('[role=tabpanel],main,[role=main]')).filter(Boolean),
  )
  if (panels.size > 1)
    return { ...arrived, hint: route.titles[0] + ' 화면이 여러 개예요. 사용할 화면만 남겨 주세요.' }
  if (panels.size === 1) screenRoot = [...panels][0]!
  else {
    const selectedTab = titles.find((el) => el.hasAttribute('aria-controls'))
    const controlled =
      selectedTab && document.getElementById(selectedTab.getAttribute('aria-controls')!)
    if (controlled && visible(controlled)) screenRoot = controlled
  }
  if (route.tabs.length) {
    const tabs = matching(controls, route.tabs)
    if (
      !tabs.some(
        (el) =>
          el.matches('[aria-selected=true],.cl-selected,.active') ||
          el.parentElement?.closest(
            '[role=tab][aria-selected=true],.cl-tabfolder-header.cl-selected',
          ),
      )
    ) {
      return { ...action('tab', 10, route.tabs[0], tabs), onScreen: true }
    }
  }
  const classFields = all('select,[role=combobox]').filter((el) =>
    equal(
      el.getAttribute('aria-label') ||
        (el instanceof HTMLSelectElement ? el.labels?.[0]?.textContent || '' : ''),
      ['반', '학급', '학년반'],
    ),
  )
  if (
    classFields.some((el) => {
      const value =
        el instanceof HTMLSelectElement
          ? el.selectedOptions[0]?.text
          : el.getAttribute('aria-valuetext') || el.innerText
      return !value || ['전체', '선택', '반선택', '학급선택'].includes(norm(value))
    })
  )
    return { ...arrived, hint: '조회할 학급을 나이스에서 선택해 주세요.' }
  if (route.subject) {
    const chosen = all('select,[role=combobox],.cl-combobox').some((el) => {
      const value =
        el instanceof HTMLSelectElement
          ? el.selectedOptions[0]?.text
          : el.getAttribute('aria-valuetext') || el.querySelector('input')?.value || el.innerText
      return norm(value || '') === norm(route.subject!)
    })
    if (!chosen) {
      const matches = all('select').flatMap((el) => {
        const select = el as HTMLSelectElement
        const options = Array.from(select.options).filter(
          (o) => !o.disabled && norm(o.text) === norm(route.subject!),
        )
        return !select.disabled && options.length === 1 ? [{ select, option: options[0] }] : []
      })
      if (matches.length === 1 && !seen.includes('subject')) {
        if (execute === 'subject') {
          matches[0].select.value = matches[0].option.value
          matches[0].select.dispatchEvent(new Event('change', { bubbles: true }))
        }
        return { ...arrived, action: { key: 'subject', rank: 11, label: '과목', count: 1 } }
      }
      return { ...arrived, hint: route.subject + ' 과목을 선택해 주세요.' }
    }
    if (seen.includes('subject') && !seen.includes('query'))
      return { ...action('query', 11, '조회', matching(controls, ['조회'])), onScreen: true }
  }
  const grids = all('.cl-grid').filter((g) => {
    const cols = all('[role=columnheader],.cl-grid-header .cl-grid-cell', g)
    return (
      cols.some((c) => equal(name(c), ['성명', '이름', '학생명'])) &&
      cols.some((c) => equal(name(c), route.headings))
    )
  })
  if (grids.length > 1) return { ...arrived, hint: '입력할 학생 표를 하나만 열어 주세요.' }
  const rows = grids.length ? all('.cl-grid-row', grids[0]) : []
  if (!rows.length)
    return { ...action('query', 11, '조회', matching(controls, ['조회'])), onScreen: true }
  const selected = rows.filter((el) => el.matches('.cl-selected'))
  const hasFirst = selected.some((row) =>
    all('[role=gridcell]', row).some((c) => norm(name(c)) === norm(first)),
  )
  if (!selected.length || (!writing && !hasFirst)) {
    const matches = rows.filter((row) =>
      all('[role=gridcell]', row).some((c) => norm(name(c)) === norm(first)),
    )
    if (matches.length === 1) {
      const cells = all('[role=gridcell]', matches[0])
      const number = cells.find((el) => /^\d+$/.test(name(el).trim()))
      if (number) return { ...action('student', 12, '첫 학생 줄', [number]), onScreen: true }
    }
    return {
      ...arrived,
      hint: matches.length
        ? '같은 이름의 학생이 여러 명이에요. 보낼 첫 학생 줄을 선택해 주세요.'
        : '나이스 표에서 ' + first + ' 학생을 찾지 못했어요. 보낼 첫 학생 줄을 선택해 주세요.',
    }
  }
  return { ...arrived, ready: true }
}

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
          if (key === 'subject') {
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
