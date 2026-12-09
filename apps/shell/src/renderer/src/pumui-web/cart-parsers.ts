/**
 * Browser-side cart file readers for the light 품의서 생성 page (/ttokpumui): Excel/CSV,
 * PDF and Hangul (.hwp/.hwpx) documents are turned into text right in this browser (no
 * document upload to the server); cart screenshots are validated and encoded as base64 for
 * the AI vision turn at /__web/pumui-ai.
 */
import type { HwpDocument } from '@rhwp/core'
import type { CartFileKind, CartFileResult } from '../../../shared/home-api'
import { decodeCsvBytes } from '../record/record-core'

/** matches main/cart-file.ts and @genoffice/file-parse attachable limits */
export const CART_MAX_BYTES = 50 * 1024 * 1024
export const CART_IMAGE_MAX_BYTES = 5 * 1024 * 1024
export const CART_TEXT_MAX_CHARS = 30_000

export const CART_ACCEPT: Record<CartFileKind, string> = {
  image: '.png,.jpg,.jpeg,.webp,.gif',
  hwp: '.hwp,.hwpx',
  pdf: '.pdf',
  excel: '.xlsx,.xlsm,.csv,.tsv,.xls',
}

const CART_EXTENSIONS: Record<CartFileKind, readonly string[]> = {
  image: ['png', 'jpg', 'jpeg', 'webp', 'gif'],
  hwp: ['hwp', 'hwpx'],
  pdf: ['pdf'],
  excel: ['xlsx', 'xlsm', 'csv', 'tsv', 'xls'],
}

const IMAGE_MIMES: Readonly<Record<string, string>> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  webp: 'image/webp',
  gif: 'image/gif',
}

type HwpEngine = { HwpDocument: new (bytes: Uint8Array) => HwpDocument }
const MAX_ROW_CELL_PARAGRAPHS = 3
const ENTITY = /&#(\d+);|&#x([0-9a-fA-F]+);/g

const normalizeSpaces = (text: string): string => text.replace(/\s+/g, ' ').trim()
const coversOf = (text: string): string[] =>
  text.split(/\r?\n/).map(normalizeSpaces).filter(Boolean)
const decodeEntities = (text: string): string =>
  text.replace(ENTITY, (_match, dec?: string, hex?: string) =>
    String.fromCodePoint(dec ? Number(dec) : parseInt(hex!, 16)),
  )

interface Entry {
  text: string
  covers: string[]
}

const lineEntry = (text: string): Entry => ({ text, covers: coversOf(text) })

function rowText(cells: string[]): string {
  let end = cells.length
  while (end > 1 && cells[end - 1] === '') end--
  return cells.slice(0, end).join(' | ')
}

function tableEntries(doc: HwpDocument, sec: number, para: number, ctrl: number): Entry[] | null {
  let dims: { rowCount: number; colCount: number; cellCount: number }
  try {
    dims = JSON.parse(doc.getTableDimensions(sec, para, ctrl))
  } catch {
    return null
  }
  const cells: { row: number; col: number; paragraphs: string[] }[] = []
  for (let cell = 0; cell < dims.cellCount; cell++) {
    const info = JSON.parse(doc.getCellInfo(sec, para, ctrl, cell)) as { row: number; col: number }
    const paragraphs: string[] = []
    const count = doc.getCellParagraphCount(sec, para, ctrl, cell)
    for (let k = 0; k < count; k++) {
      const length = doc.getCellParagraphLength(sec, para, ctrl, cell, k)
      if (length > 0) paragraphs.push(doc.getTextInCell(sec, para, ctrl, cell, k, 0, length))
    }
    cells.push({ row: info.row, col: info.col, paragraphs })
  }
  const asRows =
    dims.colCount >= 2 && cells.every((cell) => cell.paragraphs.length <= MAX_ROW_CELL_PARAGRAPHS)
  if (!asRows) return cells.flatMap((cell) => cell.paragraphs.map(lineEntry))
  const rows = Array.from({ length: dims.rowCount }, () => ({
    cells: Array<string>(dims.colCount).fill(''),
    covers: [] as string[],
  }))
  for (const cell of cells) {
    const row = rows[cell.row]
    if (!row || cell.col >= dims.colCount) continue
    row.cells[cell.col] = cell.paragraphs.map(normalizeSpaces).filter(Boolean).join(' ')
    row.covers.push(...cell.paragraphs.flatMap(coversOf))
  }
  return rows
    .filter((row) => row.covers.length > 0)
    .map((row) => ({ text: rowText(row.cells), covers: row.covers }))
}

function withMissingText(entries: Entry[], flat: string): string[] {
  const places = new Map<string, number[]>()
  entries.forEach((entry, index) => {
    for (const line of entry.covers) {
      const list = places.get(line)
      if (list) list.push(index)
      else places.set(line, [index])
    }
  })
  const taken = new Map<string, number>()
  const extras = new Map<number, string[]>()
  let pointer = -1
  for (const raw of decodeEntities(flat).split(/\r?\n/)) {
    const line = normalizeSpaces(raw)
    if (!line) continue
    const list = places.get(line)
    const used = taken.get(line) ?? 0
    if (list && used < list.length) {
      taken.set(line, used + 1)
      pointer = Math.max(pointer, list[used]!)
      continue
    }
    const text = raw.includes('\t') ? rowText(raw.split('\t').map(normalizeSpaces)) : raw.trim()
    const bucket = extras.get(pointer)
    if (bucket) bucket.push(text)
    else extras.set(pointer, [text])
  }
  const out: string[] = [...(extras.get(-1) ?? [])]
  entries.forEach((entry, index) => {
    out.push(entry.text)
    const after = extras.get(index)
    if (after) out.push(...after)
  })
  return out
}

/** extract structured text from a Hangul (.hwp/.hwpx) document using a loaded @rhwp/core engine */
export function extractHwpText(bytes: Uint8Array, engine: HwpEngine): string {
  const doc = new engine.HwpDocument(new Uint8Array(bytes))
  try {
    const entries: Entry[] = []
    const sections = doc.getSectionCount()
    for (let sec = 0; sec < sections; sec++) {
      const paragraphs = doc.getParagraphCount(sec)
      for (let para = 0; para < paragraphs; para++) {
        const length = doc.getParagraphLength(sec, para)
        if (length > 0) entries.push(lineEntry(doc.getTextRange(sec, para, 0, length)))
        const controls = (JSON.parse(doc.getControlTextPositions(sec, para)) as unknown[]).length
        for (let ctrl = 0; ctrl < controls; ctrl++) {
          const table = tableEntries(doc, sec, para, ctrl)
          if (table) entries.push(...table)
        }
      }
    }
    const flat = JSON.parse(doc.getTextFileText()) as string
    return withMissingText(entries, flat).join('\n').trim()
  } finally {
    doc.free()
  }
}

let hwpEngineLoading: Promise<HwpEngine> | null = null

function loadBrowserHwpEngine(): Promise<HwpEngine> {
  hwpEngineLoading ??= (async () => {
    const [engine, wasm] = await Promise.all([
      import('@rhwp/core'),
      import('@rhwp/core/rhwp_bg.wasm?url'),
    ])
    await engine.default({ module_or_path: wasm.default })
    return engine
  })().catch((err: unknown) => {
    hwpEngineLoading = null
    throw err
  })
  return hwpEngineLoading
}

/** read a Hangul (.hwp/.hwpx) document in the browser */
export async function hwpBytesToText(bytes: Uint8Array): Promise<string> {
  return extractHwpText(bytes, await loadBrowserHwpEngine())
}

let pdfWorkerConfigured = false

/** read a PDF's text in the browser with pdfjs-dist (same line-grouping rule as file-parse/pdf.ts) */
export async function pdfBytesToText(bytes: Uint8Array): Promise<string> {
  const [{ GlobalWorkerOptions, getDocument }, workerMod] = await Promise.all([
    import('pdfjs-dist/legacy/build/pdf.mjs'),
    import('pdfjs-dist/build/pdf.worker.min.mjs?url'),
  ])
  if (!pdfWorkerConfigured) {
    GlobalWorkerOptions.workerSrc = workerMod.default
    pdfWorkerConfigured = true
  }
  const loadingTask = getDocument({
    data: new Uint8Array(bytes),
    cMapUrl: 'pdfjs/cmaps/',
    cMapPacked: true,
    standardFontDataUrl: 'pdfjs/standard_fonts/',
    wasmUrl: 'pdfjs/wasm/',
    verbosity: 0,
  })
  const doc = await loadingTask.promise
  try {
    const pages: string[] = []
    for (let i = 1; i <= doc.numPages; i++) {
      const page = await doc.getPage(i)
      const content = await page.getTextContent()
      let text = ''
      let prev: { endX: number; y: number; size: number } | undefined
      for (const item of content.items) {
        if (!('str' in item)) continue
        const [a, b, , , x, y] = item.transform
        const size = item.height || Math.hypot(a, b) || 1
        if (prev && item.str.trim()) {
          const sameLine = Math.abs(y - prev.y) <= Math.min(size, prev.size) * 0.5
          if (!sameLine) {
            if (!text.endsWith('\n')) text += '\n'
          } else if (
            Math.abs(x - prev.endX) > size * 0.25 &&
            !/\s$/.test(text) &&
            !/^\s/.test(item.str)
          )
            text += ' '
        }
        text += item.str
        if (item.hasEOL) text += '\n'
        if (item.str.trim()) prev = { endX: x + item.width, y, size }
      }
      pages.push(text.trim())
      page.cleanup()
    }
    return pages.filter(Boolean).join('\n\n')
  } finally {
    await loadingTask.destroy()
  }
}

/** encode bytes to base64 in chunks to avoid call-stack limits on 5 MB images */
export function bytesToBase64(bytes: Uint8Array): string {
  const chunks: string[] = []
  for (let i = 0; i < bytes.length; i += 0x8000) {
    chunks.push(String.fromCharCode(...bytes.subarray(i, i + 0x8000)))
  }
  return btoa(chunks.join(''))
}

export interface CartParserDeps {
  readXlsx(bytes: Uint8Array): Promise<string>
  readPdf(bytes: Uint8Array): Promise<string>
  readHwp(bytes: Uint8Array): Promise<string>
}

async function xlsxBytesToText(bytes: Uint8Array): Promise<string> {
  const { xlsxToText } = await import('@genoffice/file-parse/xlsx')
  return xlsxToText(bytes)
}

const DEFAULT_DEPS: CartParserDeps = {
  readXlsx: xlsxBytesToText,
  readPdf: pdfBytesToText,
  readHwp: hwpBytesToText,
}

/** turn a picked browser File into the CartFileResult shape ProposalGenerator expects */
export async function fileToCartResult(
  file: File,
  kind: CartFileKind,
  deps: CartParserDeps = DEFAULT_DEPS,
): Promise<CartFileResult> {
  const name = file.name
  const dot = name.lastIndexOf('.')
  const ext = dot > 0 ? name.slice(dot + 1).toLowerCase() : ''
  if (!CART_EXTENSIONS[kind].includes(ext)) {
    return { ok: false, error: name + '은(는) 이 버튼으로 읽을 수 없는 형식이에요.' }
  }
  if (ext === 'xls') {
    return {
      ok: false,
      error: '예전 엑셀 형식(.xls)은 읽을 수 없어요. 엑셀에서 .xlsx로 저장한 뒤 다시 골라 주세요.',
    }
  }
  if (kind === 'image') {
    if (file.size > CART_IMAGE_MAX_BYTES) {
      return { ok: false, error: '이미지가 너무 커요. 5MB 이하로 줄여 주세요.' }
    }
    try {
      const bytes = new Uint8Array(await file.arrayBuffer())
      return {
        ok: true,
        kind: 'image',
        name,
        mime: IMAGE_MIMES[ext] ?? 'image/png',
        base64: bytesToBase64(bytes),
      }
    } catch {
      return { ok: false, error: name + '을(를) 읽지 못했어요.' }
    }
  }
  if (file.size > CART_MAX_BYTES) {
    return { ok: false, error: '파일이 너무 커요. 50MB 이하 파일을 골라 주세요.' }
  }
  let text: string
  try {
    const bytes = new Uint8Array(await file.arrayBuffer())
    if (kind === 'excel') {
      text = (
        ext === 'csv' || ext === 'tsv' ? decodeCsvBytes(bytes) : await deps.readXlsx(bytes)
      ).trim()
    } else if (kind === 'pdf') {
      text = (await deps.readPdf(bytes)).trim()
    } else {
      text = (await deps.readHwp(bytes)).trim()
    }
  } catch {
    return { ok: false, error: name + '에서 글을 읽지 못했어요.' }
  }
  if (!text) {
    return {
      ok: false,
      error:
        name +
        '에 읽을 글이 없어요.' +
        (kind === 'pdf' ? ' 사진으로 된 PDF라면 화면을 캡처해 이미지로 올려 주세요.' : ''),
    }
  }
  return {
    ok: true,
    kind: 'text',
    name,
    text: text.length > CART_TEXT_MAX_CHARS ? text.slice(0, CART_TEXT_MAX_CHARS) : text,
    truncated: text.length > CART_TEXT_MAX_CHARS,
  }
}
