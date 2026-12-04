import { chromium, expect, test, type BrowserContext } from '@playwright/test'
import { execFileSync } from 'node:child_process'
import { chmodSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { createServer, type Server } from 'node:http'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { nativeHostManifest } from '../../cli/src/edufine-register'
import { startControlServer, type ControlServer } from '../../../apps/shell/src/main/control-server'
import { EXTENSION_ID, NATIVE_HOST_NAME } from '../src/core/ids'
import { buildPumuiPackage } from '../src/features/edufine-pumui/package'

// The self-check's look at 똑딱작업실 (the desktop app) end to end in a real Chromium: the
// extension pings over native messaging, Chromium starts the host, and the host asks a
// running "app" (a control server with the app's protocol). The work itself comes from the
// web app; the desktop app fills school sites itself, without the extension.
const HERE = join(dirname(fileURLToPath(import.meta.url)), '..')
const DIST = join(HERE, 'dist')
const TEST_DIR = join(HERE, 'dist-test')
const WIN = process.platform === 'win32'

const pkgText = JSON.stringify(
  buildPumuiPackage({
    title: '체육관 공 구입 품의',
    summary: '1. 관련:\n2. 공을 구입하고자 합니다.',
    items: [
      {
        description: '배구공',
        specification: '5호',
        unit: '개',
        quantity: 10,
        unitPrice: 20000,
        amount: 200000,
      },
    ],
  }),
)

let server: Server
let base = ''
let context: BrowserContext
let app: ControlServer | null = null
const userData = mkdtempSync(join(tmpdir(), 'ttok-appdata-'))
const regKeys = WIN
  ? [
      'HKCU\\Software\\Google\\Chrome\\NativeMessagingHosts\\',
      'HKCU\\Software\\Chromium\\NativeMessagingHosts\\',
    ].map((k) => k + NATIVE_HOST_NAME)
  : []

test.beforeAll(async () => {
  server = createServer(async (req, res) => {
    const name = (req.url ?? '/').split('?')[0].replace(/^\//, '') || 'fake-edufine.html'
    try {
      const body = await readFile(join(TEST_DIR, name))
      res.writeHead(200, {
        'content-type': name.endsWith('.html')
          ? 'text/html; charset=utf-8'
          : 'text/javascript; charset=utf-8',
      })
      res.end(body)
    } catch {
      res.writeHead(404).end()
    }
  })
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()))
  base = 'http://127.0.0.1:' + (server.address() as { port: number }).port

  const profile = mkdtempSync(join(tmpdir(), 'ttok-edufine-native-'))
  const hostDir = mkdtempSync(join(tmpdir(), 'ttok-host-'))
  const script = join(TEST_DIR, 'native-host.cjs')
  const launcher = join(hostDir, WIN ? 'host.bat' : 'host.sh')
  writeFileSync(
    launcher,
    WIN
      ? '@echo off\r\n"' + process.execPath + '" "' + script + '" %*\r\n'
      : '#!/bin/sh\nexec "' + process.execPath + '" "' + script + '" "$@"\n',
  )
  if (!WIN) chmodSync(launcher, 0o755)
  const manifest = JSON.stringify(nativeHostManifest(launcher))
  if (WIN) {
    const file = join(hostDir, NATIVE_HOST_NAME + '.json')
    writeFileSync(file, manifest)
    for (const key of regKeys)
      execFileSync('reg', ['add', key, '/ve', '/t', 'REG_SZ', '/d', file, '/f'], {
        stdio: 'ignore',
      })
  } else {
    mkdirSync(join(profile, 'NativeMessagingHosts'), { recursive: true })
    writeFileSync(join(profile, 'NativeMessagingHosts', NATIVE_HOST_NAME + '.json'), manifest)
  }
  context = await chromium.launchPersistentContext(profile, {
    channel: 'chromium',
    executablePath: process.env.EDUFINE_CHROMIUM || undefined,
    args: ['--disable-extensions-except=' + DIST, '--load-extension=' + DIST],
    env: { ...process.env, GENOFFICE_USER_DATA: userData } as Record<string, string>,
  })
  // the extension is ready once its background worker runs
  if (!context.serviceWorkers().length) await context.waitForEvent('serviceworker')
  app = await startControlServer(userData, async () => ({
    ok: false,
    error: { reason: 'unsupported', message: 'x' },
  }))
})

test.afterAll(async () => {
  await context?.close()
  server?.close()
  app?.close()
  for (const key of regKeys) {
    try {
      execFileSync('reg', ['delete', key, '/f'], { stdio: 'ignore' })
    } catch {
      /* not there */
    }
  }
})

test('the self-check shows the app connection', async () => {
  const sw = context.serviceWorkers()[0]
  const page = await context.newPage()
  await page.goto(base + '/fake-edufine.html?screen=other')
  await expect.poll(() => page.evaluate(() => Boolean((window as any).__fake))).toBe(true)
  // a send over another K-에듀파인 screen opens the panel with its 「문제가 있을 때」 part
  const sender = await context.newPage()
  await sender.goto(base + '/web-sender.html')
  await sender.evaluate((t) => (window as any).sendToExtension(t), pkgText)
  await sender.close()
  const tabId = await sw.evaluate(
    async (u) =>
      ((await (globalThis as any).chrome.tabs.query({})) as { id: number; url?: string }[]).find(
        (t) => t.url === u,
      )?.id,
    page.url(),
  )
  const popup = await context.newPage()
  await popup.goto('chrome-extension://' + EXTENSION_ID + '/popup.html?tab=' + tabId)
  await popup.getByRole('button', { name: 'K-에듀파인으로 보내기 ▶' }).click()
  const panel = page.getByRole('dialog', { name: '똑딱작업실' })
  await panel.getByText('문제가 있을 때').click()
  await panel.getByRole('button', { name: '연결 점검' }).click()
  const row = panel.locator('tr', { hasText: '똑딱작업실 프로그램 연결' })
  await expect(row).toContainText('✓', { timeout: 20_000 })
  await popup.close()
  await page.close()
})
