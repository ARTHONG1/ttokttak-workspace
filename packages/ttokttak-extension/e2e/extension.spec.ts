import {
  chromium,
  expect,
  test,
  type BrowserContext,
  type Page,
  type Worker,
} from '@playwright/test'
import { readFile } from 'node:fs/promises'
import { createServer, type Server } from 'node:http'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { EXTENSION_ID } from '../src/core/ids'
import { buildPumuiPackage } from '../src/features/edufine-pumui/package'

/**
 * 에듀파인 품의 (task id edufine-pumui) through the popup against a stand-in K-에듀파인: work
 * held from a web send, [웹앱에서 가져오기] or a paste, and [K-에듀파인으로 보내기] filling the
 * 품의등록 screen open in front. Nothing shows on the site page before a send, and nothing is
 * ever saved.
 */
const HERE = join(dirname(fileURLToPath(import.meta.url)), '..')
const DIST = join(HERE, 'dist')
const TEST_DIR = join(HERE, 'dist-test')

const pumui = (title: string) =>
  JSON.stringify(
    buildPumuiPackage({
      title,
      summary: '1. 관련:\n2. 실험 도구를 구입하고자 합니다.',
      items: [
        {
          description: '비커 500ml',
          specification: '유리',
          unit: '개',
          quantity: 4,
          unitPrice: 3000,
          amount: 12000,
        },
        {
          description: '실험 키트',
          specification: '전기',
          unit: '세트',
          quantity: 2,
          unitPrice: 15000,
          amount: 30000,
        },
        {
          description: '배송비',
          specification: '',
          unit: '식',
          quantity: 1,
          unitPrice: 3000,
          amount: 3000,
        },
      ],
    }),
  )
const pkgText = pumui('과학실 실험 도구 구입')

let server: Server
let base = ''
let context: BrowserContext
let sw: Worker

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
  context = await chromium.launchPersistentContext(mkdtempSync(join(tmpdir(), 'ttok-edufine-')), {
    channel: 'chromium',
    // EDUFINE_CHROMIUM: a local Chromium when the Playwright one is not installed
    executablePath: process.env.EDUFINE_CHROMIUM || undefined,
    args: ['--disable-extensions-except=' + DIST, '--load-extension=' + DIST],
    acceptDownloads: true,
  })
  sw = context.serviceWorkers()[0] ?? (await context.waitForEvent('serviceworker'))
})

test.afterAll(async () => {
  await context?.close()
  server?.close()
})

// each test starts without held work
test.beforeEach(async () => {
  await sw.evaluate(async () => {
    await (globalThis as any).chrome.storage.local.remove([
      'inbox:edufine-pumui',
      'inbox:neis-record',
      'pending',
    ])
  })
})

async function openEdufine(query = ''): Promise<Page> {
  const page = await context.newPage()
  // the 품의 is filled after one question on the page
  page.on('dialog', (dialog) => void dialog.accept())
  await page.goto(base + '/fake-edufine.html' + query)
  // with ?frame=1 K-에듀파인 runs in a frame of the page; the test waits for it there
  if (!query.includes('frame=1'))
    await expect.poll(() => page.evaluate(() => Boolean((window as any).__fake))).toBe(true)
  return page
}

/** the extension's popup, opened over that page (the test build names the tab with ?tab=) */
async function popupOver(page: Page): Promise<Page> {
  const url = page.url()
  const tabId = await sw.evaluate(
    async (u) =>
      ((await (globalThis as any).chrome.tabs.query({})) as { id: number; url?: string }[]).find(
        (t) => t.url === u,
      )?.id,
    url,
  )
  const popup = await context.newPage()
  popup.on('dialog', (dialog) => void dialog.accept())
  await popup.goto('chrome-extension://' + EXTENSION_ID + '/popup.html?tab=' + tabId)
  await expect(popup.getByRole('heading', { name: '받은 자료' })).toBeVisible()
  return popup
}

const sendToEdufine = (popup: Page) =>
  popup.getByRole('button', { name: 'K-에듀파인으로 보내기 ▶' }).click()

async function webSend(text: string, feature?: string): Promise<any> {
  const sender = await context.newPage()
  await sender.goto(base + '/web-sender.html')
  const reply = await sender.evaluate(
    ([t, f]) => (f ? (window as any).sendWork(f, t) : (window as any).sendToExtension(t)),
    [text, feature ?? ''] as const,
  )
  await sender.close()
  return reply
}

const writesOf = (page: Page) =>
  page.evaluate(
    () => (window as any).__fake.writes.filter((w: { op: string }) => w.op !== 'call').length,
  )

const filledRows = (page: Page) =>
  page.evaluate(() =>
    (window as any).__fake.dataset('dsPrdlstDtl').rows.map((r: { prdlstCn: string }) => r.prdlstCn),
  )

test('keeps the fixed extension id', async () => {
  expect(new URL(sw.url()).host).toBe(EXTENSION_ID)
})

test('is called 똑딱작업실', async () => {
  const m = await sw.evaluate(() => (globalThis as any).chrome.runtime.getManifest())
  expect(m.name).toBe('똑딱작업실 (개발)')
  expect(m.short_name).toBe('똑딱작업실')
  expect(m.action.default_title).toBe('똑딱작업실')
})

test('the popup lists the held work and a send button for each task', async () => {
  const page = await openEdufine()
  const popup = await popupOver(page)
  await expect(popup.locator('#held')).toContainText('생기부없음')
  await expect(popup.locator('#held')).toContainText('품의없음')
  await expect(popup.getByRole('button', { name: '웹앱에서 가져오기' })).toBeVisible()
  await expect(popup.getByRole('button', { name: '나이스로 보내기 ▶' })).toBeVisible()
  await expect(popup.getByRole('button', { name: 'K-에듀파인으로 보내기 ▶' })).toBeVisible()
  await popup.close()
  await page.close()
})

test('nothing shows on a work site page until a send', async () => {
  const page = await openEdufine()
  expect(await webSend(pkgText)).toMatchObject({ ok: true, stored: true })
  await page.waitForTimeout(1_500)
  await expect(page.getByRole('button', { name: '똑딱', exact: true })).toHaveCount(0)
  await expect(page.getByRole('dialog', { name: '똑딱작업실' })).toHaveCount(0)
  expect(await writesOf(page)).toBe(0)
  await page.close()
})

test('a web send is held, and [K-에듀파인으로 보내기] fills title, summary and items without saving', async () => {
  const page = await openEdufine()
  expect(await webSend(pkgText)).toMatchObject({
    ok: true,
    stored: true,
    requestId: expect.any(String),
  })
  const popup = await popupOver(page)
  await expect(popup.locator('#held')).toContainText('「과학실 실험 도구 구입」 품목 3개')
  await sendToEdufine(popup)
  await expect(popup.locator('#status')).toContainText('K-에듀파인 화면에서 입력을 시작해요.')
  const panel = page.getByRole('dialog', { name: '똑딱작업실' })
  await expect(panel.getByRole('heading', { name: '채웠어요' })).toBeVisible()
  const state = await page.evaluate(() => {
    const f = (window as any).__fake
    return {
      title: f.form.divMain.form.edtCnsulSj.value,
      unit: f.dataset('dsPrdlstDtl').rows[1].thngUnitSeCd,
      forbidden: f.forbiddenCalls(),
    }
  })
  expect(await filledRows(page)).toEqual(['비커 500ml', '실험 키트', '배송비'])
  expect(state).toEqual({ title: '과학실 실험 도구 구입', unit: '017', forbidden: 0 })
  // the work stays held; a second send on the same page does not add the rows again
  await sendToEdufine(popup)
  await expect(panel.getByRole('heading', { name: '채우기를 멈췄어요' })).toBeVisible()
  expect(await filledRows(page)).toHaveLength(3)
  await popup.close()
  await page.close()
})

test('newer work replaces the held work, and a task name is needed', async () => {
  expect(await webSend(pkgText)).toMatchObject({ ok: true, stored: true })
  expect(await webSend(pumui('체육관 공 구입 품의'), 'edufine-pumui')).toMatchObject({
    ok: true,
    stored: true,
  })
  expect(await webSend(pkgText, 'neis-x')).toEqual({
    ok: false,
    reason: '이 확장이 모르는 업무예요. 확장을 업데이트해 주세요.',
  })
  const page = await openEdufine()
  const popup = await popupOver(page)
  await expect(popup.locator('#held')).toContainText('「체육관 공 구입 품의」')
  await popup.close()
  await page.close()
})

test('[웹앱에서 가져오기] takes the work the web app page has ready', async () => {
  const web = await context.newPage()
  await web.goto(base + '/web-sender.html')
  const empty = await popupOver(web)
  await empty.getByRole('button', { name: '웹앱에서 가져오기' }).click()
  await expect(empty.locator('#status')).toContainText('가져올 자료가 없어요.')
  await empty.close()
  await web.evaluate((t) => (window as any).offer('edufine-pumui', t), pkgText)
  const popup = await popupOver(web)
  await popup.getByRole('button', { name: '웹앱에서 가져오기' }).click()
  await expect(popup.locator('#status')).toContainText('가져왔어요: 품의')
  await expect(popup.locator('#held')).toContainText('「과학실 실험 도구 구입」 품목 3개')
  await popup.close()
  // and from there it fills K-에듀파인 like a send
  const page = await openEdufine()
  const over = await popupOver(page)
  await sendToEdufine(over)
  await expect(
    page.getByRole('dialog', { name: '똑딱작업실' }).getByRole('heading', { name: '채웠어요' }),
  ).toBeVisible()
  await over.close()
  await page.close()
  await web.close()
})

test('a paste or a 품의 file goes into the held work; other text is refused', async () => {
  const page = await openEdufine()
  const popup = await popupOver(page)
  await popup.getByText('복사했거나 파일로 받은 자료 넣기').click()
  await popup.getByLabel('자료 붙여 넣기').fill('볼펜 3개 주문합니다')
  await expect(popup.locator('#status')).toContainText(
    '똑딱작업실에서 복사한 생기부나 품의 자료가 아니에요.',
  )
  await popup.getByLabel('자료 붙여 넣기').fill(pkgText)
  await expect(popup.locator('#status')).toContainText('넣었어요: 품의')
  await expect(popup.locator('#held')).toContainText('붙여넣기')
  await popup.getByRole('button', { name: '받은 자료 지우기' }).click()
  await expect(popup.locator('#held')).toContainText('품의없음')
  await popup.getByLabel('자료 파일 고르기').setInputFiles({
    name: '품의.ttokpumui',
    mimeType: 'application/json',
    buffer: Buffer.from(pkgText),
  })
  await expect(popup.locator('#held')).toContainText('「과학실 실험 도구 구입」 품목 3개')
  await popup.close()
  await page.close()
})

test('a send without held work, or away from K-에듀파인, says what to do', async () => {
  const page = await openEdufine()
  const popup = await popupOver(page)
  await sendToEdufine(popup)
  await expect(popup.locator('#status')).toContainText(
    '받은 품의 자료가 없어요. 먼저 [웹앱에서 가져오기]를 누르거나 웹앱에서 보내 주세요.',
  )
  await popup.close()
  expect(await webSend(pkgText)).toMatchObject({ ok: true })
  const web = await context.newPage()
  await web.goto(base + '/web-sender.html')
  const away = await popupOver(web)
  await sendToEdufine(away)
  await expect(away.locator('#status')).toContainText('K-에듀파인 화면을 찾지 못했어요.', {
    timeout: 10_000,
  })
  await away.close()
  await web.close()
  await page.close()
})

test('with no budget line picked it says so, and fills once it is picked', async () => {
  const page = await openEdufine('?budget=0')
  expect(await webSend(pkgText)).toMatchObject({ ok: true })
  const popup = await popupOver(page)
  await sendToEdufine(popup)
  const panel = page.getByRole('dialog', { name: '똑딱작업실' })
  await expect(panel.getByRole('heading', { name: '먼저 고를 것이 있어요' })).toBeVisible()
  expect(await writesOf(page)).toBe(0)
  await page.evaluate(() => (window as any).__fake.selectBudget())
  await sendToEdufine(popup)
  await expect(panel.getByRole('heading', { name: '채웠어요' })).toBeVisible()
  expect(await page.evaluate(() => (window as any).__fake.forbiddenCalls())).toBe(0)
  await popup.close()
  await page.close()
})

test('from another K-에듀파인 screen it asks for 품의등록 and opens no menu', async () => {
  const page = await openEdufine('?screen=other')
  expect(await webSend(pkgText)).toMatchObject({ ok: true })
  const popup = await popupOver(page)
  await sendToEdufine(popup)
  await expect(
    page
      .getByRole('dialog', { name: '똑딱작업실' })
      .getByRole('heading', { name: '품의등록 화면을 열어 주세요' }),
  ).toBeVisible()
  const opened = await page.evaluate(() =>
    (window as any).__fake.writes
      .filter((w: { op: string }) => w.op === 'openMenu')
      .map((w: { target: string }) => w.target),
  )
  expect(opened).toEqual([])
  await popup.close()
  await page.close()
})

test('runs the self-check and saves a diagnostic file without values', async () => {
  const page = await openEdufine('?screen=other')
  expect(await webSend(pkgText)).toMatchObject({ ok: true })
  const popup = await popupOver(page)
  await sendToEdufine(popup)
  const panel = page.getByRole('dialog', { name: '똑딱작업실' })
  await panel.getByText('문제가 있을 때').click()
  await panel.getByRole('button', { name: '연결 점검' }).click()
  await expect(panel.getByRole('heading', { name: '연결 점검' })).toBeVisible()
  await expect(panel.getByText('품의등록 화면 인식')).toBeVisible()
  const [download] = await Promise.all([
    page.waitForEvent('download'),
    panel.getByRole('button', { name: '진단 파일 저장' }).click(),
  ])
  const diag = JSON.parse(await readFile(await download.path(), 'utf8'))
  expect(diag.schema).toBe('ttokttak.edufine-diag')
  expect(diag.version).toBe(2)
  expect(diag.frameCount).toBe(0)
  expect(diag.checks.length).toBeGreaterThan(0)
  expect(JSON.stringify(diag)).not.toContain('300000')
  await popup.close()
  await page.close()
})

test('fills K-에듀파인 inside a same-origin frame of a portal page', async () => {
  const page = await openEdufine('?frame=1')
  await expect.poll(() => page.frames().some((f) => f.url().includes('inner=1'))).toBe(true)
  const inner = page.frames().find((f) => f.url().includes('inner=1'))!
  await expect.poll(() => inner.evaluate(() => !!(window as any).__fake)).toBe(true)
  expect(await webSend(pkgText)).toMatchObject({ ok: true })
  const popup = await popupOver(page)
  await sendToEdufine(popup)
  await expect
    .poll(() => inner.evaluate(() => (window as any).__fake.dataset('dsPrdlstDtl').rows.length))
    .toBe(3)
  expect(await inner.evaluate(() => (window as any).__fake.forbiddenCalls())).toBe(0)
  await popup.close()
  await page.close()
})

test('after an update from 0.4.0, the waiting 품의 carries over', async () => {
  await sw.evaluate(
    async ({ text, origin }) => {
      const s = (globalThis as any).chrome.storage.local
      await s.remove(['place:edufine', 'inbox:edufine-pumui'])
      await s.set({
        pending: { text, from: 'web', receivedAt: Date.now() },
        edufinePlace: { origin, path: '/fake-edufine.html' },
        edufineTabId: 999_999,
      })
    },
    { text: pkgText, origin: base },
  )
  const page = await openEdufine()
  const popup = await popupOver(page)
  await expect(popup.locator('#held')).toContainText('「과학실 실험 도구 구입」 품목 3개')
  const old = await sw.evaluate(() =>
    (globalThis as any).chrome.storage.local.get(['pending', 'edufinePlace', 'edufineTabId']),
  )
  expect(old).toEqual({})
  await popup.close()
  await page.close()
})

const forgetEdufine = () =>
  sw.evaluate(async () => {
    await (globalThis as any).chrome.storage.local.remove(['place:edufine', 'edufinePlace'])
  })

test("the desktop app's /edufine/go page brings K-에듀파인 forward and closes itself", async () => {
  const page = await openEdufine()
  await expect
    .poll(() =>
      sw.evaluate(async () =>
        Boolean(
          (await (globalThis as any).chrome.storage.local.get('place:edufine'))['place:edufine'],
        ),
      ),
    )
    .toBe(true)
  const go = await context.newPage()
  const closed = go.waitForEvent('close')
  // the extension closes the page as soon as it moved, often before it finished loading
  await go.goto(base + '/edufine/go.html').catch(() => undefined)
  await closed
  await page.close()
})

test('the /edufine/go page says what to do while K-에듀파인 is unknown', async () => {
  for (const p of context.pages()) if (p.url().includes('fake-edufine')) await p.close()
  await forgetEdufine()
  const go = await context.newPage()
  await go.goto(base + '/edufine/go.html')
  await expect(go.getByRole('heading', { name: 'K-에듀파인을 한 번 열어 주세요' })).toBeVisible()
  await go.close()
})

test('the /go page asks for an extension update for a task it does not know', async () => {
  const go = await context.newPage()
  await go.goto(base + '/go.html?feature=neis-x')
  await expect(go.getByRole('heading', { name: '확장 프로그램을 업데이트해 주세요' })).toBeVisible()
  await expect(go.getByText('이 확장이 모르는 업무예요.')).toBeVisible()
  await go.close()
})

// Chrome Web Store screenshots (1280×800) into store/: STORE_SHOTS=1 npx playwright test -g "store screenshots"
test('store screenshots', async () => {
  test.skip(!process.env.STORE_SHOTS, 'only when STORE_SHOTS=1')
  const out = join(HERE, 'store')
  const shoot = async (page: Page, name: string) => {
    await page.waitForTimeout(300)
    await page.screenshot({ path: join(out, name) })
  }
  expect(await webSend(pkgText)).toMatchObject({ ok: true })
  const page = await openEdufine()
  await page.setViewportSize({ width: 1280, height: 800 })
  await page.addStyleTag({
    content:
      "body { margin: 0; min-height: 100vh; background: #eef2f8; font-family: 'Apple SD Gothic Neo', 'Malgun Gothic', sans-serif; }",
  })
  const popup = await popupOver(page)
  await popup.setViewportSize({ width: 1280, height: 800 })
  await popup.addStyleTag({
    content:
      'html { background: #eef2f8; } body { margin: 40px auto; zoom: 1.3; background: #fff;' +
      ' border-radius: 12px; box-shadow: 0 10px 30px rgba(20, 30, 60, .15); }',
  })
  await shoot(popup, '1-팝업-받은-자료.png')
  await sendToEdufine(popup)
  await expect(
    page.getByRole('dialog', { name: '똑딱작업실' }).getByRole('heading', { name: '채웠어요' }),
  ).toBeVisible()
  await shoot(page, '2-채우기-완료.png')
  await popup.close()
  await page.close()
})
