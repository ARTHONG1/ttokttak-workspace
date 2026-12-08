/**
 * 0.13.9 크롬 확장(page-main.js)에서 현장 검증된 나이스 표 입력기 · 우측 하단 안내 패널.
 *
 * 중요: frame.evaluate()로 브라우저에 직렬화되는 함수(showStatusPanel0135, readStopFlag0135,
 * setStopFlag0135, runRecordInFrame0135)는 외부 클로저/모듈 변수 없이
 * 자체 완결(self-contained) 형태여야 한다.
 */
import type { RecordDestination } from '@genoffice/school-transfer'
import type { RecordMode, RecordStudent } from '../../shared/record-package'

export interface FillFrameArgs0135 {
  mode: RecordMode
  students: RecordStudent[]
  destination?: RecordDestination
  orderTicket?: string
  /** 하위 호환용 옵션 (0.13.9부터는 확인 대기 없이 표 첫 줄부터 즉시 입력). */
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
 * 최상위 프레임 우측 하단에 Shadow DOM 상태 패널을 표시한다.
 * text가 빈 문자열이면 패널을 숨긴다. [멈추기]를 누르면 window.__ttokSaenggibuStop = true를 설정한다.
 */
export function showStatusPanel0135(args: {
  text: string
  tone?: 'note' | 'warn' | 'done'
  stoppable?: boolean
  label?: string
}): void {
  const hostName = location.hostname.toLowerCase()
  if (
    hostName !== 'open.neis.go.kr' &&
    (hostName === 'neis.go.kr' || hostName.endsWith('.neis.go.kr'))
  ) {
    for (const old of Array.from(document.querySelectorAll('#ttok-edufine-host'))) {
      if (old.shadowRoot?.querySelector('.panel[aria-label="똑딱작업실"]')) old.remove()
    }
  }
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
 * 0.13.9 page-main.js (sites/neis/grid.ts + features/neis-record/fill.ts + run.ts) 1:1 이식.
 * 나이스 표가 들어 있는 프레임 안에서 직접 실행되며,
 * - 확인 대기 팝업 없이 표 첫 줄부터 즉시 순서대로 자동 입력(firstOrderRow / nextOrderRow)
 * - 0x0 템플릿 행·aria-hidden 행 제외(orderedRows) + 스크롤 오프셋 기반 리드로우 추적(rowPosition)
 * - 성명 셀 클릭 → 입력칸 클릭/F2 에디터 활성화(activateStudentEditor)
 * - columnCells + aria-label + 가시 textarea 4단계 입력칸 탐색(textCell) + elementFromPoint 히트 클릭
 * - execCommand('insertText') + 리드로우 안전 resolveCell 기반 옆 칸 Byte 증가량 검증(closeEditor)
 * - 교과 세특 이어쓰기(append) + 중복 문장 건너뛰기 / 행발·창체 기존 글 보존(kept)
 * 를 모두 수행한다.
 */
export async function runRecordInFrame0135(args: FillFrameArgs0135): Promise<FillFrameOutcome0135> {
  const SELECTED_ROW = '.cl-grid-row.cl-selected,.cl-grid-row[aria-selected=true]'
  const ROW_CELL = 'div[role="gridcell"]'
  const CELL_EDITOR = 'textarea.cl-text'
  const wait = (ms: number) => new Promise<void>((r) => setTimeout(r, ms))
  const cleanHeader = (s: string | null | undefined) => (s ?? '').replace(/[△▲▽▼↕↑↓\s·ㆍ･∙]/g, '')
  const who = (index: number, student: RecordStudent) =>
    `${index + 1}번째 학생${student.name ? `(${student.name})` : ''}`
  const isNeisHost = (hostname: string) => {
    const host = hostname.toLowerCase()
    if (host === 'open.neis.go.kr') return false
    return host === 'neis.go.kr' || host.endsWith('.neis.go.kr')
  }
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
    if (isNeisHost(location.hostname)) {
      for (const old of Array.from(document.querySelectorAll('#ttok-edufine-host'))) {
        if (old.shadowRoot?.querySelector('.panel[aria-label="똑딱작업실"]')) old.remove()
      }
    }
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

  function columnCells(row: HTMLElement, headerPattern: RegExp): HTMLElement[] {
    const grid = row.closest('.cl-grid')
    if (!grid) return []
    const headers = Array.from(
      grid.querySelectorAll<HTMLElement>('[role=columnheader],.cl-grid-header .cl-grid-cell'),
    ).filter(
      (header) =>
        header.closest('.cl-grid') === grid &&
        header.getBoundingClientRect().width > 0 &&
        headerPattern.test(cleanHeader(header.innerText)),
    )
    const cells = rowCells(row)
    return [
      ...new Set(
        headers.flatMap((header) => {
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
        }),
      ),
    ]
  }

  function studentCell(row: HTMLElement): HTMLElement | null {
    // NEIS labels each data cell with its row and column, even without a column index.
    const byLabel = rowCells(row).filter((cell) =>
      /^(?:\d+\s*행\s*)?(?:성명|학생명|이름)(?:\s|$)/.test(cell.getAttribute('aria-label') || ''),
    )
    if (byLabel.length === 1) return byLabel[0]
    const byHeader = columnCells(row, /^(?:성명|학생명|이름)$/)
    return byHeader.length === 1 ? byHeader[0] : null
  }

  function textCell(row: HTMLElement): HTMLElement | null {
    const candidates = columnCells(row, /(?:종합의견|특기사항)$/)
    if (candidates.length === 1) return candidates[0]
    const byLabel = rowCells(row).filter((cell) =>
      /^(?:\d+\s*행\s*)?(?:마지막\s*열\s*)?(?:학기말\s*종합의견|행동특성\s*및\s*종합의견|(?:세부능력\s*및\s*|진로활동\s*|동아리활동\s*|자율[^\s]*\s*)?특기사항)(?:\s|$)/.test(
        cell.getAttribute('aria-label') || '',
      ),
    )
    if (byLabel.length === 1) return byLabel[0]
    const editable = candidates.filter((cell) =>
      Boolean(cell.querySelector('textarea')?.getClientRects().length),
    )
    if (editable.length === 1) return editable[0]
    return candidates.find((cell) => cell.contains(row.ownerDocument.activeElement)) ?? null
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
    const hit = doc.elementFromPoint(at.clientX, at.clientY)
    const target = hit && cell.contains(hit) ? hit : cell
    target.dispatchEvent(new PointerEvent('pointerdown', at))
    target.dispatchEvent(new MouseEvent('mousedown', at))
    target.dispatchEvent(new PointerEvent('pointerup', at))
    target.dispatchEvent(new MouseEvent('mouseup', at))
    target.dispatchEvent(new MouseEvent('click', at))
    return true
  }

  function orderedRows(grid: HTMLElement): HTMLElement[] {
    return Array.from(grid.querySelectorAll<HTMLElement>('.cl-grid-row'))
      .filter((row) => {
        const box = row.getBoundingClientRect()
        // The layout template has gridcells and a DOMRect, but its row is 0 x 0.
        return (
          box.width > 0 &&
          box.height > 0 &&
          row.closest('.cl-grid') === grid &&
          !row.closest('[aria-hidden=true],.cl-grid-header') &&
          !row.querySelector('[role=columnheader]') &&
          Boolean(row.querySelector(ROW_CELL))
        )
      })
      .sort((a, b) => a.getBoundingClientRect().top - b.getBoundingClientRect().top)
  }

  function rowPosition(grid: HTMLElement, row: HTMLElement): string {
    const index = row.getAttribute('data-rowindex') ?? row.getAttribute('aria-rowindex')
    if (index !== null) return 'row:' + index
    // A redraw can replace rows without exposing a row index. Track the row's
    // vertical offset in the scrollable grid, independent of student labels.
    let offset = row.getBoundingClientRect().top - grid.getBoundingClientRect().top
    for (let box = row.parentElement; box; box = box.parentElement) {
      offset += box.scrollTop
      if (box === grid) break
    }
    return 'top:' + Math.round(offset)
  }

  function currentOrderRow(
    grid: HTMLElement,
    row: HTMLElement | null,
    position: string,
  ): HTMLElement | null {
    if (!grid.isConnected) return null
    if (row && grid.contains(row) && rowPosition(grid, row) === position) return row
    const matches = orderedRows(grid).filter(
      (candidate) => rowPosition(grid, candidate) === position,
    )
    return matches.length === 1 ? matches[0] : null
  }

  async function firstOrderRow(grid: HTMLElement): Promise<HTMLElement | null> {
    const first = orderedRows(grid)[0]
    if (!first) return null
    for (let box = first.parentElement; box; box = box.parentElement) {
      if (box.scrollTop) box.scrollTop = 0
      if (box === grid) break
    }
    await wait(180)
    return orderedRows(grid)[0] ?? null
  }

  async function nextOrderRow(
    grid: HTMLElement,
    row: HTMLElement,
    position: string,
  ): Promise<HTMLElement | null> {
    const following = () => {
      const rows = orderedRows(grid)
      const current = currentOrderRow(grid, row, position)
      const at = current ? rows.indexOf(current) : -1
      return at >= 0 ? (rows[at + 1] ?? null) : null
    }
    let next = following()
    if (!next) {
      const current = currentOrderRow(grid, row, position)
      if (!current) return null
      current.scrollIntoView({ block: 'start', inline: 'nearest' })
      await wait(180)
      next = following()
    }
    return next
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

  async function activateStudentEditor(
    grid: HTMLElement,
    row: HTMLElement,
    position: string,
    resolveCell: () => HTMLElement | null,
  ): Promise<HTMLTextAreaElement | null> {
    const current = () => currentOrderRow(grid, row, position)
    const liveRow = current()
    const name = liveRow && studentCell(liveRow)
    if (
      name &&
      !name.querySelector('a,button,input,textarea,[role=link],[role=button],[role=checkbox]')
    ) {
      const label = name.firstElementChild as HTMLElement | null
      const target = label && label.getBoundingClientRect().height > 0 ? label : name
      pressGridCell(name.ownerDocument, target)
      await wait(180)
    }
    let clicked: HTMLElement | null = null
    let focused: HTMLElement | null = null
    for (let attempt = 0; attempt < 40 && !isStopped(); attempt++) {
      const cell = resolveCell()
      if (cell) {
        const editor = cell.querySelector<HTMLTextAreaElement>('textarea')
        const selected = selectedRow(grid)
        if (
          editor &&
          !editor.readOnly &&
          !editor.disabled &&
          editor.getBoundingClientRect().height > 0 &&
          (!selected || selected === current())
        ) {
          return editor
        }
        if (clicked !== cell) {
          pressGridCell(cell.ownerDocument, cell)
          clicked = cell
        } else if (focused !== cell) {
          cell.focus()
          pressKey(cell, 'F2', 113)
          focused = cell
        }
      }
      await wait(50)
    }
    return null
  }

  async function closeEditor(
    editor: HTMLTextAreaElement,
    value: string | null,
    insertFrom = 0,
    resolveCell?: () => HTMLElement | null,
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
      const liveCell = resolveCell ? resolveCell() : cell
      if (!liveCell) continue
      const actual =
        liveCell.querySelector<HTMLTextAreaElement>('textarea')?.value ?? liveCell.innerText
      const bytes = (liveCell.nextElementSibling as HTMLElement | null)?.innerText?.match(
        /(\d[\d,]*)\s*Byte/i,
      )
      if (actual === value && (!bytes || Number(bytes[1].replace(/,/g, '')) === expectedBytes)) {
        return true
      }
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
    grid: HTMLElement,
    students: RecordStudent[],
    append: boolean,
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

    let row = await firstOrderRow(grid)
    for (let i = 0; i < students.length; i++) {
      const student = students[i]
      if (isStopped()) return stopAt(i, 'stopped', `${who(i, student)} 앞에서 멈췄어요.`)
      onProgress(i, student)
      if (!row) return stopAt(i, 'no-row', '학생 표에서 입력할 줄을 찾지 못했어요.')
      const position = rowPosition(grid, row)
      const resolveCell = () => {
        const current = currentOrderRow(grid, row, position)
        return current ? textCell(current) : null
      }
      row.scrollIntoView({ block: 'nearest', inline: 'nearest' })
      await wait(40)
      const editor = await activateStudentEditor(grid, row, position, resolveCell)
      if (isStopped()) return stopAt(i, 'stopped', `${who(i, student)} 앞에서 멈췄어요.`)
      if (!editor || !resolveCell()?.contains(editor)) {
        return stopAt(i, 'no-editor', `${who(i, student)} 줄에서 기록 입력칸이 열리지 않았어요.`)
      }
      if (student.text) {
        const existing = editor.value.trimEnd()
        const incoming = student.text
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
          const confirmed = await closeEditor(editor, value, prefix.length, resolveCell)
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
      if (i + 1 === students.length) break
      row = await nextOrderRow(grid, row, position)
      if (!row) {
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
  const { students, mode, orderTicket } = args
  const grids = orderTicket
    ? Array.from(document.querySelectorAll<HTMLElement>('[data-ttok-order-grid]')).filter(
        (g) => g.dataset.ttokOrderGrid === orderTicket,
      )
    : Array.from(document.querySelectorAll<HTMLElement>('.cl-grid')).filter((g) => {
        const first = orderedRows(g)[0]
        return Boolean(first && textCell(first))
      })

  if (grids.length !== 1) {
    panel.setLabel('안내')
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

  panel.setLabel('3/3 단계 · 채우는 중')
  panel.setOnClose(() => {
    ;(globalThis as Record<string, unknown>).__ttokSaenggibuStop = true
  })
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
          'data-ttok-action': 'stop',
          onclick: () => {
            ;(globalThis as Record<string, unknown>).__ttokSaenggibuStop = true
          },
        },
        '멈추기',
      ),
    ),
  )

  const result = await fillGrid(grids[0], students, mode === 'subject', (i, student) => {
    status.textContent = `${i + 1} / ${students.length}${student.name ? ` · ${student.name}` : ''}`
  })
  panel.setOnClose(null)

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
  panel.setLabel('멈춤')
  panel.show(
    h('h2', {}, '입력을 멈췄어요'),
    h('div', { class: 'warn' }, result.stop.message),
    h('p', {}, counts),
    keptNode,
    nextStudent
      ? h(
          'div',
          { class: 'note' },
          `다음 입력 대상은 ${who(result.next, nextStudent)}입니다. 다시 보내면 표의 첫 줄부터 확인합니다.`,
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
