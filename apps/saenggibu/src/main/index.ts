/**
 * 똑딱생기부's main process: one window with the 생기부 page, the built-in 똑딱AI started
 * with the app, the roster/texts file picker and 나이스로 보내기 in the app's own browser.
 * It shares no code or settings with 똑딱작업실: its own name, app id and user-data folder.
 */
import { join } from 'node:path'
import {
  BrowserWindow,
  app,
  dialog,
  ipcMain,
  powerMonitor,
  powerSaveBlocker,
  session,
  shell,
  type IpcMainInvokeEvent,
  type WebContents,
} from 'electron'
import { CHANNELS, type AskRequest } from '../shared/api'
import {
  MODEL_BYTES,
  MODEL_FILES,
  MODEL_NAME,
  MODEL_PAGE,
  RECORD_FORMAT,
  type ModelSpec,
} from '../shared/model'
import { askFailure, pickTurn, type RecordFormat } from './ai-turn'
import { LocalAi, type ModelSource } from './local-ai'
import { ModelStore } from './model-store'
import { neisRequest } from './neis-driver'
import {
  NeisSettingsStore,
  createSaenggibuNeisDriver,
  isLegacyNeisEngine,
  neis0135Request,
  probeTeacherBrowserStatus,
  type SaenggibuNeisDriver,
} from './neis-0135'
import { TABLE_EXTENSIONS, readTableFile } from './table-file'

app.setName('똑딱생기부')
// HTTP headers carry ASCII only. Electron writes the app's name into its User-Agent, and
// GitHub's file storage (Azure) refuses a request whose User-Agent has the Korean name with
// HTTP 400 "The request is badly formed": every part of the model not already in GitHub's
// cache failed to download (2026-11-20). The English name stands in for it.
app.userAgentFallback = app.userAgentFallback
  .replace(/[^\x20-\x7e]+\/(\S*)/g, 'TtokttakSaenggibu/$1')
  .replace(/[^\x20-\x7e]/g, '')
// a test run keeps its settings and saved work in a scratch folder
if (process.env.SAENGGIBU_USER_DATA) app.setPath('userData', process.env.SAENGGIBU_USER_DATA)

let win: BrowserWindow | null = null
let neis: SaenggibuNeisDriver | undefined
let neisStore: NeisSettingsStore | undefined
let activeNeisSend:
  | {
      owner: WebContents
      requestId: string
      controller: AbortController
      orphaned: boolean
    }
  | undefined
let closingNeis: Promise<void> | undefined
/** the page holds students' work not kept with [임시 저장]; closing asks first */
let unsaved = false
/** the teacher answered the question: this close goes through */
let closing = false
/** the question is on screen: another close (a second Cmd+Q) does not ask again */
let asking = false

/**
 * The model: the base and the 생기부 adapter, downloaded into userData/ai. A development run
 * may point at the files (SAENGGIBU_MODEL_FILE, with SAENGGIBU_ADAPTER_FILE) or, for the
 * download tests, at one other file to download instead of both (SAENGGIBU_MODEL_URL, _BYTES,
 * _SHA256, and _IDLE_MS for a short stall limit); an installed app ignores all of them.
 */
const modelDir = join(app.getPath('userData'), 'ai')

function modelSource(): ModelSource {
  const env = process.env
  if (!app.isPackaged && env.SAENGGIBU_MODEL_FILE)
    return { file: env.SAENGGIBU_MODEL_FILE, adapter: env.SAENGGIBU_ADAPTER_FILE || undefined }
  const specs: readonly ModelSpec[] =
    !app.isPackaged && env.SAENGGIBU_MODEL_URL
      ? [
          {
            file: MODEL_FILES[0].file,
            url: env.SAENGGIBU_MODEL_URL,
            bytes: Number(env.SAENGGIBU_MODEL_BYTES),
            sha256: env.SAENGGIBU_MODEL_SHA256 ?? '',
          },
        ]
      : MODEL_FILES
  const idleMs = !app.isPackaged ? Number(env.SAENGGIBU_MODEL_IDLE_MS) || undefined : undefined
  // the download's own connections (with the system's proxy settings, as Chromium has them),
  // kept apart from the page and without a disk cache: the 2 GB answer goes to the model only
  const downloads = () => {
    const ses = session.fromPartition('model-download', { cache: false })
    ses.setUserAgent(app.userAgentFallback)
    return ses
  }
  const stores = specs.map(
    (spec) =>
      new ModelStore(
        modelDir,
        spec,
        (url, init) =>
          url
            ? downloads().fetch(url, { ...init, cache: 'no-store' })
            : Promise.reject(new Error('똑딱AI 생기부 V10 파일을 다시 넣어 주세요.')),
        { idleMs, reconnect: () => downloads().closeAllConnections() },
      ),
  )
  return { stores }
}

/**
 * The form the 생기부 adapter is asked in (shared/model.ts RECORD_FORMAT). A development run may
 * try the other with SAENGGIBU_RECORD_FORMAT (instructions or compact), e.g. a new adapter given
 * by SAENGGIBU_ADAPTER_FILE before it is pinned; an installed app ignores it.
 */
function recordFormat(): RecordFormat {
  const asked = process.env.SAENGGIBU_RECORD_FORMAT
  return !app.isPackaged && (asked === 'instructions' || asked === 'compact')
    ? asked
    : RECORD_FORMAT
}
const ai = new LocalAi(process.resourcesPath, modelSource())

function createWindow(): void {
  unsaved = false
  closing = false
  win = new BrowserWindow({
    width: 1180,
    height: 860,
    minWidth: 760,
    minHeight: 560,
    title: '똑딱생기부',
    show: false,
    backgroundColor: '#fafafa',
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
    },
  })
  win.once('ready-to-show', () => win?.show())
  // students' names, notes and texts live in the page until [임시 저장]: a close (the
  // window's button, Cmd+Q, Alt+F4) asks before they go, as a document editor does
  win.on('close', (event) => {
    if (!unsaved || closing || !win) return
    event.preventDefault()
    if (asking) return
    asking = true
    const owner = win
    void dialog
      .showMessageBox(owner, {
        type: 'warning',
        buttons: ['임시 저장하고 닫기', '저장하지 않고 닫기', '취소'],
        defaultId: 0,
        cancelId: 2,
        noLink: true,
        message: '저장하지 않은 학생 글이 있어요.',
        detail:
          '닫으면 지금 입력한 학생 이름, 관찰 기록, AI가 쓴 글이 사라져요. 임시 저장하면 다음에 [불러오기]로 다시 열 수 있어요.',
      })
      .then(({ response }) => {
        asking = false
        if (owner.isDestroyed()) return
        if (response === 0) owner.webContents.send(CHANNELS.saveBeforeClose)
        else if (response === 1) {
          closing = true
          owner.close()
        }
      })
  })
  win.on('closed', () => {
    win = null
  })
  const contents = win.webContents
  const cancelNeis = () => {
    if (activeNeisSend?.owner !== contents) return
    activeNeisSend.orphaned = true
    activeNeisSend.controller.abort()
  }
  contents.once('destroyed', cancelNeis)
  contents.on('render-process-gone', cancelNeis)
  contents.on('did-start-navigation', ({ isMainFrame, isSameDocument }) => {
    if (isMainFrame && !isSameDocument) cancelNeis()
  })
  // links open in the system browser; the page itself never navigates away
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https:\/\//.test(url)) void shell.openExternal(url)
    return { action: 'deny' }
  })
  win.webContents.on('will-navigate', (event) => event.preventDefault())
  if (process.env.ELECTRON_RENDERER_URL) void win.loadURL(process.env.ELECTRON_RENDERER_URL)
  else void win.loadFile(join(__dirname, '../renderer/index.html'))
}

function registerIpc(): void {
  ai.onState((state) => win?.webContents.send(CHANNELS.aiStateChanged, state))
  // while the model downloads, the computer does not fall asleep by itself (as a browser
  // download keeps it awake); a closed lid still sleeps, and the download goes on after
  let awake: number | null = null
  ai.onState((state) => {
    const busy = state.state === 'downloading' || state.state === 'verifying'
    if (busy && awake === null) awake = powerSaveBlocker.start('prevent-app-suspension')
    if (!busy && awake !== null) {
      powerSaveBlocker.stop(awake)
      awake = null
    }
  })
  powerMonitor.on('resume', () => ai.resumeDropped())
  powerMonitor.on('unlock-screen', () => ai.resumeDropped())
  ipcMain.handle(CHANNELS.aiState, () => ai.current())
  ipcMain.handle(CHANNELS.modelInfo, () => ({
    name: MODEL_NAME,
    bytes: MODEL_BYTES,
    page: MODEL_PAGE,
  }))
  ipcMain.handle(CHANNELS.retryModel, () => {
    void ai.prepare()
  })
  ipcMain.handle(CHANNELS.importModel, async (event) => {
    const owner = BrowserWindow.fromWebContents(event.sender) ?? win
    if (!owner) return null
    const picked = await dialog.showOpenDialog(owner, {
      title: '받아 둔 똑딱AI 파일 고르기 (기본 모델과 생기부 어댑터)',
      filters: [{ name: '똑딱AI 모델', extensions: ['gguf'] }],
      properties: ['openFile', 'multiSelections'],
    })
    if (picked.canceled || picked.filePaths.length === 0) return null
    try {
      await ai.importModel(picked.filePaths)
      return { ok: true }
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) }
    }
  })
  ipcMain.handle(CHANNELS.openModelPage, () => shell.openExternal(MODEL_PAGE))
  ipcMain.handle(CHANNELS.version, () => app.getVersion())
  ipcMain.handle(CHANNELS.ask, async (event, raw: unknown) => {
    const r = (raw ?? {}) as Partial<AskRequest>
    if (
      typeof r.requestId !== 'string' ||
      typeof r.system !== 'string' ||
      typeof r.text !== 'string'
    )
      return { ok: false, error: '요청을 읽지 못했어요.' }
    const temperature =
      typeof r.temperature === 'number' && r.temperature >= 0 && r.temperature <= 1.5
        ? r.temperature
        : 0
    const compact =
      r.compact && typeof r.compact.system === 'string' && typeof r.compact.text === 'string'
        ? {
            system: r.compact.system,
            text: r.compact.text,
            examples: Array.isArray(r.compact.examples)
              ? r.compact.examples.filter(
                  (pair) =>
                    Array.isArray(pair) &&
                    pair.length === 2 &&
                    typeof pair[0] === 'string' &&
                    typeof pair[1] === 'string',
                )
              : [],
            ...(typeof r.compact.grammar === 'string' && r.compact.grammar.length <= 200_000
              ? { grammar: r.compact.grammar }
              : {}),
          }
        : undefined
    const turn = pickTurn(
      { system: r.system, text: r.text, temperature, ...(compact ? { compact } : {}) },
      recordFormat(),
    )
    try {
      // the text so far, to the page that asked, at most every 50 ms (a token is ~20 ms)
      const requestId = r.requestId
      let sentAt = 0
      const onPartial =
        r.stream === true
          ? (text: string) => {
              const now = Date.now()
              if (now - sentAt < 50 || event.sender.isDestroyed()) return
              sentAt = now
              event.sender.send(CHANNELS.askPartial, requestId, text)
            }
          : undefined
      const text = await ai.ask(
        requestId,
        turn.system,
        turn.text,
        turn.sampling,
        turn.examples,
        onPartial,
      )
      return { ok: true, text }
    } catch (err) {
      return askFailure(err)
    }
  })
  ipcMain.on(CHANNELS.unsaved, (_event, value: unknown) => {
    unsaved = value === true
  })
  ipcMain.handle(CHANNELS.closeNow, (event) => {
    const owner = BrowserWindow.fromWebContents(event.sender)
    if (!owner) return
    closing = true
    owner.close()
  })
  ipcMain.handle(CHANNELS.cancel, (_event, id: unknown) => {
    if (typeof id === 'string') ai.cancel(id)
  })
  ipcMain.handle(CHANNELS.readTableFile, async (event) => {
    const owner = BrowserWindow.fromWebContents(event.sender) ?? win
    if (!owner) return null
    const picked = await dialog.showOpenDialog(owner, {
      title: '명렬표나 글 파일 고르기',
      filters: [{ name: '엑셀·CSV', extensions: [...TABLE_EXTENSIONS] }],
      properties: ['openFile'],
    })
    if (picked.canceled || !picked.filePaths[0]) return null
    return readTableFile(picked.filePaths[0])
  })
  const isMainPage = (event: IpcMainInvokeEvent): boolean =>
    event.sender === win?.webContents && event.senderFrame?.parent === null
  const getNeisStore = (): NeisSettingsStore => {
    neisStore ??= new NeisSettingsStore(app.getPath('userData'))
    return neisStore
  }
  const getNeisDriver = (): SaenggibuNeisDriver => {
    neis ??= createSaenggibuNeisDriver(app.getPath('userData'), getNeisStore())
    return neis
  }
  const ownsNeis = (event: IpcMainInvokeEvent, requestId: unknown): boolean =>
    event.senderFrame?.parent === null &&
    activeNeisSend?.owner === event.sender &&
    !activeNeisSend.orphaned &&
    activeNeisSend.requestId === requestId
  ipcMain.handle(CHANNELS.sendToNeis, async (event, text: unknown, requestId: unknown) => {
    const owner = event.sender
    const frame = event.senderFrame
    if (
      owner !== win?.webContents ||
      frame?.parent !== null ||
      typeof text !== 'string' ||
      typeof requestId !== 'string' ||
      !requestId ||
      requestId.length > 100
    )
      return { ok: false, route: 'direct', message: '보낼 내용을 읽지 못했어요.' }
    if (activeNeisSend)
      return { ok: false, route: 'direct', message: '다른 나이스 전송이 진행 중이에요.' }
    const driver = getNeisDriver()
    const controller = new AbortController()
    const request = { owner, requestId, controller, orphaned: false }
    activeNeisSend = request
    const started = Date.now()
    const runSend = isLegacyNeisEngine() ? neisRequest : neis0135Request
    try {
      return await runSend(text, driver, {
        signal: controller.signal,
        onStage: (stage, hint) => {
          if (
            activeNeisSend !== request ||
            request.orphaned ||
            frame.isDestroyed() ||
            frame.detached
          )
            return
          if (controller.signal.aborted && stage !== 'cancelled') return
          frame.send(CHANNELS.neisProgress, {
            requestId,
            stage,
            elapsedMs: Date.now() - started,
            hint,
          })
        },
      })
    } finally {
      if (activeNeisSend === request) activeNeisSend = undefined
    }
  })
  ipcMain.handle(CHANNELS.focusNeisSend, async (event, requestId: unknown) => {
    if (ownsNeis(event, requestId)) await neis?.focusSendWindow()
  })
  ipcMain.handle(CHANNELS.cancelNeisSend, (event, requestId: unknown) => {
    if (ownsNeis(event, requestId)) activeNeisSend?.controller.abort()
  })
  // 나이스에서 가져오기: read only; the same window and profile as 나이스로 보내기
  ipcMain.handle(CHANNELS.readNeisClass, async (event) => {
    if (!isMainPage(event)) return { ok: false, message: '요청을 확인하지 못했어요.' }
    return getNeisDriver().readClass()
  })
  ipcMain.handle(CHANNELS.neisSettingsGet, (event) => {
    if (!isMainPage(event)) return { reason: '', offices: [] }
    return getNeisStore().getSettings()
  })
  ipcMain.handle(CHANNELS.neisSettingsSet, (event, raw: unknown) => {
    if (!isMainPage(event)) return { ok: false, reason: '요청을 확인하지 못했어요.' }
    const input = (raw && typeof raw === 'object' ? raw : {}) as {
      office?: unknown
      reason?: unknown
    }
    return getNeisStore().setSettings({
      ...(typeof input.office === 'string' ? { office: input.office } : {}),
      ...(typeof input.reason === 'string' ? { reason: input.reason } : {}),
    })
  })
  ipcMain.handle(CHANNELS.neisVaultState, (event) => {
    if (!isMainPage(event)) return { saved: false, open: false }
    return getNeisStore().vaultState()
  })
  ipcMain.handle(CHANNELS.neisVaultSave, async (event, raw: unknown) => {
    if (!isMainPage(event)) return { ok: false, reason: '요청을 확인하지 못했어요.' }
    const input = (raw && typeof raw === 'object' ? raw : {}) as {
      id?: unknown
      password?: unknown
      pin?: unknown
    }
    return getNeisStore().saveVault({
      id: typeof input.id === 'string' ? input.id : '',
      password: typeof input.password === 'string' ? input.password : '',
      pin: typeof input.pin === 'string' ? input.pin : '',
    })
  })
  ipcMain.handle(CHANNELS.neisVaultOpen, async (event, pin: unknown) => {
    if (!isMainPage(event)) return { ok: false, reason: '요청을 확인하지 못했어요.' }
    return getNeisStore().openVault(typeof pin === 'string' ? pin : '')
  })
  ipcMain.handle(CHANNELS.neisVaultLock, (event) => {
    if (!isMainPage(event)) return { ok: false, reason: '요청을 확인하지 못했어요.' }
    return getNeisStore().lockVault()
  })
  ipcMain.handle(CHANNELS.neisVaultClear, (event) => {
    if (!isMainPage(event)) return { ok: false, reason: '요청을 확인하지 못했어요.' }
    return getNeisStore().clearVault()
  })
  ipcMain.handle(CHANNELS.neisBrowserStatus, async (event) => {
    if (!isMainPage(event)) return { teacherConnected: false, installedBrowser: false }
    return probeTeacherBrowserStatus()
  })
  ipcMain.handle(CHANNELS.neisLastDiagnostic, (event) => {
    if (!isMainPage(event)) return null
    const diag = neis?.getLastDiagnostic?.() ?? null
    return diag ? JSON.stringify(diag, null, 2) : null
  })
}

if (!app.requestSingleInstanceLock()) {
  app.quit()
} else {
  app.on('second-instance', () => {
    if (!win) return
    if (win.isMinimized()) win.restore()
    win.focus()
  })
  void app.whenReady().then(() => {
    // YouTube's embedded player refuses a page that sends no Referer (error 153); the page is a
    // file page and sends none, so the 사용법 동영상 names the app's site (as 똑딱작업실 does)
    session.defaultSession.webRequest.onBeforeSendHeaders(
      { urls: ['https://www.youtube.com/embed/*'] },
      (details, callback) => {
        callback({
          requestHeaders: { ...details.requestHeaders, Referer: 'https://classddok.com/' },
        })
      },
    )
    registerIpc()
    createWindow()
    // the model is checked (or downloaded once) and loaded while the teacher fills in the
    // page: the first answer is then quick
    void ai.prepare()
    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) createWindow()
    })
  })
  app.on('window-all-closed', () => app.quit())
  app.on('will-quit', (event) => {
    if (closingNeis) {
      event.preventDefault()
      return
    }
    ai.stop()
    neisStore?.lockVault()
    if (!neis) return
    event.preventDefault()
    closingNeis = neis.close().catch(() => undefined)
    neis = undefined
    void closingNeis.finally(() => {
      closingNeis = undefined
      app.quit()
    })
  })
}
