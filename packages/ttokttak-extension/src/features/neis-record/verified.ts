import type { RecordDestination } from '@genoffice/school-transfer'
import { commitProtectedEditor, openEditor, rowCells, type Wait } from '../../sites/neis/grid'
import type { RecordPackage, RecordStudent } from './package'

const norm = (value: string) => value.replace(/[\s·ㆍ･∙]/g, '')
const visible = (el: HTMLElement) =>
  el.getClientRects().length > 0 &&
  getComputedStyle(el).visibility === 'visible' &&
  !el.closest('[aria-hidden=true],[hidden]')
const elements = (root: ParentNode, selector: string) =>
  Array.from(root.querySelectorAll<HTMLElement>(selector)).filter(visible)
const label = (el: HTMLElement) =>
  norm(el.getAttribute('aria-label') || el.innerText || el.textContent || '')
const matches = (el: HTMLElement, names: string[]) => names.some((name) => norm(name) === label(el))
const routes: Record<
  RecordDestination['screen'],
  { titles: string[]; columns: string[]; tab: boolean }
> = {
  behavior: { titles: ['행동특성및종합의견'], columns: ['행동특성및종합의견'], tab: true },
  semester: {
    titles: ['학기말종합의견'],
    columns: ['학기말종합의견', '1학기말종합의견', '2학기말종합의견'],
    tab: false,
  },
  subject: {
    titles: ['과목별세부능력및특기사항'],
    columns: ['세부능력및특기사항', '과목별세부능력및특기사항'],
    tab: false,
  },
  career: { titles: ['진로활동관리'], columns: ['진로활동특기사항'], tab: true },
  club: { titles: ['동아리활동관리'], columns: ['동아리활동특기사항'], tab: true },
  autonomy: {
    titles: ['자율·자치활동관리', '자율활동관리', '자율·자치활동(자율활동)관리'],
    columns: ['자율자치활동특기사항', '자율활동특기사항'],
    tab: true,
  },
  'autonomy-club': {
    titles: ['자율·자치활동관리', '자율활동관리', '자율·자치활동(자율활동)관리'],
    columns: ['자율자치활동및동아리활동특기사항'],
    tab: true,
  },
}

export interface StudentCell {
  number: string
  name: string
  cell: HTMLElement
  value: string
}
type Ready = { ok: true; grid: HTMLElement; context: string; column: string; rows: StudentCell[] }
type Blocked = { ok: false; code: string; message: string }
type Survey = Ready | Blocked
const fail = (code: string, message: string): Blocked => ({ ok: false, code, message })

function cellKey(el: HTMLElement): string {
  return el.getAttribute('aria-colindex') || el.getAttribute('data-colindex') || ''
}
function fieldValue(el: HTMLElement): string {
  if (el instanceof HTMLSelectElement) return el.selectedOptions[0]?.text.trim() || ''
  return (
    el.getAttribute('aria-valuetext') ||
    el.querySelector('input')?.value ||
    el.innerText ||
    ''
  ).trim()
}

/** Read only. Refuse unverified column indices, split rows, duplicate numbers or ambiguous grids. */
export function inspectRecord(doc: Document, pkg: RecordPackage): Survey {
  const target = pkg.destination
  if (!target)
    return fail('destination-missing', '보낼 기록 항목이 없어요. 똑딱작업실에서 다시 보내 주세요.')
  const route = routes[target.screen]
  const titles = elements(
    doc,
    'h1,h2,h3,[role=heading],[role=tab][aria-selected=true],.cl-tabfolder-header.cl-selected,.cl-output,.cl-breadcrumb',
  ).filter(
    (el) =>
      matches(el, route.titles) &&
      !el.closest('nav,[role=menu],[role=tree],.cl-menu-item,.cl-tree-item'),
  )
  if (!titles.length) return fail('wrong-screen', '보낸 업무의 기록 화면을 먼저 열어 주세요.')
  const panels = new Set(
    titles.map((el) => el.closest<HTMLElement>('[role=tabpanel],main,[role=main]')).filter(Boolean),
  )
  if (panels.size > 1) return fail('screen-ambiguous', '같은 업무 화면이 여러 개 열려 있어요.')
  const controlled = titles
    .map((el) => doc.getElementById(el.getAttribute('aria-controls') || ''))
    .filter((el): el is HTMLElement => !!el && visible(el))
  if (new Set(controlled).size > 1)
    return fail('screen-ambiguous', '활성 업무 화면을 하나만 열어 주세요.')
  const root = controlled[0] ?? [...panels][0] ?? doc
  if (
    route.tab &&
    !elements(
      root,
      '[role=tab][aria-selected=true],.cl-tabfolder-header.cl-selected,.cl-tabfolder-header.active',
    ).some((el) => matches(el, ['학생부자료기록', '학생부자료']))
  )
    return fail('wrong-tab', '학생부자료기록 탭을 열어 주세요.')
  const fields = elements(root, 'select,[role=combobox],.cl-combobox')
    .filter((el, _, all) => !all.some((other) => other !== el && el.contains(other)))
    .map((el) => ({
      el,
      name: norm(
        el.getAttribute('aria-label') ||
          (el instanceof HTMLSelectElement ? el.labels?.[0]?.textContent || '' : ''),
      ),
      value: fieldValue(el),
    }))
  const chosen = (names: string[]) =>
    fields.filter(
      (field) =>
        names.includes(field.name) &&
        field.value &&
        !['전체', '선택', '반선택', '학급선택'].includes(norm(field.value)),
    )
  const classes = chosen(['반', '학급', '학년반', '학년/반'])
  if (classes.length !== 1)
    return fail(
      'class-unconfirmed',
      '조회한 학급을 확인할 수 없어요. 학급을 선택하고 조회해 주세요.',
    )
  const grades = chosen(['학년'])
  if (
    pkg.grade &&
    grades.length &&
    (grades.length !== 1 ||
      !/^\d+/.test(grades[0].value) ||
      Number.parseInt(grades[0].value, 10) !== Number.parseInt(pkg.grade, 10))
  )
    return fail('grade-mismatch', '보낸 학년과 선택된 학년이 달라요.')
  const terms = chosen(['학기'])
  if (target.screen === 'semester' || target.screen === 'subject') {
    const subjects = chosen(['과목', '교과', '교과목'])
    if (subjects.length !== 1 || norm(subjects[0].value) !== norm(target.subject))
      return fail('subject-mismatch', '보낸 과목과 나이스에서 선택한 과목을 확인해 주세요.')
    if (terms.length !== 1) return fail('semester-unconfirmed', '나이스에서 학기를 선택해 주세요.')
  }
  const grids = elements(root, '.cl-grid,[role=grid]').filter(
    (grid, _, all) => !all.some((other) => other !== grid && grid.contains(other)),
  )
  const candidates = grids.flatMap((grid) => {
    const headers = elements(grid, '[role=columnheader],.cl-grid-header .cl-grid-cell')
    const unique = (names: string[]) => {
      const keys = [...new Set(headers.filter((el) => matches(el, names)).map(cellKey))]
      return keys.length === 1 && keys[0] ? keys[0] : ''
    }
    const name = unique(['성명', '이름', '학생명'])
    const number = unique(['번호', '학생번호', '출석번호'])
    const column = unique(route.columns)
    return name && number && column && new Set([name, number, column]).size === 3
      ? [{ grid, name, number, column }]
      : []
  })
  if (candidates.length !== 1)
    return fail('column-ambiguous', '학생 이름·번호·기록 열을 하나의 표에서 확인하지 못했어요.')
  const { grid, name, number, column } = candidates[0]
  const rows: StudentCell[] = []
  for (const row of elements(grid, '.cl-grid-row')) {
    const cells = rowCells(row).filter(visible)
    const at = (key: string) => {
      const found = cells.filter((cell) => cellKey(cell) === key)
      return found.length === 1 ? found[0] : null
    }
    const n = at(number),
      s = at(name),
      c = at(column)
    if (!n || !s || !c || !/^\d+$/.test(label(n)) || !label(s))
      return fail('row-ambiguous', '학생 행과 기록 칸의 연결을 확인하지 못했어요.')
    rows.push({
      number: String(Number(label(n))),
      name: (s.innerText || s.textContent || '').trim(),
      cell: c,
      value: (c.innerText || c.textContent || '').trim(),
    })
  }
  if (!rows.length || new Set(rows.map((row) => row.number)).size !== rows.length)
    return fail('row-ambiguous', '학생 번호를 고유하게 확인하지 못했어요.')
  const context = JSON.stringify(fields.map(({ name, value }) => [name, value]))
  return { ok: true, grid, context, column, rows }
}

export interface Mapping {
  student: RecordStudent
  number: string
}
export function targetCell(survey: Ready, mapping: Mapping): StudentCell | undefined {
  return survey.rows.find(
    (row) => row.number === mapping.number && norm(row.name) === norm(mapping.student.name),
  )
}
export async function writeRecord(
  doc: Document,
  pkg: RecordPackage,
  baseline: Ready,
  mappings: Mapping[],
  allowed: () => Promise<boolean>,
  active: () => boolean,
  wait: Wait,
  progress: (done: number) => void,
): Promise<{ written: number; same: number; code: string }> {
  let written = 0,
    same = 0
  const result = (code: string) => ({ written, same, code })
  const current = (mapping: Mapping) => {
    const survey = inspectRecord(doc, pkg)
    return survey.ok &&
      survey.grid === baseline.grid &&
      survey.context === baseline.context &&
      survey.column === baseline.column
      ? targetCell(survey, mapping)
      : undefined
  }
  for (const mapping of mappings) {
    if (!active() || !(await allowed()) || !active()) return result('stopped')
    const target = current(mapping)
    if (!target) return result('target-changed')
    if (target.value === mapping.student.text) {
      same++
      progress(written + same)
      continue
    }
    if (target.value) return result('existing-value')
    const stillHere = () =>
      active() && current(mapping)?.cell === target.cell && target.cell.isConnected
    const editor = await openEditor(doc, target.cell, wait, stillHere)
    if (!editor || !stillHere()) return result('editor-unconfirmed')
    if (!(await allowed()) || !stillHere() || !target.cell.contains(editor))
      return result('stopped')
    if (editor.value === mapping.student.text) return result('editor-unconfirmed')
    if (editor.value.trim()) return result('existing-value')
    if (
      !commitProtectedEditor(
        editor,
        mapping.student.text,
        () => stillHere() && target.cell.contains(editor),
      )
    )
      return result('commit-unconfirmed')
    let verified = false
    for (let i = 0; i < 20; i++) {
      await wait(100)
      const after = current(mapping)
      if (after && !after.cell.querySelector('textarea') && after.value === mapping.student.text) {
        verified = true
        break
      }
      if (!active()) break
    }
    if (!verified) return result('readback-unconfirmed')
    written++
    progress(written + same)
  }
  return result('complete')
}
