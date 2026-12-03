/**
 * 에듀파인 품의 in the 똑딱 panel: takes the 품의 waiting from the web app or 똑딱작업실 and
 * shows it; one press of [K-에듀파인에 채우기] fills the 품의등록 screen the teacher opened.
 * The teacher confirms the selected budget and presses the fill button. A paste and a file stay folded away.
 * It never moves between screens, and never saves or submits anything in K-에듀파인.
 */
import type { FeatureContext } from '../../core/feature'
import { edufineMap, nexacro } from '../../ext/edufine'
import { h, won, type Panel } from '../../ext/page-ui'
import { detectScreen, findWorkForm } from '../../sites/edufine/screen'
import type { ScreenMap } from '../../sites/edufine/screen-map'
import { applyFill, planFill, probePumui, type FillPlan } from './fill'
import { parsePumuiPackage, PUMUI_FILE_EXTENSION, type PumuiPackage } from './package'

/** 품목 rows already filled on this page, so a second press does not add them again */
const filled = new Set<string>()
let running = false

// While the panel waits on the teacher (a budget line to pick, a budget to load), it looks
// at the screen once a second and moves on by itself when that part of the screen changes.
// It stops when the panel closes or shows anything else (the home, the self-check).
let watcher: ReturnType<typeof setInterval> | undefined
const stopWatch = (): void => {
  if (watcher !== undefined) clearInterval(watcher)
  watcher = undefined
}
function watchFor(panel: Panel, mark: () => string, then: () => void): void {
  stopWatch()
  const first = mark()
  const shown = panel.shown
  watcher = setInterval(() => {
    if (!panel.isOpen() || panel.shown !== shown) return stopWatch()
    if (mark() === first) return
    stopWatch()
    then()
  }, 1_000)
}

const SEND_FIRST =
  '똑딱작업실 품의서 생성에서 [K-에듀파인으로 보내기]를 누른 뒤, 이 화면의 [똑딱]을 다시 눌러 주세요.'

const isPumuiScreen = (map: ScreenMap): boolean => {
  const form = findWorkForm(nexacro(), map)
  return !!form && detectScreen(form, map).kind === 'pumui'
}

/** the task: find the waiting 품의 and show it, or say what to do first */
export async function openPumui(ctx: FeatureContext, work: string | null): Promise<void> {
  stopWatch()
  const { panel, step } = ctx
  step('에듀파인 품의')
  const map = await edufineMap()
  if (!isPumuiScreen(map)) {
    step('업무 화면 없음')
    panel.show(
      h('h2', {}, '품의등록 화면을 열어 주세요'),
      h('p', { class: 'sub' }, 'K-에듀파인에서 품의등록 화면을 연 뒤 [똑딱]을 다시 눌러 주세요.'),
      ctx.trouble(),
    )
    return
  }
  const waiting = work ?? (await ctx.peek())
  if (waiting) return preview(ctx, waiting, 'direct')
  panel.show(
    h('h2', {}, '품의를 찾는 중…'),
    h('p', { class: 'sub' }, '똑딱작업실에 물어보는 중이에요.'),
  )
  const r = await ctx.takeDesktop()
  // what was taken is kept, so it is shown and cleared like a waiting one
  if (r.ok && r.text) return preview(ctx, r.text, 'direct')
  step('보낸 품의 없음 ' + (r.ok ? 'empty' : (r.state ?? '')))
  panel.show(
    h('h2', {}, '아직 받은 품의가 없어요'),
    h('div', { class: 'note' }, SEND_FIRST),
    !r.ok && r.state === 'off'
      ? h(
          'p',
          { class: 'sub' },
          '프로그램으로 만들었다면 똑딱작업실이 켜져 있어야 가져올 수 있어요.',
        )
      : null,
    h(
      'div',
      { class: 'row' },
      h(
        'button',
        { class: 'btn primary', type: 'button', onclick: () => void openPumui(ctx, null) },
        '다시 확인',
      ),
    ),
    other(ctx),
    ctx.trouble(),
  )
}

/** folded: paste or file, for a 품의 that came another way (a K-에듀파인 PC without internet) */
function other(ctx: FeatureContext): HTMLElement {
  const area = h('textarea', {
    placeholder: '똑딱작업실에서 복사한 품의를 여기에 붙여 넣어 주세요 (Ctrl+V)',
    'aria-label': '품의 붙여 넣기',
  }) as HTMLTextAreaElement
  area.addEventListener('input', () => {
    if (area.value.trim()) void preview(ctx, area.value, 'paste')
  })
  const file = h('input', {
    type: 'file',
    accept: PUMUI_FILE_EXTENSION + ',.json',
    hidden: true,
  }) as HTMLInputElement
  file.addEventListener('change', () => {
    const f = file.files?.[0]
    if (!f) return
    void f.text().then((t) => preview(ctx, t, 'file'))
  })
  return h(
    'details',
    {},
    h('summary', {}, '복사했거나 파일로 받은 품의 넣기'),
    area,
    h(
      'div',
      { class: 'row' },
      h(
        'button',
        { class: 'btn', type: 'button', onclick: () => file.click() },
        '품의 파일 고르기',
      ),
    ),
    file,
  )
}

const back = (ctx: FeatureContext): HTMLElement =>
  h(
    'div',
    { class: 'row' },
    h('button', { class: 'btn', type: 'button', onclick: () => ctx.home() }, '처음으로'),
  )

async function preview(
  ctx: FeatureContext,
  text: string,
  source: 'direct' | 'paste' | 'file',
): Promise<void> {
  stopWatch()
  const { panel, step } = ctx
  step('미리보기 ' + source)
  const parsed = parsePumuiPackage(text)
  if (!parsed.ok) {
    step('품의 거부')
    panel.show(h('h2', {}, '품의 확인'), h('div', { class: 'err' }, parsed.reason), back(ctx))
    return
  }
  const map = await edufineMap()
  const form = findWorkForm(nexacro(), map)
  if (!form) {
    step('업무 화면 없음')
    panel.show(
      h('h2', {}, '품의 확인'),
      h('div', { class: 'err' }, 'K-에듀파인 품의등록 화면을 연 뒤 다시 눌러 주세요.'),
      back(ctx),
    )
    return
  }
  const pkg: PumuiPackage = parsed.pkg
  const plan = planFill(form, map, pkg)
  const baseline = probePumui(form, map)
  const confirm = h('input', { type: 'checkbox' }) as HTMLInputElement
  const fillButton = h(
    'button',
    { class: 'btn primary', type: 'button', disabled: true },
    'K-에듀파인에 채우기',
  ) as HTMLButtonElement
  confirm.addEventListener('change', () => {
    fillButton.disabled =
      !confirm.checked || baseline.state !== 'ready' || plan.blockers.length > 0 || running
  })
  fillButton.addEventListener('click', (event) => {
    if (!event.isTrusted || !confirm.checked || running || baseline.state !== 'ready') return
    void fill(ctx, pkg, source, baseline, plan)
  })
  step('계획: 품목 ' + plan.rows.length + ', 막힘 ' + plan.blockers.length)
  const codes = new Map(plan.rows.map((r) => [r.item, r.unitCode]))
  const table = h(
    'table',
    {},
    h(
      'tr',
      {},
      h('th', {}, '품명'),
      h('th', {}, '단위'),
      h('th', { class: 'num' }, '수량'),
      h('th', { class: 'num' }, '단가'),
    ),
    ...pkg.items.map((it) =>
      h(
        'tr',
        {},
        h('td', {}, it.description),
        h('td', { class: codes.has(it) ? 'ok' : 'bad' }, it.unit + (codes.has(it) ? '' : ' ✕')),
        h('td', { class: 'num' }, String(it.quantity)),
        h('td', { class: 'num' }, won(it.unitPrice)),
      ),
    ),
  )
  panel.show(
    h('h2', {}, pkg.title),
    h(
      'p',
      { class: 'sub' },
      '품목 ' +
        pkg.items.length +
        '개 · 합계 ' +
        won(pkg.total) +
        (plan.existingRows
          ? ' · 화면에 이미 ' + plan.existingRows + '줄 있음(그 뒤에 붙여요)'
          : ''),
    ),
    parsed.ageHours >= 24
      ? h(
          'div',
          { class: 'warn' },
          parsed.ageHours + '시간 전에 만든 품의예요. 최신 품의가 맞는지 확인해 주세요.',
        )
      : null,
    table,
    ...plan.blockers.map((b) => h('div', { class: 'err' }, b)),
    baseline.state !== 'ready'
      ? h('div', { class: 'note' }, '예산 줄과 물품·용역 구분을 고른 뒤 화면을 다시 확인해 주세요.')
      : h('label', {}, confirm, '현재 품의등록 화면과 선택한 예산 줄이 맞는지 확인했어요.'),
    h(
      'div',
      { class: 'row' },
      fillButton,
      h(
        'button',
        { class: 'btn', type: 'button', onclick: () => void preview(ctx, text, source) },
        '화면 다시 확인',
      ),
      source === 'direct' ? discardButton(ctx) : null,
      h('button', { class: 'btn', type: 'button', onclick: () => panel.hide() }, '취소'),
    ),
    h(
      'p',
      { class: 'sub' },
      '채운 뒤 화면을 확인하고 K-에듀파인 [저장]은 선생님이 직접 눌러 주세요.',
    ),
  )
  // a budget not loaded yet (or units not shown): show the 품의 again once the screen has it
  if (plan.blockers.length)
    watchFor(
      panel,
      () => {
        const now = findWorkForm(nexacro(), map)
        return now ? planFill(now, map, pkg).blockers.join('|') : '-'
      },
      () => void preview(ctx, text, source),
    )
}

function discardButton(ctx: FeatureContext): HTMLElement {
  return h(
    'button',
    {
      class: 'btn',
      type: 'button',
      onclick: async (event: Event) => {
        if (
          !event.isTrusted ||
          running ||
          !window.confirm('받은 품의를 폐기할까요? 입력된 내용은 화면에서 직접 확인해 주세요.')
        )
          return
        if (await ctx.discard?.()) ctx.home()
        else ctx.panel.show(h('h2', {}, '작업을 폐기하지 못했어요'), back(ctx), ctx.trouble())
      },
    },
    '받은 작업 폐기',
  )
}

async function fill(
  ctx: FeatureContext,
  pkg: PumuiPackage,
  source: string,
  baseline: Extract<ReturnType<typeof probePumui>, { state: 'ready' }>,
  previewPlan: FillPlan,
): Promise<void> {
  if (running) return
  running = true
  stopWatch()
  const { panel, step } = ctx
  const shown = panel.shown
  const active = () => panel.isOpen() && panel.shown === shown
  const changed = () => {
    if (active())
      panel.show(
        h('h2', {}, '품의 화면이 바뀌었어요'),
        h('div', { class: 'note' }, '다시 똑딱을 눌러 품의와 예산을 확인해 주세요.'),
        back(ctx),
      )
  }
  try {
    const map = await edufineMap()
    const survey = () => probePumui(findWorkForm(nexacro(), map), map)
    const same = (now: ReturnType<typeof probePumui>) =>
      now.state === 'ready' &&
      now.form === baseline.form &&
      now.grid === baseline.grid &&
      now.budget === baseline.budget &&
      now.mark === baseline.mark
    const before = survey()
    if (!active()) return
    if (!same(before) || before.state !== 'ready') return changed()
    const plan = planFill(before.form, map, pkg)
    if (
      plan.blockers.length ||
      plan.existingRows !== previewPlan.existingRows ||
      plan.rows.length !== previewPlan.rows.length ||
      plan.rows.some((row, i) => row.unitCode !== previewPlan.rows[i]?.unitCode)
    )
      return changed()
    if (source === 'direct' && !(await ctx.claim?.())) {
      if (active())
        panel.show(
          h('h2', {}, '작업이 이미 시작되었거나 바뀌었어요'),
          discardButton(ctx),
          back(ctx),
          ctx.trouble(),
        )
      return
    }
    if (source === 'direct' && !(await ctx.isCurrent())) return changed()
    if (!active()) return
    const after = survey()
    if (!same(after) || after.state !== 'ready') return changed()
    const fresh = planFill(after.form, map, pkg)
    if (
      fresh.blockers.length ||
      fresh.existingRows !== plan.existingRows ||
      fresh.rows.length !== plan.rows.length ||
      fresh.rows.some((row, i) => row.unitCode !== plan.rows[i]?.unitCode)
    )
      return changed()
    step('pumui:write-start')
    const res = applyFill(after.form, map, fresh, filled, true, () => active() && same(survey()))
    if (!res.ok) {
      step('pumui:write-stopped')
      panel.show(
        h('h2', {}, '채우기를 멈췄어요'),
        h('div', { class: 'err' }, res.reason),
        source === 'direct' ? discardButton(ctx) : null,
        back(ctx),
        ctx.trouble(),
      )
      return
    }
    step('pumui:complete:rows=' + res.added)
    if (source === 'direct') await ctx.clear()
    if (!active()) return
    panel.show(
      h('h2', {}, '채웠어요'),
      h(
        'div',
        { class: 'done' },
        '품목 ' +
          res.added +
          '줄과 제목·개요를 확인했어요. 화면을 검토하고 저장은 직접 눌러 주세요.',
      ),
      h('button', { class: 'btn primary', type: 'button', onclick: () => panel.hide() }, '확인'),
    )
  } catch {
    step('pumui:unexpected-error')
    if (active())
      panel.show(
        h('h2', {}, '입력 상태를 확인해 주세요'),
        h(
          'div',
          { class: 'warn' },
          '자동 재입력하지 않습니다. 품의등록 화면을 직접 확인해 주세요.',
        ),
        source === 'direct' ? discardButton(ctx) : null,
        back(ctx),
        ctx.trouble(),
      )
  } finally {
    running = false
  }
}
