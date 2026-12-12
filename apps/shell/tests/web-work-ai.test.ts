/** @vitest-environment jsdom */
import { afterEach, expect, it, vi } from 'vitest'
import { askAi } from '../src/renderer/src/special-common'
import { cancelRecordAi } from '../src/renderer/src/record/record-ai'

afterEach(() => {
  delete document.documentElement.dataset.edition
  vi.unstubAllGlobals()
})

it('only the web work tools use the same-origin AI routes', async () => {
  const send = vi.fn(async (_url: string, _init: RequestInit) => Response.json({ text: 'ok' }))
  vi.stubGlobal('fetch', send)
  await expect(askAi('s', 't')).rejects.toThrow()
  expect(send).not.toHaveBeenCalled()
  document.documentElement.dataset.edition = 'web'
  const images = [{ mime: 'image/png', base64: 'AQ==' }]
  expect(await askAi('s', 't', [], 12000)).toBe('ok')
  expect(await askAi('s', 't', [], 4000, { feature: 'school_record' })).toBe('ok')
  expect(await askAi('s', 't', [], 4000, { feature: 'pumui' })).toBe('ok')
  expect(await askAi('s', 't', images)).toBe('ok')
  expect(send.mock.calls.map(([url]) => url)).toEqual([
    '/__web/quiz-ai',
    '/__web/record-ai',
    '/__web/pumui-ai',
    '/__web/pumui-ai',
  ])
  expect(JSON.parse(String(send.mock.calls[0][1].body))).toEqual({
    system: 's',
    text: 't',
    maxTokens: 12000,
  })
  expect(JSON.parse(String(send.mock.calls[3][1].body)).images).toEqual(images)
})

it('preserves stop and timeout handling in the web app', async () => {
  document.documentElement.dataset.edition = 'web'
  vi.stubGlobal('fetch', async () => Response.json({ error: 'timeout' }, { status: 504 }))
  await expect(askAi('s', 't')).rejects.toThrow('AI 답이 늦어요.')
  vi.stubGlobal('fetch', async (_url: string, { signal }: RequestInit) => {
    cancelRecordAi('stop')
    signal?.throwIfAborted()
    return Response.json({ text: 'late' })
  })
  expect(await askAi('s', 't', [], 4000, { feature: 'school_record', requestId: 'stop' })).toBe('')
})
