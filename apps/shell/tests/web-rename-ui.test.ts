/** @vitest-environment jsdom */
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { it, vi, expect } from 'vitest'
import { TtokRename } from '../src/renderer/src/rename-web/TtokRename'
import { askRenameAi } from '../src/renderer/src/rename-web/rename-ai'
vi.mock('../src/renderer/src/rename-web/rename-ai', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/renderer/src/rename-web/rename-ai')>()),
  askRenameAi: vi.fn(),
}))

it('prevents saving incomplete results, keeps edits on retry and resets switched examples', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  const host = document.createElement('div')
  document.body.append(host)
  const root = createRoot(host)
  const get = (sel: string) => host.querySelector<HTMLInputElement>(sel)!
  const type = (el: HTMLInputElement, value: string) =>
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(el, value)
      el.dispatchEvent(new Event('input', { bubbles: true }))
    })
  const click = async (sel: string) => {
    await act(async () => {
      get(sel).click()
    })
  }
  try {
    await act(async () => {
      root.render(createElement(TtokRename, { backLabel: 'back', onBack: () => {} }))
    })
    const picker = get('input[type=file]')
    Object.defineProperty(picker, 'files', {
      value: Array.from({ length: 4 }, (_, i) => new File(['x'], `${i}.pdf`)),
    })
    await act(async () => {
      picker.dispatchEvent(new Event('change', { bubbles: true }))
    })
    const first = get('.tr-answer input')
    type(first, 'first')
    type(get('.tr-answer:nth-child(2) input'), 'second')
    await click('.tr-row-x')
    expect(first.value).toBe('')
    type(first, 'again')
    const select = host.querySelector('select')!
    act(() => {
      select.value = select.options[2].value
      select.dispatchEvent(new Event('change', { bubbles: true }))
    })
    expect(first.value).toBe('')
    type(first, 'again')
    vi.mocked(askRenameAi).mockResolvedValue({ mode: 'mapping', summary: '', items: [] })
    await click('.tr-ask-foot .tr-btn')
    const save = get('.is-after .tr-btn')
    expect(save.disabled).toBe(true)
    await click('.tr-filter')
    expect(host.querySelectorAll('.is-before li')).toHaveLength(1)
    await click('.tr-keep')
    expect(save.disabled).toBe(false)
    type(get('.is-after input'), 'manual')
    await click('.tr-ask-foot .tr-btn')
    expect(get('.is-after input').value).toBe('manual')
    expect(save.disabled).toBe(false)
    type(first, 'changed')
    expect(save.disabled).toBe(true)
  } finally {
    act(() => root.unmount())
    host.remove()
    vi.unstubAllGlobals()
  }
})
