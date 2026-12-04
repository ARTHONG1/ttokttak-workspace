/**
 * 화면 구조 기록: what the open NEIS or 업무포털 page is made of, written to a file the teacher
 * sends back so the menu names and the sign-in box can follow the real screen. It keeps menu and
 * button names, the kinds of input boxes (never what is typed in them), each table's column
 * names and row count (never a cell), and the last way the extension tried through NEIS.
 * Names with 님 (the signed-in teacher's own name in the top bar) are left out.
 */

/** runs in each frame of the page (serialized: nothing from outside) */
export function recordScreen() {
  const short = (s: unknown, max = 40): string =>
    String(s ?? '')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, max)
  const visible = (el: Element): boolean => el.getClientRects().length > 0
  const inTable = (el: Element): boolean =>
    Boolean(el.closest('.cl-grid-row,[role=row],[role=gridcell],tbody'))
  const portal = location.hostname.endsWith('.eduptl.kr')
  const controls =
    'a,button,[role=tab],[role=menuitem],[role=treeitem],[role=button],.cl-menu-item,.cl-tree-item,.cl-tabfolder-header,.cl-button'
  const menus: Record<string, unknown>[] = []
  // the 업무포털's front page lists 결재 and mail with people's names: only its sign-in is kept
  if (!portal) {
    for (const el of Array.from(document.querySelectorAll<HTMLElement>(controls))) {
      if (menus.length >= 800) break
      if (inTable(el)) continue
      const text = short(el.getAttribute('aria-label') || el.textContent)
      if (!text || text.length > 30 || text.includes('님')) continue
      // the deepest control that still holds just this name
      if (
        Array.from(el.querySelectorAll(controls)).some(
          (child) => short(child.getAttribute('aria-label') || child.textContent) === text,
        )
      )
        continue
      menus.push({
        text,
        tag: el.tagName.toLowerCase(),
        cls: short(el.getAttribute('class'), 80),
        role: el.getAttribute('role') ?? undefined,
        expanded: el.getAttribute('aria-expanded') ?? undefined,
        level: el.getAttribute('aria-level') ?? undefined,
        visible: visible(el),
      })
    }
  }
  const inputs = Array.from(document.querySelectorAll<HTMLInputElement>('input,textarea,select'))
    .filter((el) => !inTable(el) && !(el instanceof HTMLInputElement && el.type === 'hidden'))
    .slice(0, 80)
    .map((el) => ({
      tag: el.tagName.toLowerCase(),
      type: el instanceof HTMLInputElement ? el.type : undefined,
      name: short(el.name),
      id: short(el.id),
      label: short(el.getAttribute('aria-label') || el.getAttribute('placeholder') || el.title),
      autocomplete: el.getAttribute('autocomplete') ?? undefined,
      inForm: Boolean(el.form),
      visible: visible(el),
    }))
  const buttons = portal
    ? Array.from(
        document.querySelectorAll<HTMLElement>(
          'button,input[type=submit],input[type=button],[role=button]',
        ),
      )
        .filter(visible)
        .slice(0, 60)
        .map((el) => short((el as HTMLInputElement).value || el.textContent, 20))
        .filter((t) => t && !t.includes('님'))
    : undefined
  const grids = Array.from(document.querySelectorAll('.cl-grid'))
    .slice(0, 10)
    .map((grid) => ({
      headers: Array.from(
        grid.querySelectorAll('[role=columnheader],.cl-grid-header .cl-grid-cell'),
      )
        .slice(0, 30)
        .map((cell) => short(cell.textContent, 20)),
      rows: grid.querySelectorAll('.cl-grid-row').length,
      selected: grid.querySelectorAll('.cl-grid-row.cl-selected').length,
    }))
  const headings = Array.from(
    document.querySelectorAll('h1,h2,h3,[role=heading],.cl-tabfolder-header,[role=tab]'),
  )
    .filter((el) => visible(el) && !inTable(el))
    .map((el) => short(el.textContent, 30))
    .filter((t) => t && !t.includes('님'))
    .slice(0, 40)
  return {
    page: location.host + location.pathname,
    top: window.top === window,
    title: short(document.title, 80),
    headings,
    menus,
    buttons,
    inputs,
    grids,
    dialogs: document.querySelectorAll('[role=dialog],.cl-dialog,.cl-popup').length,
  }
}
