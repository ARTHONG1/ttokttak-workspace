import { parse, type Font, type Glyph } from 'opentype.js'
import {
  PDFHexString,
  PDFName,
  setFontAndSize,
  showText,
  type PDFContext,
  type PDFPage,
  type PDFRef,
} from 'pdf-lib'
export interface Faces {
  regular: Font
  bold: Font
}

/** Reads one font file by name; the web server serves the shipped OFL template fonts. */
export type FontSource = (name: string) => Promise<ArrayBuffer>

const FONT_FILES = { regular: 'Pretendard-Regular.otf', bold: 'Pretendard-Bold.otf' }

export const fetchFont: FontSource = async (name) => {
  const res = await fetch('/__web/quiz-font/' + encodeURIComponent(name), {
    credentials: 'same-origin',
  })
  if (!res.ok) throw new Error('학습지 글꼴을 불러오지 못했어요. 인터넷 연결을 확인해 주세요.')
  return res.arrayBuffer()
}

// The fonts are fetched only when a PDF is made, once per page load, not bundled into the
// script. Glyph usage belongs to the current PDF, not this cache.
let cached: Promise<Faces> | null = null
export function loadFaces(source: FontSource = fetchFont): Promise<Faces> {
  cached ??= Promise.all([source(FONT_FILES.regular), source(FONT_FILES.bold)]).then(
    ([regular, bold]) => ({ regular: parse(regular), bold: parse(bold) }),
  )
  cached.catch(() => (cached = null))
  return cached
}

// These two CFF faces use only lines and cubic curves, already in PDF's y-up space.
function outline(glyph: Glyph) {
  const box = glyph.getBoundingBox()
  const drawing = glyph.path.commands.map((cmd) => {
    switch (cmd.type) {
      case 'M':
        return `${cmd.x} ${cmd.y} m`
      case 'L':
        return `${cmd.x} ${cmd.y} l`
      case 'C':
        return `${cmd.x1} ${cmd.y1} ${cmd.x2} ${cmd.y2} ${cmd.x} ${cmd.y} c`
      case 'Z':
        return 'h'
      default:
        throw new Error('Unexpected font outline')
    }
  })
  return `${glyph.advanceWidth} 0 ${Math.floor(box.x1)} ${Math.floor(box.y1)} ${Math.ceil(box.x2)} ${Math.ceil(box.y2)} d1\n${drawing.join('\n')}\nf`
}

const code = (i: number) => (i + 1).toString(16).padStart(2, '0')
function unicodeMap(chars: string[]) {
  const lines = chars.map(
    (c, i) => `<${code(i)}> <${PDFHexString.fromText(c).asString().slice(4)}>`,
  )
  const blocks = []
  while (lines.length) {
    const block = lines.splice(0, 100)
    blocks.push(`${block.length} beginbfchar\n${block.join('\n')}\nendbfchar`)
  }
  return `/CIDInit /ProcSet findresource begin
12 dict begin begincmap
/CIDSystemInfo << /Registry (Adobe) /Ordering (UCS) /Supplement 0 >> def
/CMapName /Adobe-Identity-UCS def /CMapType 2 def
1 begincodespacerange <00> <FF> endcodespacerange
${blocks.join('\n')}
endcmap CMapName currentdict /CMap defineresource pop end end`
}

interface Subset {
  name: PDFName
  ref: PDFRef
  chars: string[]
}

// A Type 3 font has one-byte codes. Start another subset when full, keeping code zero free.
export class WorksheetFont {
  private readonly face: Font
  private readonly subsets: Subset[] = []
  private readonly codes = new Map<string, { font: Subset; hex: string }>()
  constructor(
    private readonly context: PDFContext,
    private readonly heavy: boolean,
    faces: Faces,
  ) {
    this.face = heavy ? faces.bold : faces.regular
  }

  encode(text: string, size: number) {
    const chars = Array.from(text)
    if (chars.some((c) => !this.face.charToGlyphIndex(c))) return null
    let advance = 0
    const runs: { font: Subset; hex: string }[] = []
    for (const c of chars) {
      let entry = this.codes.get(c)
      if (!entry) {
        let font = this.subsets.at(-1)
        if (!font || font.chars.length === 255) {
          const name = PDFName.of(`W${Number(this.heavy)}_${this.subsets.length}`)
          font = { name, ref: this.context.nextRef(), chars: [] }
          this.subsets.push(font)
        }
        entry = { font, hex: code(font.chars.length) }
        font.chars.push(c)
        this.codes.set(c, entry)
      }
      const last = runs.at(-1)
      if (last?.font === entry.font) last.hex += entry.hex
      else runs.push({ ...entry })
      advance += this.face.charToGlyph(c).advanceWidth ?? 0
    }
    return {
      width: (advance * size) / this.face.unitsPerEm,
      draw(page: PDFPage) {
        for (const { font, hex } of runs) {
          page.node.setFontDictionary(font.name, font.ref)
          page.pushOperators(setFontAndSize(font.name, size), showText(PDFHexString.of(hex)))
        }
      },
    }
  }

  embed() {
    const { face, context } = this
    const unit = 1 / face.unitsPerEm
    const { xMin, yMin, xMax, yMax } = face.tables.head
    for (const { ref, chars } of this.subsets) {
      const glyphs = chars.map((c) => face.charToGlyph(c))
      const names = chars.map((_, i) => `g${i + 1}`)
      const procs = context.obj({})
      glyphs.forEach((g, i) =>
        procs.set(PDFName.of(names[i]), context.register(context.flateStream(outline(g)))),
      )
      context.assign(
        ref,
        context.obj({
          Type: 'Font',
          Subtype: 'Type3',
          FontBBox: [xMin, yMin, xMax, yMax],
          FontMatrix: [unit, 0, 0, unit, 0, 0],
          Encoding: { Type: 'Encoding', Differences: [1, ...names] },
          FirstChar: 1,
          LastChar: chars.length,
          Widths: glyphs.map((g) => g.advanceWidth ?? 0),
          CharProcs: procs,
          Resources: {},
          ToUnicode: context.register(context.flateStream(unicodeMap(chars))),
        }),
      )
    }
  }
}
