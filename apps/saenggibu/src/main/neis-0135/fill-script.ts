/**
 * 0.13.5 크롬 확장(page-main.js)에서 현장 검증된 나이스 표 입력기 · 우측 하단 안내 패널.
 *
 * 중요: frame.evaluate()로 브라우저에 직렬화되는 함수(showStatusPanel0135, clearStatusPanel0135,
 * runRecordInFrame0135, readStopFlag0135, setStopFlag0135)는 외부 클로저/모듈 변수 없이
 * 자체 완결(self-contained) 형태여야 한다.
 */
import type { RecordDestination } from '@genoffice/school-transfer'
import type { RecordMode, RecordStudent } from '../../shared/record-package'

export interface FillFrameArgs0135 {
  mode: RecordMode
  students: RecordStudent[]
  destination?: RecordDestination
  orderTicket?: string
  /** true이면 확인 패널 버튼 클릭을 기다리지 않고 즉시 입력을 시작한다 (자동 테스트용). */
  autoConfirm?: boolean
}

export interface FillFrameOutcome0135 {
  ok: boolean
  cancelled?: boolean
  written: number
  passed: number
  duplicates: number
  kept: string[]
  next: number
  stop: { reason: string; message: string } | null
  diagnostic: {
    code: string
    written?: number
    passed?: number
    kept?: number
    grid?: {
      grids: number
      rows: number
      selectedRows: number
      selectedRowCells: number
      editors: number
      textareas: number
      frames: number
    }
  }
}

/**
 * 최상위 프레임 우측 하단에 0.13.5 스타일의 Shadow DOM 상태 패널을 표시한다.
 * text가 빈 문자열이면 패널을 숨긴다. [멈추기]를 누르면 window.__ttokSaenggibuStop = true를 설정한다.
 */
export function showStatusPanel0135(args: {
  text: string
  tone?: 'note' | 'warn' | 'done'
  stoppable?: boolean
  label?: string
}): void {
  const HOST_ID = 'ttokttak-saenggibu-panel-host'
  const existing = document.getElementById(HOST_ID)
  if (args.text === '') {
    if (existing) existing.style.display = 'none'
    return
  }
  let host = existing as HTMLElement | null
  let shadow: ShadowRoot
  if (!host) {
    host = document.createElement('div')
    host.id = HOST_ID
    shadow = host.attachShadow({ mode: 'open' })
    const style = document.createElement('style')
    style.textContent = `
:host { all: initial; }
* { box-sizing: border-box; font-family: 'Pretendard', 'Apple SD Gothic Neo', 'Malgun Gothic', sans-serif; }
.panel { position: fixed; right: 20px; bottom: 20px; z-index: 2147483647; width: 420px; max-width: calc(100vw - 24px); max-height: 76vh; overflow: auto;
  background: #fff; color: #1d2433; border-radius: 16px; border: 1px solid #e2e8f0; box-shadow: 0 14px 42px rgba(20, 30, 60, .28); padding: 20px; font-size: 14.5px; line-height: 1.6; word-break: keep-all; }
.panel h2 { margin: 4px 0 8px; font-size: 17.5px; font-weight: 800; }
.crumb { display: inline-block; margin: 0 0 8px; padding: 3px 10px; border-radius: 999px; background: #eff6ff; color: #2563eb; font-size: 12.5px; font-weight: 800; }
.close { float: right; border: 0; background: none; font-size: 20px; cursor: pointer; color: #667085; line-height: 1; padding: 2px 4px; }
.row { display: flex; gap: 8px; flex-wrap: wrap; margin: 12px 0 0; }
button.btn { border: 1px solid #cbd5e1; background: #fff; color: #1d2433; border-radius: 10px; padding: 10px 15px; font-size: 14px; font-weight: 600; cursor: pointer; }
button.primary { background: #2563eb; border-color: #2563eb; color: #fff; font-weight: 800; }
.note { background: #f5f8ff; border-radius: 10px; padding: 11px 13px; margin: 8px 0; }
.warn { background: #fff4ed; color: #b93815; border-radius: 10px; padding: 11px 13px; margin: 8px 0; }
.done { background: #ecfdf3; color: #067647; border-radius: 10px; padding: 11px 13px; margin: 8px 0; font-weight: 600; }
`
    const box = document.createElement('div')
    box.className = 'panel'
    const close = document.createElement('button')
    close.type = 'button'
    close.className = 'close'
    close.setAttribute('aria-label', '닫기')
    close.textContent = '×'
    close.addEventListener('click', () => {
      host!.style.display = 'none'
    })
    const crumb = document.createElement('div')
    crumb.className = 'crumb'
    const body = document.createElement('div')
    body.className = 'body'
    box.append(close, crumb, body)
    shadow.append(style, box)
    document.documentElement.append(host)
  } else {
    host.style.display = ''
    shadow = host.shadowRoot!
  }
  const crumb = shadow.querySelector('.crumb') as HTMLElement
  const body = shadow.querySelector('.body') as HTMLElement
  crumb.textContent = args.label || '똑딱생기부 · 나이스'
  body.replaceChildren()
  const tone = args.tone === 'warn' || args.tone === 'done' ? args.tone : 'note'
  const msg = document.createElement('div')
  msg.className = tone
  msg.textContent = args.text
  body.append(msg)
  if (args.stoppable) {
    const row = document.createElement('div')
    row.className = 'row'
    const stopBtn = document.createElement('button')
    stopBtn.type = 'button'
    stopBtn.className = 'btn'
    stopBtn.textContent = '멈추기'
    stopBtn.addEventListener('click', () => {
      ;(globalThis as Record<string, unknown>).__ttokSaenggibuStop = true
      const stopped = document.createElement('div')
      stopped.className = 'note'
      stopped.textContent = '이동을 멈췄어요.'
      body.replaceChildren(stopped)
    })
    row.append(stopBtn)
    body.append(row)
  }
}

export function readStopFlag0135(): boolean {
  return (globalThis as Record<string, unknown>).__ttokSaenggibuStop === true
}

export function setStopFlag0135(value: boolean): void {
  ;(globalThis as Record<string, unknown>).__ttokSaenggibuStop = value
}

/**
 * 0.13.5 page-main.js (sites/neis/grid.ts + features/neis-record/fill.ts + run.ts) 1:1 이식.
 * 나이스 표가 들어 있는 프레임 안에서 직접 실행되며,
 * - 헤더 aria-colindex + X좌표·너비 매칭(textCell)
 * - execCommand('insertText') + 옆 칸 Byte 증가량 검증(closeEditor)
 * - 교과 세특 이어쓰기(append) + 중복 문장 건너뛰기 / 행발·창체 기존 글 보존(kept)
 * - 이름 미매칭·공란 시 [첫 줄부터 입력](orderGrid) + 가상 스크롤 순차 이동(startOrder/advanceOrder)
 * - 브라우저 confirm() 대신 Shadow DOM 패널 확인 버튼(Playwright 자동 취소 회피)
 * 를 모두 수행한다.
 */
export async function runRecordInFrame0135(args: FillFrameArgs0135): Promise<FillFrameOutcome0135> {
  const SELECTED_ROW = '.cl-grid-row.cl-selected,.cl-grid-row[aria-selected=true]'
  const ROW_CELL = 'div[role="gridcell"]'
  const CELL_EDITOR = 'textarea.cl-text'
  const MODE_NAME: Record<RecordMode, string> = {
    subject: '교과 세특',
    behavior: '행발',
    activity: '창체',
  }
  const wait = (ms: number) => new Promise<void>((r) => setTimeout(r, ms))
  const squash = (s: string | null | undefined) => (s ?? '').replace(/\s+/g, '')
  const who = (index: number, student: RecordStudent) =>
    `${index + 1}번째 학생${student.name ? `(${student.name})` : ''}`
  const isStopped = () =>
    (globalThis as Record<string, unknown>).__ttokSaenggibuStop === true ||
    (() => {
      try {
        return (window.top as Record<string, unknown> | null)?.__ttokSaenggibuStop === true
      } catch {
        return false
      }
    })()

  function h(
    tag: string,
    props: Record<string, unknown> = {},
    ...children: (Node | string | null | undefined | false)[]
  ): HTMLElement {
    const el = document.createElement(tag)
    for (const [k, v] of Object.entries(props)) {
      if (v === undefined || v === null || v === false) continue
      if (k.startsWith('on') && typeof v === 'function') {
        el.addEventListener(k.slice(2), v as EventListener)
      } else if (k === 'class') {
        el.className = String(v)
      } else if (k in el) {
        ;(el as unknown as Record<string, unknown>)[k] = v
      } else {
        el.setAttribute(k, String(v))
      }
    }
    for (const c of children) {
      if (c !== null && c !== undefined && c !== false) el.append(c)
    }
    return el
  }

  function mountPanel() {
    const HOST_ID = 'ttokttak-saenggibu-panel-host'
    let host = document.getElementById(HOST_ID) as HTMLElement | null
    let shadow: ShadowRoot
    let onClose: (() => void) | null = null
    if (!host) {
      host = document.createElement('div')
      host.id = HOST_ID
      shadow = host.attachShadow({ mode: 'open' })
      const style = document.createElement('style')
      style.textContent = `
:host { all: initial; }
* { box-sizing: border-box; font-family: 'Pretendard', 'Apple SD Gothic Neo', 'Malgun Gothic', sans-serif; }
.panel { position: fixed; right: 20px; bottom: 20px; z-index: 2147483647; width: 420px; max-width: calc(100vw - 24px); max-height: 76vh; overflow: auto;
  background: #fff; color: #1d2433; border-radius: 16px; border: 1px solid #e2e8f0; box-shadow: 0 14px 42px rgba(20, 30, 60, .28); padding: 20px; font-size: 14.5px; line-height: 1.6; word-break: keep-all; }
.panel h2 { margin: 4px 0 8px; font-size: 17.5px; font-weight: 800; }
.crumb { display: inline-block; margin: 0 0 8px; padding: 3px 10px; border-radius: 999px; background: #eff6ff; color: #2563eb; font-size: 12.5px; font-weight: 800; }
.close { float: right; border: 0; background: none; font-size: 20px; cursor: pointer; color: #667085; line-height: 1; padding: 2px 4px; }
.row { display: flex; gap: 8px; flex-wrap: wrap; margin: 12px 0 0; }
button.btn { border: 1px solid #cbd5e1; background: #fff; color: #1d2433; border-radius: 10px; padding: 10px 15px; font-size: 14px; font-weight: 600; cursor: pointer; }
button.primary { background: #2563eb; border-color: #2563eb; color: #fff; font-weight: 800; }
.note { background: #f5f8ff; border-radius: 10px; padding: 11px 13px; margin: 8px 0; }
.warn { background: #fff4ed; color: #b93815; border-radius: 10px; padding: 11px 13px; margin: 8px 0; }
.done { background: #ecfdf3; color: #067647; border-radius: 10px; padding: 11px 13px; margin: 8px 0; font-weight: 600; }
`
      const box = document.createElement('div')
      box.className = 'panel'
      const close = document.createElement('button')
      close.type = 'button'
      close.className = 'close'
      close.setAttribute('aria-label', '닫기')
      close.textContent = '×'
      const crumb = document.createElement('div')
      crumb.className = 'crumb'
      const body = document.createElement('div')
      body.className = 'body'
      box.append(close, crumb, body)
      shadow.append(style, box)
      document.documentElement.append(host)
    } else {
      host.style.display = ''
      shadow = host.shadowRoot!
    }
    const crumb = shadow.querySelector('.crumb') as HTMLElement
    const body = shadow.querySelector('.body') as HTMLElement
    const closeBtn = shadow.querySelector('.close') as HTMLButtonElement | null
    if (closeBtn) {
      closeBtn.onclick = () => {
        host!.style.display = 'none'
        body.replaceChildren()
        const cb = onClose
        onClose = null
        cb?.()
      }
    }
    return {
      host,
      setLabel(text: string) {
        crumb.textContent = text
      },
      setOnClose(cb: (() => void) | null) {
        onClose = cb
      },
      show(...nodes: (Node | string | null | undefined | false)[]) {
        host!.style.display = ''
        body.replaceChildren()
        for (const n of nodes) {
          if (n !== null && n !== undefined && n !== false) body.append(n)
        }
      },
      hide() {
        onClose = null
        host!.style.display = 'none'
        body.replaceChildren()
      },
    }
  }

  const selectedRow = (scope: ParentNode): HTMLElement | null => {
    const rows = Array.from(scope.querySelectorAll<HTMLElement>(SELECTED_ROW)).filter(
      (el) => el.getClientRects().length > 0 && Boolean(el.querySelector(ROW_CELL)),
    )
    return rows.length === 1 ? rows[0] : null
  }
  const rowCells = (row: HTMLElement): HTMLElement[] =>
    Array.from(row.querySelectorAll<HTMLElement>(ROW_CELL))

  function textCell(row: HTMLElement): HTMLElement | null {
    const grid = row.closest('.cl-grid')
    if (!grid) return null
    const headers = Array.from(grid.querySelectorAll<HTMLElement>('[role=columnheader]')).filter(
      (el) => el.getClientRects().length > 0,
    )
    const cleanHeader = (s: string | null | undefined) => (s ?? '').replace(/[△▲▽▼↕↑↓\s·ㆍ･∙]/g, '')
    const targets = headers.filter((el) => /(?:종합의견|특기사항)$/.test(cleanHeader(el.innerText)))
    if (!targets.length) return null
    const cells = rowCells(row)
    const candidates = targets.flatMap((header) => {
      const col = header.getAttribute('aria-colindex')
      if (col) {
        const indexed = cells.filter((cell) => cell.getAttribute('aria-colindex') === col)
        if (indexed.length) return indexed
      }
      const box = header.getBoundingClientRect()
      return cells.filter((cell) => {
        const rect = cell.getBoundingClientRect()
        return (
          rect.width > 0 &&
          Math.abs(rect.left - box.left) < 2 &&
          Math.abs(rect.width - box.width) < 2
        )
      })
    })
    if (candidates.length === 1) return candidates[0]
    return candidates.find((cell) => cell.contains(row.ownerDocument.activeElement)) ?? null
  }

  function otherCells(doc: Document): string[] {
    const row = selectedRow(doc)
    const text = row ? textCell(row) : null
    return row
      ? rowCells(row)
          .filter((cell) => cell !== text)
          .map((cell) => squash(cell.textContent))
      : []
  }

  function selectedRowHasName(doc: Document, name: string): boolean {
    const want = squash(name)
    return !want || otherCells(doc).some((cell) => cell === want)
  }

  function pressGridCell(doc: Document, cell: HTMLElement): boolean {
    const box = cell.getBoundingClientRect()
    const at = {
      bubbles: true,
      cancelable: true,
      view: doc.defaultView,
      clientX: box.x + box.width / 2,
      clientY: box.y + box.height / 2,
    }
    cell.dispatchEvent(new PointerEvent('pointerdown', at))
    cell.dispatchEvent(new MouseEvent('mousedown', at))
    cell.dispatchEvent(new PointerEvent('pointerup', at))
    cell.dispatchEvent(new MouseEvent('mouseup', at))
    cell.dispatchEvent(new MouseEvent('click', at))
    return true
  }

  function pressStudentRow(doc: Document, name: string): boolean {
    const want = squash(name)
    if (!want) return false
    const cells = Array.from(doc.querySelectorAll<HTMLElement>('.cl-grid-row ' + ROW_CELL)).filter(
      (cell) => cell.getClientRects().length > 0 && squash(cell.textContent) === want,
    )
    if (cells.length !== 1) return false
    const row = cells[0].closest<HTMLElement>('.cl-grid-row')
    return pressGridCell(doc, (row && textCell(row)) ?? cells[0])
  }

  function orderedRows(grid: HTMLElement): HTMLElement[] {
    return Array.from(grid.querySelectorAll<HTMLElement>('.cl-grid-row'))
      .filter(
        (row) =>
          row.closest('.cl-grid') === grid &&
          row.getClientRects().length > 0 &&
          Boolean(row.querySelector(ROW_CELL)),
      )
      .sort((a, b) => a.getBoundingClientRect().top - b.getBoundingClientRect().top)
  }

  function rowPosition(row: HTMLElement | null): string | null {
    if (!row) return null
    const index = row.getAttribute('data-rowindex') ?? row.getAttribute('aria-rowindex')
    if (index !== null) return 'row:' + index
    const editor = textCell(row)
    const labels = rowCells(row)
      .filter((cell) => cell !== editor)
      .map((cell) => cell.innerText.trim())
      .filter((value) => value && !/^[\d,]+\s*Byte$/i.test(value))
    return labels.length ? JSON.stringify(labels) : null
  }

  function currentOrderRow(
    grid: HTMLElement,
    row: HTMLElement | null,
    position: string | null,
  ): HTMLElement | null {
    if (row?.isConnected && rowPosition(row) === position) return row
    if (position === null) return null
    const matches = orderedRows(grid).filter((candidate) => rowPosition(candidate) === position)
    return matches.length === 1 ? matches[0] : null
  }

  async function chooseOrderRow(grid: HTMLElement, row: HTMLElement | null): Promise<boolean> {
    if (!row || !grid.isConnected) return false
    const position = rowPosition(row)
    row.scrollIntoView({ block: 'nearest', inline: 'nearest' })
    await wait(40)
    row = currentOrderRow(grid, row, position)
    const cell = row && textCell(row)
    if (!cell || !row) return false
    if (selectedRow(grid) !== row) pressGridCell(row.ownerDocument, cell)
    for (let attempt = 0; attempt < 12; attempt++) {
      const selected = selectedRow(grid)
      if (selected && selected === currentOrderRow(grid, row, position)) return true
      await wait(50)
    }
    return false
  }

  async function startOrder(grid: HTMLElement): Promise<boolean> {
    const first = orderedRows(grid)[0]
    if (!first) return false
    for (let box = first.parentElement; box; box = box.parentElement) {
      if (box.scrollTop) box.scrollTop = 0
      if (box === grid) break
    }
    await wait(180)
    const top = orderedRows(grid)[0]
    if (!top) return false
    return chooseOrderRow(grid, top)
  }

  async function advanceOrder(
    grid: HTMLElement,
    row: HTMLElement,
    position: string | null,
  ): Promise<boolean> {
    const following = () => {
      const selected = selectedRow(grid)
      if (!selected || selected !== currentOrderRow(grid, row, position)) return null
      const rows = orderedRows(grid)
      const at = rows.indexOf(selected)
      return at >= 0 ? rows[at + 1] : null
    }
    let next = following()
    const current = currentOrderRow(grid, row, position)
    if (!next && current) {
      current.scrollIntoView({ block: 'start', inline: 'nearest' })
      await wait(180)
      next = following()
    }
    return chooseOrderRow(grid, next)
  }

  function selectionMark(doc: Document): string {
    const row = selectedRow(doc)
    if (!row) return ''
    const text = textCell(row)
    return [
      row.getAttribute('aria-rowindex') ?? '',
      row.getAttribute('data-rowindex') ?? '',
      ...otherCells(doc),
      squash(text?.textContent),
    ].join('|')
  }

  function dispatchKey(target: Element, type: string, keyName: string, keyCode: number) {
    target.dispatchEvent(
      new KeyboardEvent(type, { key: keyName, code: keyName, keyCode, bubbles: true }),
    )
  }
  function pressKey(target: Element, keyName: string, keyCode: number) {
    dispatchKey(target, 'keydown', keyName, keyCode)
    dispatchKey(target, 'keyup', keyName, keyCode)
  }

  async function openEditor(doc: Document, cell: HTMLElement): Promise<HTMLTextAreaElement | null> {
    const existing = cell.querySelector<HTMLTextAreaElement>('textarea')
    if (existing && existing.getClientRects().length > 0) return existing
    cell.focus()
    await wait(80)
    if (isStopped()) return null
    pressKey(cell, 'F2', 113)
    for (let i = 0; i < 40; i++) {
      if (isStopped()) return null
      const editor =
        cell.querySelector<HTMLTextAreaElement>('textarea') ??
        doc.querySelector<HTMLTextAreaElement>(CELL_EDITOR) ??
        doc.querySelector<HTMLTextAreaElement>(SELECTED_ROW + ' textarea')
      if (editor) return editor
      await wait(50)
    }
    return null
  }

  async function closeEditor(
    editor: HTMLTextAreaElement,
    value: string | null,
    insertFrom = 0,
  ): Promise<boolean> {
    if (value === null) {
      editor.blur()
      return true
    }
    const cell = editor.closest<HTMLElement>('[role="gridcell"]')
    const byteCell = cell?.nextElementSibling as HTMLElement | null
    const beforeBytes = byteCell?.innerText?.match(/(\d[\d,]*)\s*Byte/i)
    const beforeCount = beforeBytes ? Number(beforeBytes[1].replace(/,/g, '')) : null
    const beforeTextBytes = new TextEncoder().encode(editor.value).length
    editor.focus()
    editor.setSelectionRange(insertFrom, editor.value.length)
    // NEIS eXBuilder6 listens to browser input, not an assigned textarea value.
    if (!editor.ownerDocument.execCommand('insertText', false, value.slice(insertFrom))) {
      editor.blur()
      return false
    }
    editor.blur()
    // Club grids include the club name in the byte count even for empty text.
    const expectedBytes =
      (beforeCount === null ? 0 : beforeCount - beforeTextBytes) +
      new TextEncoder().encode(value).length
    for (let attempt = 0; attempt < 10; attempt++) {
      await wait(100)
      const actual =
        cell?.querySelector<HTMLTextAreaElement>('textarea')?.value ?? cell?.innerText ?? ''
      const bytes = byteCell?.innerText?.match(/(\d[\d,]*)\s*Byte/i)
      if (actual === value && (!bytes || Number(bytes[1].replace(/,/g, '')) === expectedBytes)) {
        return true
      }
    }
    return false
  }

  async function nextRow(
    doc: Document,
    cell: HTMLElement,
    panelHost: HTMLElement,
  ): Promise<boolean> {
    const row = selectedRow(doc)
    const before = selectionMark(doc)
    const active = doc.activeElement
    const usable =
      active && active !== doc.body && active !== doc.documentElement && active !== panelHost
    pressKey(usable ? active : cell, 'Tab', 9)
    await wait(120)
    for (let i = 0; i < 8; i++) {
      await wait(i === 0 ? 350 : 200)
      const now = selectedRow(doc)
      if (now && (now !== row || selectionMark(doc) !== before)) return true
    }
    return false
  }

  function gridSurvey(doc: Document) {
    const row = selectedRow(doc)
    return {
      grids: doc.querySelectorAll('.cl-grid').length,
      rows: doc.querySelectorAll('.cl-grid-row').length,
      selectedRows: doc.querySelectorAll(SELECTED_ROW).length,
      selectedRowCells: row ? rowCells(row).length : 0,
      editors: doc.querySelectorAll(CELL_EDITOR).length,
      textareas: doc.querySelectorAll('textarea').length,
      frames: doc.querySelectorAll('iframe').length,
    }
  }

  async function fillGrid(
    students: RecordStudent[],
    options: {
      from: number
      checkNames: boolean
      whenFilled: 'append' | 'keep'
      orderGrid: HTMLElement | null
    },
    panelHost: HTMLElement,
    onProgress: (index: number, student: RecordStudent) => void,
  ) {
    let written = 0
    let passed = 0
    let duplicates = 0
    const kept: string[] = []
    const stopAt = (index: number, reason: string, message: string) => ({
      written,
      passed,
      duplicates,
      kept,
      next: index,
      stop: { reason, message },
    })

    if (options.orderGrid && !(await startOrder(options.orderGrid))) {
      return stopAt(0, 'no-row', '현재 표에서 첫 학생의 입력 칸을 선택하지 못했어요.')
    }
    for (let i = options.from; i < students.length; i++) {
      const student = students[i]
      if (isStopped()) return stopAt(i, 'stopped', `${who(i, student)} 앞에서 멈췄어요.`)
      onProgress(i, student)
      const row = selectedRow(options.orderGrid || document)
      if (!row) return stopAt(i, 'no-row', '나이스 표에서 선택된 학생 줄을 찾지 못했어요.')
      const position = options.orderGrid ? rowPosition(row) : null
      if (options.checkNames && !selectedRowHasName(document, student.name)) {
        return stopAt(
          i,
          'name',
          `선택된 줄이 ${who(i, student)}의 줄이 아니에요. 다른 학생의 칸에 넣지 않으려고 멈췄어요.`,
        )
      }
      const cell = textCell(row)
      if (!cell) return stopAt(i, 'no-editor', '선택된 줄에서 글을 넣을 칸을 찾지 못했어요.')
      const editor = await openEditor(document, cell)
      if (!editor) {
        return stopAt(i, 'no-editor', `${who(i, student)}의 칸이 입력 상태로 열리지 않았어요.`)
      }
      if (student.text) {
        const existing = editor.value.trimEnd()
        const incoming = student.text
        const append = options.whenFilled === 'append'
        const tail = existing.length - incoming.length
        if (
          append &&
          existing.endsWith(incoming) &&
          (tail === 0 || /\s/u.test(existing[tail - 1]))
        ) {
          await closeEditor(editor, null)
          duplicates += 1
        } else if (!append && existing.trimStart() && existing.trimStart() !== incoming) {
          await closeEditor(editor, null)
          kept.push(student.name || who(i, student))
        } else {
          const prefix = append ? existing : ''
          const value = prefix ? `${prefix} ${incoming}` : incoming
          if (editor.maxLength >= 0 && value.length > editor.maxLength) {
            editor.blur()
            return stopAt(
              i,
              'too-long',
              `${who(i, student)}의 글이 입력칸의 길이 제한을 넘어요. 보낼 글을 줄여 주세요.`,
            )
          }
          const confirmed = await closeEditor(editor, value, prefix.length)
          if (!confirmed) {
            return stopAt(
              i,
              'not-committed',
              `${who(i, student)}의 글이 나이스 입력칸에 남지 않아 멈췄어요.`,
            )
          }
          written += 1
        }
      } else {
        await closeEditor(editor, null)
        passed += 1
      }
      if (
        i < students.length - 1 &&
        options.checkNames &&
        students[i + 1].name &&
        pressStudentRow(document, students[i + 1].name)
      ) {
        await wait(180)
        if (selectedRowHasName(document, students[i + 1].name)) continue
      }
      if (
        i < students.length - 1 &&
        !(options.orderGrid
          ? await advanceOrder(options.orderGrid, row, position)
          : await nextRow(document, cell, panelHost))
      ) {
        return stopAt(
          i + 1,
          'stuck',
          `${who(i, student)}까지 넣었는데, 표가 다음 학생 줄로 넘어가지 않았어요.`,
        )
      }
    }
    return { written, passed, duplicates, kept, next: students.length, stop: null }
  }

  const panel = mountPanel()
  panel.setLabel('3/3 단계 · 입력 확인')

  const { students, mode, destination, orderTicket, autoConfirm } = args
  const subjectName =
    destination && 'subject' in destination && typeof destination.subject === 'string'
      ? destination.subject
      : ''
  const label = subjectName
    ? `${subjectName}${destination?.screen === 'semester' ? ' 평어' : ' 세특'}`
    : MODE_NAME[mode]
  const first = students[0]

  if (
    !orderTicket &&
    !selectedRow(document) &&
    first?.name &&
    pressStudentRow(document, first.name)
  ) {
    await wait(300)
  }

  const selected = selectedRow(document)
  const from = selected
    ? students.findIndex((s) => Boolean(s.name) && selectedRowHasName(document, s.name))
    : -1

  // Decide mode: matched by name vs orderGrid ([첫 줄부터 입력])
  let chosen:
    | { ok: true; from: number; checkNames: boolean; orderGrid: HTMLElement | null }
    | { ok: false; reason: string; cancelled?: boolean }

  if (orderTicket || !first?.name || from < 0) {
    const grids = orderTicket
      ? Array.from(document.querySelectorAll<HTMLElement>('[data-ttok-order-grid]')).filter(
          (g) => g.dataset.ttokOrderGrid === orderTicket,
        )
      : Array.from(document.querySelectorAll<HTMLElement>('.cl-grid')).filter((g) => {
          const row = orderedRows(g)[0]
          return Boolean(row && textCell(row))
        })
    const grid = grids.length === 1 ? grids[0] : null
    if (!grid) {
      panel.show(
        h('h2', {}, '입력할 학생 표를 확인해 주세요'),
        h('div', { class: 'note' }, '나이스 입력 화면을 연 뒤 똑딱생기부에서 다시 눌러 주세요.'),
      )
      return {
        ok: false,
        written: 0,
        passed: 0,
        duplicates: 0,
        kept: [],
        next: 0,
        stop: { reason: 'no-grid', message: '입력할 학생 표를 찾지 못했어요.' },
        diagnostic: { code: 'no-grid', grid: gridSurvey(document) },
      }
    }
    if (autoConfirm) {
      chosen = { ok: true, from: 0, checkNames: false, orderGrid: grid }
    } else {
      chosen = await new Promise((resolve) => {
        let settled = false
        const finish = (
          value:
            | { ok: true; from: number; checkNames: boolean; orderGrid: HTMLElement | null }
            | { ok: false; reason: string; cancelled?: boolean },
        ) => {
          if (settled) return
          settled = true
          panel.setOnClose(null)
          clearInterval(pollStop)
          resolve(value)
        }
        const pollStop = setInterval(() => {
          if (isStopped()) {
            finish({ ok: false, reason: '나이스 전송을 취소했어요.', cancelled: true })
          }
        }, 200)
        panel.setOnClose(() =>
          finish({ ok: false, reason: '나이스 전송을 취소했어요.', cancelled: true }),
        )
        panel.show(
          h('h2', {}, '첫 번째 학생부터 차례대로 넣을까요?'),
          h(
            'div',
            { class: 'note' },
            `학생 순서를 한 번 확인해 주세요. ${label} ${students.length}명분을 표의 첫 줄부터 차례대로 채워 넣습니다.${
              mode === 'subject' ? ' 이미 써 둔 글이 있으면 뒤에 한 칸 띄워 이어 씁니다.' : ''
            } 넣는 동안 마우스와 키보드를 잠깐만 놓아 주세요.`,
          ),
          h(
            'div',
            { class: 'row' },
            h(
              'button',
              {
                class: 'btn primary',
                type: 'button',
                'data-ttok-action': 'start-first-row',
                onclick: () => finish({ ok: true, from: 0, checkNames: false, orderGrid: grid }),
              },
              '첫 줄부터 입력',
            ),
            selected && grid.contains(selected) && from < 0
              ? h(
                  'button',
                  {
                    class: 'btn',
                    type: 'button',
                    'data-ttok-action': 'start-current-row',
                    onclick: () =>
                      finish({ ok: true, from: 0, checkNames: false, orderGrid: null }),
                  },
                  '이름 확인 없이 이 줄부터 넣기',
                )
              : null,
            h(
              'button',
              {
                class: 'btn',
                type: 'button',
                'data-ttok-action': 'cancel',
                onclick: () =>
                  finish({ ok: false, reason: '나이스 전송을 취소했어요.', cancelled: true }),
              },
              '취소',
            ),
          ),
        )
      })
    }
  } else {
    const count = students.slice(from).filter((s) => s.text).length
    if (autoConfirm) {
      chosen = { ok: true, from, checkNames: true, orderGrid: null }
    } else {
      chosen = await new Promise((resolve) => {
        let settled = false
        const finish = (
          value:
            | { ok: true; from: number; checkNames: boolean; orderGrid: HTMLElement | null }
            | { ok: false; reason: string; cancelled?: boolean },
        ) => {
          if (settled) return
          settled = true
          panel.setOnClose(null)
          clearInterval(pollStop)
          resolve(value)
        }
        const pollStop = setInterval(() => {
          if (isStopped()) {
            finish({ ok: false, reason: '나이스 전송을 취소했어요.', cancelled: true })
          }
        }, 200)
        panel.setOnClose(() =>
          finish({ ok: false, reason: '나이스 전송을 취소했어요.', cancelled: true }),
        )
        panel.show(
          h('h2', {}, '여기에 바로 채워 넣을까요?'),
          h(
            'div',
            { class: 'note' },
            `${label} ${count}명을 ${who(from, students[from])}부터 차례대로 채워요.${
              mode === 'subject' ? ' 이미 써 둔 글이 있으면 뒤에 한 칸 띄워 이어 씁니다.' : ''
            } 넣는 동안 마우스와 키보드를 잠깐만 놓아 주세요. 저장은 다 들어간 뒤 직접 눌러 주시면 됩니다.`,
          ),
          h(
            'div',
            { class: 'row' },
            h(
              'button',
              {
                class: 'btn primary',
                type: 'button',
                'data-ttok-action': 'confirm-fill',
                onclick: () => finish({ ok: true, from, checkNames: true, orderGrid: null }),
              },
              '입력 시작',
            ),
            h(
              'button',
              {
                class: 'btn',
                type: 'button',
                'data-ttok-action': 'cancel',
                onclick: () =>
                  finish({ ok: false, reason: '나이스 전송을 취소했어요.', cancelled: true }),
              },
              '취소',
            ),
          ),
        )
      })
    }
  }

  if (!chosen.ok) {
    panel.hide()
    return {
      ok: false,
      cancelled: chosen.cancelled,
      written: 0,
      passed: 0,
      duplicates: 0,
      kept: [],
      next: 0,
      stop: { reason: chosen.cancelled ? 'cancelled' : 'rejected', message: chosen.reason },
      diagnostic: { code: chosen.cancelled ? 'cancelled' : 'rejected', grid: gridSurvey(document) },
    }
  }

  panel.setLabel('3/3 단계 · 채우는 중')
  const status = h('p', {}, '입력 준비 중')
  panel.show(
    h('h2', {}, '학생 글을 차례대로 채우고 있어요'),
    status,
    h(
      'div',
      { class: 'row' },
      h(
        'button',
        {
          class: 'btn',
          type: 'button',
          onclick: () => {
            ;(globalThis as Record<string, unknown>).__ttokSaenggibuStop = true
          },
        },
        '멈추기',
      ),
    ),
  )

  const append = mode === 'subject'
  const result = await fillGrid(
    students,
    {
      from: chosen.from,
      checkNames: chosen.checkNames,
      whenFilled: append ? 'append' : 'keep',
      orderGrid: chosen.orderGrid,
    },
    panel.host,
    (i, student) => {
      status.textContent = `${i + 1} / ${students.length}${student.name ? ` · ${student.name}` : ''}`
    },
  )

  const counts =
    `입력 ${result.written}명` +
    (result.duplicates ? ` · 끝에 같은 글이 있어 건너뜀 ${result.duplicates}명` : '') +
    (result.passed ? ` · 글 없는 학생 ${result.passed}명 건너뜀` : '') +
    '.'
  const keptNode = result.kept.length
    ? h(
        'div',
        { class: 'warn' },
        `이미 다른 기록이 있어 그대로 둔 학생 ${result.kept.length}명: ${result.kept.join(', ')}`,
      )
    : null

  if (!result.stop) {
    panel.setLabel('완료')
    panel.show(
      h('h2', {}, '모두 채웠어요!'),
      h(
        'div',
        { class: 'done' },
        `${counts} 내용을 한 번 훑어보신 뒤, 나이스 화면의 [저장] 버튼을 직접 눌러 주세요.`,
      ),
      keptNode,
      h(
        'div',
        { class: 'row' },
        h('button', { class: 'btn primary', type: 'button', onclick: () => panel.hide() }, '확인'),
      ),
    )
    return {
      ok: true,
      ...result,
      diagnostic: {
        code: 'complete',
        written: result.written,
        passed: result.passed,
        kept: result.kept.length,
        grid: gridSurvey(document),
      },
    }
  }

  const nextStudent = students[result.next]
  panel.show(
    h('h2', {}, '입력을 멈췄어요'),
    h('div', { class: 'warn' }, result.stop.message),
    h('p', {}, counts),
    keptNode,
    nextStudent
      ? h(
          'div',
          { class: 'note' },
          `이어서 넣으려면 나이스 표에서 ${who(result.next, nextStudent)} 줄을 누른 뒤 똑딱생기부에서 다시 [나이스로 보내기]를 눌러 주세요.`,
        )
      : null,
  )
  return {
    ok: false,
    cancelled: result.stop.reason === 'stopped',
    ...result,
    diagnostic: {
      code: result.stop.reason,
      written: result.written,
      passed: result.passed,
      kept: result.kept.length,
      grid: gridSurvey(document),
    },
  }
}
