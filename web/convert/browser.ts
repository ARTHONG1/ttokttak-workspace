import type { HwpDocument } from '@rhwp/core'
import type { ConvertFormat, ConvertRunResult } from '../../apps/shell/src/shared/convert-api'

type Output = Omit<Extract<ConvertRunResult, { ok: true }>, 'ok' | 'fileName' | 'extension'>

const MAX_BYTES = 100 * 1024 * 1024
const PNG_PAGE_LIMIT = 200
const ZIP = [0x50, 0x4b, 0x03, 0x04]
const CFB = [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]
const PDF = [0x25, 0x50, 0x44, 0x46, 0x2d]
const hasHeader = (bytes: Uint8Array, header: number[]) =>
  bytes.length > header.length && header.every((v, i) => bytes[i] === v)

// Only messages we own may leave this module. Engine errors can contain document text.
class ConversionError extends Error {}
const password = '암호가 걸린 문서예요. 암호를 풀고 다시 올려 주세요.'
const failed = '변환하지 못했어요. 문서를 편집기에서 열어 확인해 주세요.'
const tooBig = '바꾼 파일이 100MB를 넘어 내려받을 수 없어요.'
const mismatch = '변환한 한글 문서의 글이 원본과 같은지 확인하지 못해 멈췄어요. 원본은 그대로예요.'

function checkOutput(bytes: Uint8Array, format: ConvertFormat) {
  if (bytes.length > MAX_BYTES) throw new ConversionError(tooBig)
  if (!hasHeader(bytes, format === 'pdf' ? PDF : format === 'hwp' ? CFB : ZIP)) {
    throw new ConversionError(failed)
  }
}

let loading: Promise<typeof import('@rhwp/core')> | undefined
function loadHangul() {
  loading ??= Promise.all([import('@rhwp/core'), import('@rhwp/core/rhwp_bg.wasm?url')])
    .then(async ([engine, wasm]) => {
      await engine.default({ module_or_path: wasm.default })
      return engine
    })
    .catch((err: unknown) => {
      loading = undefined
      throw err
    })
  return loading
}

// rhwp's plain text includes nested tables. Only ignore empty lines and line-end padding.
function comparable(doc: HwpDocument): string {
  const text: string = JSON.parse(doc.getTextFileText())
  const memos: { author?: string; text?: string }[] = JSON.parse(doc.getMemoList())
  return JSON.stringify([
    text
      .split('\n')
      .map((line) => line.trimEnd())
      .filter(Boolean),
    memos.map(({ author, text }) => [author, text]),
  ])
}

async function hangul(input: Uint8Array, format: 'hwp' | 'hwpx'): Promise<Output> {
  const { assertZipInflatesWithinLimits } = await import('@genoffice/zip-gate')
  if (input[0] === 0x50 && input[1] === 0x4b) await assertZipInflatesWithinLimits(input)
  const { HwpDocument } = await loadHangul()
  const doc = new HwpDocument(input)
  let before: string
  let bytes: Uint8Array
  try {
    before = comparable(doc)
    const made = format === 'hwpx' ? doc.exportHwpxWithReport() : doc.exportHwpWithReport()
    try {
      bytes = made.takeBytes()
    } finally {
      made.free()
    }
  } finally {
    doc.free()
  }
  checkOutput(bytes, format)
  let previewSvg: string | undefined
  try {
    if (format === 'hwpx') await assertZipInflatesWithinLimits(bytes)
    const reopened = new HwpDocument(bytes.slice())
    try {
      if (comparable(reopened) !== before) throw new ConversionError(mismatch)
      try {
        const svg = reopened.renderPageSvg(0)
        if (svg.trimStart().startsWith('<svg')) previewSvg = svg
      } catch {
        // A missing preview does not invalidate the checked document.
      }
    } finally {
      reopened.free()
    }
  } catch {
    throw new ConversionError(mismatch)
  }
  return {
    bytes,
    facts: ['원본과 글 일치'],
    warnings: ['글은 같아도 서식이나 그림 배치가 달라질 수 있어요.'],
    ...(previewSvg ? { previewSvg } : {}),
  }
}

async function word(input: Uint8Array, format: 'docx' | 'odt'): Promise<Output> {
  if (format === 'odt' && hasHeader(input, CFB)) throw new ConversionError(password)
  const engine = await import('@genoffice/odt-engine')
  const made = format === 'odt' ? await engine.docxToOdt(input) : await engine.odtToDocx(input)
  let changed = 0
  let dropped = 0
  for (const item of made.report) {
    if (item.kind === 'dropped') dropped += item.count
    else changed += item.count
  }
  const warnings: string[] = []
  if (dropped)
    warnings.push(`새 형식에 옮기지 못한 항목이 ${dropped}개 있어요. 원본과 비교해 주세요.`)
  if (changed) warnings.push(`서식이나 개체 ${changed}곳이 원본과 달라질 수 있어요.`)
  return {
    bytes: 'odtBytes' in made ? made.odtBytes : made.docxBytes,
    facts: [],
    warnings,
  }
}

async function photoPdf(input: Uint8Array): Promise<Uint8Array> {
  // The desktop helper is pure pdf-lib and applies JPEG EXIF orientation without re-encoding.
  const { imagesToPdfBytes, readImageInfo } = await import('../../apps/pdf/src/main/images-to-pdf')
  const info = readImageInfo(input)
  if (!info) throw new ConversionError('사진을 읽지 못했어요. JPG나 PNG 파일인지 확인해 주세요.')
  if (info.width * info.height > 32_000_000) {
    throw new ConversionError('사진이 너무 커요. 3,200만 화소 이하로 줄여 주세요.')
  }
  const pdf = await imagesToPdfBytes([input], { paper: { w: 595.28, h: 841.89 }, marginPt: 0 })
  checkOutput(pdf, 'pdf')
  return pdf
}

async function pngZip(pdf: Uint8Array, name: string): Promise<Output> {
  const [pdfjs, worker, { default: JSZip }] = await Promise.all([
    import('pdfjs-dist/legacy/build/pdf.mjs'),
    import('pdfjs-dist/legacy/build/pdf.worker.min.mjs?url'),
    import('jszip'),
  ])
  pdfjs.GlobalWorkerOptions.workerSrc = worker.default
  const assets = new URL('pdfjs/', document.baseURI).href
  const options = {
    data: pdf.slice(), // the worker can take ownership; keep the original for preview
    cMapUrl: assets + 'cmaps/',
    cMapPacked: true,
    standardFontDataUrl: assets + 'standard_fonts/',
    wasmUrl: assets + 'wasm/',
    isEvalSupported: false,
    verbosity: 0,
  }
  const task = pdfjs.getDocument(options)
  try {
    const doc = await task.promise
    const count = Math.min(doc.numPages, PNG_PAGE_LIMIT)
    if (count < 1) throw new ConversionError(failed)
    const zip = new JSZip()
    let size = 0
    let scaled = false
    for (let i = 1; i <= count; i++) {
      const page = await doc.getPage(i)
      const canvas = document.createElement('canvas')
      try {
        // Normally 144 dpi. Bound both axes and area before allocating the canvas.
        const { width, height } = page.getViewport({ scale: 1 })
        const scale = Math.min(
          2,
          8192 / width,
          8192 / height,
          Math.sqrt(16_000_000 / (width * height)),
        )
        if (!(scale > 0)) throw new ConversionError(failed)
        if (scale < 2) scaled = true
        const viewport = page.getViewport({ scale })
        canvas.width = Math.ceil(viewport.width)
        canvas.height = Math.ceil(viewport.height)
        await page.render({ canvas, viewport }).promise
        const png = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/png'))
        if (!png?.size) throw new ConversionError(failed)
        size += png.size
        if (size > MAX_BYTES) throw new ConversionError(tooBig)
        zip.file(`${name}-p${String(i).padStart(3, '0')}.png`, await png.arrayBuffer())
      } finally {
        canvas.width = canvas.height = 0
        page.cleanup()
      }
    }
    const warnings: string[] = []
    if (count < doc.numPages)
      warnings.push(`전체 ${doc.numPages}쪽 중 앞 ${count}쪽만 그림으로 바꿨어요.`)
    if (scaled) warnings.push('크기가 큰 쪽은 해상도를 낮춰 그림으로 바꿨어요.')
    return {
      bytes: await zip.generateAsync({ type: 'uint8array', compression: 'STORE' }),
      facts: [`${count}쪽 그림`],
      warnings,
      previewPdf: pdf,
    }
  } finally {
    await task.destroy().catch(() => {})
  }
}

/** Only load the engines for the selected route. No file or document data leaves the browser. */
export async function convertLocal(file: File, format: ConvertFormat): Promise<ConvertRunResult> {
  const dot = file.name.lastIndexOf('.')
  const ext = dot < 0 ? '' : file.name.slice(dot + 1).toLowerCase()
  const name = file.name.slice(0, dot).replace(/[\\/]/g, '_') || 'document'
  const photo = ext === 'jpg' || ext === 'jpeg' || ext === 'png'
  const read = async () => new Uint8Array(await file.arrayBuffer())
  if (file.size > MAX_BYTES)
    return { ok: false, error: '파일이 너무 커요. 100MB까지 바꿀 수 있어요.' }
  if (!file.size) return { ok: false, error: '빈 파일이에요. 다른 파일을 골라 주세요.' }
  try {
    let output: Output
    if ((ext === 'hwp' && format === 'hwpx') || (ext === 'hwpx' && format === 'hwp')) {
      output = await hangul(await read(), format)
    } else if ((ext === 'docx' && format === 'odt') || (ext === 'odt' && format === 'docx')) {
      output = await word(await read(), format)
    } else if (photo && format === 'pdf') {
      const bytes = await photoPdf(await read())
      output = { bytes, previewPdf: bytes, facts: ['A4 1쪽'], warnings: [] }
    } else if ((ext === 'pdf' || photo) && format === 'png') {
      output = await pngZip(photo ? await photoPdf(await read()) : await read(), name)
    } else {
      return { ok: false, error: '이 문서는 아직 그 형식으로 바꿀 수 없어요.' }
    }
    checkOutput(output.bytes, format)
    const extension = format === 'png' ? 'zip' : format
    return { ok: true, fileName: `${name}.${extension}`, extension, ...output }
  } catch (err) {
    if (err instanceof ConversionError) return { ok: false, error: err.message }
    if (/password|encrypted/i.test(String(err))) return { ok: false, error: password }
    return { ok: false, error: failed }
  }
}
