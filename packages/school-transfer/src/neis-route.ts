/**
 * The way to each NEIS input screen and the check of where a page stands on it. Shared by the
 * desktop app (neis-navigation.ts, through Playwright) and the 똑딱작업실 extension (through
 * chrome.scripting): inspectScreen is serialized into each NEIS frame, so it uses nothing
 * outside itself.
 */
import type { RecordDestination } from './index'

export interface Route {
  path: string[][]
  titles: string[]
  tabs: string[]
  headings: string[]
  subject?: string
  /**
   * A screen whose list is downloaded (the class roster): the labels of its download button.
   * The way then ends with that press (and the 다운로드 사유 box NEIS may ask for) instead of a
   * student's row.
   */
  download?: string[]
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

export type Action = { key: string; rank: number; label: string; count: number }
export interface Inspect {
  route: Route
  seen: string[]
  execute?: string
  /** which of several same-named menu entries to try (one per failed attempt) */
  pick?: number
  first: string
  writing?: boolean
  /** what to write in the 다운로드 사유 box of a download route */
  reason?: string
}
// Serializable. Discover controls by their visible NEIS labels and recheck before clicking.
// It never clicks: the control to press is marked with data-ttokttak-click and pressed from
// outside with a real mouse click (the 4th-generation NEIS menus ignore a DOM el.click()).
/** the steps inspectScreen carries out itself (a select or a text box), without a press */
export const SET_STEPS = ['subject', 'reason']

export function inspectScreen({ route, seen, execute, pick, first, writing, reason }: Inspect) {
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
  const matching = (sel: string, names: string[], scope: ParentNode = screenRoot) =>
    all(sel, scope)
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
  if (route.download) {
    // NEIS may ask why a list with personal data is downloaded, in a box of its own
    const reasonBoxes = all('textarea,input', document).filter((el) => {
      if (el instanceof HTMLInputElement && !['', 'text'].includes(el.type)) return false
      const near = [
        el.getAttribute('aria-label'),
        el.getAttribute('placeholder'),
        el.title,
        el.parentElement?.textContent,
        el.parentElement?.parentElement?.textContent,
      ].join(' ')
      return near.includes('사유')
    }) as (HTMLInputElement | HTMLTextAreaElement)[]
    if (reasonBoxes.length) {
      const box = reasonBoxes[0]
      if (!box.value.trim()) {
        if (!reason?.trim()) return { ...arrived, hint: '나이스에 다운로드 사유를 적어 주세요.' }
        if (execute === 'reason') {
          const setter = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(box), 'value')?.set
          setter?.call(box, reason.trim())
          box.dispatchEvent(new Event('input', { bubbles: true }))
          box.dispatchEvent(new Event('change', { bubbles: true }))
        }
        return { ...arrived, action: { key: 'reason', rank: 14, label: '다운로드 사유', count: 1 } }
      }
      const dialog = box.closest('[role=dialog],.cl-dialog,.cl-popup,.cl-embeddedapp') ?? document
      return {
        ...action('reason-ok', 15, '확인', matching(controls, ['확인'], dialog)),
        onScreen: true,
      }
    }
    if (seen.includes('download')) return { ...arrived, ready: true }
    if (!all('.cl-grid-row').length)
      return { ...action('query', 11, '조회', matching(controls, ['조회'])), onScreen: true }
    return {
      ...action('download', 13, route.download[0], matching(controls, route.download)),
      onScreen: true,
    }
  }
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
