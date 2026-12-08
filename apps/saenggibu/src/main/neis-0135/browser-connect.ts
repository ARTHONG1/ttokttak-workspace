/**
 * 무확장 브라우저 연결기:
 * 1) 선생님이 이미 로그인해 둔 평소 Chrome/Edge의 원격 디버깅(DevToolsActivePort)에 우선 연결
 * 2) 미설정 시 설치된 순정 Chrome/Edge를 별도 --user-data-dir과 --remote-debugging-port=0으로
 *    실행해 Playwright 자동화 배너(--enable-automation) 없이 CDP로 연결
 * 3) 순정 실행 연결이 실패할 때만 --enable-automation을 끈 launchPersistentContext로 1회 폴백
 */
import { spawn, type ChildProcess } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, rmSync } from 'node:fs'
import { connect as netConnect } from 'node:net'
import { join } from 'node:path'
import type { BrowserContext } from 'playwright-core'
import { findBrowser } from '../neis-driver'
import {
  TEACHER_CONTEXTS,
  connectTeacherBrowser,
  debuggingAddress,
  teacherBrowserFolders,
} from '../teacher-browser'

export interface BrowserStatus {
  teacherConnected: boolean
  teacherBrowser?: 'chrome' | 'edge'
  installedBrowser: boolean
}

function parsePort(fileText: string): number | null {
  const [line] = fileText.split(/\r?\n/)
  if (!line || !/^\d{1,5}$/.test(line)) return null
  const port = Number(line)
  return port > 0 && port <= 65535 ? port : null
}

function isLocalPortOpen(port: number, timeoutMs = 350): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = netConnect({ host: '127.0.0.1', port })
    let settled = false
    const finish = (ok: boolean) => {
      if (settled) return
      settled = true
      socket.destroy()
      resolve(ok)
    }
    socket.setTimeout(timeoutMs)
    socket.once('connect', () => finish(true))
    socket.once('timeout', () => finish(false))
    socket.once('error', () => finish(false))
  })
}

/** Check whether the teacher's regular Chrome/Edge currently exposes DevToolsActivePort. */
export async function probeTeacherBrowserStatus(
  folders: readonly string[] = teacherBrowserFolders(),
  explicitBrowser?: string,
): Promise<BrowserStatus> {
  const installedBrowser = Boolean(findBrowser(explicitBrowser))
  for (const folder of folders) {
    const portFile = join(folder, 'DevToolsActivePort')
    let raw: string
    try {
      raw = readFileSync(portFile, 'utf8')
    } catch {
      continue
    }
    if (!debuggingAddress(raw)) continue
    const port = parsePort(raw)
    if (!port) continue
    if (await isLocalPortOpen(port)) {
      const teacherBrowser = /edge/i.test(folder) ? 'edge' : 'chrome'
      return { teacherConnected: true, teacherBrowser, installedBrowser }
    }
  }
  return { teacherConnected: false, installedBrowser }
}

export interface ConnectBrowserOptions {
  userDataDir: string
  executablePath?: string
  teacherFolders?: readonly string[]
  spawnTimeoutMs?: number
  signal?: AbortSignal
  /** 살아 있는 평소 Chrome/Edge의 원격 디버깅 연결을 시도할 때 안내 힌트를 띄우기 위한 콜백 */
  onTeacherApprovalWait?: (browser: 'chrome' | 'edge') => void
}

async function tryConnectProfile(
  userDataDir: string,
  timeoutMs: number,
  signal?: AbortSignal,
): Promise<BrowserContext | null> {
  const portFile = join(userDataDir, 'DevToolsActivePort')
  let address: string | null
  try {
    address = debuggingAddress(readFileSync(portFile, 'utf8'))
  } catch {
    return null
  }
  if (!address || signal?.aborted) return null
  const { chromium } = await import('playwright-core')
  try {
    const browser = await chromium.connectOverCDP(address, { timeout: timeoutMs, noDefaults: true })
    const context = browser.contexts()[0]
    if (!context || signal?.aborted) {
      await browser.close().catch(() => undefined)
      return null
    }
    return Object.assign(context, { close: () => browser.close() })
  } catch {
    return null
  }
}

async function waitForPortFile(
  portFile: string,
  child: ChildProcess,
  timeoutMs: number,
  signal?: AbortSignal,
): Promise<string | null> {
  const deadline = Date.now() + timeoutMs
  let exited = false
  const onExit = () => {
    exited = true
  }
  child.once('exit', onExit)
  try {
    while (Date.now() < deadline && !signal?.aborted && !exited) {
      try {
        const address = debuggingAddress(readFileSync(portFile, 'utf8'))
        if (address) return address
      } catch {}
      await new Promise((resolve) => setTimeout(resolve, 120))
    }
    return null
  } finally {
    child.off('exit', onExit)
  }
}

export function pureBrowserArgs(userDataDir: string): string[] {
  return [
    `--user-data-dir=${userDataDir}`,
    '--remote-debugging-port=0',
    '--no-first-run',
    '--no-default-browser-check',
  ]
}

async function launchPureDedicatedBrowser(
  executablePath: string,
  userDataDir: string,
  timeoutMs: number,
  signal?: AbortSignal,
): Promise<BrowserContext | null> {
  mkdirSync(userDataDir, { recursive: true, mode: 0o700 })
  // Reuse an already-running dedicated window (e.g. left open across an app restart) before spawning.
  const reused = await tryConnectProfile(userDataDir, 3_000, signal)
  if (reused) return reused

  const portFile = join(userDataDir, 'DevToolsActivePort')
  try {
    if (existsSync(portFile)) rmSync(portFile, { force: true })
  } catch {}

  signal?.throwIfAborted()
  const child = spawn(executablePath, pureBrowserArgs(userDataDir), {
    detached: false,
    stdio: 'ignore',
  })
  child.unref()

  const address = await waitForPortFile(portFile, child, timeoutMs, signal)
  if (!address || signal?.aborted) {
    if (child.exitCode === null) {
      try {
        child.kill()
      } catch {}
    }
    return null
  }

  const { chromium } = await import('playwright-core')
  try {
    const browser = await chromium.connectOverCDP(address, { timeout: 10_000, noDefaults: true })
    const context = browser.contexts()[0]
    if (!context || signal?.aborted) {
      await browser.close().catch(() => undefined)
      if (child.exitCode === null) {
        try {
          child.kill()
        } catch {}
      }
      return null
    }
    // 정상 연결된 전용 브라우저는 앱 종료 시 CDP 연결만 끊어 Windows 강제 종료 배너와
    // 미저장 나이스 창 강제 종료를 방지한다. (다음 실행 시 tryConnectProfile이 기존 창을 자동 재사용)
    const closeDedicated = async () => {
      await browser.close().catch(() => undefined)
    }
    return Object.assign(context, { close: closeDedicated })
  } catch {
    if (child.exitCode === null) {
      try {
        child.kill()
      } catch {}
    }
    return null
  }
}

async function findLiveTeacherFolder(
  folders: readonly string[],
): Promise<{ folder: string; browser: 'chrome' | 'edge' } | null> {
  for (const folder of folders) {
    let raw: string
    try {
      raw = readFileSync(join(folder, 'DevToolsActivePort'), 'utf8')
    } catch {
      continue
    }
    if (!debuggingAddress(raw)) continue
    const port = parsePort(raw)
    if (!port) continue
    if (await isLocalPortOpen(port)) {
      return { folder, browser: /edge/i.test(folder) ? 'edge' : 'chrome' }
    }
  }
  return null
}

function raceWithSignal<T>(
  work: Promise<T>,
  signal: AbortSignal | undefined,
  disposeLate?: (value: T) => void | Promise<void>,
): Promise<T> {
  if (!signal) return work
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(signal.reason ?? new Error('aborted'))
    if (signal.aborted) {
      void work.then((val) => disposeLate?.(val)).catch(() => undefined)
      return onAbort()
    }
    signal.addEventListener('abort', onAbort, { once: true })
    work.then(
      (value) => {
        signal.removeEventListener('abort', onAbort)
        if (signal.aborted) {
          void Promise.resolve(disposeLate?.(value)).catch(() => undefined)
        } else {
          resolve(value)
        }
      },
      (err) => {
        signal.removeEventListener('abort', onAbort)
        if (!signal.aborted) reject(err)
      },
    )
  })
}

/**
 * Connect to the teacher's regular browser when remote debugging is allowed;
 * otherwise open a pure Chrome/Edge window with a dedicated profile and connect over CDP.
 */
export async function connectOrLaunchNeisBrowser(
  options: ConnectBrowserOptions,
): Promise<BrowserContext> {
  const { signal } = options
  const folders = options.teacherFolders ?? teacherBrowserFolders()
  const live = await findLiveTeacherFolder(folders)
  signal?.throwIfAborted()
  if (live) {
    options.onTeacherApprovalWait?.(live.browser)
    const teacher = await raceWithSignal(
      connectTeacherBrowser([live.folder], signal),
      signal,
      (late) => late?.close().catch(() => undefined),
    )
    signal?.throwIfAborted()
    if (teacher) return teacher
  }

  const executablePath = findBrowser(options.executablePath)
  if (!executablePath) throw new Error('Chrome 또는 Edge를 설치한 뒤 다시 보내 주세요.')

  const pure = await launchPureDedicatedBrowser(
    executablePath,
    options.userDataDir,
    options.spawnTimeoutMs ?? 15_000,
    signal,
  )
  signal?.throwIfAborted()
  if (pure) return pure

  const { chromium } = await import('playwright-core')
  mkdirSync(options.userDataDir, { recursive: true, mode: 0o700 })
  return chromium.launchPersistentContext(options.userDataDir, {
    executablePath,
    headless: false,
    chromiumSandbox: true,
    viewport: null,
    ignoreDefaultArgs: ['--enable-automation'],
    args: ['--no-first-run', '--no-default-browser-check'],
  })
}

export { TEACHER_CONTEXTS }
