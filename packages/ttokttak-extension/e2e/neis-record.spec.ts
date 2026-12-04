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
import { buildRecordPackage } from '../src/features/neis-record/package'

/**
 * 생기부 나이스 입력 (task id neis-record) through the popup against a stand-in NEIS grid:
 * work held from a web send or [웹앱에서 가져오기], and [나이스로 보내기] typing it into the
 * grid from the first student's row down (F2, the text, Enter, Tab). It never presses NEIS's
 * save.
 */
const HERE = join(dirname(fileURLToPath(import.meta.url)), '..')
const DIST = join(HERE, 'dist')
const TEST_DIR = join(HERE, 'dist-test')

const work = (mode: 'subject' | 'behavior' | 'activity' = 'subject') =>
  JSON.stringify({
    ...buildRecordPackage({
      mode,
      title: '과학 세특 · 3명',
      students: [
        { name: '김하늘', text: '탐구에 적극적으로 참여함.' },
        { name: '이바다', text: '' },
        { name: '박나래', text: '관찰 일지를 꼼꼼히 기록함.' },
        { name: '최우주', text: '발표를 논리적으로 함.' },
      ],
    }),
    destination:
      mode === 'subject'
        ? { screen: 'subject', subject: '과학' }
        : { screen: mode === 'behavior' ? 'behavior' : 'autonomy' },
  })

const expectedTexts = [
  '탐구에 적극적으로 참여함.',
  '',
  '관찰 일지를 꼼꼼히 기록함.',
  '발표를 논리적으로 함.',
]

let server: Server
let base = ''
let context: BrowserContext
let sw: Worker

test.beforeAll(async () => {
  server = createServer(async (req, res) => {
    const name = (req.url ?? '/').split('?')[0].replace(/^\//, '') || 'fake-neis.html'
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
  context = await chromium.launchPersistentContext(mkdtempSync(join(tmpdir(), 'ttok-neis-')), {
    channel: 'chromium',
    executablePath: process.env.EDUFINE_CHROMIUM || undefined,
    args: ['--disable-extensions-except=' + DIST, '--load-extension=' + DIST],
  })
  sw = context.serviceWorkers()[0] ?? (await context.waitForEvent('serviceworker'))
})

test.afterAll(async () => {
  await context?.close()
  server?.close()
})

test.beforeEach(async () => {
  await sw.evaluate(async () => {
    await (globalThis as any).chrome.storage.local.remove([
      'inbox:neis-record',
      'inbox:edufine-pumui',
    ])
  })
})

/** the stand-in NEIS screen; asked to go on, the teacher says yes */
async function openNeis(query = ''): Promise<{ neis: Page; asked: string[] }> {
  const neis = await context.newPage()
  const asked: string[] = []
  neis.on('dialog', (dialog) => {
    asked.push(dialog.message())
    void dialog.accept()
  })
  await neis.goto(base + '/fake-neis.html' + query)
  if (!query.includes('login'))
    await expect.poll(() => neis.evaluate(() => Boolean((window as any).__neis))).toBe(true)
  return { neis, asked }
}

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
  await popup.goto('chrome-extension://' + EXTENSION_ID + '/popup.html?tab=' + tabId)
  await expect(popup.getByRole('heading', { name: '받은 자료' })).toBeVisible()
  return popup
}

async function webSend(text: string): Promise<any> {
  const sender = await context.newPage()
  await sender.goto(base + '/web-sender.html')
  const reply = await sender.evaluate((t) => (window as any).sendWork('neis-record', t), text)
  await sender.close()
  return reply
}

const texts = (page: Page): Promise<string[]> => page.evaluate(() => (window as any).__neis.texts())
const sendToNeis = (popup: Page) => popup.getByRole('button', { name: '나이스로 보내기 ▶' }).click()
const panelOf = (page: Page) => page.getByRole('dialog', { name: '똑딱작업실' })

for (const mode of ['subject', 'behavior', 'activity'] as const) {
  test(`a web send of ${mode} is typed in from the first student's row with one send`, async () => {
    const { neis, asked } = await openNeis('?mode=' + mode)
    expect(await webSend(work(mode))).toMatchObject({ ok: true, stored: true })
    await expect(panelOf(neis)).toHaveCount(0)
    const popup = await popupOver(neis)
    await expect(popup.locator('#held')).toContainText('3명 · 과학 세특 · 3명')
    await sendToNeis(popup)
    // no row picked yet: the first student's row is picked as a press would
    await expect(panelOf(neis).getByRole('heading', { name: '입력했어요' })).toBeVisible({
      timeout: 30_000,
    })
    expect(asked[0]).toContain('1번째 학생(김하늘)부터 차례로 입력할까요?')
    expect(await texts(neis)).toEqual(expectedTexts)
    expect(await neis.evaluate(() => (window as any).__saved ?? 0)).toBe(0)
    await popup.close()
    await neis.close()
  })
}

test('a record already written is left as it is and named', async () => {
  const { neis } = await openNeis('?filled=1')
  expect(await webSend(work())).toMatchObject({ ok: true })
  const popup = await popupOver(neis)
  await sendToNeis(popup)
  const panel = panelOf(neis)
  await expect(panel.getByRole('heading', { name: '입력했어요' })).toBeVisible({ timeout: 30_000 })
  await expect(panel.getByText('이미 다른 기록이 있어 그대로 둔 학생 1명: 김하늘')).toBeVisible()
  expect(await texts(neis)).toEqual([
    '지난 학기 글.',
    '',
    '관찰 일지를 꼼꼼히 기록함.',
    '발표를 논리적으로 함.',
  ])
  await popup.close()
  await neis.close()
})

test('goes on from the student whose row the teacher picks', async () => {
  const { neis, asked } = await openNeis()
  expect(await webSend(work())).toMatchObject({ ok: true })
  await neis.evaluate(() => (window as any).__neis.select(2))
  const popup = await popupOver(neis)
  await sendToNeis(popup)
  await expect(panelOf(neis).getByRole('heading', { name: '입력했어요' })).toBeVisible({
    timeout: 30_000,
  })
  expect(asked[0]).toContain('3번째 학생(박나래)부터')
  expect(await texts(neis)).toEqual(['', '', '관찰 일지를 꼼꼼히 기록함.', '발표를 논리적으로 함.'])
  await popup.close()
  await neis.close()
})

test('stops when a later editor cannot be opened, and says where to go on', async () => {
  const { neis } = await openNeis('?noEditor=2')
  expect(await webSend(work())).toMatchObject({ ok: true })
  const popup = await popupOver(neis)
  await sendToNeis(popup)
  const panel = panelOf(neis)
  await expect(panel.getByRole('heading', { name: '입력을 멈췄어요' })).toBeVisible({
    timeout: 30_000,
  })
  await expect(panel.getByText('3번째 학생(박나래) 줄을 누른 뒤')).toBeVisible()
  expect(await texts(neis)).toEqual(['탐구에 적극적으로 참여함.', '', '', ''])
  await popup.close()
  await neis.close()
})

test('a send without held work, or before NEIS shows its grid, says what to do', async () => {
  const { neis } = await openNeis('?login=1')
  const popup = await popupOver(neis)
  await sendToNeis(popup)
  await expect(popup.locator('#status')).toContainText('받은 생기부 자료가 없어요.')
  expect(await webSend(work())).toMatchObject({ ok: true })
  await sendToNeis(popup)
  await expect(popup.locator('#status')).toContainText(
    '나이스 입력 표가 보이는 화면을 찾지 못했어요.',
    {
      timeout: 10_000,
    },
  )
  // the teacher logs in and opens the screen; the same send now fills it
  await neis.getByRole('button', { name: '로그인' }).click()
  await sendToNeis(popup)
  await expect(panelOf(neis).getByRole('heading', { name: '입력했어요' })).toBeVisible({
    timeout: 30_000,
  })
  expect(await texts(neis)).toEqual(expectedTexts)
  await popup.close()
  await neis.close()
})

test('[웹앱에서 가져오기] takes the class the web app page has ready', async () => {
  const web = await context.newPage()
  await web.goto(base + '/web-sender.html')
  await web.evaluate((t) => (window as any).offer('neis-record', t), work('behavior'))
  const popup = await popupOver(web)
  await popup.getByRole('button', { name: '웹앱에서 가져오기' }).click()
  await expect(popup.locator('#status')).toContainText('가져왔어요: 생기부')
  await expect(popup.locator('#held')).toContainText('행발 3명')
  await popup.close()
  await web.close()
})
