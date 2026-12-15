/** @vitest-environment jsdom */
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, expect, it, vi } from 'vitest'
import { LocaleProvider } from '../src/renderer/src/locale'
import { SchoolRecord } from '../src/renderer/src/record/SchoolRecord'
import { target, type DraftKey } from '../../../web/runtime/record-policy.mjs'
import { rewordWithAi, studentsAtOnce } from '../src/renderer/src/record/record-ai'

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

function example(key: DraftKey) {
  const { min, max, from } = target(key)
  const size = Math.floor((min + max) / 6 / from)
  return Array.from({ length: from }, (_, i) => '가나다라마바'[i].repeat(size - 1) + '함.').join(
    ' ',
  )
}

const kinds = ['behavior', 'subject', 'elementary', 'activity'] as const
const lengths = ['very-short', 'short', 'medium', 'long', 'very-long'] as const
const keys = kinds.flatMap((kind) => lengths.map((length) => ({ kind, length })))

it.each(keys)('shows and sends the $kind / $length web target', async (key) => {
  const { kind, length } = key
  const reply = example(key)
  const post = await mount('학생은 ' + reply, kind === 'behavior' ? 'light' : 'app')
  let fields
  if (kind === 'behavior') {
    expect(field('behavior-grade')?.value).toBe('')
    expect(Array.from(field('behavior-grade')!.querySelectorAll('option'), (o) => o.value)).toEqual(
      ['', '1', '2', '3', '4', '5', '6'],
    )
    expect(host.textContent).toContain('선택한 학년')
    fields = { school: '', grade: null, notes: '3학년 친구와 협력함' }
  } else if (kind === 'activity') {
    await click('tab-activity')
    await enter('activity-school', 'middle')
    await enter('activity-grade', '3학년')
    await enter('area', 'autonomy')
    await enter('activity-name', ' 학급회의 ')
    await enter('activity-content', ' 의견 모으기 ')
    fields = {
      school: 'middle',
      grade: 3,
      area: '자율활동',
      activity: '학급회의',
      content: '의견 모으기',
      notes: '',
    }
  } else {
    await click('tab-subject')
    const school = kind === 'elementary' ? 'elementary' : 'high'
    await enter('school', school)
    await enter('subject-grade', kind === 'elementary' ? '5' : '')
    await enter('subject', 'custom')
    await enter('subject-custom', ' 생태 ')
    await enter('unit', ' 생태계 ')
    await enter('assignment', ' 식물 관찰 ')
    await enter('standard', ' 서식지 비교 ')
    fields = {
      school,
      grade: kind === 'elementary' ? 5 : null,
      subject: '생태',
      unit: '생태계',
      task: '식물 관찰',
      standard: '서식지 비교',
      level: '상',
      notes: '',
    }
  }
  await enter('name', '가상학생이름')
  await enter('instructions', '  ')
  await click('length-' + length)
  const { min, max, from, to } = target(key)
  expect(field('draft-target')?.textContent).toBe(
    `${min}~${max}바이트, ${from === to ? from : from + '~' + to}문장`,
  )
  expect(Boolean(field('behavior-grade'))).toBe(kind === 'behavior')
  await click('generate-all')
  expect(post).toHaveBeenCalledTimes(1)
  const [url, init] = post.mock.calls[0]
  expect(url).toBe('/__web/record-ai')
  expect(init.method).toBe('POST')
  expect(init.body).not.toContain('가상학생이름')
  const body = JSON.parse(String(init.body))
  expect(body).not.toHaveProperty('behavior')
  expect(body.draft).toEqual({ ...key, ...fields, custom: false })
  expect(field('result')?.value).toBe(reply)
})

it('uses a selected grade for web generation but not for a rewrite or built-in retry', async () => {
  const reply = example({ kind: 'behavior', length: 'long' })
  const post = await mount(reply)
  const getAiSettings = vi.fn(async () => ({ provider: 'local' }))
  vi.stubGlobal('aiOffice', { getAiSettings })
  expect(await studentsAtOnce()).toBe(3)
  expect(field('draft-target')?.textContent).toBe('700~800바이트, 3~4문장')
  await click('length-long')
  expect(field('draft-target')?.textContent).toBe('900~1150바이트, 4~5문장')
  await enter('behavior-grade', '6')
  await enter('instructions', ' 협력 강조 ')
  await click('generate-one')
  expect(post).toHaveBeenCalledTimes(1)
  const body = JSON.parse(String(post.mock.calls[0][1].body))
  expect(body.draft).toEqual({
    kind: 'behavior',
    length: 'long',
    school: 'elementary',
    grade: 6,
    notes: '3학년 친구와 협력함',
    custom: true,
  })
  expect(body.text).toContain('협력 강조')
  expect(field('result')?.value).toBe(reply)
  await rewordWithAi('친구의 의견을 존중함.', [], 'rewrite')
  expect(JSON.parse(String(post.mock.calls[1][1].body))).not.toHaveProperty('draft')
  expect(getAiSettings).not.toHaveBeenCalled()
})

it('does not generate a behavior draft without notes', async () => {
  const post = await mount('')
  await enter('notes', '   ')
  await click('generate-one')
  await click('generate-all')
  expect(post).not.toHaveBeenCalled()
})

it.each([
  ['medium', '이 학생은 ' + '가'.repeat(75) + '함. 나함. 다함.'],
  ['medium', '가'.repeat(245) + '함.'],
  ['long', '가'.repeat(390) + '함. 나함. 다함. 라함.'],
])('retains edits if the cleaned %s draft is outside the target', async (length, reply) => {
  await mount(reply)
  await click('length-' + length)
  await enter('result', '직접 쓴 내용')
  await click('generate-one')
  expect(host.textContent).toContain('선택한 분량이나 문장 형식에 맞지 않아요')
  expect(field('result')?.value).toBe('직접 쓴 내용')
})

it('does not offer web draft controls on desktop', async () => {
  await mount('', 'desktop')
  for (const tab of ['behavior', 'subject', 'activity']) {
    await click('tab-' + tab)
    expect(field('behavior-grade')).toBeNull()
    expect(field('draft-target')).toBeNull()
  }
})
