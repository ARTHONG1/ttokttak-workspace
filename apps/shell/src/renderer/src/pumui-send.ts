/**
 * 품의서 생성 → K-에듀파인: turns the 품의 목록 into a 품의 패키지 and hands it on. The
 * desktop app holds it for the 똑딱작업실 extension (which takes it through native
 * messaging); the web app gives it straight to the extension in this browser. When neither
 * works the page offers the clipboard and a .ttokpumui file, which also cover schools whose
 * K-에듀파인 PC has no internet.
 */
import { buildPumuiPackage, type PumuiPackage } from '@genoffice/ttokttak-extension/package'
import { sendWorkToExtension, type ExtensionRuntime } from './work-send'

/** this task's id in the 똑딱작업실 extension */
export const PUMUI = 'edufine-pumui'

export interface WorkRow {
  description: string
  specification: string
  unit: string
  quantity: number
  unitPrice: number
  amount: number
}

/** why this 품의 cannot be sent yet, or null */
export function workProblem(title: string, rows: WorkRow[]): string | null {
  if (title.trim().length < 5) return '품의 제목을 5자 이상 입력해주세요.'
  if (rows.length === 0) return '품의 목록이 비어 있어요.'
  for (const [i, r] of rows.entries()) {
    if (!r.description.trim()) return i + 1 + '번째 줄의 품명이 비어 있어요.'
    if (Math.round(r.quantity * r.unitPrice) !== r.amount) {
      return i + 1 + '번째 줄의 금액이 수량×단가와 달라요. 수량이나 단가를 고쳐 주세요.'
    }
  }
  return null
}

export function pumuiPackageFromWork(
  work: { title: string; estimateData: WorkRow[]; generatedArticle: string | null },
  now: Date = new Date(),
): PumuiPackage {
  return buildPumuiPackage({
    title: work.title,
    summary: work.generatedArticle ?? '',
    items: work.estimateData.map((r) => ({ ...r })),
    now,
  })
}

export interface SendDeps {
  /** the desktop app fills K-에듀파인 itself (window.aiOffice.directTransfer); no extension */
  directTransfer?: import('../../shared/direct-transfer-api').DirectTransfer
  /** true in the web edition: the extension in this browser is the only route */
  web: boolean
  /** web edition: window.chrome.runtime when an extension lets this page talk to it */
  runtime?: ExtensionRuntime
  timeoutMs?: number
}

export type SendOutcome =
  | { ok: true; route: 'direct' | 'extension'; message: string }
  | { ok: false; route: 'direct' | 'none'; message: string }

const CHECK_AND_FILL =
  'K-에듀파인 품의등록 화면에서 예산 줄과 물품·용역 구분을 고른 뒤, 크롬 오른쪽 위의 똑딱작업실 확장 아이콘을 눌러 [K-에듀파인으로 보내기]를 누르세요. 저장은 확인한 뒤 직접 눌러 주세요.'

function storedMessage(): string {
  return '확장 프로그램에 담았어요. ' + CHECK_AND_FILL
}

export const NO_EXTENSION =
  '이 브라우저에 「똑딱작업실」 확장 프로그램이 없어요. 설치하거나, 아래 [클립보드로 복사]·[품의 파일 저장]으로 넘겨 주세요.'

export async function sendPumui(text: string, deps: SendDeps): Promise<SendOutcome> {
  if (!deps.web) {
    if (deps.directTransfer) return deps.directTransfer(PUMUI, text)
    return {
      ok: false,
      route: 'direct',
      message: '직접 전송을 사용할 수 없어요. 데스크톱 앱을 업데이트해 주세요.',
    }
  }
  const rt = deps.runtime
  if (!rt || typeof rt.sendMessage !== 'function')
    return { ok: false, route: 'none', message: NO_EXTENSION }
  const r = await sendWorkToExtension(PUMUI, text, rt, deps.timeoutMs)
  if (r?.ok)
    return {
      ok: true,
      route: 'extension',
      message: storedMessage(),
    }
  if (r && r.reason) return { ok: false, route: 'none', message: r.reason }
  return { ok: false, route: 'none', message: NO_EXTENSION }
}
