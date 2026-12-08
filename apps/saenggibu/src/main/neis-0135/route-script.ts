/**
 * 0.13.5 크롬 확장(background.js)에서 현장 검증된 나이스 경로 판별·메뉴 정규화·
 * 커스텀 과목 콤보박스·업무포털 진입용 페이지 스크립트 모음.
 *
 * 중요: frame.evaluate()로 브라우저에 직렬화되는 함수들(inspectScreen0135, pressMarked0135,
 * portalNeisLauncher0135, signInHere0135, hasVisiblePasswordInput0135, surveyNeisScreen0135)은
 * 반드시 외부 클로저/모듈 변수 없이 자체 완결(self-contained) 형태여야 한다.
 */
import type { RecordDestination } from '@genoffice/school-transfer'

export interface NeisRoute0135 {
  path: string[][]
  titles: string[]
  tabs: string[]
  headings: string[]
  subject?: string
  download?: string[]
}

export const SET_STEPS_0135 = ['subject', 'reason'] as const

export const ROSTER_ROUTE_0135: NeisRoute0135 = {
  path: [
    ['전체메뉴', '업무메뉴'],
    ['학급담임'],
    ['학적'],
    ['기본학적관리'],
    ['명렬표출력', '학급명렬표', '명렬표', '학생명렬표', '학급별명렬표', '반별명렬표', '학생명부'],
  ],
  titles: [
    '명렬표출력',
    '학급명렬표',
    '명렬표',
    '학생명렬표',
    '학급별명렬표',
    '반별명렬표',
    '학생명부',
  ],
  tabs: [],
  headings: ['성명'],
  download: ['엑셀', '엑셀저장', '엑셀다운로드', '엑셀내려받기', 'Excel', '내려받기', '다운로드'],
}

export function neisRoute0135(target: RecordDestination): NeisRoute0135 {
  const activity = [['학급담임'], ['학생생활'], ['창의적체험활동']]
  const recordTabs = ['학생부자료기록', '학생부자료']
  const route = (
    parents: string[][],
    titles: string[],
    tabs: string[],
    headings: string[],
  ): NeisRoute0135 => ({
    path: [['전체메뉴', '업무메뉴'], ...parents, titles],
    titles,
    tabs,
    headings,
  })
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

export interface InspectAction0135 {
  key: string
  rank: number
  label: string
  count: number
}

export interface InspectArgs0135 {
  route: NeisRoute0135
  seen: string[]
  execute?: string
  pick?: number
  first: string
  writing?: boolean
  reason?: string
  ticket: string
  studentClickFailed?: boolean
}

export interface InspectResult0135 {
  ready: boolean
  action: InspectAction0135 | null
  hint: string
  onScreen: boolean
  ambiguous: { step: string; count: number } | null
  authenticating?: boolean
  orderGrid?: string
}

/**
 * 0.13.5 background.js inspectScreen() 1:1 이식 (직렬화용 자체 완결 함수).
 * 정렬 화살표·"선택됨,"·"N단계 메뉴 항목" 정규화, 동아리 탭 예외, 커스텀 [role=combobox] 과목 선택,
 * MutationObserver 과목 표 갱신 대기, 로딩 마스크 대기, orderGrid 티켓 발급을 모두 포함한다.
 */
export function inspectScreen0135({
  route,
  seen,
  execute,
  pick,
  first,
  writing,
  reason,
  ticket,
  studentClickFailed,
}: InspectArgs0135): InspectResult0135 {
  const norm = (s: string | null | undefined) => (s || '').replace(/[△▲▽▼↕↑↓\s·ㆍ･∙]/g, '')
  const equal = (s: string, choices: string[]) => choices.some((c) => norm(c) === norm(s))
  const visible = (el: Element) =>
    el.getClientRects().length > 0 && getComputedStyle(el).visibility === 'visible'
  let screenRoot: ParentNode = document
  const all = (sel: string, scope: ParentNode = screenRoot) =>
    Array.from(scope.querySelectorAll<HTMLElement>(sel)).filter(visible)
  const name = (el: HTMLElement) =>
    (el.innerText || el.getAttribute('aria-label') || el.title || '')
      .trim()
      .replace(/^선택됨,\s*/, '')
  const blocked: InspectResult0135 = {
    ready: false,
    action: null,
    hint: '',
    onScreen: false,
    ambiguous: null,
  }
  if (
    location.protocol !== 'https:' ||
    !location.hostname.endsWith('.neis.go.kr') ||
    ['www.neis.go.kr', 'open.neis.go.kr'].includes(location.hostname)
  ) {
    return blocked
  }
  const controls =
    'a,button,[role=tab],[role=menuitem],[role=treeitem],[role=button],.cl-menu-item,.cl-tree-item,.cl-tabfolder-header,.cl-button'
  const matching = (sel: string, names: string[], scope: ParentNode = screenRoot) =>
    all(sel, scope)
      .filter((el) => equal(name(el), names))
      .filter((el, _, items) => !items.some((other) => other !== el && el.contains(other)))
  const action = (
    key: string,
    rank: number,
    label: string,
    els: HTMLElement[],
    several = false,
  ): InspectResult0135 => {
    if (!els.length || seen.includes(key)) return blocked
    if (els.length > 1 && !several) {
      return {
        ...blocked,
        hint: `${label} 항목이 여러 개라 고르지 못했어요. 나이스에서 직접 눌러 주세요.`,
        ambiguous: { step: label, count: els.length },
      }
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

  if (
    matching(controls, ['인증서 로그인', '인증서로그인']).length ||
    all('input[type=password]').length
  ) {
    return {
      ...blocked,
      authenticating: true,
      hint: '나이스 인증서 로그인을 완료해 주세요. 로그인 후 이동을 이어가요.',
    }
  }

  if (route.download && seen.includes('download')) {
    const dialogs = all('[role=dialog],.cl-dialog,.cl-popup')
    const notice = dialogs.find((el) => /엑셀다운로드처리중/.test(norm(el.innerText || '')))
    if (notice) {
      return seen.includes('download-notice')
        ? { ...blocked, onScreen: true, ready: true }
        : action('download-notice', 17, '다운로드 처리 확인', matching(controls, ['확인'], notice))
    }
    const active = dialogs.find((el) => /개인정보.*사유|다운로드.*사유/.test(el.innerText || ''))
    if (active) {
      const inputs = all('textarea,input[type=text]', active) as (
        HTMLInputElement | HTMLTextAreaElement
      )[]
      const box =
        inputs.find((el) =>
          /사유/.test(el.getAttribute('aria-label') || el.placeholder || el.title || ''),
        ) ?? (inputs.length === 1 ? inputs[0] : null)
      if (!box) return { ...blocked, hint: '나이스 다운로드 창에 사용 사유를 입력해 주세요.' }
      if (!box.value.trim()) {
        if (!reason?.trim()) return { ...blocked, hint: '명렬표 다운로드 사유를 입력해 주세요.' }
        if (execute === 'reason') {
          box.focus()
          Object.getOwnPropertyDescriptor(Object.getPrototypeOf(box), 'value')?.set?.call(
            box,
            reason.trim(),
          )
          box.dispatchEvent(new Event('input', { bubbles: true }))
          box.dispatchEvent(new Event('change', { bubbles: true }))
          box.blur()
        }
        return {
          ...blocked,
          onScreen: true,
          action: { key: 'reason', rank: 15, label: '다운로드 사유', count: 1 },
        }
      }
      const submit = matching(controls, ['제출'], active)
      return {
        ...action(
          'reason-ok',
          16,
          '사용 사유 제출',
          submit.length ? submit : matching(controls, ['확인'], active),
        ),
        onScreen: true,
      }
    }
    if (seen.includes('download-notice')) return { ...blocked, ready: true, onScreen: true }
    if (dialogs.length) return { ...blocked, hint: '나이스 다운로드 창의 안내를 확인해 주세요.' }
    return { ...blocked, onScreen: true, hint: '나이스가 명렬표 다운로드를 처리하고 있어요.' }
  }

  const titles = matching(
    'h1,h2,h3,[role=heading],[role=tab][aria-selected=true],.cl-tabfolder-header.cl-selected,.cl-tabfolder-item.cl-selected,.cl-output,.cl-breadcrumb',
    route.titles,
  ).filter(
    (el) =>
      !el.closest(
        'nav,a,button,[role=tree],[role=menu],[role=menuitem],[role=treeitem],.cl-tree-item,.cl-menu-item',
      ),
  )
  const clubView = route.path.some((level) => level.includes('동아리담임'))
  const clubTabMissing = clubView && !matching(controls, route.tabs).length
  if (route.path.length && (!titles.length || clubTabMissing)) {
    for (let i = route.path.length - 1; i >= 0; i--) {
      const items = all(controls)
        .filter((el) => {
          const menuLabel = (name(el) || '').replace(/\s*\d+\s*단계(?:\s*메뉴\s*항목)?\s*$/, '')
          return equal(menuLabel, route.path[i])
        })
        .filter((el, _, list) => !list.some((child) => child !== el && el.contains(child)))
        .filter((el) => el.getAttribute('aria-expanded') !== 'true')
      if (!items.length) continue
      const leaves = items.filter((el) => !el.hasAttribute('aria-expanded'))
      const candidates = leaves.length ? leaves : items
      const key = 'menu-' + i + (leaves.length ? '-leaf' : '-group')
      if (!seen.includes(key)) return action(key, i, route.path[i][0], candidates, true)
      if (i === route.path.length - 1 && leaves.length) return blocked
    }
    return blocked
  }

  const arrived: InspectResult0135 = { ...blocked, onScreen: true }
  const panels = new Set(
    titles.map((el) => el.closest('[role=tabpanel],main,[role=main]')).filter(Boolean),
  )
  if (panels.size > 1) {
    return {
      ...arrived,
      hint: `${route.titles[0]} 화면이 여러 개예요. 사용할 화면만 남겨 주세요.`,
    }
  }
  if (panels.size === 1) {
    screenRoot = [...panels][0]!
  } else {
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
            '[role=tab][aria-selected=true],.cl-tabfolder-header.cl-selected,.cl-tabfolder-item.cl-selected',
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
  ) {
    return { ...arrived, hint: '조회할 학급을 나이스에서 선택해 주세요.' }
  }

  if (route.download) {
    if (!all('.cl-grid-row [role=gridcell]').length) {
      return { ...action('query', 11, '조회', matching(controls, ['조회'])), onScreen: true }
    }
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
      const fieldLabel = /^(?:과목|교과(?:\(목\)|목)?)(?:선택)?$/
      const combos = all('[role=combobox]').filter((el) => {
        if (el.matches('[aria-disabled=true],:disabled')) return false
        const label = el.getAttribute('aria-label') || ''
        if (fieldLabel.test(norm(label))) return true
        for (let box = el.parentElement; box && box !== document.body; box = box.parentElement) {
          if (box.querySelectorAll('[role=combobox]').length !== 1) break
          if ((box.innerText || '').split(/\n/).some((line) => fieldLabel.test(norm(line)))) {
            return true
          }
        }
        return false
      })
      if (combos.length === 1) {
        const combo = combos[0]
        const listId = combo.getAttribute('aria-controls') || combo.getAttribute('aria-owns')
        const lists = listId
          ? listId
              .split(/\s+/)
              .map((id) => document.getElementById(id))
              .filter((el): el is HTMLElement => Boolean(el && visible(el)))
          : []
        if (
          !lists.length &&
          (combo.getAttribute('aria-expanded') === 'true' ||
            seen.includes('subject-open') ||
            document.querySelector('[data-ttok-subject-open]') === combo)
        ) {
          lists.push(...all('[role=listbox]', document))
        }
        if (lists.length === 1) {
          const opts = matching('[role=option]', [route.subject], lists[0])
          if (opts.length === 1) {
            return { ...action('subject-pick', 12, route.subject, opts), onScreen: true }
          }
        } else if (!lists.length && combo.getAttribute('aria-expanded') !== 'true') {
          if (execute === 'subject-open') combo.setAttribute('data-ttok-subject-open', '')
          return { ...action('subject-open', 11, '과목 목록', [combo]), onScreen: true }
        }
      }
      return { ...arrived, hint: `${route.subject} 과목을 선택해 주세요.` }
    }
    if ((seen.includes('subject') || seen.includes('subject-pick')) && !seen.includes('query')) {
      const result = action('query', 11, '조회', matching(controls, ['조회']))
      if (execute === 'query' && result.action) {
        const oldRows = all('.cl-grid-row', screenRoot)
        if (oldRows.length) {
          const state = { ticket, changed: false }
          ;(globalThis as Record<string, unknown>).__ttokSubjectQuery = state
          const observer = new MutationObserver((changes) => {
            if (
              !oldRows.some((row) => !row.isConnected) &&
              !changes.some(
                (change) =>
                  change.target.parentElement?.closest('.cl-grid-row') ||
                  (change.target.nodeType === 1 &&
                    (change.target as Element).closest('.cl-grid-row')) ||
                  Array.from(change.addedNodes).some(
                    (n) =>
                      n.nodeType === 1 &&
                      ((n as Element).matches('.cl-grid-row') ||
                        Boolean((n as Element).querySelector('.cl-grid-row'))),
                  ),
              )
            ) {
              return
            }
            state.changed = true
            observer.disconnect()
          })
          observer.observe(screenRoot, { childList: true, characterData: true, subtree: true })
          setTimeout(() => observer.disconnect(), 90_000)
        }
      }
      return { ...result, onScreen: true }
    }
    const query = (globalThis as Record<string, unknown>).__ttokSubjectQuery as
      { ticket: string; changed: boolean } | undefined
    if (query && query.ticket === ticket && !query.changed) {
      return { ...arrived, hint: '선택한 과목의 학생 표가 갱신되기를 기다리고 있어요.' }
    }
  }

  const grids = all('.cl-grid').filter((g) => {
    const cols = all('[role=columnheader],.cl-grid-header .cl-grid-cell', g)
    return (
      cols.some((c) => equal(name(c), ['성명', '이름', '학생명'])) &&
      cols.some((c) => equal(name(c), route.headings))
    )
  })
  if (grids.length > 1) return { ...arrived, hint: '입력할 학생 표를 하나만 열어 주세요.' }
  const rows = grids.length
    ? all('.cl-grid-row', grids[0]).filter((row) => Boolean(row.querySelector('[role=gridcell]')))
    : []
  if (!rows.length) {
    return { ...action('query', 11, '조회', matching(controls, ['조회'])), onScreen: true }
  }
  if (
    all('[aria-busy=true],.cl-loadmask,.cl-mask-loading', grids[0]).length ||
    grids[0].matches('[aria-busy=true]')
  ) {
    return { ...arrived, hint: '나이스가 학생 표를 조회하고 있어요.' }
  }

  const offerFirstRow = (): InspectResult0135 => {
    grids[0].setAttribute('data-ttok-order-grid', ticket)
    return { ...arrived, ready: true, orderGrid: ticket }
  }
  if (!first || studentClickFailed) return offerFirstRow()

  const selected = rows.filter((el) => el.matches('.cl-selected,[aria-selected=true]'))
  const hasFirst = selected.some((row) =>
    all('[role=gridcell]', row).some((c) => norm(name(c)) === norm(first)),
  )
  if (!selected.length || (!writing && !hasFirst)) {
    const matches = rows.filter((row) =>
      all('[role=gridcell]', row).some((c) => norm(name(c)) === norm(first)),
    )
    if (matches.length === 1) {
      const cells = all('[role=gridcell]', matches[0])
      const nameCell = cells.find((el) => norm(name(el)) === norm(first))
      const headers = all('[role=columnheader],.cl-grid-header .cl-grid-cell', grids[0]).filter(
        (el) => equal(name(el), route.headings),
      )
      const targets = cells.filter((cell) =>
        headers.some((header) => {
          const col = header.getAttribute('aria-colindex')
          if (col && cell.getAttribute('aria-colindex')) {
            return cell.getAttribute('aria-colindex') === col
          }
          const box = header.getBoundingClientRect()
          const rect = cell.getBoundingClientRect()
          return (
            box.width > 0 &&
            Math.abs(box.left - rect.left) < 2 &&
            Math.abs(box.width - rect.width) < 2
          )
        }),
      )
      const cell = targets.length === 1 ? targets[0] : nameCell
      if (cell && !seen.includes('student') && !cell.querySelector('a,[role=link]')) {
        return { ...action('student', 12, '첫 학생 줄', [cell]), onScreen: true }
      }
    }
    return offerFirstRow()
  }
  return { ...arrived, ready: true }
}

/** 0.13.5 pressMarked(): scrollIntoView + pointerover/mouseover 포함 전체 마우스 시퀀스. */
export function pressMarked0135(key: string): boolean {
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

/** 0.13.5 portalNeisLauncher(): 업무포털 상단 [나이스] 런처 버튼 탐지 및 클릭. */
export function portalNeisLauncher0135(args: { office: string; click: number }): number {
  const { office, click } = args
  if (location.hostname !== `${office}.eduptl.kr` || location.protocol !== 'https:') return 0
  const names = ['나이스', 'NEIS', '나이스(NEIS)', '4세대나이스']
  const matches = Array.from(
    document.querySelectorAll<HTMLElement>('a,button,[role=button],[role=link]'),
  ).filter(
    (el) =>
      el.getClientRects().length > 0 &&
      getComputedStyle(el).visibility === 'visible' &&
      [el.textContent, el.title, el.getAttribute('aria-label'), el.querySelector('img')?.alt].some(
        (value) =>
          names.includes(
            (value || '')
              .replace(/새\s*창(?:으로)?(?:\s*열기)?|\s/g, '')
              .replace(/\(\)$/, '')
              .toUpperCase(),
          ),
      ) &&
      !el.closest('.nt-in-tb,[role=tablist]'),
  )
  const primary = matches.filter((el) => el.closest('.main-menu,nav,[role=navigation]'))
  const candidates = primary.length ? primary : matches
  if (candidates.length !== 1) return 0
  const rank = primary.length ? 2 : 1
  if (click === rank) candidates[0].click()
  return rank
}

/** 0.13.5 signInHere(): PIN 잠금 해제된 업무포털 ID/비밀번호를 HTML 로그인 폼에 자동 입력. */
export function signInHere0135(signIn: {
  id: string
  password: string
}): 'no-form' | 'several' | 'filled' | 'submitted' {
  const visible = (el: Element) =>
    el.getClientRects().length > 0 && getComputedStyle(el).visibility === 'visible'
  const boxes = Array.from(
    document.querySelectorAll<HTMLInputElement>('input[type=password]'),
  ).filter(visible)
  if (!boxes.length) return 'no-form'
  if (boxes.length > 1) return 'several'
  const box = boxes[0]
  const put = (el: HTMLInputElement, value: string) => {
    el.focus()
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(el, value)
    if (el.value !== value) {
      el.select()
      document.execCommand('insertText', false, value)
    }
    el.dispatchEvent(new Event('input', { bubbles: true }))
    el.dispatchEvent(new Event('change', { bubbles: true }))
  }
  const scope = box.form ?? box.closest('form,[class*=login],[id*=login]') ?? document
  if (signIn.id) {
    const ids = Array.from(
      scope.querySelectorAll<HTMLInputElement>(
        'input[type=text],input[type=email],input:not([type])',
      ),
    )
      .filter(visible)
      .filter((el) => Boolean(el.compareDocumentPosition(box) & Node.DOCUMENT_POSITION_FOLLOWING))
    const idBox = ids.at(-1)
    if (idBox && !idBox.value) put(idBox, signIn.id)
  }
  put(box, signIn.password)
  const presses = Array.from(
    scope.querySelectorAll<HTMLElement>(
      'button,input[type=submit],input[type=button],a,[role=button]',
    ),
  )
    .filter(visible)
    .filter((el) =>
      /^(로그인|확인)$/.test(
        ((el as HTMLInputElement).value || el.textContent || '').replace(/\s/g, ''),
      ),
    )
  if (presses.length !== 1) return 'filled'
  presses[0].click()
  return 'submitted'
}

export function hasVisiblePasswordInput0135(): boolean {
  return Array.from(document.querySelectorAll('input[type=password]')).some(
    (el) => el.getClientRects().length > 0 && getComputedStyle(el).visibility === 'visible',
  )
}

/** 0.13.5 surveyNeisScreen(): 개인정보(학생 이름·글) 없이 화면 메뉴·eXBuilder6 구조만 수집. */
export function surveyNeisScreen0135(labels: string[]) {
  const norm = (s: string | null | undefined) => (s ?? '').replace(/[\s·ㆍ･∙]/g, '')
  const short = (s: unknown, max = 60) => String(s ?? '').slice(0, max)
  const wanted = new Set(labels.map(norm))
  const visible = (el: Element) => el.getClientRects().length > 0
  const describe = (el: Element) => ({
    tag: el.tagName.toLowerCase(),
    id: short(el.id),
    cls: short(el.getAttribute('class'), 100),
    role: el.getAttribute('role') ?? undefined,
    attrs: Array.from(el.attributes)
      .filter((a) => !['class', 'id', 'style', 'role'].includes(a.name))
      .slice(0, 12)
      .map((a) => `${a.name}=${short(a.value, 40)}`),
  })
  const platform = (window as any).cpr?.core?.Platform?.INSTANCE
  const controlsAt = (el: Element) => {
    if (!platform || typeof platform.findControlsAt !== 'function') return undefined
    try {
      const box = el.getBoundingClientRect()
      const found = platform.findControlsAt(box.x + box.width / 2, box.y + box.height / 2) ?? []
      return Array.from(found)
        .slice(0, 4)
        .map((control: any) => {
          const chain: string[] = []
          for (let c = control, i = 0; c && i < 5; c = c.getParent?.(), i++) {
            chain.push(`${short(c.type ?? c.constructor?.name)}#${short(c.id, 40)}`)
          }
          const methods = new Set<string>()
          for (
            let p = Object.getPrototypeOf(control), i = 0;
            p && i < 4;
            p = Object.getPrototypeOf(p), i++
          ) {
            for (const key of Object.getOwnPropertyNames(p)) {
              if (/item|select|menu|open|expand|click|focus/i.test(key)) methods.add(key)
            }
          }
          return { chain, methods: [...methods].slice(0, 40) }
        })
    } catch {
      return 'error'
    }
  }
  const matches: Record<string, unknown[]> = {}
  for (const el of Array.from(document.querySelectorAll('body *'))) {
    if (el.closest('.cl-grid-row,input,textarea,select')) continue
    const text = norm(el.textContent)
    if (!wanted.has(text)) continue
    if (Array.from(el.children).some((child) => norm(child.textContent) === text)) continue
    const list = (matches[text] ??= [])
    if (list.length >= 4) continue
    const ancestors = []
    for (let p = el.parentElement, i = 0; p && i < 4; p = p.parentElement, i++) {
      ancestors.push(describe(p))
    }
    list.push({ ...describe(el), visible: visible(el), ancestors, controls: controlsAt(el) })
  }
  const runningApps = () => {
    try {
      const running = platform?.getAllRunningAppInstances?.() ?? []
      return Array.from(running)
        .slice(0, 20)
        .map((app: any) => short(app?.app?.id ?? app?.id, 80))
    } catch {
      return 'error'
    }
  }
  const globals = Object.keys(window)
    .filter((key) => /menu|open|move|navi/i.test(key))
    .slice(0, 40)
  return {
    page: location.host + location.pathname,
    eXBuilder6: Boolean(platform),
    apps: runningApps(),
    globals,
    labels: matches,
  }
}
