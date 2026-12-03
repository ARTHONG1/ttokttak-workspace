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
import { buildRecordPackage } from '../src/features/neis-record/package'

/**
 * 생기부 나이스 입력 (task id neis-record) against a stand-in NEIS grid: the 똑딱 button on
 * the NEIS page, a web send shown in the panel and filled with one press, and the manual paste flow. It never presses NEIS's save.
 */
const HERE = join(dirname(fileURLToPath(import.meta.url)), '..')
const DIST = join(HERE, 'dist')
const TEST_DIR = join(HERE, 'dist-test')

const workText = JSON.stringify({
  ...buildRecordPackage({
    mode: 'subject',
    title: '과학 세특 · 3명',
    students: [
      { name: '김하늘', text: '탐구에 적극적으로 참여함.' },
      { name: '이바다', text: '' },
      { name: '박나래', text: '관찰 일지를 꼼꼼히 기록함.' },
      { name: '최우주', text: '발표를 논리적으로 함.' },
    ],
  }),
  destination: { screen: 'subject', subject: '과학' },
})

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
      'place:neis',
      'autoOpenUntil',
    ])
  })
})

async function openNeis(query = ''): Promise<Page> {
  const page = await context.newPage()
  await page.goto(base + '/fake-neis.html' + query)
  await expect(page.getByRole('button', { name: '똑딱', exact: true })).toBeVisible({
    timeout: 15_000,
  })
  // the page told the extension where NEIS runs
  await expect
    .poll(() =>
      sw.evaluate(async () =>
        Boolean((await (globalThis as any).chrome.storage.local.get('place:neis'))['place:neis']),
      ),
    )
    .toBe(true)
  return page
}

async function sendFromWebApp(text: string): Promise<{ page: Page; reply: any }> {
  const page = await context.newPage()
  await page.goto(base + '/web-sender.html')
  const reply = await page.evaluate((t) => (window as any).sendWork('neis-record', t), text)
  return { page, reply }
}

const texts = (page: Page): Promise<string[]> => page.evaluate(() => (window as any).__neis.texts())
const confirm = (page: Page) =>
  page.getByLabel('현재 학교급·학년·학급·학기·기록 항목 및 학생 번호가 맞는지 확인했어요.').check()

const expectedTexts = [
  '탐구에 적극적으로 참여함.',
  '',
  '관찰 일지를 꼼꼼히 기록함.',
  '발표를 논리적으로 함.',
]

async function previewPastedWork(neis: Page) {
  const panel = neis.getByRole('dialog', { name: '똑딱작업실' })
  await neis.getByRole('button', { name: '똑딱', exact: true }).click()
  await panel.getByText('복사한 생기부 작업 넣기').click()
  await panel.getByLabel('생기부 작업 붙여 넣기').fill(workText)
  return panel
}

for (const mode of ['subject', 'behavior', 'activity'] as const) {
  test(`a web send stores the ${mode} work until the teacher confirms the destination`, async () => {
    const neis = await openNeis('?mode=' + mode)
    const { page: sender, reply } = await sendFromWebApp(
      JSON.stringify({
        ...JSON.parse(workText),
        mode,
        destination:
          mode === 'subject'
            ? { screen: 'subject', subject: '과학' }
            : { screen: mode === 'behavior' ? 'behavior' : 'autonomy' },
      }),
    )
    expect(reply).toMatchObject({ ok: true, stored: true, requestId: expect.any(String) })
    await expect(neis.getByRole('dialog', { name: '똑딱작업실' })).toHaveCount(0)
    await neis.getByRole('button', { name: '똑딱', exact: true }).click()
    const panel = neis.getByRole('dialog', { name: '똑딱작업실' })
    await expect(panel.getByRole('heading', { name: '과학 세특 · 3명' })).toBeVisible()
    await expect(panel.getByRole('button', { name: '나이스에 채우기' })).toBeDisabled()
    await confirm(neis)
    await panel.getByRole('button', { name: '나이스에 채우기' }).click()
    await expect(panel.getByRole('heading', { name: '채웠어요' })).toBeVisible()
    expect(await texts(neis)).toEqual(expectedTexts)
    expect(await neis.evaluate(() => (window as any).__saved ?? 0)).toBe(0)
    expect(
      await sw.evaluate(
        async () =>
          (await (globalThis as any).chrome.storage.local.get('inbox:neis-record'))[
            'inbox:neis-record'
          ],
      ),
    ).toBeUndefined()
    await sender.close()
    await neis.close()
  })
}

test('existing records are preserved', async () => {
  const neis = await openNeis('?filled=1')
  const { page: sender } = await sendFromWebApp(workText)
  await neis.getByRole('button', { name: '똑딱', exact: true }).click()
  const panel = neis.getByRole('dialog', { name: '똑딱작업실' })
  await expect(panel.getByRole('heading', { name: '과학 세특 · 3명' })).toBeVisible()
  await confirm(neis)
  await panel.getByRole('button', { name: '나이스에 채우기' }).click()
  await expect(panel.getByRole('heading', { name: '기존 기록이 있어요' })).toBeVisible()
  expect(await texts(neis)).toEqual(['지난 학기 글.', '', '', ''])
  await sender.close()
  await neis.close()
})

test('stops when a later editor cannot be opened', async () => {
  const neis = await openNeis('?noEditor=2')
  const panel = await previewPastedWork(neis)
  await confirm(neis)
  await panel.getByRole('button', { name: '나이스에 채우기' }).click()
  await expect(panel.getByRole('heading', { name: '입력을 멈췄어요' })).toBeVisible({
    timeout: 30_000,
  })
  expect(await texts(neis)).toEqual(['탐구에 적극적으로 참여함.', '', '', ''])
  await neis.close()
})

test('wrong record screen prevents writing', async () => {
  const neis = await openNeis('?mode=behavior')
  const panel = await previewPastedWork(neis)
  await confirm(neis)
  await expect(panel.getByRole('button', { name: '나이스에 채우기' })).toBeDisabled()
  expect(await texts(neis)).toEqual(['', '', '', ''])
  await neis.close()
})

test('refuses work that is not a 생기부 작업, and takes a pasted one', async () => {
  const neis = await openNeis()
  const { page: sender, reply } = await sendFromWebApp('{"kind":"ttokttak.pumui"}')
  expect(reply).toMatchObject({ ok: false })
  await sender.close()
  await neis.getByRole('button', { name: '똑딱', exact: true }).click()
  const panel = neis.getByRole('dialog', { name: '똑딱작업실' })
  await expect(panel.getByRole('heading', { name: '아직 받은 생기부 작업이 없어요' })).toBeVisible({
    timeout: 30_000,
  })
  await panel.getByText('복사한 생기부 작업 넣기').click()
  await panel.getByLabel('생기부 작업 붙여 넣기').fill(workText)
  await expect(panel.getByRole('heading', { name: '과학 세특 · 3명' })).toBeVisible()
  await neis.close()
})

test('the first send survives login without a remembered NEIS address', async () => {
  const { page: sender, reply } = await sendFromWebApp(workText)
  expect(reply).toMatchObject({ ok: true, stored: true, requestId: expect.any(String) })
  await sender.close()
  const neis = await context.newPage()
  await neis.goto(base + '/fake-neis.html?login=1')
  await expect(neis.getByRole('button', { name: '똑딱', exact: true })).toHaveCount(0)
  await neis.getByRole('button', { name: '로그인' }).click()
  await neis.getByRole('button', { name: '똑딱', exact: true }).click()
  const panel = neis.getByRole('dialog', { name: '똑딱작업실' })
  await expect(panel.getByRole('heading', { name: '과학 세특 · 3명' })).toBeVisible()
  await confirm(neis)
  await panel.getByRole('button', { name: '나이스에 채우기' }).click()
  await expect(panel.getByRole('heading', { name: '채웠어요' })).toBeVisible()
  expect(await texts(neis)).toEqual(expectedTexts)
  await neis.close()
})
