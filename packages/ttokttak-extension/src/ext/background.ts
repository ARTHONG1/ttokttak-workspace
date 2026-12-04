/**
 * Extension background: keeps the 화면 이름표 current and holds the latest work for each
 * task. Work comes from the 똑딱작업실 web app (its send, externally_connectable, or the
 * popup's [웹앱에서 가져오기], which reads the web app tab) or from a paste in the popup. The
 * popup's send button asks the site page open in front to fill it; the page script in that
 * tab takes the work once. Nothing is filled without that press.
 */
import { SITE_NAMES, type SiteId } from '../core/feature'
import { NATIVE_HOST_NAME, SCREEN_MAP_URL, WEB_APP_ORIGINS } from '../core/ids'
import { freshEntry, inboxKey, migrateInbox, type InboxEntry } from '../core/inbox'
import { migratePlaces, placeKey, readPlace, type Place } from '../core/places'
import { FEATURES, featureInfo } from '../core/registry'
import { isNeisHost } from '../sites/neis/grid'
import { parsePumuiPackage } from '../features/edufine-pumui/package'
import { parseRecordPackage, RECORD_MODE_NAME, writtenCount } from '../features/neis-record/package'
import { DEFAULT_SCREEN_MAP, parseScreenMap, type ScreenMap } from '../sites/edufine/screen-map'
import { OFFICES } from '../sites/neis/route-map'
import {
  clearVault,
  getSettings,
  journeys,
  lockVault,
  openVault,
  saveVault,
  setSettings,
  vaultState,
} from './journey'
import {
  PAGE_REQUESTS,
  POPUP_REQUESTS,
  type Moved,
  type NativeReply,
  type PopupReply,
  type PopupState,
} from './messages'

/** how old the stored 화면 이름표 may get before the next page asks for a fresh one */
const MAP_REFRESH_MS = 12 * 3_600_000
/** how long the popup's send waits for the page to say the site runs there */
const RUN_ANSWER_MS = 3_000
/** how long the page has to take the work the popup's send named */
const RUN_TAKE_MS = 30_000

type Sender = {
  url?: string
  documentId?: string
  frameId?: number
  tab?: { id?: number; openerTabId?: number }
}
type Tab = { id?: number; windowId?: number; url?: string }

// Chrome storage has no compare-and-swap. Funnel inbox checks and writes through one queue.
let inboxQueue = Promise.resolve()
function withInbox<T>(run: () => Promise<T>): Promise<T> {
  const result = inboxQueue.then(run)
  inboxQueue = result.then(
    () => {},
    () => {},
  )
  return result
}

type Checked = { ok: true } | { ok: false; reason: string }
/** each task's check of its work text (nothing else is kept or filled) and its popup line */
const TASKS: Readonly<
  Record<string, { check(text: string): Checked; summary(text: string): string }>
> = {
  'edufine-pumui': {
    check: (t) => parsePumuiPackage(t),
    summary: (t) => {
      const p = parsePumuiPackage(t)
      return p.ok ? '「' + p.pkg.title + '」 품목 ' + p.pkg.items.length + '개' : ''
    },
  },
  'neis-record': {
    check: (t) => parseRecordPackage(t),
    summary: (t) => {
      const p = parseRecordPackage(t)
      if (!p.ok) return ''
      // the web app's title already says what and how many ("과학 세특 · 3명")
      return /\d+명$/.test(p.pkg.title)
        ? p.pkg.title
        : RECORD_MODE_NAME[p.pkg.mode] + ' ' + writtenCount(p.pkg.students) + '명 · ' + p.pkg.title
    },
  },
}
/** what came from the web app or the desktop app before work carried a task name */
const PUMUI = 'edufine-pumui'
const UNKNOWN_TASK = '이 확장이 모르는 업무예요. 확장을 업데이트해 주세요.'
const SITES: readonly SiteId[] = ['edufine', 'neis']

/** the task a request names, when this extension has it */
function taskOf(feature: unknown): string | null {
  return typeof feature === 'string' && featureInfo(feature) && TASKS[feature] ? feature : null
}

const siteOf = (payload: unknown): SiteId | null => {
  const s = (payload as { site?: unknown } | null)?.site
  return SITES.find((x) => x === s) ?? null
}

/** a page of the task's site: NEIS work hosts, or K-에듀파인 on go.kr (127.0.0.1 in the test build) */
function onSite(site: SiteId, url: string | undefined): boolean {
  try {
    const u = new URL(String(url))
    if (__DEV__) return u.hostname === '127.0.0.1'
    if (u.protocol !== 'https:') return false
    return site === 'neis'
      ? isNeisHost(u.hostname) && u.hostname !== 'www.neis.go.kr'
      : u.hostname.endsWith('.go.kr')
  } catch {
    return false
  }
}

/** a page of the 똑딱작업실 web app (127.0.0.1 in the test build) */
function onWebApp(url: string | undefined): boolean {
  try {
    const u = new URL(String(url))
    return __DEV__ ? u.hostname === '127.0.0.1' : WEB_APP_ORIGINS.includes(u.origin)
  } catch {
    return false
  }
}

/**
 * 0.4.0 kept one waiting 품의 and one K-에듀파인 address under other keys; move them over
 * before any request is answered, so an update loses neither.
 */
async function migrate(): Promise<void> {
  const stored = (await chrome.storage.local.get([
    'pending',
    'edufinePlace',
    'edufineTabId',
    inboxKey(PUMUI),
    placeKey('edufine'),
  ])) as Record<string, unknown>
  const changes = [migrateInbox(stored), migratePlaces(stored)]
  const set = Object.assign({}, ...changes.map((c) => c.set)) as Record<string, unknown>
  const remove = changes.flatMap((c) => c.remove)
  if (Object.keys(set).length) await chrome.storage.local.set(set)
  if (remove.length) await chrome.storage.local.remove(remove)
}

/** keep the latest work for a task (newer work replaces what was held) */
async function keep(task: string, entry: InboxEntry): Promise<void> {
  await chrome.storage.local.set({ [inboxKey(task)]: entry })
}

async function inbox(task: string): Promise<InboxEntry | null> {
  const key = inboxKey(task)
  const entry = freshEntry((await chrome.storage.local.get(key))[key], Date.now())
  if (!entry) await chrome.storage.local.remove(key)
  return entry
}

async function placeFor(site: SiteId): Promise<Place | null> {
  const key = placeKey(site)
  const stored = (await chrome.storage.local.get(key)) as Record<string, unknown>
  return readPlace(stored[key])
}

async function getMap(): Promise<ScreenMap> {
  const { screenMap } = await chrome.storage.local.get('screenMap')
  const stored = screenMap && parseScreenMap(JSON.stringify(screenMap))
  if (!stored) return DEFAULT_SCREEN_MAP
  // a table from before the menu part (stored, or served by an older web app) keeps the
  // built-in menu names
  return stored.menu ? stored : { ...stored, menu: DEFAULT_SCREEN_MAP.menu }
}

/** fetches the 화면 이름표 the web app serves; keeps the one it has when that fails */
async function refreshMap(): Promise<void> {
  if (__DEV__) return
  try {
    const res = await fetch(SCREEN_MAP_URL, { cache: 'no-store' })
    const map = res.ok ? parseScreenMap(await res.text()) : null
    if (map) await chrome.storage.local.set({ screenMap: map })
  } catch {
    /* offline or the web app is down: the stored or built-in 이름표 stays */
  }
  await chrome.storage.local.set({ screenMapCheckedAt: Date.now() })
}

async function refreshMapIfStale(): Promise<void> {
  const { screenMapCheckedAt } = await chrome.storage.local.get('screenMapCheckedAt')
  if (Date.now() - Number(screenMapCheckedAt ?? 0) > MAP_REFRESH_MS) await refreshMap()
}

function native(message: unknown): Promise<NativeReply> {
  return new Promise((resolve) => {
    try {
      chrome.runtime.sendNativeMessage(
        NATIVE_HOST_NAME,
        message,
        (reply: NativeReply | undefined) => {
          const err = chrome.runtime.lastError
          if (err) {
            const missing = /not found|forbidden|not allowed|specified native messaging host/i.test(
              String(err.message),
            )
            resolve({ ok: false, state: missing ? 'missing' : 'off', reason: String(err.message) })
            return
          }
          resolve(reply ?? { ok: false, state: 'off', reason: '응답 없음' })
        },
      )
    } catch (e) {
      resolve({ ok: false, state: 'missing', reason: String(e) })
    }
  })
}

/** the popup or the settings page of this extension */
const fromPopup = (sender: { url?: string }): boolean =>
  ['popup.html', 'options.html'].some(
    (page) => sender.url === 'chrome-extension://' + chrome.runtime.id + '/' + page,
  ) ||
  // the test build opens the popup in a tab, naming the page tab (?tab=)
  (__DEV__ &&
    String(sender.url).startsWith('chrome-extension://' + chrome.runtime.id + '/popup.html?'))

/** a site page the extension may remember: https on go.kr (127.0.0.1 in the test build) */
function placeOf(url: string | undefined): Place | null {
  try {
    const u = new URL(String(url))
    const ok =
      (u.protocol === 'https:' && u.hostname.endsWith('.go.kr')) ||
      (__DEV__ && u.hostname === '127.0.0.1')
    return ok ? { origin: u.origin, path: u.pathname } : null
  } catch {
    return null
  }
}

/**
 * The desktop app's /go page (its versions up to 0.15.5): bring the tab where the task's
 * site ran last forward, or open that address in a new tab, then close the /go page.
 */
async function goToSite(
  site: SiteId,
  fromTabId: number | undefined,
  closeFrom: boolean,
): Promise<{ moved: Moved }> {
  const place = await placeFor(site)
  if (!place) return { moved: 'unknown' }
  type OpenTab = { id: number; windowId: number; url?: string }
  const isPlace = (t: OpenTab | undefined): t is OpenTab =>
    !!t && t.id !== fromTabId && !!t.url && new URL(t.url).origin === place.origin
  // the very tab the site ran in last, else any tab on that address
  const last: OpenTab | undefined =
    place.tabId === undefined
      ? undefined
      : await chrome.tabs.get(place.tabId).catch(() => undefined)
  const host = new URL(place.origin)
  const tab = isPlace(last)
    ? last
    : (
        (await chrome.tabs.query({ url: host.protocol + '//' + host.hostname + '/*' })) as OpenTab[]
      ).find(isPlace)
  let moved: Moved
  if (tab) {
    await chrome.tabs.update(tab.id, { active: true })
    await chrome.windows.update(tab.windowId, { focused: true }).catch(() => undefined)
    moved = 'focused'
  } else {
    await chrome.tabs.create({ url: place.origin + place.path })
    moved = 'opened'
  }
  if (closeFrom && fromTabId !== undefined)
    await chrome.tabs.remove(fromTabId).catch(() => undefined)
  return { moved }
}

async function tabOf(tabId: unknown): Promise<Tab | undefined> {
  return typeof tabId === 'number' ? chrome.tabs.get(tabId).catch(() => undefined) : undefined
}

async function popupState(): Promise<PopupState> {
  const state: PopupState = {}
  for (const f of FEATURES) {
    const entry = await withInbox(() => inbox(f.id))
    state[f.id] = entry
      ? { summary: TASKS[f.id].summary(entry.text), from: entry.from, receivedAt: entry.receivedAt }
      : null
  }
  return state
}

/** [웹앱에서 가져오기]: the work the web app page in that tab has ready (window.__ttokttakWork) */
async function pullFromWebApp(tabId: unknown): Promise<PopupReply> {
  const tab = await tabOf(tabId)
  if (!tab?.id || !onWebApp(tab.url))
    return { ok: false, reason: '똑딱작업실 웹앱 화면에서 눌러 주세요.' }
  let results: { result?: unknown }[]
  try {
    results = await chrome.scripting.executeScript({
      target: { tabId: tab.id, allFrames: true },
      world: 'MAIN',
      func: () => {
        const take = (window as { __ttokttakWork?: () => unknown }).__ttokttakWork
        return typeof take === 'function' ? take() : null
      },
    })
  } catch {
    return { ok: false, reason: '웹앱 화면을 읽지 못했어요. 웹앱을 새로 고친 뒤 다시 눌러 주세요.' }
  }
  const got: string[] = []
  for (const frame of results) {
    for (const item of Array.isArray(frame.result) ? frame.result : []) {
      const task = taskOf((item as { feature?: unknown })?.feature)
      const text = String((item as { text?: unknown })?.text ?? '')
      if (!task || got.includes(task) || !TASKS[task].check(text).ok) continue
      await withInbox(() =>
        keep(task, { text, from: 'web', receivedAt: Date.now(), requestId: crypto.randomUUID() }),
      )
      got.push(task)
    }
  }
  if (!got.length)
    return {
      ok: false,
      reason:
        '가져올 자료가 없어요. 웹앱에서 생기부 글이나 품의서를 만든 화면을 연 채로 다시 눌러 주세요.',
    }
  return {
    ok: true,
    message: '가져왔어요: ' + got.map((t) => featureInfo(t)!.title).join(', '),
  }
}

/** a paste or a file in the popup: whichever task's check takes it */
async function keepPaste(text: unknown): Promise<PopupReply> {
  const work = String(text ?? '').trim()
  const task = FEATURES.map((f) => f.id).find((id) => TASKS[id].check(work).ok)
  if (!task) return { ok: false, reason: '똑딱작업실에서 복사한 생기부나 품의 자료가 아니에요.' }
  await withInbox(() =>
    keep(task, {
      text: work,
      from: 'paste',
      receivedAt: Date.now(),
      requestId: crypto.randomUUID(),
    }),
  )
  return { ok: true, message: '넣었어요: ' + featureInfo(task)!.title }
}

const NOT_READY: Readonly<Record<SiteId, string>> = {
  neis: '나이스 입력 표가 보이는 화면을 찾지 못했어요. 입력 화면을 열고 학급을 조회한 뒤 다시 눌러 주세요. 확장을 설치한 뒤 처음이라면 나이스 화면을 새로 고쳐(F5) 주세요.',
  edufine:
    'K-에듀파인 화면을 찾지 못했어요. 품의등록 화면을 연 뒤 다시 눌러 주세요. 확장을 설치한 뒤 처음이라면 화면을 새로 고쳐(F5) 주세요.',
}

/** asks the page in that tab to fill the task's work; true when the task's site answered there */
async function askToFill(tabId: number, task: string): Promise<boolean> {
  await chrome.storage.session.set({ run: { tabId, feature: task, at: Date.now() } })
  const answered = await Promise.race([
    chrome.tabs.sendMessage(tabId, { type: 'run', feature: task }).then(
      (r: { ok?: boolean } | undefined) => r?.ok === true,
      () => false,
    ),
    new Promise<boolean>((resolve) => setTimeout(() => resolve(false), RUN_ANSWER_MS)),
  ])
  if (!answered) await chrome.storage.session.remove('run')
  return answered
}

/** the way to a NEIS screen from wherever the teacher is ([나이스로 보내기], [명부 받기]) */
const ways = journeys({
  recordText: async () => (await withInbox(() => inbox('neis-record')))?.text ?? null,
  fill: (tabId) => askToFill(tabId, 'neis-record'),
  routes: async () => (await getMap()).neis ?? null,
})

/** a send button in the popup: the page open in that tab fills itself with the task's work */
async function startRun(feature: unknown, tabId: unknown): Promise<PopupReply> {
  const task = taskOf(feature)
  if (!task) return { ok: false, reason: UNKNOWN_TASK }
  const info = featureInfo(task)!
  if (!(await withInbox(() => inbox(task))))
    return {
      ok: false,
      reason:
        '받은 ' +
        info.title +
        ' 자료가 없어요. 먼저 [웹앱에서 가져오기]를 누르거나 웹앱에서 보내 주세요.',
    }
  const tab = await tabOf(tabId)
  if (!tab?.id || !onSite(info.site, tab.url))
    return { ok: false, reason: SITE_NAMES[info.site].name + ' 화면에서 눌러 주세요.' }
  if (await askToFill(tab.id, task))
    return { ok: true, message: SITE_NAMES[info.site].name + ' 화면에서 입력을 시작해요.' }
  return { ok: false, reason: NOT_READY[info.site] }
}

/** the page in the tab the popup's send named takes the work, once */
async function takeRun(feature: unknown, sender: Sender): Promise<{ ok: boolean; text?: string }> {
  const task = taskOf(feature)
  const { run } = (await chrome.storage.session.get('run')) as {
    run?: { tabId: number; feature: string; at: number }
  }
  if (
    !task ||
    !run ||
    run.feature !== task ||
    run.tabId !== sender.tab?.id ||
    Date.now() - run.at > RUN_TAKE_MS ||
    !onSite(featureInfo(task)!.site, sender.url)
  )
    return { ok: false }
  await chrome.storage.session.remove('run')
  const entry = await withInbox(() => inbox(task))
  return entry ? { ok: true, text: entry.text } : { ok: false }
}

async function handle(msg: { type: string; payload?: unknown }, sender: Sender): Promise<unknown> {
  const popup = (POPUP_REQUESTS as readonly string[]).includes(msg.type)
  if (popup ? !fromPopup(sender) : !(PAGE_REQUESTS as readonly string[]).includes(msg.type))
    return { ok: false, reason: '허용되지 않은 요청이에요.' }
  await withInbox(migrate)
  const payload = (msg.payload ?? {}) as {
    feature?: unknown
    tabId?: unknown
    text?: unknown
    kind?: unknown
    id?: unknown
    password?: unknown
    pin?: unknown
    office?: unknown
    reason?: unknown
  }
  switch (msg.type) {
    case 'map:get':
      void refreshMapIfStale()
      return getMap()
    case 'site:seen': {
      // the page found a site running: remember where, from the sender's own address
      const site = siteOf(msg.payload)
      const tabId = sender.tab?.id
      const browserTab =
        typeof tabId === 'number' ? await chrome.tabs.get(tabId).catch(() => undefined) : undefined
      // The work UI can live inside an iframe. Remember the browser tab the teacher
      // actually visits, so reopening does not navigate to a detached inner frame.
      const place = placeOf(browserTab?.url) ?? placeOf(sender.url)
      if (site && place) {
        await chrome.storage.local.set({
          [placeKey(site)]: typeof tabId === 'number' ? { ...place, tabId } : place,
        })
      }
      return { ok: Boolean(site && place) }
    }
    case 'run:take':
      return takeRun(payload.feature, sender)
    case 'desktop:ping':
      return native({ type: 'ping' })
    case 'web:state': {
      const { lastWebContact } = await chrome.storage.local.get('lastWebContact')
      return { state: lastWebContact ? 'ok' : 'unknown' }
    }
    case 'popup:state':
      return popupState()
    case 'web:pull':
      return pullFromWebApp(payload.tabId)
    case 'paste:keep':
      return keepPaste(payload.text)
    case 'run:start':
      return startRun(payload.feature, payload.tabId)
    case 'inbox:clear':
      await withInbox(() => chrome.storage.local.remove(FEATURES.map((f) => inboxKey(f.id))))
      return { ok: true, message: '받은 자료를 지웠어요.' }
    case 'journey:start':
      return ways.start(payload.kind === 'roster' ? 'roster' : 'record', payload.tabId)
    case 'journey:stop':
      return ways.stop()
    case 'survey:record':
      return ways.record(payload.tabId)
    case 'vault:state':
      return vaultState()
    case 'vault:save':
      return saveVault(payload)
    case 'vault:open':
      return openVault(payload.pin)
    case 'vault:lock':
      return lockVault()
    case 'vault:clear':
      return clearVault()
    case 'settings:get':
      return { ...(await getSettings()), offices: OFFICES }
    case 'settings:set':
      return setSettings(payload)
  }
  return { ok: false, reason: '알 수 없는 요청이에요.' }
}

async function handleExternal(
  msg: { type?: string; text?: unknown; feature?: unknown; requestId?: unknown },
  sender: { origin?: string; url?: string; tab?: { id?: number } },
): Promise<unknown> {
  let url: URL
  try {
    url = new URL(sender.origin ?? sender.url ?? '')
  } catch {
    return { ok: false, reason: '허용되지 않은 곳에서 온 요청이에요.' }
  }
  const allowed = __DEV__
    ? url.protocol === 'http:' && url.hostname === '127.0.0.1'
    : WEB_APP_ORIGINS.includes(url.origin)
  if (!allowed) return { ok: false, reason: '허용되지 않은 곳에서 온 요청이에요.' }
  await withInbox(migrate)
  await chrome.storage.local.set({ lastWebContact: Date.now() })
  if (msg.type === 'ping') return { ok: true, version: __VERSION__ }
  if (msg.type === 'work:capabilities') return { ok: true, manualFillProtocol: 1 }
  // A web send only keeps the work; the teacher fills it from the popup's send button.
  if (msg.type === 'work:send' || msg.type === 'pumui:send') {
    const task = taskOf(msg.type === 'pumui:send' ? PUMUI : msg.feature)
    if (!task) return { ok: false, reason: UNKNOWN_TASK }
    const text = String(msg.text ?? '')
    const checked = TASKS[task].check(text)
    if (!checked.ok) return { ok: false, reason: checked.reason }
    const requestId = msg.requestId === undefined ? crypto.randomUUID() : msg.requestId
    if (typeof requestId !== 'string' || !/^[a-f0-9-]{36}$/i.test(requestId))
      return { ok: false, reason: '잘못된 작업 번호예요.' }
    await withInbox(() => keep(task, { text, from: 'web', receivedAt: Date.now(), requestId }))
    return { ok: true, stored: true, requestId }
  }
  // the desktop app's /go page (edufine:go from /edufine/go)
  if (msg.type === 'go' || msg.type === 'edufine:go') {
    const task = taskOf(msg.type === 'edufine:go' ? PUMUI : msg.feature)
    if (!task) return { ok: false, reason: UNKNOWN_TASK }
    const { moved } = await goToSite(featureInfo(task)!.site, sender.tab?.id, true)
    return { ok: true, moved }
  }
  return { ok: false, reason: '알 수 없는 요청이에요.' }
}

chrome.runtime.onMessage.addListener(
  (
    msg: { type: string; payload?: unknown },
    sender: Sender,
    sendResponse: (r: unknown) => void,
  ) => {
    void handle(msg, sender).then(sendResponse, () =>
      sendResponse({ ok: false, reason: '확장 프로그램 요청을 처리하지 못했어요.' }),
    )
    return true
  },
)

chrome.runtime.onMessageExternal.addListener(
  (
    msg: { type?: string; text?: unknown; feature?: unknown; requestId?: unknown },
    sender: { origin?: string; url?: string; tab?: { id?: number } },
    sendResponse: (r: unknown) => void,
  ) => {
    void handleExternal(msg, sender).then(sendResponse, () =>
      sendResponse({ ok: false, reason: '확장 프로그램 요청을 처리하지 못했어요.' }),
    )
    return true
  },
)

// earlier versions registered the page scripts at run time and kept a work lease, receipts
// and an auto-open mark; the manifest declares the scripts now and those keys are not used
chrome.runtime.onInstalled.addListener(() => {
  void chrome.scripting.unregisterContentScripts().catch(() => undefined)
  void chrome.storage.local.remove([
    'settings',
    'autoOpenUntil',
    ...FEATURES.flatMap((f) => ['lease:' + f.id, 'receipts:' + f.id, 'autoOpen:' + f.id]),
  ])
  void withInbox(migrate)
  void refreshMap()
})
chrome.runtime.onStartup.addListener(() => void refreshMapIfStale())
// the way to a NEIS screen goes on as each page on it finishes loading
chrome.tabs.onUpdated.addListener(
  (tabId: number, change: { status?: string }, tab: { url?: string }) => {
    if (change.status === 'complete') void ways.onTabLoaded(tabId, tab.url)
  },
)
