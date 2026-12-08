import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { PDFDocument } from 'pdf-lib'
import { beforeAll, describe, expect, it } from 'vitest'
import init, { HwpDocument } from '@rhwp/core'
import { fileToSignDocument } from '../src/renderer/src/sign-web/bridge'
import {
  HwpPdfError,
  hwpPrintPages,
  pagesToPdf,
  type PrintPage,
} from '../src/renderer/src/sign-web/hwp-to-pdf'

const require = createRequire(import.meta.url)

beforeAll(async () => {
  const wasm = join(dirname(require.resolve('@rhwp/core')), 'rhwp_bg.wasm')
  await init({ module_or_path: readFileSync(wasm) })
})

/** the smallest PNG: one white pixel */
const WHITE_PIXEL = Uint8Array.from(
  atob(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4//8/AAX+Av4N70a4AAAAAElFTkSuQmCC',
  ),
  (c) => c.charCodeAt(0),
)

/** a Hangul document the engine itself writes (one empty A4 page) */
function emptyHwpx(): Uint8Array {
  const doc = HwpDocument.createEmpty()
  try {
    return doc.exportHwpx()
  } finally {
    doc.free()
  }
}

describe('the light 똑딱서명 page opens PDF and Hangul documents in the browser', () => {
  it('takes a PDF as it is', async () => {
    const doc = await PDFDocument.create()
    doc.addPage()
    const bytes = await doc.save()
    const result = await fileToSignDocument(new File([bytes as BlobPart], '가정통신문.pdf'), {
      hwpToPdf: async () => {
        throw new Error('not asked')
      },
    })
    expect(result).toMatchObject({ ok: true, name: '가정통신문', converted: false })
    expect(result.ok && result.bytes.byteLength).toBe(bytes.byteLength)
  })

  it('makes a Hangul document a PDF and names it after the file', async () => {
    const asked: number[] = []
    const result = await fileToSignDocument(new File([emptyHwpx() as BlobPart], '결재 문서.hwpx'), {
      hwpToPdf: async (bytes) => {
        asked.push(bytes.byteLength)
        return new TextEncoder().encode('%PDF-1.7')
      },
    })
    expect(result).toMatchObject({ ok: true, name: '결재 문서', converted: true })
    expect(asked).toHaveLength(1)
  })

  it('refuses other files, files that are not what they say, and failed conversions', async () => {
    const never = {
      hwpToPdf: async () => {
        throw new HwpPdfError('unreadable')
      },
    }
    for (const name of ['보고서.docx', '예산.xlsx', '발표.pptx', '사진.jpg', '이름없음']) {
      const result = await fileToSignDocument(new File(['x'], name), never)
      expect(result.ok, name).toBe(false)
      expect(!result.ok && result.error).toContain('PDF나 한글')
    }
    const fakePdf = await fileToSignDocument(new File(['not a pdf'], '가짜.pdf'), never)
    expect(fakePdf).toEqual({ ok: false, error: 'PDF 파일을 읽지 못했어요.' })
    const broken = await fileToSignDocument(new File(['broken'], '깨진.hwp'), never)
    expect(!broken.ok && broken.error).toContain('PDF로 바꾸지 못했어요')
    const long = await fileToSignDocument(new File(['x'], '긴 문서.hwp'), {
      hwpToPdf: async () => {
        throw new HwpPdfError('too-many-pages')
      },
    })
    expect(!long.ok && long.error).toContain('쪽이 너무 많은')
  })
})

describe('a Hangul document as the pages the editor prints', () => {
  it('draws each page for print with its size', () => {
    const pages = hwpPrintPages(emptyHwpx(), { HwpDocument })
    expect(pages).toHaveLength(1)
    expect(pages[0]!.svg.trimStart().startsWith('<svg')).toBe(true)
    // A4 in CSS pixels
    expect(Math.round(pages[0]!.width)).toBe(794)
    expect(Math.round(pages[0]!.height)).toBe(1123)
  })

  it('refuses bytes the engine cannot read', () => {
    expect(() => hwpPrintPages(new TextEncoder().encode('not hwp'), { HwpDocument })).toThrow(
      HwpPdfError,
    )
  })

  it('puts each page on paper of its own size, A4 snapped to A4', async () => {
    const a4: PrintPage = { svg: '<svg/>', width: 793.7, height: 1122.5 }
    const wide: PrintPage = { svg: '<svg/>', width: 1122.5, height: 793.7 }
    const scales: number[] = []
    const bytes = await pagesToPdf([a4, wide], async (_page, scale) => {
      scales.push(scale)
      return WHITE_PIXEL
    })
    const pdf = await PDFDocument.load(bytes)
    const sizes = pdf.getPages().map((page) => page.getSize())
    expect(sizes[0]!.width).toBeCloseTo(595.28, 1)
    expect(sizes[0]!.height).toBeCloseTo(841.89, 1)
    expect(sizes[1]!.width).toBeCloseTo(841.89, 1)
    expect(scales).toEqual([2, 2])
  })
})
