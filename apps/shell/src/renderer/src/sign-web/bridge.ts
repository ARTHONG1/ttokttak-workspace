/**
 * The light 똑딱서명 page (/ttoksign) runs the 똑딱서명 screen without a work space and
 * without the server: what the screen asks of window.aiOffice is answered here in the
 * browser. A PDF opens as it is, a Hangul document becomes a PDF in the browser
 * (hwp-to-pdf.ts), and the signed PDF is saved as a download. No document is sent anywhere.
 */
import type { HomeApi, QuizSaveRequest, SignDocumentResult } from '../../../shared/home-api'
import { HwpPdfError, hwpToPdf } from './hwp-to-pdf'

/** the largest document taken in, as on the desktop (main/sign-document.ts SIGN_MAX_BYTES) */
export const SIGN_WEB_MAX_BYTES = 100 * 1024 * 1024

export const SIGN_WEB_ACCEPT = '.pdf,.hwp,.hwpx'

const UNSUPPORTED = '이 파일은 서명할 수 없어요. PDF나 한글(HWP·HWPX) 파일을 골라 주세요.'
const TOO_BIG = '파일이 너무 커요. 100MB까지 올릴 수 있어요.'
const NOT_PDF = 'PDF 파일을 읽지 못했어요.'
const NOT_CONVERTED =
  '한글 문서를 PDF로 바꾸지 못했어요. 한글에서 PDF로 저장한 뒤 그 PDF를 올려 주세요.'
const TOO_MANY_PAGES = '쪽이 너무 많은 문서예요. 한글에서 PDF로 저장한 뒤 그 PDF를 올려 주세요.'

export interface SignWebDeps {
  /** a Hangul document as PDF bytes (hwp-to-pdf.ts hwpToPdf in the browser) */
  hwpToPdf(bytes: Uint8Array): Promise<Uint8Array>
}

const isPdf = (bytes: Uint8Array): boolean =>
  bytes.length > 5 && new TextDecoder().decode(bytes.subarray(0, 5)) === '%PDF-'

/** a picked or dropped file as the PDF the screen signs (main/sign-document.ts documentToPdf) */
export async function fileToSignDocument(
  file: File,
  deps: SignWebDeps = { hwpToPdf },
): Promise<SignDocumentResult> {
  const dot = file.name.lastIndexOf('.')
  const ext = dot > 0 ? file.name.slice(dot + 1).toLowerCase() : ''
  const name = dot > 0 ? file.name.slice(0, dot) : file.name
  if (ext !== 'pdf' && ext !== 'hwp' && ext !== 'hwpx') return { ok: false, error: UNSUPPORTED }
  if (file.size > SIGN_WEB_MAX_BYTES) return { ok: false, error: TOO_BIG }
  let bytes: Uint8Array
  try {
    bytes = new Uint8Array(await file.arrayBuffer())
  } catch {
    return { ok: false, error: '파일을 읽지 못했어요.' }
  }
  if (ext === 'pdf') {
    if (!isPdf(bytes)) return { ok: false, error: NOT_PDF }
    return { ok: true, name, bytes, converted: false }
  }
  try {
    return { ok: true, name, bytes: await deps.hwpToPdf(bytes), converted: true }
  } catch (err) {
    console.warn('[sign-web] could not make a PDF of', file.name, err)
    const tooMany = err instanceof HwpPdfError && err.problem === 'too-many-pages'
    return { ok: false, error: tooMany ? TOO_MANY_PAGES : NOT_CONVERTED }
  }
}

/** the file the user picks in the browser's file window, or null when the window is closed */
function pickFile(accept: string): Promise<File | null> {
  return new Promise((resolve) => {
    const input = document.createElement('input')
    input.type = 'file'
    input.accept = accept
    input.addEventListener('change', () => resolve(input.files?.[0] ?? null), { once: true })
    input.addEventListener('cancel', () => resolve(null), { once: true })
    input.click()
  })
}

/** files dropped on the page, by the name pathForFile gave them (use-file-drop.ts) */
const dropped = new Map<string, File>()
let dropCount = 0

/** the files saved on this page, by the name saveFeatureFile returned (for [열기]) */
const saved = new Map<string, string>()

/** the bytes as a download named `name`; returns the name */
function download(request: QuizSaveRequest): string {
  const type = request.extensions.includes('pdf') ? 'application/pdf' : 'image/png'
  const url = URL.createObjectURL(new Blob([request.bytes as BlobPart], { type }))
  const link = document.createElement('a')
  link.href = url
  link.download = request.name
  document.body.append(link)
  link.click()
  link.remove()
  const old = saved.get(request.name)
  if (old) URL.revokeObjectURL(old)
  saved.set(request.name, url)
  return request.name
}

export function installSignWebBridge(): void {
  const bridge = {
    openSignDocument: async () => {
      const file = await pickFile(SIGN_WEB_ACCEPT)
      return file ? fileToSignDocument(file) : null
    },
    pathForFile: (file: File) => {
      const key = 'drop-' + ++dropCount + '/' + file.name
      dropped.set(key, file)
      return key
    },
    openSignPath: async (paths: string[]) => {
      const file = paths[0] ? dropped.get(paths[0]) : undefined
      dropped.clear()
      return file ? fileToSignDocument(file) : { ok: false, error: '파일을 읽지 못했어요.' }
    },
    saveFeatureFile: async (request: QuizSaveRequest) => download(request),
    // [열기] next to a saved PDF: the same PDF in a new tab
    openPath: async (path: string) => {
      const url = saved.get(path)
      if (!url) return false
      window.open(url, '_blank', 'noopener')
      return true
    },
  }
  window.aiOffice = bridge as unknown as HomeApi
}
