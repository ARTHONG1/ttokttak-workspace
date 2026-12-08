import { existsSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { chromium, type Browser, type BrowserContext } from 'playwright-core'
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'
import { findBrowser } from '../src/main/neis-driver'
import { MODEL_FILES } from '../src/shared/model'

/**
 * 선생님용 다운로드 페이지(apps/saenggibu/download/index.html) 실제 Chromium 검증.
 * GitHub API 응답을 로컬 모의로 가로채 OS별 분기·인스타 모바일 안내·보안 경고 2단계 가이드·
 * 모델 파일 수동 다운로드 FAQ 링크 일치 여부를 검증한다.
 */

const PAGE_HTML = readFileSync(resolve(__dirname, '../download/index.html'), 'utf8')
const browserPath =
  findBrowser() ?? (existsSync(chromium.executablePath()) ? chromium.executablePath() : undefined)

let browser: Browser
const contexts: BrowserContext[] = []

const MOCK_RELEASE = {
  tag_name: 'v0.8.0',
  html_url: 'https://github.com/ARTHONG1/ttokttak-saenggibu/releases/tag/v0.8.0',
  assets: [
    {
      name: 'TtokttakSaenggibu-Setup-0.8.0.exe',
      browser_download_url:
        'https://github.com/ARTHONG1/ttokttak-saenggibu/releases/download/v0.8.0/TtokttakSaenggibu-Setup-0.8.0.exe',
    },
    {
      name: 'TtokttakSaenggibu-0.8.0-arm64.dmg',
      browser_download_url:
        'https://github.com/ARTHONG1/ttokttak-saenggibu/releases/download/v0.8.0/TtokttakSaenggibu-0.8.0-arm64.dmg',
    },
  ],
}

beforeAll(async () => {
  if (!browserPath) return
  browser = await chromium.launch({ executablePath: browserPath, headless: true })
})

afterEach(async () => {
  while (contexts.length) {
    await contexts
      .pop()
      ?.close()
      .catch(() => undefined)
  }
})

afterAll(async () => {
  await browser?.close().catch(() => undefined)
})

async function openDownloadPage(options: { userAgent: string; apiFail?: boolean }) {
  const ctx = await browser.newContext({ userAgent: options.userAgent })
  contexts.push(ctx)
  await ctx.route('**/*', (route) => {
    const url = route.request().url()
    if (url.startsWith('https://download.example.test/')) {
      return route.fulfill({
        status: 200,
        contentType: 'text/html; charset=utf-8',
        body: PAGE_HTML,
      })
    }
    if (url.includes('api.github.com/repos/ARTHONG1/ttokttak-saenggibu/releases/latest')) {
      if (options.apiFail) {
        return route.fulfill({ status: 403, contentType: 'application/json', body: '{}' })
      }
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify(MOCK_RELEASE),
      })
    }
    return route.abort()
  })
  const page = await ctx.newPage()
  await page.goto('https://download.example.test/saenggibu')
  return page
}

describe.skipIf(!browserPath)('똑딱생기부 다운로드 랜딩 페이지 검증', () => {
  it('Windows PC에서는 .exe를 주 버튼으로, Windows 5초 가이드를 기본으로 보여 준다', async () => {
    const page = await openDownloadPage({
      userAgent:
        'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/131.0.0.0 Safari/537.36',
    })
    await page.waitForFunction(() =>
      (document.getElementById('versionText')?.textContent || '').includes('v0.8.0'),
    )
    expect(await page.getByTestId('mobile-box').isVisible()).toBe(false)
    expect(await page.getByTestId('primary-download').getAttribute('href')).toBe(
      MOCK_RELEASE.assets[0].browser_download_url,
    )
    expect(await page.getByTestId('secondary-download').getAttribute('href')).toBe(
      MOCK_RELEASE.assets[1].browser_download_url,
    )
    expect(await page.getByTestId('panel-win').isVisible()).toBe(true)
    expect(await page.getByTestId('panel-mac').isVisible()).toBe(false)

    // Mac 탭 전환 확인
    await page.getByTestId('tab-mac').click()
    expect(await page.getByTestId('panel-mac').isVisible()).toBe(true)
    expect(await page.getByTestId('panel-win').isVisible()).toBe(false)

    // 다운로드 버튼 클릭 시 4단계 그림 순서 팝업이 즉시 뜨고 단계 이동이 되는지 확인
    await page.evaluate(() => {
      document
        .getElementById('primaryDownload')
        ?.addEventListener('click', (e) => e.preventDefault())
    })
    await page.getByTestId('primary-download').click()
    expect(await page.getByTestId('download-popup').isVisible()).toBe(true)
    expect(await page.getByTestId('wizard-count').textContent()).toBe('1 / 4 단계')
    expect(await page.getByTestId('wizard-step-title').textContent()).toContain('받은 파일 클릭')
    await page.getByTestId('wizard-next').click()
    expect(await page.getByTestId('wizard-count').textContent()).toBe('2 / 4 단계')
    expect(await page.getByTestId('wizard-step-title').textContent()).toContain('추가 정보')
    await page.getByTestId('wizard-next').click()
    expect(await page.getByTestId('wizard-count').textContent()).toBe('3 / 4 단계')
    expect(await page.getByTestId('wizard-step-title').textContent()).toContain('실행')
    await page.getByTestId('wizard-next').click()
    expect(await page.getByTestId('wizard-count').textContent()).toBe('4 / 4 단계')
    await page.getByTestId('popup-close').click()
    expect(await page.getByTestId('download-popup').isVisible()).toBe(false)
  })

  it('Mac에서 열어도 Windows가 기본 주 버튼이며, Mac용 다운로드를 누르면 Mac 3단계 그림 안내가 열린다', async () => {
    const page = await openDownloadPage({
      userAgent:
        'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 Chrome/131.0.0.0 Safari/537.36',
    })
    await page.waitForFunction(() =>
      (document.getElementById('versionText')?.textContent || '').includes('v0.8.0'),
    )
    expect(await page.getByTestId('primary-download').getAttribute('href')).toBe(
      MOCK_RELEASE.assets[0].browser_download_url,
    )
    expect(await page.getByTestId('primary-download').textContent()).toContain('Windows용')
    expect(await page.getByTestId('secondary-download').getAttribute('href')).toBe(
      MOCK_RELEASE.assets[1].browser_download_url,
    )
    expect(await page.getByTestId('panel-win').isVisible()).toBe(true)

    await page.evaluate(() => {
      document
        .getElementById('secondaryDownload')
        ?.addEventListener('click', (e) => e.preventDefault())
    })
    await page.getByTestId('secondary-download').click()
    expect(await page.getByTestId('download-popup').isVisible()).toBe(true)
    expect(await page.getByTestId('wizard-count').textContent()).toBe('1 / 3 단계')
  })

  it('인스타그램 모바일 브라우저에서는 카톡·메모용 주소 복사 안내를 우선 표시한다', async () => {
    const page = await openDownloadPage({
      userAgent:
        'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148 Instagram 350.0.0',
    })
    expect(await page.getByTestId('mobile-box').isVisible()).toBe(true)
    await page.getByTestId('copy-page-btn').click()
    await page.waitForFunction(() =>
      document.getElementById('toast')?.classList.contains('is-show'),
    )
  })

  it('학교 업무망 FAQ의 수동 모델 다운로드 링크가 shared/model.ts의 MODEL_FILES와 정확히 일치하고 API 실패 시 폴백한다', async () => {
    const page = await openDownloadPage({
      userAgent:
        'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/131.0.0.0 Safari/537.36',
      apiFail: true,
    })
    await page.waitForFunction(() =>
      (document.getElementById('versionText')?.textContent || '').includes('무료 배포'),
    )
    expect(await page.getByTestId('primary-download').getAttribute('href')).toBe(
      'https://github.com/ARTHONG1/ttokttak-saenggibu/releases/latest',
    )

    // 학교 업무망 FAQ 열기 및 모델 URL 계약 검증
    await page.locator('#firewallFaq summary').click()
    expect(await page.getByTestId('model-base-link').getAttribute('href')).toBe(MODEL_FILES[0].url)
    expect(await page.getByTestId('model-adapter-link').getAttribute('href')).toBe(
      MODEL_FILES[1].url,
    )

    // 평소 크롬 선택 기능 FAQ 열기 및 주소 복사 버튼 확인
    await page.locator('#regularChromeFaq summary').click()
    await page.getByTestId('copy-debug-btn').click()
    await page.waitForFunction(() =>
      (document.getElementById('toast')?.textContent || '').includes('복사했어요'),
    )
  })
})
