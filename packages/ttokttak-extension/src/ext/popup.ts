/**
 * The toolbar popup, where the work goes through: the work held for each task, 1.
 * [웹앱에서 가져오기] (or a paste), 2. a send button per task that fills the site page open in
 * front. Nothing to set.
 */
import { FEATURES } from '../core/registry'
import type { HeldWork, PopupReply, PopupState } from './messages'
import { h } from './page-ui'

/** the tasks whose send goes the whole way through NEIS (journey.ts) instead of filling the open page */
const WHOLE_WAY: Readonly<Record<string, 'record'>> = { 'neis-record': 'record' }

const send = <T>(type: string, payload?: unknown): Promise<T | null> =>
  new Promise((resolve) =>
    chrome.runtime.sendMessage({ type, payload }, (r: unknown) => resolve((r ?? null) as T | null)),
  )

const el = (id: string): HTMLElement => document.getElementById(id) as HTMLElement
const status = el('status')

function say(reply: PopupReply | null): void {
  status.textContent = !reply
    ? '확장 프로그램이 응답하지 않아요.'
    : reply.ok
      ? reply.message
      : reply.reason
  status.className = 'status ' + (reply?.ok ? 'ok' : 'bad')
}

/** the tab the popup was opened over (the test build may name another with ?tab=) */
async function pageTab(): Promise<number | undefined> {
  const named = __DEV__ ? Number(new URLSearchParams(location.search).get('tab')) : NaN
  if (Number.isInteger(named) && named > 0) return named
  const [tab] = (await chrome.tabs.query({ active: true, currentWindow: true })) as {
    id?: number
  }[]
  return tab?.id
}

const FROM: Readonly<Record<HeldWork['from'], string>> = {
  web: '웹앱',
  desktop: '프로그램',
  paste: '붙여넣기',
}

const time = (at: number): string =>
  new Date(at).toLocaleTimeString('ko-KR', { hour: '2-digit', minute: '2-digit' })

async function drawHeld(): Promise<void> {
  const state = (await send<PopupState>('popup:state')) ?? {}
  el('held').replaceChildren(
    ...FEATURES.map((f) => {
      const held = state[f.id]
      return h(
        'div',
        { class: 'item' },
        h('b', {}, f.title),
        held
          ? h('span', {}, held.summary + ' · ' + FROM[held.from] + ' ' + time(held.receivedAt))
          : h('span', { class: 'none' }, '없음'),
      )
    }),
  )
}

async function keepPaste(text: string): Promise<void> {
  if (!text.trim()) return
  say(await send<PopupReply>('paste:keep', { text }))
  await drawHeld()
}

function init(): void {
  el('version').textContent = 'v' + __VERSION__
  el('sends').replaceChildren(
    ...FEATURES.map((f) =>
      h(
        'div',
        { class: 'send' },
        h('p', { class: 'sub' }, f.before),
        h(
          'button',
          {
            class: 'primary',
            type: 'button',
            onclick: async (event: Event) => {
              const button = event.currentTarget as HTMLButtonElement
              button.disabled = true
              status.textContent = ''
              const kind = WHOLE_WAY[f.id]
              const reply = await send<PopupReply>(
                kind ? 'journey:start' : 'run:start',
                kind ? { kind, tabId: await pageTab() } : { feature: f.id, tabId: await pageTab() },
              )
              button.disabled = false
              say(reply)
              // the page asks one question and shows how it goes: get out of its way
              if (reply?.ok && !__DEV__) window.close()
            },
          },
          f.send + ' ▶',
        ),
      ),
    ),
  )
  el('pull').addEventListener('click', async () => {
    status.textContent = ''
    say(await send<PopupReply>('web:pull', { tabId: await pageTab() }))
    await drawHeld()
  })
  const paste = el('paste') as HTMLTextAreaElement
  paste.addEventListener('input', () => {
    void keepPaste(paste.value).then(() => {
      if (status.classList.contains('ok')) paste.value = ''
    })
  })
  const file = el('file') as HTMLInputElement
  file.addEventListener('change', () => {
    const chosen = file.files?.[0]
    file.value = ''
    if (chosen) void chosen.text().then(keepPaste)
  })
  el('roster').addEventListener('click', async () => {
    status.textContent = ''
    const reply = await send<PopupReply>('journey:start', {
      kind: 'roster',
      tabId: await pageTab(),
    })
    say(reply)
    if (reply?.ok && !__DEV__) window.close()
  })
  el('settings').addEventListener('click', () => void chrome.runtime.openOptionsPage())
  el('record').addEventListener('click', async () => {
    status.textContent = ''
    const reply = await send<
      { ok: true; text: string; name: string } | { ok: false; reason: string }
    >('survey:record', { tabId: await pageTab() })
    if (!reply?.ok) return say(reply ?? null)
    const link = h('a', {
      href: URL.createObjectURL(new Blob([reply.text], { type: 'application/json' })),
      download: reply.name,
    })
    link.click()
    say({
      ok: true,
      message:
        '화면 구조를 파일로 저장했어요(' + reply.name + '). 그 파일을 개발자에게 보내 주세요.',
    })
  })
  el('unlock').addEventListener('click', async () => {
    const pin = el('pin') as HTMLInputElement
    say(await send<PopupReply>('vault:open', { pin: pin.value }))
    pin.value = ''
    await drawLock()
  })
  el('clear').addEventListener('click', async () => {
    if (!window.confirm('받은 자료를 모두 지울까요?')) return
    say(await send<PopupReply>('inbox:clear'))
    await drawHeld()
  })
  void drawHeld()
  void drawLock()
}

/** the PIN line, while a kept 업무포털 sign-in is locked */
async function drawLock(): Promise<void> {
  const state = await send<{ saved: boolean; open: boolean }>('vault:state')
  el('lock').hidden = !state?.saved || state.open
}

init()
