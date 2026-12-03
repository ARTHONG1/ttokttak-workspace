/**
 * Extension background: keeps the 화면 이름표 current, receives work for each task from
 * the 똑딱작업실 web app (externally_connectable) and from the desktop app (native
 * messaging) into that task's 받은 작업함, and answers the page scripts the manifest puts on
 * every https://*.go.kr page (the page script shows the 똑딱 button only on a known site).
 */
import type { SiteId } from '../core/feature'
import { NATIVE_HOST_NAME, SCREEN_MAP_URL, WEB_APP_ORIGINS } from '../core/ids'
import { freshEntry, inboxKey, migrateInbox, type InboxEntry } from '../core/inbox'
import { migratePlaces, placeKey, readPlace, type Place } from '../core/places'
import { featureInfo } from '../core/registry'
import { isNeisHost } from '../sites/neis/grid'
import { parsePumuiPackage } from '../features/edufine-pumui/package'
import { parseRecordPackage } from '../features/neis-record/package'
import { DEFAULT_SCREEN_MAP, parseScreenMap, type ScreenMap } from '../sites/edufine/screen-map'
import { PAGE_REQUESTS, POPUP_REQUESTS, type Moved, type NativeReply } from './messages'

/** how old the stored 화면 이름표 may get before the next page asks for a fresh one */
const MAP_REFRESH_MS = 12 * 3_600_000
/** after a send opens or brings K-에듀파인 forward, its page opens the 똑딱 panel by itself
 * when K-에듀파인 is ready within this time (a login can come first) */
const AUTO_OPEN_MS = 15 * 60_000

type Sender = {
  url?: string
  documentId?: string
  frameId?: number
  documentLifecycle?: string
  tab?: { id?: number; openerTabId?: number }
}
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

/** each task's check of its work text: nothing else is kept, shown or filled */
const CHECKS: Readonly<
  Record<string, (text: string) => { ok: true } | { ok: false; reason: string }>
> = {
  'edufine-pumui': (t) => parsePumuiPackage(t),
  'neis-record': (t) => parseRecordPackage(t),
}
/** what came from the web app or the desktop app before work carried a task name */
const PUMUI = 'edufine-pumui'
const UNKNOWN_TASK = '이 확장이 모르는 업무예요. 확장을 업데이트해 주세요.'
const SITES: readonly SiteId[] = ['edufine', 'neis']

/** the task a request names, when this extension has it */
function taskOf(feature: unknown): string | null {
  return typeof feature === 'string' && featureInfo(feature) && CHECKS[feature] ? feature : null
}

const siteOf = (payload: unknown): SiteId | null => {
  const s = (payload as { site?: unknown } | null)?.site
  return SITES.find((x) => x === s) ?? null
}

const leaseKey = (task: string): string => 'lease:' + task
const receiptKey = (task: string): string => 'receipts:' + task

/** Only known work origins can read or operate on a task's inbox. */
function workOwner(task: string, sender: Sender): string | null {
  try {
    const u = new URL(sender.url ?? '')
    const site = featureInfo(task)?.site
    const allowed =
      (__DEV__ && u.hostname === '127.0.0.1') ||
      (u.protocol === 'https:' &&
        (site === 'neis'
          ? isNeisHost(u.hostname) && u.hostname !== 'www.neis.go.kr'
          : u.hostname === 'klef.ice.go.kr'))
    if (!allowed || sender.tab?.id === undefined || !sender.documentId) return null
    return JSON.stringify([sender.tab.id, sender.frameId ?? 0, sender.documentId, u.origin])
  } catch {
    return null
  }
}

type Lease = { id: string; owner: string }
async function readLease(task: string): Promise<Lease | undefined> {
  const key = leaseKey(task)
  return (await chrome.storage.local.get(key))[key] as Lease | undefined
}

type Receipt = { id: string; at: number; state: 'completed' | 'discarded' }
async function receipts(task: string): Promise<Receipt[]> {
  const key = receiptKey(task)
  const value = (await chrome.storage.local.get(key))[key]
  return Array.isArray(value)
    ? value.filter(
        (r): r is Receipt =>
          typeof r?.id === 'string' &&
          Number.isFinite(r.at) &&
          Date.now() - r.at >= 0 &&
          Date.now() - r.at <= 24 * 3_600_000,
      )
    : []
}

async function finish(task: string, id: string, state: Receipt['state']): Promise<void> {
  const key = receiptKey(task)
  const previous = await receipts(task)
  await chrome.storage.local.set({
    [key]: [...previous.filter((r) => r.id !== id), { id, at: Date.now(), state }].slice(-64),
  })
  await chrome.storage.local.remove([inboxKey(task), leaseKey(task)])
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

/** keep the latest work for a task (a second send replaces the first) */
async function keep(task: string, entry: InboxEntry): Promise<void> {
  await chrome.storage.local.set({ [inboxKey(task)]: entry })
}

async function inbox(task: string): Promise<InboxEntry | null> {
  const key = inboxKey(task)
  const entry = freshEntry((await chrome.storage.local.get(key))[key], Date.now())
  if (!entry) await chrome.storage.local.remove([key, leaseKey(task)])
  if (
    entry?.requestId &&
    (await receipts(task)).some((receipt) => receipt.id === entry.requestId)
  ) {
    await chrome.storage.local.remove([key, leaseKey(task)])
    return null
  }
  if (entry && !entry.requestId) {
    entry.requestId = crypto.randomUUID()
    await keep(task, entry)
  }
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
  // built-in menu names, so the 품의등록 screen still opens by itself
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

const fromPopup = (sender: { url?: string }): boolean =>
  sender.url === 'chrome-extension://' + chrome.runtime.id + '/popup.html'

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
 * [K-에듀파인으로 보내기] in the browser: bring the tab where the task's site ran last forward
 * and open its 똑딱 panel, or open that address in a new tab (the panel opens once the site
 * is ready, after a login). Without a remembered place there is nowhere to go yet. The tab
 * the request came from (the web app, or the desktop app's /go page) is never the target;
 * the /go page is closed once the move is done.
 */
async function goToSite(
  site: SiteId,
  fromTabId: number | undefined,
  closeFrom: boolean,
  task?: string,
): Promise<{ moved: Moved; tabId?: number }> {
  const place = await placeFor(site)
  // Keep the reservation even on a first visit, before any site address is known.
  if (task) await chrome.storage.local.set({ ['autoOpen:' + task]: Date.now() + AUTO_OPEN_MS })
  if (!place) return { moved: 'unknown' }
  type Tab = { id: number; windowId: number; url?: string }
  const isPlace = (t: Tab | undefined): t is Tab =>
    !!t && t.id !== fromTabId && !!t.url && new URL(t.url).origin === place.origin
  // the very tab the site ran in last, else any tab on that address
  const last: Tab | undefined =
    place.tabId === undefined
      ? undefined
      : await chrome.tabs.get(place.tabId).catch(() => undefined)
  const host = new URL(place.origin)
  const tab = isPlace(last)
    ? last
    : (
        (await chrome.tabs.query({ url: host.protocol + '//' + host.hostname + '/*' })) as Tab[]
      ).find(isPlace)
  let moved: Moved
  let tabId: number | undefined
  if (tab) {
    tabId = tab.id
    await chrome.tabs.update(tab.id, { active: true })
    await chrome.windows.update(tab.windowId, { focused: true }).catch(() => undefined)
    if (task) {
      try {
        await chrome.tabs.sendMessage(tab.id, { type: 'panel:open' })
      } catch {
        // The page is still loading or was opened before the extension: it opens on ready.
      }
    }
    moved = 'focused'
  } else {
    tabId = (await chrome.tabs.create({ url: place.origin + place.path })).id
    moved = 'opened'
  }
  if (closeFrom && fromTabId !== undefined)
    await chrome.tabs.remove(fromTabId).catch(() => undefined)
  return { moved, tabId }
}

async function handle(msg: { type: string; payload?: unknown }, sender: Sender): Promise<unknown> {
  const popup = (POPUP_REQUESTS as readonly string[]).includes(msg.type) && fromPopup(sender)
  if (!popup && !(PAGE_REQUESTS as readonly string[]).includes(msg.type))
    return { ok: false, reason: '허용되지 않은 요청이에요.' }
  await withInbox(migrate)
  const payload = (msg.payload ?? {}) as {
    feature?: unknown
    id?: unknown
    state?: unknown
    success?: unknown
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
    case 'panel:auto': {
      const site = siteOf(msg.payload)
      if (!site) return false
      const tasks = Object.keys(CHECKS).filter((task) => featureInfo(task)?.site === site)
      const keys = tasks.map((task) => 'autoOpen:' + task)
      const stored = await chrome.storage.local.get([...keys, 'autoOpenUntil'])
      const active = keys.filter((key) => Number(stored[key] ?? 0) > Date.now())
      if (active.length) {
        await chrome.storage.local.remove(active)
        return true
      }
      // One-time migration from older extensions, where only 품의 used this key.
      if (site === 'edufine' && Number(stored.autoOpenUntil ?? 0) > Date.now()) {
        await chrome.storage.local.remove('autoOpenUntil')
        return true
      }
      return false
    }
    case 'place:get': {
      const place = await placeFor(siteOf(msg.payload) ?? 'edufine')
      return place && { origin: place.origin, path: place.path }
    }
    case 'inbox:peek': {
      const task = taskOf(payload?.feature)
      if (!task || !workOwner(task, sender)) return null
      return withInbox(() => inbox(task))
    }
    case 'inbox:claim':
    case 'inbox:current':
    case 'inbox:clear':
    case 'inbox:discard': {
      const task = taskOf(payload?.feature)
      if (!task || typeof payload.id !== 'string') return { ok: false }
      const owner = workOwner(task, sender)
      if (!owner) return { ok: false }
      const id = payload.id
      return withInbox(async () => {
        const entry = await inbox(task)
        if (entry?.requestId !== id) return { ok: false }
        const lease = await readLease(task)
        const claimed = lease?.id === id
        if (msg.type === 'inbox:claim') {
          if (claimed) return { ok: false }
          await chrome.storage.local.set({ [leaseKey(task)]: { id, owner } })
          return { ok: true }
        }
        if (msg.type === 'inbox:current') return { ok: claimed && lease?.owner === owner }
        if (msg.type === 'inbox:clear') {
          if (!claimed || lease?.owner !== owner) return { ok: false }
          await finish(task, id, 'completed')
        } else {
          if (claimed && lease?.owner !== owner) {
            // A new document in the same tab/frame may discard an interrupted job,
            // but a live different tab is never allowed to take it over.
            const previous = JSON.parse(lease!.owner) as [number, number, string, string]
            const next = JSON.parse(owner) as [number, number, string, string]
            const replaced =
              previous[0] === next[0] &&
              previous[1] === next[1] &&
              previous[2] !== next[2] &&
              previous[3] === next[3]
            const closed = !(await chrome.tabs.get(previous[0]).catch(() => undefined))
            if (!replaced && !closed) return { ok: false }
          }
          await finish(task, id, 'discarded')
        }
        return { ok: true }
      })
    }
    case 'work:take-desktop': {
      // 똑딱작업실 hands work over once (its queue drops it), so it is kept here like work
      // from the web app until the task is done: a look and [취소] does not lose it. An app
      // from before task names (0.15.5) ignores the name and hands over its 품의, which only
      // 에듀파인 품의's check lets in.
      const task = taskOf(payload?.feature)
      if (!task || !workOwner(task, sender))
        return { ok: false, state: 'off', reason: UNKNOWN_TASK }
      return withInbox(async () => {
        const before = await inbox(task)
        if (before) return { ok: true, text: before.text, requestId: before.requestId }
        const reply = await native({ type: 'take', feature: task })
        if (!reply.ok || !reply.text || !CHECKS[task](reply.text).ok)
          return reply.ok ? { ok: true } : reply
        const requestId = crypto.randomUUID()
        await keep(task, { text: reply.text, from: 'desktop', receivedAt: Date.now(), requestId })
        return { ...reply, requestId }
      })
    }
    case 'desktop:ping':
      return native({ type: 'ping' })
    case 'web:state': {
      const { lastWebContact } = await chrome.storage.local.get('lastWebContact')
      return { state: lastWebContact ? 'ok' : 'unknown' }
    }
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
  // Web sends only store work; the teacher opens the destination independently.
  if (msg.type === 'work:send' || msg.type === 'pumui:send') {
    const task = taskOf(msg.type === 'pumui:send' ? PUMUI : msg.feature)
    if (!task) return { ok: false, reason: UNKNOWN_TASK }
    const text = String(msg.text ?? '')
    const checked = CHECKS[task](text)
    if (!checked.ok) return { ok: false, reason: checked.reason }
    const requestId = msg.requestId === undefined ? crypto.randomUUID() : msg.requestId
    if (typeof requestId !== 'string' || !/^[a-f0-9-]{36}$/i.test(requestId))
      return { ok: false, reason: '잘못된 작업 번호예요.' }
    return withInbox(async () => {
      if ((await receipts(task)).some((r) => r.id === requestId))
        return { ok: false, reason: '이미 처리하거나 폐기한 작업이에요.' }
      const existing = await inbox(task)
      if (existing) {
        if (existing.requestId === requestId && existing.text === text && existing.from === 'web')
          return { ok: true, stored: true, requestId }
        return {
          ok: false,
          reason: '받은 작업함에 작업이 있어요. 기존 작업을 처리한 뒤 다시 보내 주세요.',
        }
      }
      await keep(task, { text, from: 'web', receivedAt: Date.now(), requestId })
      await chrome.storage.local.remove('autoOpen:' + task)
      return { ok: true, stored: true, requestId }
    })
  }
  // the desktop app's /go page (edufine:go from /edufine/go): the app holds the work, the
  // panel takes it from there
  if (msg.type === 'go' || msg.type === 'edufine:go') {
    const task = taskOf(msg.type === 'edufine:go' ? PUMUI : msg.feature)
    if (!task) return { ok: false, reason: UNKNOWN_TASK }
    const { moved } = await goToSite(featureInfo(task)!.site, sender.tab?.id, true, task)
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

// earlier versions registered the page scripts at run time for the addresses the teacher
// typed; the manifest declares them now, so drop those registrations and the old settings
chrome.runtime.onInstalled.addListener(() => {
  void chrome.scripting.unregisterContentScripts().catch(() => undefined)
  void chrome.storage.local.remove('settings')
  void withInbox(migrate)
  void refreshMap()
})
chrome.runtime.onStartup.addListener(() => void refreshMapIfStale())
