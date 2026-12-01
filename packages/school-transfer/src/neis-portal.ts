import type { Page, Request } from 'playwright-core'

const offices = {
  서울: 'sen',
  부산: 'pen',
  대구: 'dge',
  인천: 'ice',
  광주: 'gen',
  대전: 'dje',
  울산: 'use',
  세종: 'sje',
  경기: 'goe',
  강원: 'gwe',
  충북: 'cbe',
  충남: 'cne',
  전북: 'jbe',
  전남: 'jne',
  경북: 'gbe',
  경남: 'gne',
  제주: 'jje',
}
const links = Object.entries(offices)
  .map(([name, code]) => `<a href="https://${code}.eduptl.kr/">${name}</a>`)
  .join(' ')
const html = `<!doctype html><html lang="ko"><meta charset="utf-8"><title>교육청 업무포털 선택</title>
<style>body{max-width:42rem;margin:10vh auto;padding:1rem;font:18px/1.6 system-ui}nav{display:flex;flex-wrap:wrap;gap:.6rem}a{padding:.4rem .9rem;border:1px solid #abb6ca;border-radius:.4rem}</style>
<h1>교육청 업무포털 선택</h1><p>근무하는 지역을 선택하고 업무포털에 로그인한 뒤, 나이스에서 입력할 학급과 학생 줄을 선택해 주세요.</p><nav>${links}</nav></html>`
export const NEIS_PORTAL_PICKER = 'data:text/html;charset=utf-8,' + encodeURIComponent(html)
export const NEIS_LOAD_ERROR =
  '나이스 업무 화면을 불러오지 못했어요. 학교 업무망 또는 원격업무지원(EVPN) 연결을 확인한 뒤 다시 눌러 주세요.'

export function isNeisWorkUrl(address: string): boolean {
  try {
    const url = new URL(address)
    return (
      url.protocol === 'https:' &&
      !url.username &&
      !url.password &&
      url.hostname.endsWith('.neis.go.kr') &&
      !['www.neis.go.kr', 'open.neis.go.kr'].includes(url.hostname)
    )
  } catch {
    return false
  }
}

export function isOfficePortal(address: string): boolean {
  try {
    const url = new URL(address)
    return (
      url.protocol === 'https:' &&
      !url.username &&
      !url.password &&
      url.hostname.endsWith('.eduptl.kr')
    )
  } catch {
    return false
  }
}

function visiblePortal() {
  if (location.protocol !== 'https:' || !document.body) return false
  if (document.body.innerText.trim()) return true
  return Array.from(document.querySelectorAll('button,input:not([type=hidden]),canvas')).some(
    (el) => el.getClientRects().length > 0,
  )
}

const failedStarts = new WeakSet<Page>()
export function hasFailedStart(page: Page): boolean {
  return failedStarts.has(page)
}

// Only the app-created start tab is monitored. No URLs or page contents are logged.
export function watchPortalChoice(page: Page, failed: () => void) {
  let generation = 0
  let timer: ReturnType<typeof setTimeout> | undefined
  function stop() {
    generation++
    clearTimeout(timer)
    page.off('request', navigation)
  }
  function navigation(request: Request) {
    if (!request.isNavigationRequest() || request.frame() !== page.mainFrame()) return
    const current = ++generation
    clearTimeout(timer)
    const fail = () => {
      if (generation !== current) return
      stop()
      failedStarts.add(page)
      failed()
    }
    timer = setTimeout(fail, 20_000)
    void (async () => {
      const response = await request.response()
      if (generation !== current) return
      if (!response || response.status() >= 400) return fail()
      if (response.status() >= 300) return
      const ready = await page.waitForFunction(visiblePortal, undefined, { timeout: 20_000 })
      await ready.dispose()
      if (generation === current) stop()
    })().catch(fail)
  }
  page.on('request', navigation)
  return stop
}

export async function openNeisStart(page: Page, url: string): Promise<void> {
  try {
    const response = await page.goto(url, { timeout: 20_000, waitUntil: 'domcontentloaded' })
    if (response && response.status() >= 400) throw new Error(NEIS_LOAD_ERROR)
    if (url !== NEIS_PORTAL_PICKER) {
      const ready = await page.waitForFunction(visiblePortal, undefined, { timeout: 20_000 })
      await ready.dispose()
    }
  } catch {
    failedStarts.add(page)
    throw new Error(NEIS_LOAD_ERROR)
  }
}
