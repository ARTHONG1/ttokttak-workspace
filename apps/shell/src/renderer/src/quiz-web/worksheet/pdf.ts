import {
  PDFDocument,
  PageSizes,
  type PDFPage,
  beginText,
  endText,
  concatTransformationMatrix,
  pushGraphicsState,
  popGraphicsState,
  translate,
  rotateDegrees,
  scale,
  setFillingColor,
  setTextMatrix,
  rgb,
} from 'pdf-lib'
import { loadFaces, WorksheetFont, type Faces, type FontSource } from './pdf-font'
import type { Page } from './types'

const attr = (el: Element, name: string, defaultValue = 0) =>
  Number(el.getAttribute(name) ?? defaultValue)
const numbers = (s: string) =>
  s
    .trim()
    .split(/[\s,]+/)
    .map(Number)
function color(s: string) {
  if (s === 'none') return undefined
  const hex = s.length === 4 ? s.slice(1).replace(/./g, '$&$&') : s.slice(1)
  const n = parseInt(hex, 16)
  return rgb((n >> 16) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255)
}

function transform(page: PDFPage, value: string) {
  for (const [, name, args] of value.matchAll(/(translate|rotate|scale)\(([^)]*)\)/g)) {
    const [a, b, c = 0] = numbers(args)
    if (name === 'translate') page.pushOperators(translate(a, b ?? 0))
    else if (name === 'scale') page.pushOperators(scale(a, b ?? a))
    else page.pushOperators(translate(b ?? 0, c), rotateDegrees(a), translate(-(b ?? 0), -c))
  }
}

function rect(el: Element) {
  const x = attr(el, 'x'),
    y = attr(el, 'y'),
    w = attr(el, 'width'),
    h = attr(el, 'height')
  const r = Math.min(attr(el, 'rx'), w / 2, h / 2)
  if (!r) return `M${x} ${y}h${w}v${h}h${-w}Z`
  const corner = `a${r} ${r} 0 0 1`
  return `M${x + r} ${y}h${w - 2 * r}${corner} ${r} ${r}v${h - 2 * r}${corner} ${-r} ${r}h${2 * r - w}${corner} ${-r} ${-r}v${2 * r - h}${corner} ${r} ${-r}Z`
}

function shape(page: PDFPage, el: Element) {
  const fill = color(el.getAttribute('fill') ?? '#000')
  const stroke = color(el.getAttribute('stroke') ?? 'none')
  if (!fill && !stroke) return
  const dash = el.getAttribute('stroke-dasharray')
  const paint = {
    color: fill,
    borderColor: stroke,
    borderWidth: stroke ? attr(el, 'stroke-width', 1) : 0,
    borderDashArray: dash && dash !== 'none' ? numbers(dash) : undefined,
  }
  if (el.localName === 'circle') {
    page.drawCircle({ ...paint, x: attr(el, 'cx'), y: attr(el, 'cy'), size: attr(el, 'r') })
  } else {
    const d = el.localName === 'rect' ? rect(el) : el.getAttribute('d')
    if (!d) throw new Error('Invalid worksheet shape')
    // drawSvgPath applies its own y flip. The page already uses SVG coordinates.
    page.pushOperators(scale(1, -1))
    page.drawSvgPath(d, paint)
  }
}

class TextWriter {
  private readonly fonts = new Map<boolean, WorksheetFont>()
  private readonly canvas = document.createElement('canvas')
  constructor(private readonly faces: Faces) {}

  async draw(page: PDFPage, el: Element) {
    const text = el.textContent?.normalize()
    if (!text) return
    const fill = el.getAttribute('fill') ?? '#000'
    const ink = color(fill)
    if (!ink) return
    const size = attr(el, 'font-size', 16),
      weight = attr(el, 'font-weight', 500)
    const anchor = el.getAttribute('text-anchor')
    const offset = anchor === 'middle' ? 0.5 : anchor === 'end' ? 1 : 0
    const heavy = weight >= 600
    let face = this.fonts.get(heavy)
    if (!face) {
      face = new WorksheetFont(page.doc.context, heavy, this.faces)
      this.fonts.set(heavy, face)
    }
    const line = face.encode(text, size)
    const ctx = this.canvas.getContext('2d')
    const font = `${weight} ${size}px "Apple SD Gothic Neo", "Malgun Gothic", sans-serif`
    if (ctx) ctx.font = font
    // Preserve the width used for wrapping in the SVG preview.
    const width = ctx?.measureText(text).width || line?.width || 0
    const x = attr(el, 'x') - offset * width,
      y = attr(el, 'y')
    if (line && line.width) {
      page.pushOperators(
        setFillingColor(ink),
        beginText(),
        setTextMatrix(width / line.width, 0, 0, -1, x, y),
      )
      line.draw(page)
      page.pushOperators(endText())
      return
    }
    // Let the browser shape scripts not covered by the two template faces. Only this line is rasterized.
    if (!ctx || !width) throw new Error('Cannot render worksheet text')
    const zoom = 4
    this.canvas.width = Math.ceil((width + 2 * size) * zoom)
    this.canvas.height = Math.ceil(3 * size * zoom)
    ctx.scale(zoom, zoom)
    ctx.font = font
    ctx.fillStyle = fill
    ctx.textAlign = 'left'
    ctx.fillText(text, size, 2 * size)
    const image = await page.doc.embedPng(this.canvas.toDataURL())
    page.pushOperators(scale(1, -1))
    page.drawImage(image, {
      x: x - size,
      y: -y + 2 * size - image.height / zoom,
      width: image.width / zoom,
      height: image.height / zoom,
    })
  }
  finish() {
    for (const font of this.fonts.values()) font.embed()
  }
}

async function render(page: PDFPage, group: Element, writer: TextWriter) {
  for (const el of group.children) {
    page.pushOperators(pushGraphicsState())
    const matrix = el.getAttribute('transform')
    if (matrix) transform(page, matrix)
    switch (el.localName) {
      case 'g':
        await render(page, el, writer)
        break
      case 'text':
        await writer.draw(page, el)
        break
      case 'rect':
      case 'path':
      case 'circle':
        shape(page, el)
        break
      default:
        throw new Error('Unsupported worksheet element')
    }
    page.pushOperators(popGraphicsState())
  }
}

/** One input is one physical sheet. The layout already positions both copies in economy mode. */
export async function buildPdf(pages: Page[], fonts?: FontSource): Promise<Uint8Array> {
  if (!pages.length) throw new Error('Empty worksheet')
  const faces = await loadFaces(fonts)
  const doc = await PDFDocument.create()
  const parser = new DOMParser()
  const writer = new TextWriter(faces)
  const [w, h] = PageSizes.A4
  for (const { svg } of pages) {
    const root = parser.parseFromString(svg, 'image/svg+xml').documentElement
    if (root.localName !== 'svg' || !root.childElementCount || root.querySelector('parsererror'))
      throw new Error('Invalid worksheet SVG')
    const page = doc.addPage(PageSizes.A4)
    page.pushOperators(concatTransformationMatrix(w / 794, 0, 0, -h / 1123, 0, h))
    await render(page, root, writer)
  }
  writer.finish()
  return doc.save()
}
