/** @vitest-environment jsdom */
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { SchoolRecord } from '../src/renderer/src/record/SchoolRecord'

const transfer = vi.hoisted(() => vi.fn())
vi.mock('../src/renderer/src/record/record-send', async (original) => ({
  ...(await original<object>()),
  sendRecord: transfer,
}))

globalThis.IS_REACT_ACT_ENVIRONMENT = true
let cleanup: (() => void) | undefined
afterEach(() => {
  cleanup?.()
  cleanup = undefined
  localStorage.clear()
  vi.unstubAllGlobals()
  transfer.mockReset()
})

async function value(root: ParentNode, selector: string, text: string) {
  const field = root.querySelector<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>(
    selector,
  )!
  expect(field).toBeTruthy()
  const setter = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(field), 'value')!.set!
  await act(async () => {
    setter.call(field, text)
    field.dispatchEvent(
      new Event(field instanceof HTMLSelectElement ? 'change' : 'input', { bubbles: true }),
    )
  })
}
async function click(root: ParentNode, selector: string) {
  const button = root.querySelector<HTMLElement>(selector)!
  expect(button).toBeTruthy()
  await act(async () => button.click())
}

describe('데스크톱 나이스 전송 준비', () => {
  it.each([
    ['subject', '평어'],
    ['behavior', '행발'],
    ['activity', '창체'],
  ])('%s에서 %s 자료를 확인한다', async (mode, heading) => {
    let progressListener:
      ((event: { requestId: string; stage: string; hint?: string }) => void) | undefined
    let finish!: (response: { ok: false; message: string }) => void
    const start = vi.fn(
      (_feature: string, _text: string, _id: string) =>
        new Promise<{ ok: false; message: string }>((resolve) => {
          finish = resolve
        }),
    )
    const unsubscribe = vi.fn()
    const subscribe = vi.fn((listener: NonNullable<typeof progressListener>) => {
      progressListener = listener
      return unsubscribe
    })
    const cancel = vi.fn(async () => {
      finish({ ok: false, message: '확인을 취소했어요.' })
    })
    vi.stubGlobal('saenggibu', {
      setUnsaved: vi.fn(),
      onSaveBeforeClose: () => () => {},
      neisRequest: transfer,
    })
    vi.stubGlobal('aiOffice', {
      directTransfer: start,
      onDirectTransferProgress: subscribe,
      cancelDirectTransfer: cancel,
    })
    const host = document.createElement('div')
    document.body.append(host)
    const root = createRoot(host)
    cleanup = () => {
      act(() => root.unmount())
      host.remove()
    }
    await act(async () => root.render(createElement(SchoolRecord, { onBack: () => {} })))
    await click(host, `[data-testid="record-tab-${mode}"]`)
    if (mode === 'subject') {
      await value(host, '[data-testid="record-school"]', 'elementary')
      await value(host, '[data-testid="record-subject"]', '국어')
    } else if (mode === 'activity') {
      await value(host, '[data-testid="record-activity-school"]', 'elementary')
      await value(host, '[data-testid="record-area"]', 'autonomy-club')
    }
    await value(host, '[data-testid="record-name"]', '가상학생')
    await value(host, '[data-testid="record-result"]', '친구의 의견을 존중함.')
    await click(host, '[data-testid="record-send"]')
    const dialog = host.querySelector('[role="dialog"][aria-label="나이스 전송 준비"]')!
    expect(dialog).toBeTruthy()
    expect(dialog.textContent).toContain(`${heading} 전송 자료 확인`)
    expect(dialog.textContent).toContain('가상학생 · 친구의 의견을 존중함.')
    const form = dialog.querySelector('form')!
    const fields = Array.from(form.querySelectorAll('input:not([type="checkbox"]), select'))
    for (const [i, text] of ['가상초등학교', '2026', 'elementary', '5', '2', '2'].entries()) {
      const field = fields[i] as HTMLInputElement | HTMLSelectElement
      if (field.disabled || (field instanceof HTMLInputElement && field.readOnly)) continue
      const setter = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(field), 'value')!.set!
      await act(async () => {
        setter.call(field, text)
        field.dispatchEvent(
          new Event(field instanceof HTMLSelectElement ? 'change' : 'input', { bubbles: true }),
        )
      })
    }
    await value(form, 'textarea', '1\t가상학생')
    await value(form, '[aria-label="1번째 학생 번호"]', '1')
    await click(form, 'input[type="checkbox"]')
    await click(form, 'button[type="submit"]')
    expect(form.querySelector('[role="status"]')?.textContent).toContain('전송 자료 확인 완료')
    expect(transfer).not.toHaveBeenCalled()
    expect(start).not.toHaveBeenCalled()
    const checkButton = Array.from(form.querySelectorAll('button')).find(
      (button) => button.textContent?.trim() === '나이스 화면 확인',
    )!
    expect(checkButton).toBeTruthy()
    await act(async () => checkButton.click())
    expect(start).toHaveBeenCalledTimes(1)
    const requestId = start.mock.calls[0]![2] as string
    expect(checkButton.disabled).toBe(true)
    await act(async () => {
      progressListener?.({ requestId: 'other-request', stage: 'waiting-login', hint: '다른 요청' })
      progressListener?.({ requestId, stage: 'waiting-login', hint: '로그인 대기' })
    })
    expect(form.textContent).toContain('로그인 대기')
    expect(form.textContent).not.toContain('다른 요청')
    const cancelButton = Array.from(form.querySelectorAll('button')).find(
      (button) => button.textContent?.trim() === '취소',
    )!
    await act(async () => cancelButton.click())
    expect(cancel).toHaveBeenCalledWith(requestId)
    expect(unsubscribe).toHaveBeenCalledTimes(1)
    expect(form.textContent).toContain('확인을 취소했어요.')
    expect(checkButton.disabled).toBe(false)
    await value(form, '[aria-label="1번째 학생 번호"]', '2')
    expect(form.querySelector('[role="status"]')).toBeNull()
    expect(form.querySelector<HTMLButtonElement>('button[type="submit"]')?.disabled).toBe(true)
    await click(form, 'input[type="checkbox"]')
    await click(form, 'button[type="submit"]')
    expect(form.querySelector('[role="status"]')?.textContent).not.toContain('전송 자료 확인 완료')
    expect(transfer).not.toHaveBeenCalled()
    await click(dialog, '[aria-label="닫기"]')
    expect(host.querySelector('[aria-label="나이스 전송 준비"]')).toBeNull()
  })
})
