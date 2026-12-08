/**
 * A Hangul document as a PDF, made in the browser for the light 똑딱서명 page (/ttoksign):
 * the document never leaves this PC. The pages are the ones the HWP editor prints (the
 * same rhwp engine, its 'print' drawing with the portable text widths, apps/hwp
 * studio-plugin printPages), drawn to pictures here and put one per page on paper of the
 * page's own size (apps/hwp shared/print-paper.ts, as the editor's print does).
 */
import { PDFDocument } from 'pdf-lib'
import type { HwpDocument } from '@rhwp/core'
import { MAX_PRINT_PAGES } from '../../../../../hwp/src/shared/ipc'
import { sideMm } from '../../../../../hwp/src/shared/print-paper'

/** one page as the editor prints it: SVG and its size in CSS pixels */
export interface PrintPage {
  svg: string
  width: number
  height: number
}

/** the engine module (@rhwp/core) once its WebAssembly is running */
export type HwpEngine = { HwpDocument: new (bytes: Uint8Array) => HwpDocument }

/** a page as a PNG picture, `scale` picture pixels to a CSS pixel */
export type DrawPage = (page: PrintPage, scale: number) => Promise<Uint8Array>

/** picture pixels per CSS pixel: about 190 dpi, sharp on paper and on screen */
const PAGE_SCALE = 2

export class HwpPdfError extends Error {
  constructor(readonly problem: 'unreadable' | 'too-many-pages' | 'empty') {
    super(problem)
  }
}

/** the document's pages as the editor prints them */
export function hwpPrintPages(bytes: Uint8Array, engine: HwpEngine): PrintPage[] {
  let doc: HwpDocument
  try {
    doc = new engine.HwpDocument(bytes)
  } catch {
    throw new HwpPdfError('unreadable')
  }
  try {
    // the editor prints with the portable text widths, whatever the screen measured
    if (doc.canvasMetricsActive()) doc.selectCanvasMetrics(false)
    const count = doc.pageCount()
    if (count === 0) throw new HwpPdfError('empty')
    if (count > MAX_PRINT_PAGES) throw new HwpPdfError('too-many-pages')
    const pages: PrintPage[] = []
    for (let page = 0; page < count; page++) {
      const info = JSON.parse(doc.getPageInfo(page)) as { width: number; height: number }
      pages.push({
        svg: doc.renderPageSvgWithProfile(page, 'print'),
        width: info.width,
        height: info.height,
      })
    }
    return pages
  } finally {
    doc.free()
  }
}

/** points per mm (PDF pages are measured in points) */
const POINTS_PER_MM = 72 / 25.4

/** the pages as a PDF, each page a picture on paper of the page's own size */
export async function pagesToPdf(pages: PrintPage[], draw: DrawPage): Promise<Uint8Array> {
  const pdf = await PDFDocument.create()
  for (const page of pages) {
    const picture = await pdf.embedPng(await draw(page, PAGE_SCALE))
    const width = sideMm(page.width) * POINTS_PER_MM
    const height = sideMm(page.height) * POINTS_PER_MM
    pdf.addPage([width, height]).drawImage(picture, { x: 0, y: 0, width, height })
  }
  return pdf.save()
}

/** a page drawn by the browser: its SVG as a picture on a white canvas, then PNG bytes */
export async function drawSvgPage(page: PrintPage, scale: number): Promise<Uint8Array> {
  const url = URL.createObjectURL(new Blob([page.svg], { type: 'image/svg+xml' }))
  try {
    const image = new Image()
    image.src = url
    await image.decode()
    const canvas = document.createElement('canvas')
    canvas.width = Math.ceil(page.width * scale)
    canvas.height = Math.ceil(page.height * scale)
    const context = canvas.getContext('2d')
    if (!context) throw new Error('no canvas')
    // paper is white, whatever the page leaves transparent
    context.fillStyle = 'white'
    context.fillRect(0, 0, canvas.width, canvas.height)
    context.drawImage(image, 0, 0, canvas.width, canvas.height)
    const png = await new Promise<Blob>((resolve, reject) =>
      canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error('no PNG'))), 'image/png'),
    )
    return new Uint8Array(await png.arrayBuffer())
  } finally {
    URL.revokeObjectURL(url)
  }
}

let loading: Promise<HwpEngine> | null = null

/** the engine, fetched and started on the first Hangul document (about 27 MB, cached after) */
function loadEngine(): Promise<HwpEngine> {
  loading ??= (async () => {
    const [engine, wasm] = await Promise.all([
      import('@rhwp/core'),
      import('@rhwp/core/rhwp_bg.wasm?url'),
    ])
    await engine.default({ module_or_path: wasm.default })
    return engine
  })().catch((err: unknown) => {
    loading = null
    throw err
  })
  return loading
}

/** a Hangul document (.hwp, .hwpx) as PDF bytes */
export async function hwpToPdf(bytes: Uint8Array): Promise<Uint8Array> {
  return pagesToPdf(hwpPrintPages(bytes, await loadEngine()), drawSvgPage)
}
