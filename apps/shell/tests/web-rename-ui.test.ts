/** @vitest-environment jsdom */
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { it, vi, expect, afterEach } from 'vitest'
import { LocaleProvider } from '../src/renderer/src/locale'
import { TtokRename } from '../src/renderer/src/rename-web/TtokRename'
import { askRenameAi } from '../src/renderer/src/rename-web/rename-ai'
vi.mock('../src/renderer/src/rename-web/rename-ai', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/renderer/src/rename-web/rename-ai')>()),
  askRenameAi: vi.fn(),
}))

import { buildZip } from '../src/renderer/src/rename-web/rename-save'
vi.mock('../src/renderer/src/rename-web/rename-save', async (original) => ({
  ...(await original<typeof import('../src/renderer/src/rename-web/rename-save')>()),
  buildZip: vi.fn(),
}))
vi.mock('../src/renderer/src/special-common', async (original) => ({
  ...(await original<typeof import('../src/renderer/src/special-common')>()),
  downloadBlob: vi.fn(),
}))
afterEach(() => {
  vi.resetAllMocks()
  vi.unstubAllGlobals()
})
async function mount(count: number, stems?: string[]) {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  const host = document.createElement('div')
  document.body.append(host)
  const root = createRoot(host)
  const get = (sel: string) => host.querySelector<HTMLInputElement>(sel)!
  const type = (el: HTMLInputElement | HTMLTextAreaElement, value: string) =>
    act(() => {
      const proto =
        el instanceof HTMLTextAreaElement
          ? HTMLTextAreaElement.prototype
          : HTMLInputElement.prototype
      Object.getOwnPropertyDescriptor(proto, 'value')!.set!.call(el, value)
      el.dispatchEvent(new Event('input', { bubbles: true }))
    })
  const click = async (sel: string) => {
    await act(async () => {
      get(sel).click()
    })
  }
  await act(async () => {
    root.render(
      createElement(
        LocaleProvider,
        { initial: 'ko' },
        createElement(TtokRename, { backLabel: 'back', onBack: () => {} }),
      ),
    )
  })
  const picker = get('input[type=file]')
  Object.defineProperty(picker, 'files', {
    value: Array.from({ length: count }, (_, i) => new File(['x'], `${stems?.[i] ?? i}.pdf`)),
  })
  await act(async () => {
    picker.dispatchEvent(new Event('change', { bubbles: true }))
  })
  return {
    host,
    get,
    type,
    click,
    close: () => {
      act(() => root.unmount())
      host.remove()
    },
  }
}
it('opens the tutorial on demand and preserves the current examples on close', async () => {
  const { host, get, type, click, close } = await mount(3)
  try {
    type(get('.tr-answer input'), 'first')
    expect(host.querySelector('iframe')).toBeNull()
    await click('[data-testid="rename-video-highlight"]')
    expect(get('[role="dialog"]').getAttribute('aria-label')).toBe('똑딱파일명 사용법 영상')
    expect(get('iframe').src).toBe('https://www.youtube.com/embed/BZJ1anI9qkc?rel=0&autoplay=1')
    expect(get('.ct-video-link').getAttribute('href')).toBe('https://youtu.be/BZJ1anI9qkc')
    act(() => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
    })
    expect(host.querySelector('iframe')).toBeNull()
    expect(get('.tr-answer input').value).toBe('first')
    expect(askRenameAi).not.toHaveBeenCalled()
  } finally {
    close()
  }
})
it('saves review rows under their original names, keeps edits on retry and resets switched examples', async () => {
  const { host, get, type, click, close } = await mount(4)
  try {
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
    expect(save.disabled).toBe(false)
    expect(get('.tr-msg.is-need').textContent).toContain('원래 이름으로 저장')
    vi.mocked(buildZip).mockResolvedValue(new Blob())
    await click('.is-after .tr-btn')
    const names = () =>
      vi
        .mocked(buildZip)
        .mock.calls.at(-1)![0]
        .map((item) => item.name)
    expect(names()).toEqual(['1.pdf', 'second.pdf', 'again.pdf'])
    await click('.tr-filter')
    expect(host.querySelectorAll('.is-before li')).toHaveLength(1)
    await click('.tr-keep')
    expect(save.disabled).toBe(false)
    type(get('.is-after li input'), 'manual')
    await click('.is-after .tr-btn')
    expect(names()).toContain('manual.pdf')
    await click('.tr-ask-foot .tr-btn')
    expect(get('.is-after li input').value).toBe('manual')
    expect(save.disabled).toBe(false)
    type(first, 'changed')
    expect(save.disabled).toBe(true)
  } finally {
    close()
  }
})

it('navigates matched pairs, cancels late retries and saves all 97 included rows despite search', async () => {
  const { host, get, type, click, close } = await mount(100)
  try {
    for (const n of [98, 99, 100]) await click(`.is-before li:nth-child(${n}) .tr-row-x`)
    type(get('.tr-answer input'), 'first')
    type(get('.tr-answer:nth-child(2) input'), 'middle')
    const ai = vi.mocked(askRenameAi)
    const answer = (items: { id: string; stem: string }[]) => ({
      mode: 'mapping' as const,
      summary: '',
      items,
    })
    ai.mockImplementation(async ({ names }) =>
      answer(
        names
          .filter((n) => !['2', '52'].includes(n.stem))
          .map((n) => ({ ...n, stem: 'ok' + n.stem })),
      ),
    )
    await click('.tr-ask-foot .tr-btn')
    expect(get('.tr-retry-many').textContent).toContain('2개')
    expect(get('.tr-retry-preview pre').textContent).toContain('"52"')
    await click('.tr-filter')
    expect(get('.tr-warning-row').textContent).toContain('만들지 못했어요')
    expect(get('.tr-location').textContent).toBe('1 / 2')
    await click('.tr-next')
    expect(get('.tr-location').textContent).toBe('2 / 2')
    expect(get('.is-before .is-current .tr-name').textContent).toBe('52.pdf')
    expect(get('.is-after .is-current .tr-source').textContent).toContain('52.pdf')
    await click('.tr-prev')
    expect(get('.tr-location').textContent).toBe('1 / 2')
    type(get('.tr-search'), '52.pdf')
    expect(host.querySelectorAll('.is-after li')).toHaveLength(1)
    ai.mockRejectedValueOnce(new Error('failed'))
    await click('.tr-retry-one')
    expect(ai.mock.calls.at(-1)![0].names.map((n) => n.stem)).toEqual(['52'])
    expect(get('.is-after .tr-btn').disabled).toBe(false)
    let finish!: () => void
    ai.mockImplementationOnce(
      ({ names }) =>
        new Promise((resolve) => {
          finish = () => resolve(answer([{ id: names[0].id, stem: 'late' }]))
        }),
    )
    await click('.tr-retry-one')
    const signal = ai.mock.calls.at(-1)![1]
    await click('.tr-ask-foot .is-busy')
    expect(signal.aborted).toBe(true)
    ai.mockImplementationOnce(async ({ names }) =>
      answer(names.map((n) => ({ ...n, stem: 'ok' + n.stem }))),
    )
    await click('.tr-retry-many')
    expect(ai.mock.calls.at(-1)![0].names.map((n) => n.stem)).toEqual(['2', '52'])
    await act(async () => finish())
    type(get('.tr-search'), 'OK52')
    expect(get('.is-after li input').value).toBe('ok52')
    expect(get('.is-after .tr-btn').disabled).toBe(false)
    vi.mocked(buildZip).mockResolvedValue(new Blob())
    await click('.is-after .tr-btn')
    expect(vi.mocked(buildZip).mock.calls[0][0]).toHaveLength(97)
    type(get('.tr-answer input'), 'other')
    expect(get('.is-after .tr-btn').disabled).toBe(true)
    expect(host.querySelector('.tr-retry-one:not(:disabled)')).toBeNull()
  } finally {
    close()
  }
})

it('requires a decision before sending, invalidates permissions and previews the exact batches', async () => {
  const { get, type, click, close } = await mount(
    51,
    Array.from({ length: 51 }, (_, i) => `김하늘_학번${30000 + i}`),
  )
  try {
    type(get('.tr-answer input'), '학번30000_김하늘')
    type(get('.tr-answer:nth-child(2) input'), '학번30025_김하늘')
    await click('.tr-switch')
    const send = get('.tr-ask-foot .tr-btn')
    expect(send.disabled).toBe(true)
    vi.stubGlobal('confirm', vi.fn().mockReturnValueOnce(false).mockReturnValueOnce(true))
    await click('.tr-choice-allow')
    expect(send.disabled).toBe(true)
    await click('.tr-choice-allow')
    expect(send.disabled).toBe(false)
    expect(get('.tr-send-preview pre').textContent).toContain('김하늘')
    type(get('.tr-answer input'), '김하늘_학번30000')
    expect(send.disabled).toBe(true)
    await click('.tr-protect-all')
    await click('.tr-send-preview summary')
    expect(askRenameAi).not.toHaveBeenCalled()
    const text = get('.tr-send-preview pre').textContent!
    expect(text).not.toMatch(/김하늘|3\d{4}/)
    const payloads = JSON.parse(text)
    expect(payloads.map((b: { names: unknown[] }) => b.names.length)).toEqual([50, 1])
    const ai = vi.mocked(askRenameAi)
    ai.mockImplementation(async ({ names }) => ({ mode: 'mapping', summary: '', items: names }))
    await click('.tr-ask-foot .tr-btn')
    expect(ai.mock.calls.map((c) => c[0])).toEqual(payloads)
  } finally {
    close()
  }
})
it('previews manual position matches, blocks unfinished edits and removes selections', async () => {
  const { get, type, click, close } = await mount(3, [
    'ALPHA_이수증',
    'BETA_이수증',
    'OMEGA-이수증',
  ])
  try {
    type(get('.tr-answer input'), 'ALPHA_이수증')
    type(get('.tr-answer:nth-child(2) input'), 'BETA_이수증')
    await click('.tr-switch')
    await click('.tr-extra summary')
    await click('.tr-pick button')
    expect(get('.tr-ask-foot .tr-btn').disabled).toBe(true)
    await click('.tr-extra input[type=checkbox]')
    await click('.tr-custom button')
    expect(get('.tr-send-preview pre').textContent).not.toMatch(/ALPHA|BETA/)
    expect(get('.tr-send-preview pre').textContent).toContain('OMEGA')
    await click('.tr-extra > div:last-child button')
    expect(get('.tr-send-preview pre').textContent).toContain('BETA')
    expect(askRenameAi).not.toHaveBeenCalled()
  } finally {
    close()
  }
})

it('preserves hide decisions across edits, supports local school shortening, clears draft and unblocks custom school rewrites', async () => {
  const { host, get, type, click, close } = await mount(3, [
    '가나초등학교_홍길동_이수증',
    '다라중학교_김철수_이수증',
    '마바고등학교_이영희_이수증',
  ])
  try {
    type(get('.tr-answer input'), '가나초_홍길동_연수이수증')
    type(get('.tr-answer:nth-child(2) input'), '다라중_김철수_연수이수증')
    await click('.tr-switch')
    // All schools collapse into one group alongside the name group.
    expect(host.querySelectorAll('.tr-group')).toHaveLength(2)
    await click('.tr-protect-all')
    expect(get('.tr-local-note').textContent).toContain('복원할 때')
    expect(get('.tr-ask-foot .tr-btn').disabled).toBe(false)

    // Editing the request keeps existing hide decisions intact.
    type(get('[data-testid="rename-request"]') as HTMLInputElement, '학교명_이름_연수이수증으로')
    expect(get('.tr-ask-foot .tr-btn').disabled).toBe(false)

    // Leaving text in the custom mask draft shows an explanation and a quick clear button.
    await click('.tr-extra summary')
    type(get('.tr-custom input'), '없는단어')
    expect(get('.tr-ask-foot .tr-btn').disabled).toBe(true)
    expect(get('.tr-draft-note').textContent).toContain('찾지 못했어요')
    expect(get('.tr-ask-foot .tr-msg').textContent).toContain('비워야')
    await click('.tr-clear-draft')
    expect(get('.tr-ask-foot .tr-btn').disabled).toBe(false)

    // Running AI with masked tokens restores shortened schools locally with zero review warnings.
    vi.mocked(askRenameAi).mockImplementation(async ({ names }) => ({
      mode: 'mapping',
      summary: '학교명_이름_연수이수증',
      items: names.map(({ id, stem }) => {
        const [s, n] = stem.split('_')
        return { id, stem: `${s}_${n}_연수이수증` }
      }),
    }))
    await click('.tr-ask-foot .tr-btn')
    const outputs = [...host.querySelectorAll<HTMLInputElement>('.is-after li input')].map(
      (el) => el.value,
    )
    expect(outputs).toEqual([
      '가나초_홍길동_연수이수증',
      '다라중_김철수_연수이수증',
      '마바고_이영희_연수이수증',
    ])
    expect(get('.is-after .tr-btn').disabled).toBe(false)

    // Switching to an arbitrary school rewrite shows a one-click allow button for schools.
    type(get('.tr-answer input'), '가나학교별칭_홍길동_연수이수증')
    type(get('.tr-answer:nth-child(2) input'), '다라학교별칭_김철수_연수이수증')
    expect(get('.tr-ask-foot .tr-btn').disabled).toBe(true)
    expect(get('.tr-allow-school')).toBeTruthy()
    vi.stubGlobal('confirm', vi.fn().mockReturnValue(true))
    await click('.tr-allow-school')
    expect(get('.tr-ask-foot .tr-btn').disabled).toBe(false)
  } finally {
    close()
  }
})

it('keeps completed batches on stop, resumes only remaining batches, excludes format rows from bulk retry and confirms clearAll', async () => {
  const { host, get, type, click, close } = await mount(150)
  try {
    type(get('.tr-answer input'), 'ok_0')
    type(get('.tr-answer:nth-child(2) input'), 'ok_75')
    const ai = vi.mocked(askRenameAi)
    const pendingResolvers: Array<
      (plan: { mode: 'mapping'; summary: string; items: { id: string; stem: string }[] }) => void
    > = []
    ai.mockImplementation(async ({ names }) => {
      // First batch resolves immediately; subsequent batches stay pending until stopped.
      if (names[0].stem === '0') {
        return {
          mode: 'mapping',
          summary: '',
          items: names.map((n) => ({
            ...n,
            stem: n.stem === '1' ? 'bad-format-name' : 'ok_' + n.stem,
          })),
        }
      }
      return await new Promise((resolve) => {
        pendingResolvers.push(resolve)
      })
    })
    await act(async () => {
      get('.tr-ask-foot .tr-btn').click()
      await Promise.resolve()
      await Promise.resolve()
    })
    // Stop while batches 1 and 2 are still in flight.
    await click('.tr-ask-foot .is-busy')
    // Resolve late responses after stop: they must be ignored.
    await act(async () => {
      for (const resolve of pendingResolvers) resolve({ mode: 'mapping', summary: '', items: [] })
    })
    // Batch 0 results are preserved (49 ok + 1 format), remaining 100 are interrupted.
    expect(get('.tr-retry-many').textContent).toContain('남은 100개 이어서 처리')
    expect(host.querySelector('.is-before .tr-checks')?.textContent).toContain('중단·대기 100')

    // Resume only sends the 100 interrupted rows, not the 1 format row or 49 confirmed rows.
    ai.mockImplementationOnce(async ({ names }) => ({
      mode: 'mapping',
      summary: '',
      items: names.map((n) => ({ ...n, stem: 'ok_' + n.stem })),
    }))
    ai.mockImplementationOnce(async ({ names }) => ({
      mode: 'mapping',
      summary: '',
      items: names.map((n) => ({ ...n, stem: 'ok_' + n.stem })),
    }))
    await click('.tr-retry-many')
    const resumedCount = ai.mock.calls.slice(-2).reduce((sum, [p]) => sum + p.names.length, 0)
    expect(resumedCount).toBe(100)
    // Only the 1 format row remains for review, so bulk retry disappears.
    expect(host.querySelector('.tr-retry-many')).toBeNull()

    // clearAll asks for confirmation when results exist.
    const confirmMock = vi.fn().mockReturnValueOnce(false).mockReturnValueOnce(true)
    vi.stubGlobal('confirm', confirmMock)
    await click('.is-before .tr-col-foot .tr-text-btn')
    expect(host.querySelectorAll('.is-before li')).toHaveLength(150)
    await click('.is-before .tr-col-foot .tr-text-btn')
    expect(host.querySelector('[data-testid="rename-step-files"]')).toBeTruthy()
  } finally {
    close()
  }
})

it('starts with privacy mode off for immediate raw AI sending and toggles full masking on/off cleanly', async () => {
  const { host, get, type, click, close } = await mount(2, [
    '가나초등학교_홍길동_010-1234-5678',
    '다라중학교_김철수_test@example.org',
  ])
  try {
    const toggle = get('.tr-switch')
    expect(toggle.getAttribute('aria-checked')).toBe('false')
    expect(host.querySelector('.tr-group')).toBeNull()

    type(get('.tr-answer input'), '가나초_홍길동')
    type(get('.tr-answer:nth-child(2) input'), '다라중_김철수')
    // Immediately ready without privacy confirmation when OFF.
    expect(get('.tr-ask-foot .tr-btn').disabled).toBe(false)
    const ai = vi.mocked(askRenameAi)
    ai.mockResolvedValueOnce({
      mode: 'mapping',
      summary: '학교 약칭_이름',
      items: [
        { id: '1', stem: '가나초_홍길동' },
        { id: '2', stem: '다라중_김철수' },
      ],
    })
    await click('.tr-ask-foot .tr-btn')
    const sent = ai.mock.calls[0][0]
    expect(sent.names.map((n) => n.stem)).toEqual([
      '가나초등학교_홍길동_010-1234-5678',
      '다라중학교_김철수_test@example.org',
    ])

    // Turning ON activates privacy groups and blocks until decided; turning OFF unblocks again.
    await click('.tr-switch')
    expect(get('.tr-switch').getAttribute('aria-checked')).toBe('true')
    expect(host.querySelectorAll('.tr-group').length).toBeGreaterThan(0)
    expect(get('.tr-ask-foot .tr-btn').disabled).toBe(true)

    await click('.tr-switch')
    expect(get('.tr-switch').getAttribute('aria-checked')).toBe('false')
    expect(host.querySelector('.tr-group')).toBeNull()
    expect(get('.tr-ask-foot .tr-btn').disabled).toBe(false)
  } finally {
    close()
  }
})
