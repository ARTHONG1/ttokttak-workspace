/**
 * [나이스로 보내기] and [명부 받기] from the popup, the whole way: from any tab to the
 * 업무포털 (its sign-in filled from the PIN-locked vault when the teacher has kept one), on to
 * NEIS, through its menus to the screen, and then the existing fill (or the roster's download).
 * The way survives the pages it passes through: it is kept in chrome.storage.session and goes on
 * whenever one of those pages finishes loading. A step the extension cannot take is left to the
 * teacher with a note on the page, and the way goes on once the page has moved. It signs in at
 * most once per press, so a wrong password never repeats; NEIS's own [저장] stays the teacher's.
 */
import { MAX_WRONG, isSealed, pinProblem, seal, unseal, type SignIn } from '../core/vault'
import { parseRecordPackage } from '../features/neis-record/package'
import { navigateNeis, type NavEvent } from '../sites/neis/navigate'
import {
  isOffice,
  isPortalHost,
  portalUrl,
  routeTo,
  type NeisRoutes,
} from '../sites/neis/route-map'
import { recordScreen } from '../sites/neis/survey'
import { surveyNeisScreen } from '@genoffice/school-transfer/neis-survey'
import type { PopupReply } from './messages'

export type JourneyKind = 'record' | 'roster'

interface Journey {
  id: string
  kind: JourneyKind
  startedAt: number
  tabId?: number
  /** the sign-in was filled once on this press */
  signedIn?: boolean
  /** [나이스] on the 업무포털 was pressed once on this press */
  neisOpened?: boolean
}

export interface NeisSettings {
  /** the 교육청 code (route-map.ts OFFICES) */
  office?: string
  /** what NEIS's 다운로드 사유 box gets when the roster is downloaded */
  reason: string
}

/** what the background lends the way */
export interface JourneyDeps {
  /** the 생기부 work the extension holds, if any */
  recordText(): Promise<string | null>
  /** asks the page in that tab to fill the 생기부 (the popup send's own path); false: no grid answered */
  fill(tabId: number): Promise<boolean>
  /** the 화면 이름표's NEIS changes */
  routes(): Promise<NeisRoutes | null>
}

const JOURNEY = 'journey'
const SETTINGS = 'neisSettings'
const VAULT = 'signInVault'
const WRONG = 'signInWrong'
/** the opened sign-in, in memory only (chrome.storage.session, gone when Chrome closes) */
const OPEN = 'signInOpen'
const LAST = 'neisLastJourney'
/** a press is given up after this long (the teacher may take a while to sign in) */
const JOURNEY_MS = 10 * 60_000
/** the way through NEIS's menus, once NEIS is open */
const NAV_MS = 3 * 60_000
export const DEFAULT_REASON = '학교생활기록부 작성'

const TITLE: Readonly<Record<JourneyKind, string>> = { record: '입력', roster: '명렬표' }

/* ------------------------------------------------------------------ settings and the vault */

export async function getSettings(): Promise<NeisSettings> {
  const stored = ((await chrome.storage.local.get(SETTINGS))[SETTINGS] ??
    {}) as Partial<NeisSettings>
  return {
    ...(isOffice(stored.office) ? { office: stored.office } : {}),
    reason:
      typeof stored.reason === 'string' && stored.reason.trim() ? stored.reason : DEFAULT_REASON,
  }
}

export async function setSettings(change: {
  office?: unknown
  reason?: unknown
}): Promise<PopupReply> {
  const now = await getSettings()
  if (change.office !== undefined && !isOffice(change.office))
    return { ok: false, reason: '교육청을 골라 주세요.' }
  const reason =
    change.reason === undefined ? now.reason : String(change.reason).trim().slice(0, 100)
  await chrome.storage.local.set({
    [SETTINGS]: {
      office: change.office === undefined ? now.office : change.office,
      reason: reason || DEFAULT_REASON,
    },
  })
  return { ok: true, message: '저장했어요.' }
}

export async function vaultState(): Promise<{ saved: boolean; open: boolean }> {
  const saved = isSealed((await chrome.storage.local.get(VAULT))[VAULT])
  const open = Boolean((await chrome.storage.session.get(OPEN))[OPEN])
  return { saved, open: saved && open }
}

export async function saveVault(input: {
  id?: unknown
  password?: unknown
  pin?: unknown
}): Promise<PopupReply> {
  const password = String(input.password ?? '')
  const pin = String(input.pin ?? '')
  if (!password) return { ok: false, reason: '비밀번호를 넣어 주세요.' }
  const problem = pinProblem(pin)
  if (problem) return { ok: false, reason: problem }
  const signIn: SignIn = { id: String(input.id ?? '').trim(), password }
  await chrome.storage.local.set({ [VAULT]: await seal(signIn, pin), [WRONG]: 0 })
  await chrome.storage.session.set({ [OPEN]: signIn })
  return { ok: true, message: '이 PC의 크롬에만 잠가 두었어요. 크롬을 닫으면 다시 잠겨요.' }
}

export async function openVault(pinRaw: unknown): Promise<PopupReply> {
  const sealed = (await chrome.storage.local.get(VAULT))[VAULT]
  if (!isSealed(sealed))
    return { ok: false, reason: '저장한 로그인 정보가 없어요. 설정에서 먼저 저장해 주세요.' }
  const signIn = await unseal(sealed, String(pinRaw ?? ''))
  if (signIn) {
    await chrome.storage.local.set({ [WRONG]: 0 })
    await chrome.storage.session.set({ [OPEN]: signIn })
    return { ok: true, message: '잠금을 풀었어요. 크롬을 닫을 때까지 로그인을 채워 드려요.' }
  }
  const wrong = Number((await chrome.storage.local.get(WRONG))[WRONG] ?? 0) + 1
  if (wrong >= MAX_WRONG) {
    await clearVault()
    return {
      ok: false,
      reason:
        'PIN이 ' +
        MAX_WRONG +
        '번 틀려 저장한 로그인 정보를 지웠어요. 설정에서 다시 저장해 주세요.',
    }
  }
  await chrome.storage.local.set({ [WRONG]: wrong })
  return { ok: false, reason: 'PIN이 맞지 않아요. (' + wrong + '/' + MAX_WRONG + ')' }
}

export async function lockVault(): Promise<PopupReply> {
  await chrome.storage.session.remove(OPEN)
  return { ok: true, message: '잠갔어요.' }
}

export async function clearVault(): Promise<PopupReply> {
  await chrome.storage.local.remove([VAULT, WRONG])
  await chrome.storage.session.remove(OPEN)
  return { ok: true, message: '저장한 로그인 정보를 지웠어요.' }
}

async function openSignIn(): Promise<SignIn | null> {
  const open = (await chrome.storage.session.get(OPEN))[OPEN] as SignIn | undefined
  return open && typeof open.password === 'string' ? open : null
}

/* ------------------------------------------------------------------ in the pages (serialized) */

/** fills the 업무포털's sign-in when exactly one password box shows, and presses its 로그인 */
function signInHere(signIn: {
  id: string
  password: string
}): 'no-form' | 'several' | 'filled' | 'submitted' {
  const visible = (el: Element): boolean =>
    el.getClientRects().length > 0 && getComputedStyle(el).visibility === 'visible'
  const boxes = Array.from(
    document.querySelectorAll<HTMLInputElement>('input[type=password]'),
  ).filter(visible)
  if (!boxes.length) return 'no-form'
  if (boxes.length > 1) return 'several'
  const box = boxes[0]
  const put = (el: HTMLInputElement, value: string): void => {
    el.focus()
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(el, value)
    el.dispatchEvent(new Event('input', { bubbles: true }))
    el.dispatchEvent(new Event('change', { bubbles: true }))
  }
  const scope: ParentNode = box.form ?? box.closest('form,[class*=login],[id*=login]') ?? document
  if (signIn.id) {
    const ids = Array.from(
      scope.querySelectorAll<HTMLInputElement>(
        'input[type=text],input[type=email],input:not([type])',
      ),
    )
      .filter(visible)
      .filter((el) => el.compareDocumentPosition(box) & Node.DOCUMENT_POSITION_FOLLOWING)
    const idBox = ids.at(-1)
    if (idBox && !idBox.value) put(idBox, signIn.id)
  }
  put(box, signIn.password)
  const presses = Array.from(
    scope.querySelectorAll<HTMLElement>(
      'button,input[type=submit],input[type=button],a,[role=button]',
    ),
  )
    .filter(visible)
    .filter((el) =>
      /^(로그인|확인)$/.test(
        ((el as HTMLInputElement).value || el.textContent || '').replace(/\s/g, ''),
      ),
    )
  if (presses.length !== 1) return 'filled'
  presses[0].click()
  return 'submitted'
}

/** presses the 업무포털's way into NEIS when exactly one control says so */
function openNeisHere(): 'pressed' | 'none' | 'several' {
  const visible = (el: Element): boolean => el.getClientRects().length > 0
  const said = (el: HTMLElement): string =>
    (
      el.getAttribute('aria-label') ||
      el.getAttribute('title') ||
      el.textContent ||
      (el.querySelector('img')?.alt ?? '')
    )
      .replace(/\s/g, '')
      .toUpperCase()
  const found = Array.from(
    document.querySelectorAll<HTMLElement>('a,button,[role=button],[role=link]'),
  )
    .filter(visible)
    .filter((el) => ['나이스', 'NEIS', '나이스(NEIS)', '4세대나이스'].includes(said(el)))
  if (found.length === 0) return 'none'
  if (found.length > 1) return 'several'
  found[0].click()
  return 'pressed'
}

/* ------------------------------------------------------------------ the way */

const running = new Set<string>()
const stopped = new Set<string>()
let lastHint = ''

const isNeisWork = (url: string | undefined): boolean => {
  try {
    const u = new URL(String(url))
    return (
      u.protocol === 'https:' &&
      u.hostname.endsWith('.neis.go.kr') &&
      !['www.neis.go.kr', 'open.neis.go.kr'].includes(u.hostname)
    )
  } catch {
    return false
  }
}
const isPortal = (url: string | undefined): boolean => {
  try {
    const u = new URL(String(url))
    return u.protocol === 'https:' && isPortalHost(u.hostname)
  } catch {
    return false
  }
}

/** a note on the page in that tab (its top frame shows the 똑딱작업실 panel) */
function tell(
  tabId: number,
  text: string,
  tone: 'note' | 'warn' | 'done' = 'note',
  stoppable = false,
): void {
  void chrome.tabs
    .sendMessage(tabId, { type: 'status', text, tone, stoppable }, { frameId: 0 })
    .catch(() => undefined)
}

async function load(): Promise<Journey | null> {
  const j = (await chrome.storage.session.get(JOURNEY))[JOURNEY] as Journey | undefined
  if (!j) return null
  if (Date.now() - j.startedAt > JOURNEY_MS) {
    await chrome.storage.session.remove(JOURNEY)
    return null
  }
  return j
}
const save = (j: Journey): Promise<void> => chrome.storage.session.set({ [JOURNEY]: j })

async function focus(tabId: number): Promise<void> {
  const tab = await chrome.tabs.update(tabId, { active: true }).catch(() => null)
  if (tab?.windowId !== undefined)
    await chrome.windows.update(tab.windowId, { focused: true }).catch(() => undefined)
}

async function openTab(
  pattern: string,
  fits: (url: string | undefined) => boolean,
): Promise<number | undefined> {
  const tabs = (await chrome.tabs.query({ url: pattern }).catch(() => [])) as {
    id?: number
    url?: string
  }[]
  return tabs.find((t) => t.id !== undefined && fits(t.url))?.id
}

export function journeys(deps: JourneyDeps) {
  /** what the first student is called, for the way to end on that student's row */
  async function firstName(): Promise<string> {
    const parsed = parseRecordPackage((await deps.recordText()) ?? '')
    return parsed.ok ? (parsed.pkg.students.find((s) => s.name)?.name ?? '') : ''
  }

  async function onNeis(j: Journey, tabId: number): Promise<void> {
    if (running.has(j.id)) return
    running.add(j.id)
    const events: NavEvent[] = []
    let outcome: { ok: boolean; reason?: string } = { ok: false }
    try {
      j.tabId = tabId
      await save(j)
      const settings = await getSettings()
      let route
      if (j.kind === 'record') {
        const parsed = parseRecordPackage((await deps.recordText()) ?? '')
        if (!parsed.ok || !parsed.pkg.destination) {
          tell(
            tabId,
            '보낼 생기부 자료를 찾지 못했어요. 확장 아이콘에서 [웹앱에서 가져오기]를 눌러 주세요.',
            'warn',
          )
          return
        }
        route = routeTo(parsed.pkg.destination, await deps.routes())
      } else route = routeTo('roster', await deps.routes())
      tell(tabId, '나이스 ' + route.titles[0] + ' 화면으로 이동하고 있어요.', 'note', true)
      lastHint = ''
      const result = await navigateNeis(tabId, route, {
        first: j.kind === 'record' ? await firstName() : '',
        reason: settings.reason,
        timeoutMs: NAV_MS,
        onHint: (hint) => {
          if (hint === lastHint) return
          lastHint = hint
          tell(tabId, hint, 'note', true)
        },
        onEvent: (event) => {
          events.push(event)
        },
        stopped: () => stopped.has(j.id),
      })
      outcome = result.ok ? { ok: true } : { ok: false, reason: result.reason }
      if (!result.ok) {
        tell(
          tabId,
          result.reason + ' 화면을 직접 연 뒤 확장 아이콘에서 다시 누르면 거기서부터 이어서 해요.',
          'warn',
        )
        return
      }
      if (j.kind === 'roster') {
        tell(
          tabId,
          '명렬표 엑셀 저장을 눌렀어요. 크롬 다운로드 목록에서 파일을 확인한 뒤, 웹앱 생기부의 [명렬표 불러오기]로 넣어 주세요.',
          'done',
        )
        return
      }
      if (!(await deps.fill(tabId)))
        tell(
          tabId,
          '입력 화면까지 왔어요. 확장 아이콘에서 [나이스로 보내기]를 한 번 더 눌러 주세요.',
          'warn',
        )
    } finally {
      running.delete(j.id)
      stopped.delete(j.id)
      await chrome.storage.session.remove(JOURNEY)
      await chrome.storage.local.set({
        [LAST]: {
          kind: j.kind,
          at: new Date().toISOString(),
          ...outcome,
          events: events.slice(-80),
        },
      })
    }
  }

  async function onPortal(j: Journey, tabId: number): Promise<void> {
    const signIn = await openSignIn()
    const results = (await chrome.scripting
      .executeScript({
        target: { tabId, allFrames: true },
        func: () => document.querySelector('input[type=password]') !== null,
      })
      .catch(() => [])) as { result?: unknown }[]
    const signInShown = results.some((r) => r.result === true)
    if (signInShown) {
      if (!signIn || j.signedIn) {
        const { saved } = await vaultState()
        tell(
          tabId,
          '업무포털에 로그인해 주세요. 로그인하면 나이스 ' +
            TITLE[j.kind] +
            ' 화면까지 이어서 이동해요.' +
            (saved && !signIn ? ' (확장 아이콘에서 PIN을 넣으면 로그인을 채워 드려요.)' : ''),
        )
        return
      }
      j.signedIn = true
      await save(j)
      const filled = (await chrome.scripting
        .executeScript({ target: { tabId, allFrames: true }, func: signInHere, args: [signIn] })
        .catch(() => [])) as { result?: unknown }[]
      const said = filled.map((r) => r.result)
      tell(
        tabId,
        said.includes('submitted')
          ? '저장해 둔 정보로 로그인을 눌렀어요.'
          : said.includes('filled')
            ? '로그인 칸을 채웠어요. [로그인]을 눌러 주세요.'
            : '로그인 칸을 찾지 못했어요. 직접 로그인해 주세요.',
      )
      return
    }
    if (j.neisOpened) return
    j.neisOpened = true
    await save(j)
    const pressed = (await chrome.scripting
      .executeScript({ target: { tabId, allFrames: true }, func: openNeisHere })
      .catch(() => [])) as { result?: unknown }[]
    tell(
      tabId,
      pressed.some((r) => r.result === 'pressed')
        ? '나이스를 여는 중이에요.'
        : '업무포털에서 [나이스]를 눌러 주세요. 나이스가 열리면 이어서 이동해요.',
    )
  }

  return {
    /** a press in the popup */
    async start(kind: JourneyKind, fromTabId: unknown): Promise<PopupReply> {
      if (kind === 'record') {
        const parsed = parseRecordPackage((await deps.recordText()) ?? '')
        if (!parsed.ok)
          return {
            ok: false,
            reason: '받은 생기부 자료가 없어요. 먼저 [웹앱에서 가져오기]를 눌러 주세요.',
          }
        if (!parsed.pkg.destination)
          return {
            ok: false,
            reason:
              '자료에 나이스 화면 정보가 없어요. 웹앱에서 학교급과 과목(창체는 영역)을 고른 뒤 다시 보내 주세요.',
          }
      }
      const here = (
        typeof fromTabId === 'number'
          ? await chrome.tabs.get(fromTabId).catch(() => undefined)
          : undefined
      ) as { id?: number; url?: string } | undefined
      // the browser tests' stand-in NEIS (127.0.0.1) has no menus: its grid is filled as it is
      if (__DEV__ && kind === 'record' && here?.id !== undefined && (await deps.fill(here.id)))
        return { ok: true, message: '나이스 화면에서 입력을 시작해요.' }
      for (const id of running) stopped.add(id)
      const j: Journey = { id: crypto.randomUUID(), kind, startedAt: Date.now() }
      await save(j)
      const neisTab =
        here?.id !== undefined && isNeisWork(here.url)
          ? here.id
          : await openTab('https://*.neis.go.kr/*', isNeisWork)
      if (neisTab !== undefined) {
        await focus(neisTab)
        void onNeis(j, neisTab)
        return {
          ok: true,
          message:
            '나이스에서 ' + TITLE[j.kind] + ' 화면으로 이동해요. 화면 오른쪽 아래에 진행이 보여요.',
        }
      }
      const settings = await getSettings()
      if (!settings.office) {
        await chrome.storage.session.remove(JOURNEY)
        await chrome.runtime.openOptionsPage()
        return { ok: false, reason: '처음 한 번 교육청을 골라 주세요. 설정 창을 열었어요.' }
      }
      const portalTab =
        (here?.id !== undefined && isPortal(here.url) ? here.id : undefined) ??
        (await openTab('https://*.eduptl.kr/*', isPortal))
      if (portalTab !== undefined) {
        await focus(portalTab)
        j.tabId = portalTab
        await save(j)
        void onPortal(j, portalTab)
      } else {
        const tab = (await chrome.tabs.create({ url: portalUrl(settings.office) })) as {
          id?: number
        }
        j.tabId = tab.id
        await save(j)
      }
      return {
        ok: true,
        message:
          '업무포털을 열었어요. 로그인하면 나이스 ' + TITLE[j.kind] + ' 화면까지 이어서 이동해요.',
      }
    },

    /** [멈추기] on the page panel */
    async stop(): Promise<{ ok: true }> {
      for (const id of running) stopped.add(id)
      await chrome.storage.session.remove(JOURNEY)
      return { ok: true }
    },

    /** a tab finished loading: the way goes on there if it is the next place */
    async onTabLoaded(tabId: number, url: string | undefined): Promise<void> {
      const j = await load()
      if (!j) return
      if (isNeisWork(url)) return onNeis(j, tabId)
      if (isPortal(url) && (j.tabId === undefined || j.tabId === tabId)) return onPortal(j, tabId)
    },

    /** 화면 구조 기록 of the tab the popup was opened over, as a file's text */
    async record(
      tabId: unknown,
    ): Promise<{ ok: true; text: string; name: string } | { ok: false; reason: string }> {
      const tab = (
        typeof tabId === 'number' ? await chrome.tabs.get(tabId).catch(() => undefined) : undefined
      ) as { id?: number; url?: string } | undefined
      if (!tab?.id || !(isNeisWork(tab.url) || isPortal(tab.url)))
        return { ok: false, reason: '나이스나 업무포털 화면에서 눌러 주세요.' }
      const route = routeTo('roster', await deps.routes())
      const labels = [
        ...new Set([
          ...route.path.flat(),
          '행동특성및종합의견',
          '창의적체험활동',
          '학기말종합의견',
          '학생생활',
          '성적',
        ]),
      ]
      const frames = (await chrome.scripting
        .executeScript({ target: { tabId: tab.id, allFrames: true }, func: recordScreen })
        .catch(() => [])) as { frameId: number; result?: unknown }[]
      const deep = isNeisWork(tab.url)
        ? ((await chrome.scripting
            .executeScript({
              target: { tabId: tab.id, allFrames: true },
              world: 'MAIN',
              func: surveyNeisScreen,
              args: [labels],
            })
            .catch(() => [])) as { frameId: number; result?: unknown }[])
        : []
      const last = (await chrome.storage.local.get(LAST))[LAST] ?? null
      const at = new Date()
      const text = JSON.stringify(
        {
          extension: __VERSION__,
          at: at.toISOString(),
          frames: frames.map((f) => ({
            frameId: f.frameId,
            screen: f.result,
            eXBuilder6: deep.find((d) => d.frameId === f.frameId)?.result,
          })),
          lastWay: last,
        },
        null,
        1,
      )
      const stamp = at.toISOString().slice(0, 16).replace(/[-:T]/g, '')
      return { ok: true, text, name: 'ttokttak-neis-screen-' + stamp + '.json' }
    },
  }
}
