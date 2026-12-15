/** @vitest-environment jsdom */
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, expect, it, vi } from 'vitest'
import { LocaleProvider } from '../src/renderer/src/locale'
import { SchoolRecord } from '../src/renderer/src/record/SchoolRecord'
import { rewordWithAi } from '../src/renderer/src/record/record-ai'

globalThis.IS_REACT_ACT_ENVIRONMENT = true
let root: Root
const host = document.createElement('div')
const field = (id: string) =>
  host.querySelector<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>(
    `[data-testid="record-${id}"]`,
  )
const click = async (id: string) => act(async () => field(id)!.click())

async function enter(id: string, value: string) {
  const el = field(id)!
  await act(async () => {
    const setter = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), 'value')!.set!
    setter.call(el, value)
    el.dispatchEvent(
      new Event(el instanceof HTMLSelectElement ? 'change' : 'input', { bubbles: true }),
    )
  })
}

async function mount(reply: string, page: 'light' | 'app' | 'desktop' = 'app') {
  const post = vi.fn(async (_url: string, _init: RequestInit) => Response.json({ text: reply }))
  vi.stubGlobal('fetch', post)
  if (page !== 'desktop') document.documentElement.dataset.edition = 'web'
  document.body.append(host)
  root = createRoot(host)
  const screen = createElement(SchoolRecord, {
    onBack: () => {},
    showAiPicker: page !== 'light',
    studentsAtOnceOverride: page === 'light' ? 6 : undefined,
  })
  await act(async () =>
    root.render(createElement(LocaleProvider, { initial: 'ko', children: screen })),
  )
  expect(field('behavior-grade')).toBeNull()
  await click('tab-activity')
  expect(field('behavior-grade')).toBeNull()
  await click('tab-behavior')
  await enter('name', '가상학생이름')
  await enter('notes', '  3학년 친구와 협력함  ')
  return post
}

afterEach(() => {
  act(() => root.unmount())
  host.remove()
  localStorage.clear()
  delete document.documentElement.dataset.edition
  vi.unstubAllGlobals()
})

it('sends a null grade without guessing from notes on the light page', async () => {
  const reply = '가'.repeat(49) + '·'
  const post = await mount(reply, 'light')
  expect(field('behavior-grade')?.value).toBe('')
  expect(Array.from(field('behavior-grade')!.querySelectorAll('option'), (o) => o.value)).toEqual([
    '',
    '1',
    '2',
    '3',
    '4',
    '5',
    '6',
  ])
  expect(host.textContent).toContain('선택한 학년')
  expect(host.textContent).toContain('보통: 150~200바이트, 1문장')
  await enter('instructions', '  ')
  await click('generate-all')
  expect(post).toHaveBeenCalledTimes(1)
  const [url, init] = post.mock.calls[0]
  expect(url).toBe('/__web/record-ai')
  expect(init.method).toBe('POST')
  expect(init.body).not.toContain('가상학생이름')
  expect(JSON.parse(String(init.body)).behavior).toEqual({
    length: 'medium',
    grade: null,
    notes: '3학년 친구와 협력함',
    custom: false,
  })
  expect(field('result')?.value).toBe(reply)
})

it('sends the chosen grade and custom flag for a long draft in the web app, not a rewrite', async () => {
  const reply = '나'.repeat(250)
  const post = await mount(reply)
  await click('length-long')
  expect(host.textContent).toContain('길게: 250~350자, 5문장 안팎')
  await enter('behavior-grade', '6')
  await enter('instructions', ' 협력 강조 ')
  await click('generate-one')
  const body = JSON.parse(String(post.mock.calls[0][1].body))
  expect(body.behavior).toEqual({
    length: 'long',
    grade: 6,
    notes: '3학년 친구와 협력함',
    custom: true,
  })
  expect(body.text).toContain('협력 강조')
  expect(field('result')?.value).toBe(reply)
  await rewordWithAi('친구의 의견을 존중함.', [], 'rewrite')
  expect(JSON.parse(String(post.mock.calls[1][1].body))).not.toHaveProperty('behavior')
})

it.each(['very-short', 'short', 'very-long'])('leaves %s requests unchanged', async (length) => {
  const post = await mount('기존 답변')
  await enter('behavior-grade', '1')
  await click('length-' + length)
  expect(field('behavior-grade')).toBeNull()
  await click('generate-one')
  expect(JSON.parse(String(post.mock.calls[0][1].body))).not.toHaveProperty('behavior')
  expect(field('result')?.value).toBe('기존 답변')
})

it.each([
  ['medium', '이 학생은 ' + '가'.repeat(49)],
  ['medium', '가'.repeat(67)],
  ['long', '이 학생은 ' + '나'.repeat(249)],
  ['long', '나'.repeat(351)],
])('retains edits if the cleaned %s draft is outside the target', async (length, reply) => {
  await mount(reply)
  await click('length-' + length)
  await enter('result', '직접 쓴 내용')
  await click('generate-one')
  expect(host.textContent).toContain('선택한 분량에 맞지 않아요')
  expect(field('result')?.value).toBe('직접 쓴 내용')
})

it('does not offer web behavior controls on desktop', async () => {
  await mount('', 'desktop')
  expect(field('behavior-grade')).toBeNull()
  await click('length-long')
  expect(field('behavior-grade')).toBeNull()
  expect(host.textContent).not.toContain('250~350자')
})
