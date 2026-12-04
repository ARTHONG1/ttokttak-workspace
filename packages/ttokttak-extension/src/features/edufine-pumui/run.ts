/**
 * 에듀파인 품의, started by [K-에듀파인으로 보내기] in the extension's popup over the open
 * 품의등록 screen. When the teacher has picked the budget line and the 물품·용역 kind, one
 * question and it fills the title, the summary and the item rows. It never moves between
 * screens, and never saves or submits anything in K-에듀파인. A small panel shows how it went.
 */
import type { FeatureContext } from '../../core/feature'
import { edufineMap, nexacro } from '../../ext/edufine'
import { h, won } from '../../ext/page-ui'
import { detectScreen, findWorkForm } from '../../sites/edufine/screen'
import { applyFill, planFill, probePumui } from './fill'
import { parsePumuiPackage } from './package'

const AGAIN = '확장 프로그램에서 다시 [K-에듀파인으로 보내기]를 눌러 주세요.'

/** 품목 rows already filled on this page, so a second send does not add them again */
const filled = new Set<string>()
let running = false

export async function runPumui(ctx: FeatureContext, text: string): Promise<void> {
  const { panel, step } = ctx
  if (running) return
  step('에듀파인 품의')
  const parsed = parsePumuiPackage(text)
  if (!parsed.ok) {
    step('품의 거부')
    panel.show(h('h2', {}, '품의를 읽지 못했어요'), h('div', { class: 'err' }, parsed.reason))
    return
  }
  const map = await edufineMap()
  const form = findWorkForm(nexacro(), map)
  if (!form || detectScreen(form, map).kind !== 'pumui') {
    step('업무 화면 없음')
    panel.show(
      h('h2', {}, '품의등록 화면을 열어 주세요'),
      h('div', { class: 'note' }, 'K-에듀파인에서 품의등록 화면을 연 뒤 ' + AGAIN),
      ctx.trouble(),
    )
    return
  }
  const pkg = parsed.pkg
  const plan = planFill(form, map, pkg)
  const baseline = probePumui(form, map)
  step('계획: 품목 ' + plan.rows.length + ', 막힘 ' + plan.blockers.length)
  if (baseline.state !== 'ready' || plan.blockers.length) {
    panel.show(
      h('h2', {}, '먼저 고를 것이 있어요'),
      ...plan.blockers.map((b) => h('div', { class: 'err' }, b)),
      baseline.state !== 'ready'
        ? h(
            'div',
            { class: 'note' },
            '품의등록 화면에서 예산 줄과 물품·용역 구분을 고른 뒤 ' + AGAIN,
          )
        : null,
      ctx.trouble(),
    )
    return
  }
  const asked = window.confirm(
    '「' +
      pkg.title +
      '」 품목 ' +
      pkg.items.length +
      '개(합계 ' +
      won(pkg.total) +
      ')를 품의등록 화면에 채울까요?' +
      (plan.existingRows
        ? '\n화면에 이미 ' + plan.existingRows + '줄이 있어 그 뒤에 붙여요.'
        : '') +
      (parsed.ageHours >= 24 ? '\n' + parsed.ageHours + '시간 전에 만든 품의예요.' : '') +
      '\n저장은 채운 뒤 직접 눌러 주세요.',
  )
  if (!asked) return
  running = true
  try {
    const same = (now: ReturnType<typeof probePumui>): boolean =>
      now.state === 'ready' &&
      now.form === baseline.form &&
      now.grid === baseline.grid &&
      now.budget === baseline.budget &&
      now.mark === baseline.mark
    const now = findWorkForm(nexacro(), map)
    const fresh = now && planFill(now, map, pkg)
    if (!now || !fresh || !same(probePumui(now, map)) || fresh.blockers.length) {
      panel.show(
        h('h2', {}, '품의 화면이 바뀌었어요'),
        h('div', { class: 'note' }, '예산 줄과 화면을 확인한 뒤 ' + AGAIN),
        ctx.trouble(),
      )
      return
    }
    step('pumui:write-start')
    const res = applyFill(now, map, fresh, filled, true, () =>
      same(probePumui(findWorkForm(nexacro(), map), map)),
    )
    if (!res.ok) {
      step('pumui:write-stopped')
      panel.show(
        h('h2', {}, '채우기를 멈췄어요'),
        h('div', { class: 'err' }, res.reason),
        ctx.trouble(),
      )
      return
    }
    step('pumui:complete:rows=' + res.added)
    panel.show(
      h('h2', {}, '채웠어요'),
      h(
        'div',
        { class: 'done' },
        '품목 ' +
          res.added +
          '줄과 제목·개요를 채웠어요. 화면을 확인하고 [저장]은 직접 눌러 주세요.',
      ),
      h('button', { class: 'btn primary', type: 'button', onclick: () => panel.hide() }, '확인'),
    )
  } catch {
    step('pumui:unexpected-error')
    panel.show(
      h('h2', {}, '입력 상태를 확인해 주세요'),
      h(
        'div',
        { class: 'warn' },
        '자동으로 다시 채우지 않아요. 품의등록 화면을 직접 확인해 주세요.',
      ),
      ctx.trouble(),
    )
  } finally {
    running = false
  }
}
