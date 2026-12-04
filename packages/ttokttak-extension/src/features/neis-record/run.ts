/**
 * 생기부 나이스 입력, started by [나이스로 보내기] in the extension's popup over the open
 * NEIS entry screen. After one question it types the class's texts into the grid student by
 * student from the selected row down, as the teacher would by hand (F2, the text, Enter,
 * Tab). A row that shows another student's name stops it, a record already written in a
 * cell is left as it is, and nothing is saved in NEIS. A small panel shows how it goes.
 */
import type { FeatureContext } from '../../core/feature'
import { h } from '../../ext/page-ui'
import { gridSurvey, pressStudentRow, selectedRow, selectedRowHasName } from '../../sites/neis/grid'
import { fillGrid, who, type FillResult } from './fill'
import { parseRecordPackage, RECORD_MODE_NAME, type RecordStudent } from './package'

const wait = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))
const AGAIN = '확장 프로그램에서 다시 [나이스로 보내기]를 눌러 주세요.'

let running = false
let lastDiagnostic: Record<string, unknown> = { code: 'not-started' }

/** the student whose row is selected, so a press after a stop goes on from there */
function startAt(students: readonly RecordStudent[]): number {
  return students.findIndex((s) => s.name && selectedRowHasName(document, s.name))
}

export async function runRecord(ctx: FeatureContext, text: string): Promise<void> {
  const { panel, step } = ctx
  if (running) return
  step('생기부 나이스 입력')
  const parsed = parseRecordPackage(text)
  if (!parsed.ok) {
    panel.show(
      h('h2', {}, '생기부 자료를 읽지 못했어요'),
      h('div', { class: 'err' }, parsed.reason),
    )
    return
  }
  const { students, mode } = parsed.pkg
  const first = students[0]
  // no row picked yet: pick the first student's row the way a teacher's press does
  if (!selectedRow(document) && first?.name && pressStudentRow(document, first.name))
    await wait(300)
  if (!selectedRow(document)) {
    lastDiagnostic = { code: 'no-row' }
    panel.show(
      h('h2', {}, '첫 학생 줄을 눌러 주세요'),
      h(
        'div',
        { class: 'note' },
        '나이스 표에서 ' +
          (first?.name ? first.name + ' 학생' : '첫 학생') +
          ' 줄을 한 번 누른 뒤, ' +
          AGAIN,
      ),
      trouble(ctx),
    )
    return
  }
  const from = startAt(students)
  if (from < 0) {
    lastDiagnostic = { code: 'row-not-in-work' }
    panel.show(
      h('h2', {}, '선택한 줄의 학생을 찾지 못했어요'),
      h(
        'div',
        { class: 'note' },
        '보낸 자료에 없는 학생의 줄이에요. ' +
          (first?.name ? first.name + ' 학생' : '첫 학생') +
          ' 줄을 누른 뒤 ' +
          AGAIN,
      ),
      h(
        'p',
        { class: 'sub' },
        '나이스 표에 학생 이름이 보이지 않는다면, 첫 학생 줄을 누른 뒤 아래 버튼으로 순서대로 넣을 수 있어요.',
      ),
      h(
        'div',
        { class: 'row' },
        h(
          'button',
          {
            class: 'btn',
            type: 'button',
            onclick: () => void fill(ctx, students, mode, 0, false),
          },
          '이름 확인 없이 이 줄부터 넣기',
        ),
      ),
      trouble(ctx),
    )
    return
  }
  await fill(ctx, students, mode, from, true)
}

async function fill(
  ctx: FeatureContext,
  students: readonly RecordStudent[],
  mode: keyof typeof RECORD_MODE_NAME,
  from: number,
  checkNames: boolean,
): Promise<void> {
  const { panel, step } = ctx
  if (running) return
  const count = students.slice(from).filter((s) => s.text).length
  const asked = window.confirm(
    RECORD_MODE_NAME[mode] +
      ' ' +
      count +
      '명을 ' +
      who(from, students[from]) +
      '부터 차례로 입력할까요?\n입력하는 동안 마우스와 키보드를 쓰지 마세요. 저장은 입력이 끝난 뒤 직접 눌러 주세요.',
  )
  if (!asked) return
  running = true
  let stop = false
  const status = h('p', {}, '입력 준비 중')
  panel.show(
    h('h2', {}, '나이스에 입력하는 중'),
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
  let result: FillResult | null
  try {
    result = await fillGrid(
      document,
      students,
      { checkNames, whenFilled: 'keep', from },
      {
        wait,
        progress: (i, student) => {
          status.textContent =
            i + 1 + ' / ' + students.length + (student.name ? ' · ' + student.name : '')
        },
        shouldStop: () => stop,
        panelHost: panel.root.host,
      },
    )
  } catch {
    result = null
  } finally {
    running = false
  }
  if (!result) {
    lastDiagnostic = { code: 'unexpected-error' }
    step('neis:unexpected-error')
    panel.show(
      h('h2', {}, '입력 상태를 확인해 주세요'),
      h(
        'div',
        { class: 'warn' },
        '입력 중 문제가 생겼어요. 나이스 화면에서 들어간 내용을 직접 확인해 주세요.',
      ),
      trouble(ctx),
    )
    return
  }
  lastDiagnostic = {
    code: result.stop?.reason ?? 'complete',
    written: result.written,
    passed: result.passed,
    kept: result.kept.length,
  }
  step('neis:' + (result.stop?.reason ?? 'complete') + ':written=' + result.written)
  const counts =
    '입력 ' +
    result.written +
    '명' +
    (result.passed ? ' · 글 없는 학생 ' + result.passed + '명 건너뜀' : '') +
    '.'
  const kept = result.kept.length
    ? h(
        'div',
        { class: 'warn' },
        '이미 다른 기록이 있어 그대로 둔 학생 ' +
          result.kept.length +
          '명: ' +
          result.kept.join(', '),
      )
    : null
  if (!result.stop) {
    panel.show(
      h('h2', {}, '입력했어요'),
      h('div', { class: 'done' }, counts + ' 나이스 화면에서 확인한 뒤 [저장]을 직접 눌러 주세요.'),
      kept,
      h('button', { class: 'btn primary', type: 'button', onclick: () => panel.hide() }, '확인'),
    )
    return
  }
  const next = students[result.next]
  panel.show(
    h('h2', {}, '입력을 멈췄어요'),
    h('div', { class: 'warn' }, result.stop.message),
    h('p', {}, counts),
    kept,
    next
      ? h(
          'div',
          { class: 'note' },
          '이어서 넣으려면 나이스 표에서 ' + who(result.next, next) + ' 줄을 누른 뒤 ' + AGAIN,
        )
      : null,
    trouble(ctx),
  )
}

/** folded: the grid's shape (no name, no text) and the self-check, when filling does not work */
function trouble(ctx: FeatureContext): HTMLElement {
  const out = h('textarea', { readOnly: true, hidden: true, 'aria-label': '화면 진단' })
  const note = h('p', { class: 'sub' }, '표의 구조만 담겨요. 학생 이름과 글은 들어가지 않아요.')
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
  return h(
    'details',
    {},
    h('summary', {}, '나이스 표 진단'),
    h(
      'div',
      { class: 'row' },
      h('button', { class: 'btn', type: 'button', onclick: () => void copy() }, '화면 진단 복사'),
    ),
    note,
    out,
  )
}
