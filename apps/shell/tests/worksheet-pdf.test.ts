import { readFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { createCanvas } from '@napi-rs/canvas'
import { JSDOM } from 'jsdom'
import { getDocument, OPS } from 'pdfjs-dist/legacy/build/pdf.mjs'
import { afterAll, beforeAll, expect, it, vi } from 'vitest'
import { buildPdf } from '../src/renderer/src/quiz-web/worksheet/pdf'

const { window } = new JSDOM()
beforeAll(() => {
  vi.stubGlobal('DOMParser', window.DOMParser)
  vi.stubGlobal('document', { createElement: () => createCanvas(1, 1) })
  // the web server's /__web/quiz-font/ route serves these shipped template fonts
  const fonts = resolve(import.meta.dirname, '../../../packages/ui/template-fonts')
  vi.stubGlobal('fetch', async (url: string) => {
    const name = decodeURIComponent(url.slice('/__web/quiz-font/'.length))
    return new Response(await readFile(resolve(fonts, name)))
  })
})
afterAll(() => {
  vi.unstubAllGlobals()
  window.close()
})

function sheet(content: string, copies = 1) {
  return {
    ids: ['not-for-export'],
    copies,
    svg: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 794 1123">${content}</svg>`,
  }
}

it('reopens as A4 with searchable Korean, vector ink, transformed anchors and no extra copies', async () => {
  const bytes = await buildPdf([
    sheet(`<rect x="20" y="20" width="80" height="40" rx="10" fill="#f00"/>
           <g transform="translate(100 200)"><g transform="scale(0.5)">
           <circle cx="40" cy="40" r="15" fill="#00ff00"/>
           <path d="M0 0 H100" stroke="#000" stroke-width="2" stroke-dasharray="4 2" fill="none"/>
           <text x="100" y="100" text-anchor="middle" font-size="20" font-weight="800">학습지</text>
           </g></g><text x="40" y="400" font-size="18" font-weight="500">① 물 &amp; 얼음</text>`),
    sheet(
      `<g transform="translate(794,0) rotate(90)"><text x="50" y="60" font-size="15">두 부</text>
           <text x="50" y="400" font-size="15">두 부</text></g>`,
      2,
    ),
  ])
  expect(bytes.length).toBeLessThan(100000)
  const doc = await getDocument({ data: bytes }).promise
  try {
    expect(doc.numPages).toBe(2)
    const first = await doc.getPage(1)
    const viewport = first.getViewport({ scale: 1 })
    expect(viewport.width).toBeCloseTo(595.28, 1)
    expect(viewport.height).toBeCloseTo(841.89, 1)
    const ops = await first.getOperatorList()
    expect(ops.fnArray).not.toContain(OPS.paintImageXObject)
    expect(ops.fnArray).toContain(OPS.constructPath)
    const text = (await first.getTextContent()).items.filter((i) => 'str' in i && i.str)
    expect(text.map((i) => i.str)).toEqual(['학습지', '① 물 & 얼음'])
    expect(text[0].transform[4] + text[0].width / 2).toBeCloseTo((150 * viewport.width) / 794, 1)
    expect(text[0].transform[5]).toBeCloseTo(viewport.height * (1 - 250 / 1123), 1)
    const canvas = createCanvas(596, 842)
    const ctx = canvas.getContext('2d')
    await first.render({ canvas: canvas as unknown as HTMLCanvasElement, viewport }).promise
    expect([...ctx.getImageData(25, 25, 1, 1).data]).toEqual([255, 0, 0, 255])
    expect([...ctx.getImageData(90, 165, 1, 1).data]).toEqual([0, 255, 0, 255])
    expect(ctx.getImageData(90, 172, 45, 20).data.some((v) => v < 100)).toBe(true)
    const second = await doc.getPage(2)
    const items = (await second.getTextContent()).items.filter((i) => 'str' in i && i.str)
    expect(items.map((i) => i.str)).toEqual(['두 부', '두 부'])
    expect(items[0].transform[1]).toBeLessThan(0)
  } finally {
    await doc.loadingTask.destroy()
  }
})

it('preserves text across the single-byte glyph limit', async () => {
  const lines = Array.from({ length: 12 }, (_, row) =>
    Array.from({ length: 30 }, (_, i) => String.fromCharCode(0xac00 + 30 * row + i)).join(''),
  )
  const data = await buildPdf([
    sheet(
      lines.map((s, i) => `<text x="40" y="${60 + 25 * i}" font-size="16">${s}</text>`).join(''),
    ),
  ])
  const doc = await getDocument({ data }).promise
  try {
    const page = await doc.getPage(1)
    expect((await page.getTextContent()).items.map((i) => ('str' in i ? i.str : '')).join('')).toBe(
      lines.join(''),
    )
  } finally {
    await doc.loadingTask.destroy()
  }
})

it('uses system fonts only for the unsupported line', async () => {
  const data = await buildPdf([
    sheet(
      '<text x="20" y="50" font-size="18">물</text><text x="20" y="80" font-size="18">你好</text>',
    ),
  ])
  const doc = await getDocument({ data }).promise
  try {
    const page = await doc.getPage(1)
    expect((await page.getOperatorList()).fnArray).toContain(OPS.paintImageXObject)
    expect((await page.getTextContent()).items).toContainEqual(
      expect.objectContaining({ str: '물' }),
    )
  } finally {
    await doc.loadingTask.destroy()
  }
})

it('rejects malformed and empty jobs rather than printing a blank page', async () => {
  await expect(buildPdf([])).rejects.toThrow()
  await expect(buildPdf([sheet('<text>')])).rejects.toThrow()
})
