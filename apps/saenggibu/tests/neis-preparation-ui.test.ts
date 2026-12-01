/** @vitest-environment jsdom */
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { SchoolRecord } from '../src/renderer/src/record/SchoolRecord'

const transfer = vi.hoisted(() => vi.fn())

const actEnvironment = globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }
actEnvironment.IS_REACT_ACT_ENVIRONMENT = true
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

describe('데스크톱 나이스 바로 보내기', () => {
  it.each(['subject', 'behavior', 'activity'])('%s에서 버튼 한 번으로 전송한다', async (mode) => {
    let progressListener:
      | ((event: {
          requestId: string
          stage: string
          elapsedMs: number
          feature?: string
          hint?: string
        }) => void)
      | undefined
    let finish!: (response: { ok: false; message: string }) => void
    const start = vi.fn(
      (_text: string, _id: string) =>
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
      sendToNeis: start,
      onNeisProgress: subscribe,
      cancelNeisSend: cancel,
    })
    const host = document.createElement('div')
    document.body.append(host)
    const root = createRoot(host)
    cleanup = () => {
      act(() => root.unmount())
      host.remove()
    }
    await act(async () => root.render(createElement(SchoolRecord)))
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
    expect(host.querySelector('[role="dialog"]')).toBeNull()
    expect(start).toHaveBeenCalledTimes(1)
    const [payload, requestId] = start.mock.calls[0]!
    expect(JSON.parse(payload)).toMatchObject({
      kind: 'ttokttak.neis-record',
      mode,
      students: [{ name: '가상학생', text: '친구의 의견을 존중함.' }],
    })
    const sendButton = host.querySelector<HTMLButtonElement>('[data-testid="record-send"]')!
    expect(sendButton.disabled).toBe(true)
    await act(async () => {
      progressListener?.({
        requestId,
        stage: 'waiting-login',
        elapsedMs: 0,
        hint: '로그인 대기 중',
      })
    })
    expect(host.textContent).toContain('로그인')
    const cancelButton = Array.from(host.querySelectorAll('button')).find(
      (button) => button.textContent?.trim() === '전송 취소',
    )!
    expect(cancelButton).toBeTruthy()
    await act(async () => cancelButton.click())
    expect(cancel).toHaveBeenCalledWith(requestId)
    expect(host.textContent).toContain('확인을 취소했어요.')
    expect(sendButton.disabled).toBe(false)
  })
})
