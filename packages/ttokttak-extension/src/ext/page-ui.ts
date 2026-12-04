/**
 * The 똑딱작업실 panel drawn over a work site page while a send from the popup runs: how it
 * goes and how it ended, in a shadow root, so neither side's styles leak into the other.
 */
type Child = Node | string | null | undefined | false

export function h(
  tag: string,
  props: Record<string, unknown> = {},
  ...children: Child[]
): HTMLElement {
  const el = document.createElement(tag)
  for (const [k, v] of Object.entries(props)) {
    if (v === undefined || v === null || v === false) continue
    if (k.startsWith('on') && typeof v === 'function')
      el.addEventListener(k.slice(2), v as EventListener)
    else if (k === 'class') el.className = String(v)
    else if (k in el) (el as unknown as Record<string, unknown>)[k] = v
    else el.setAttribute(k, String(v))
  }
  for (const c of children) if (c !== null && c !== undefined && c !== false) el.append(c)
  return el
}

const STYLE = String.raw`
:host { all: initial; }
* { box-sizing: border-box; font-family: 'Pretendard', 'Apple SD Gothic Neo', 'Malgun Gothic', sans-serif; }
.panel { position: fixed; right: 20px; bottom: 20px; z-index: 2147483647; width: 420px; max-height: 76vh; overflow: auto;
  background: #fff; color: #1d2433; border-radius: 14px; box-shadow: 0 12px 40px rgba(20, 30, 60, .25); padding: 18px; font-size: 13px; }
.panel h2 { margin: 0 0 4px; font-size: 16px; }
.sub { color: #667085; margin: 0 0 12px; }
.row { display: flex; gap: 8px; flex-wrap: wrap; margin: 10px 0; }
button.btn { border: 1px solid #d0d5dd; background: #fff; border-radius: 8px; padding: 8px 12px; font-size: 13px; cursor: pointer; }
button.primary { background: #2f6bff; border-color: #2f6bff; color: #fff; font-weight: 700; }
button:disabled { opacity: .45; cursor: not-allowed; }
textarea { width: 100%; height: 70px; border: 1px dashed #98a2b3; border-radius: 8px; padding: 8px; font-size: 12px; resize: none; }
table { width: 100%; border-collapse: collapse; margin: 8px 0; }
td, th { border-bottom: 1px solid #eaecf0; padding: 5px 4px; text-align: left; font-size: 12px; }
td.num, th.num { text-align: right; }
.ok { color: #067647; } .bad { color: #b42318; } .na { color: #98a2b3; }
.note { background: #f5f8ff; border-radius: 8px; padding: 8px 10px; margin: 8px 0; }
.warn { background: #fff4ed; color: #b93815; border-radius: 8px; padding: 8px 10px; margin: 8px 0; }
.err { background: #fef3f2; color: #b42318; border-radius: 8px; padding: 8px 10px; margin: 8px 0; }
.done { background: #ecfdf3; color: #067647; border-radius: 8px; padding: 8px 10px; margin: 8px 0; }
.close { float: right; border: 0; background: none; font-size: 18px; cursor: pointer; color: #667085; }
.crumb { margin: 0 0 6px; color: #2f6bff; font-size: 12px; font-weight: 700; }
details { margin-top: 12px; border-top: 1px solid #eaecf0; padding-top: 8px; }
summary { cursor: pointer; color: #667085; font-size: 12px; }
details textarea { margin-top: 8px; }
`

export interface Panel {
  show(...content: Child[]): void
  hide(): void
  /** true while the panel is on screen */
  isOpen(): boolean
  /** how many times show() ran: something waiting on one screen stops once another is shown */
  readonly shown: number
  /** the small line at the top: 똑딱작업실, or 똑딱작업실 · the open task */
  setLabel(label: string): void
  root: ShadowRoot
}

export function mountPanel(): Panel {
  const host = h('div', { id: 'ttok-edufine-host' })
  const root = host.attachShadow({ mode: 'open' })
  root.append(h('style', {}, STYLE))
  const panel = h('div', {
    class: 'panel',
    hidden: true,
    role: 'dialog',
    'aria-label': '똑딱작업실',
  })
  root.append(panel)
  document.documentElement.append(host)
  let shown = 0
  let label = '똑딱작업실'
  return {
    root,
    get shown() {
      return shown
    },
    setLabel(l: string) {
      label = l
    },
    show(...content: Child[]) {
      shown++
      panel.replaceChildren(
        h(
          'button',
          {
            class: 'close',
            type: 'button',
            'aria-label': '닫기',
            onclick: () => {
              panel.hidden = true
            },
          },
          '×',
        ),
        h('div', { class: 'crumb' }, label),
        ...(content.filter(Boolean) as Node[]),
      )
      panel.hidden = false
    },
    hide() {
      panel.hidden = true
    },
    isOpen() {
      return !panel.hidden
    },
  }
}

export const won = (n: number): string => n.toLocaleString('ko-KR') + '원'
