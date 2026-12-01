/** @vitest-environment jsdom */
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, expect, it, vi } from 'vitest'
import { TabBar } from '../src/renderer/src/TabBar'
import { GO_HOME_EVENT } from '../src/renderer/src/desktop-start'

globalThis.IS_REACT_ACT_ENVIRONMENT = true
// the strip scrolls the active tab into view; jsdom has no layout to scroll
Element.prototype.scrollIntoView = () => {}
let clean: (() => void) | undefined
afterEach(() => {
  clean?.()
  delete document.documentElement.dataset.edition
})

it.each(['web', 'desktop'])(
  'the home tab returns to the first screen only when pressed again in %s',
  async (edition) => {
    document.documentElement.dataset.edition = edition
    const homeTab = (active: boolean) => [
      { id: 'home', kind: 'home', title: '똑딱작업실', closable: false, active },
    ]
    const activate = vi.fn(async () => {})
    let showTabs: (tabs: ReturnType<typeof homeTab>) => void = () => {}
    Object.assign(window, {
      aiOffice: { browse: async () => {} },
      aiOfficeTabs: {
        list: async () => homeTab(false),
        activate,
        onChanged: (listener: typeof showTabs) => {
          showTabs = listener
          return () => {}
        },
        onSplitHint: () => () => {},
      },
    })
    const goHome = vi.fn()
    window.addEventListener(GO_HOME_EVENT, goHome)
    const host = document.createElement('div')
    document.body.append(host)
    const root = createRoot(host)
    clean = () => {
      window.removeEventListener(GO_HOME_EVENT, goHome)
      act(() => root.unmount())
      host.remove()
    }
    await act(async () => root.render(createElement(TabBar, { split: null })))
    expect(host.querySelector('[data-testid="tab-open-file"]')).toBeNull()
    const press = () =>
      host
        .querySelector('.tab-item.tab-home')!
        .dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, button: 0 }))

    // from another tab: the home comes forward as it was left
    await act(async () => press())
    expect(activate).toHaveBeenCalledWith('home')
    expect(goHome).not.toHaveBeenCalled()

    await act(async () => showTabs(homeTab(true)))
    await act(async () => press())
    expect(goHome).toHaveBeenCalledOnce()
  },
)
