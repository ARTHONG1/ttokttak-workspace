/**
 * 생기부 나이스 입력 in the 똑딱 panel: takes the class's 세특 or 행발 waiting from the web app
 * or 똑딱작업실 and shows it. The teacher opens the NEIS entry screen; one press of
 * [나이스에 채우기] uses the confirmed student number, name, and record column to fill each student's text.
 * It stops when the intended cell or its readback cannot be confirmed. It never saves anything in NEIS.
 */
import type { FeatureContext } from '../../core/feature'
import { h } from '../../ext/page-ui'
import { gridSurvey } from '../../sites/neis/grid'
import { inspectRecord, targetCell, writeRecord, type Mapping } from './verified'
import {
  NEIS_BYTE_LIMIT,
  neisBytes,
  parseRecordPackage,
  RECORD_MODE_NAME,
  writtenCount,
} from './package'

type Source = 'direct' | 'paste'

const SEND_FIRST =
  '똑딱작업실 생기부에서 [나이스로 보내기]를 누른 뒤, 이 화면의 [똑딱]을 다시 눌러 주세요.'

const wait = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))
let running = false
let lastDiagnostic = { code: 'not-started', written: 0, same: 0 }

/** the task: find the waiting work and show it, or say what to do first */
export async function openRecord(ctx: FeatureContext, work: string | null): Promise<void> {
  const { panel, step } = ctx
  step('생기부 나이스 입력')
  const waiting = work ?? (await ctx.peek())
  if (waiting) return preview(ctx, waiting, 'direct')
  panel.show(
    h('h2', {}, '보낸 작업을 찾는 중…'),
    h('p', { class: 'sub' }, '똑딱작업실에 물어보는 중이에요.'),
  )
  const r = await ctx.takeDesktop()
  // what was taken is kept, so it is shown and cleared like a waiting one
  if (r.ok && r.text) return preview(ctx, r.text, 'direct')
  step('보낸 작업 없음 ' + (r.ok ? 'empty' : (r.state ?? '')))
  panel.show(
    h('h2', {}, '아직 받은 생기부 작업이 없어요'),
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
        { class: 'btn primary', type: 'button', onclick: () => void openRecord(ctx, null) },
        '다시 확인',
      ),
    ),
    other(ctx),
    trouble(ctx),
  )
}

/** folded: a paste, for work that came another way */
function other(ctx: FeatureContext): HTMLElement {
  const area = h('textarea', {
    placeholder: '똑딱작업실 생기부에서 복사한 작업을 여기에 붙여 넣어 주세요 (Ctrl+V)',
    'aria-label': '생기부 작업 붙여 넣기',
  }) as HTMLTextAreaElement
  area.addEventListener('input', () => {
    if (area.value.trim()) void preview(ctx, area.value, 'paste')
  })
  return h('details', {}, h('summary', {}, '복사한 생기부 작업 넣기'), area)
}

/** folded: the grid's shape (no name, no text) to send when filling does not work */
function trouble(ctx: FeatureContext): HTMLElement {
  const out = h('textarea', { readOnly: true, hidden: true, 'aria-label': '화면 진단' })
  const copy = async (): Promise<void> => {
    ctx.step('화면 진단')
    const report = JSON.stringify(
      {
        extension: __VERSION__,
        at: new Date().toISOString(),
        grid: gridSurvey(document),
        status: lastDiagnostic,
      },
      null,
      1,
    )
    ;(out as HTMLTextAreaElement).value = report
    out.hidden = false
    try {
      await navigator.clipboard.writeText(report)
      note.textContent = '복사했어요. 그대로 붙여 넣어 보내 주세요.'
    } catch {
      note.textContent = '아래 글을 모두 골라 복사해 보내 주세요.'
    }
  }
  const note = h('p', { class: 'sub' }, '표의 구조만 담겨요. 학생 이름과 글은 들어가지 않아요.')
  return h(
    'details',
    {},
    h('summary', {}, '문제가 있을 때'),
    h(
      'div',
      { class: 'row' },
      h('button', { class: 'btn', type: 'button', onclick: () => void copy() }, '화면 진단 복사'),
    ),
    note,
    out,
  )
}

const back = (ctx: FeatureContext): HTMLElement =>
  h(
    'div',
    { class: 'row' },
    h('button', { class: 'btn', type: 'button', onclick: () => ctx.home() }, '처음으로'),
  )

const clip = (text: string, max: number): string =>
  text.length > max ? text.slice(0, max) + '…' : text

async function preview(ctx: FeatureContext, text: string, source: Source): Promise<void> {
  const { panel, step } = ctx
  step('미리보기 ' + source)
  const parsed = parseRecordPackage(text)
  if (!parsed.ok) {
    step('작업 거부')
    panel.show(
      h('h2', {}, '생기부 작업 확인'),
      h('div', { class: 'err' }, parsed.reason),
      back(ctx),
    )
    return
  }
  const pkg = parsed.pkg
  const modeName = RECORD_MODE_NAME[pkg.mode]
  const written = writtenCount(pkg.students)
  const empty = pkg.students.length - written
  const over =
    pkg.mode === 'activity' && pkg.schoolLevel === 'elementary'
      ? 0
      : pkg.students.filter((s) => neisBytes(s.text) > NEIS_BYTE_LIMIT).length
  const survey = inspectRecord(document, pkg)
  const entries = pkg.students.filter((student) => student.text)
  const mappings = entries.map((student) => {
    const candidates = survey.ok ? survey.rows.filter((row) => row.name === student.name) : []
    const input = h(
      'select',
      { 'aria-label': student.name + ' 학생 번호' },
      h('option', { value: '' }, '번호 선택'),
      ...candidates.map((row) => h('option', { value: row.number }, row.number + '번 ' + row.name)),
    ) as HTMLSelectElement
    if (candidates.length === 1) input.value = candidates[0].number
    return { student, input }
  })
  const confirm = h('input', { type: 'checkbox' }) as HTMLInputElement
  const discard = () =>
    h(
      'button',
      {
        class: 'btn',
        type: 'button',
        onclick: async (event: Event) => {
          if (
            !event.isTrusted ||
            running ||
            !window.confirm(
              '받은 작업을 폐기할까요? 이미 입력한 내용은 나이스에서 직접 확인해 주세요.',
            )
          )
            return
          if (await ctx.discard?.()) ctx.home()
          else panel.show(h('h2', {}, '작업을 폐기하지 못했어요'), back(ctx), trouble(ctx))
        },
      },
      '받은 작업 폐기',
    )
  const button = h('button', {
    class: 'btn primary',
    type: 'button',
    disabled: true,
  }) as HTMLButtonElement
  button.textContent = '나이스에 채우기'
  const mappingsNow = (): Mapping[] =>
    mappings.map(({ student, input }) => ({ student, number: input.value }))
  const ready = () => {
    if (!survey.ok || !confirm.checked || over || running) return false
    const items = mappingsNow()
    return (
      items.every((item) => item.number && targetCell(survey, item)) &&
      new Set(items.map((item) => item.number)).size === items.length
    )
  }
  const update = () => {
    button.disabled = !ready()
  }
  confirm.addEventListener('change', update)
  mappings.forEach(({ input }) => input.addEventListener('change', update))
  button.addEventListener('click', async (event) => {
    if (!event.isTrusted || !ready() || !survey.ok) return
    const initial = inspectRecord(document, pkg)
    const items = mappingsNow()
    if (
      !initial.ok ||
      initial.grid !== survey.grid ||
      initial.context !== survey.context ||
      initial.column !== survey.column ||
      items.some((item) => !targetCell(initial, item))
    ) {
      panel.show(
        h('h2', {}, '화면이 바뀌었어요'),
        h('div', { class: 'note' }, '다시 똑딱을 눌러 대상을 확인해 주세요.'),
        back(ctx),
        trouble(ctx),
      )
      return
    }
    if (
      items.some((item) => {
        const cell = targetCell(initial, item)
        return cell && cell.value && cell.value !== item.student.text
      })
    ) {
      panel.show(
        h('h2', {}, '기존 기록이 있어요'),
        h('div', { class: 'note' }, '기존의 다른 기록은 보존합니다. 나이스 화면을 확인해 주세요.'),
        back(ctx),
        trouble(ctx),
      )
      return
    }
    running = true
    update()
    let stop = false
    const status = h('p', {}, '입력 준비 중')
    panel.show(
      h('h2', {}, '나이스에 채우는 중'),
      status,
      h(
        'button',
        {
          class: 'btn',
          type: 'button',
          onclick: () => {
            stop = true
          },
        },
        '멈추기',
      ),
    )
    const shown = panel.shown
    const active = () => !stop && panel.isOpen() && panel.shown === shown
    try {
      if (source === 'direct' && !(await ctx.claim?.())) {
        if (active())
          panel.show(h('h2', {}, '작업이 이미 시작되었거나 바뀌었어요'), discard(), back(ctx))
        return
      }
      const result = await writeRecord(
        document,
        pkg,
        initial,
        items,
        () => (source === 'direct' ? ctx.isCurrent() : Promise.resolve(true)),
        active,
        wait,
        (done) => {
          status.textContent = done + ' / ' + items.length
        },
      )
      lastDiagnostic = result
      step('neis:' + result.code + ':written=' + result.written + ':same=' + result.same)
      if (result.code === 'complete' && source === 'direct') await ctx.clear()
      if (panel.shown !== shown || !panel.isOpen()) return
      panel.show(
        h('h2', {}, result.code === 'complete' ? '채웠어요' : '입력을 멈췄어요'),
        h(
          'div',
          { class: result.code === 'complete' ? 'done' : 'warn' },
          '입력 확인 ' +
            result.written +
            '명 · 같은 내용 ' +
            result.same +
            '명. ' +
            (result.code === 'complete'
              ? '나이스에서 확인 후 직접 저장해 주세요.'
              : '일부 입력의 상태가 불확실할 수 있어요. 나이스에서 직접 확인해 주세요.'),
        ),
        result.code !== 'complete' ? h('p', { class: 'sub' }, '진단 코드: ' + result.code) : null,
        result.code !== 'complete' && source === 'direct' ? discard() : null,
        back(ctx),
        trouble(ctx),
      )
    } catch {
      lastDiagnostic = { ...lastDiagnostic, code: 'unexpected-error' }
      step('neis:unexpected-error')
      if (panel.shown === shown && panel.isOpen())
        panel.show(
          h('h2', {}, '입력 상태를 확인해 주세요'),
          h(
            'div',
            { class: 'warn' },
            '자동으로 재시도하지 않습니다. 나이스에서 직접 확인해 주세요.',
          ),
          source === 'direct' ? discard() : null,
          back(ctx),
          trouble(ctx),
        )
    } finally {
      running = false
    }
  })
  lastDiagnostic = { code: survey.ok ? 'ready' : survey.code, written: 0, same: 0 }
  if (!survey.ok) step('neis:' + survey.code)
  panel.show(
    h('h2', {}, pkg.title),
    h('p', { class: 'sub' }, modeName + ' · 입력 ' + written + '명 · 빈 기록 ' + empty + '명'),
    survey.ok
      ? h(
          'div',
          { class: 'note' },
          '나이스에서 확인된 선택 항목: ' +
            (JSON.parse(survey.context) as string[][])
              .map(([name, value]) => (name ? name + ': ' : '') + value)
              .join(' · '),
        )
      : h('div', { class: 'err' }, survey.message),
    over
      ? h('div', { class: 'warn' }, over + '명의 기록이 ' + NEIS_BYTE_LIMIT + '바이트를 초과해요.')
      : null,
    h(
      'table',
      {},
      h('tr', {}, h('th', {}, '학생'), h('th', {}, '나이스 번호'), h('th', {}, '기록')),
      ...mappings.map(({ student, input }) =>
        h(
          'tr',
          {},
          h('td', {}, student.name || '이름 없음'),
          h('td', {}, input),
          h('td', {}, clip(student.text, 22)),
        ),
      ),
    ),
    h(
      'p',
      { class: 'sub' },
      '보낸 학년: ' +
        (pkg.grade || '정보 없음') +
        ' · 학교급: ' +
        (pkg.schoolLevel
          ? { elementary: '초등학교', middle: '중학교', high: '고등학교' }[pkg.schoolLevel]
          : '정보 없음'),
    ),
    h(
      'label',
      {},
      confirm,
      ' 현재 학교급·학년·학급·학기·기록 항목 및 학생 번호가 맞는지 확인했어요.',
    ),
    h(
      'div',
      { class: 'row' },
      button,
      h(
        'button',
        { class: 'btn', type: 'button', onclick: () => void preview(ctx, text, source) },
        '화면 다시 확인',
      ),
      source === 'direct' ? discard() : null,
    ),
    h(
      'p',
      { class: 'sub' },
      '빈 기록과 기존의 다른 기록은 변경하지 않아요. 저장은 직접 눌러 주세요.',
    ),
    trouble(ctx),
  )
  update()
}
