import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { beforeAll, describe, expect, it } from 'vitest'
import init, { HwpDocument } from '@rhwp/core'
import { generateRecordText, parsePumuiAiRequest } from '../../../web/runtime/record-ai.mjs'
import {
  CART_IMAGE_MAX_BYTES,
  CART_TEXT_MAX_CHARS,
  bytesToBase64,
  extractHwpText,
  fileToCartResult,
} from '../src/renderer/src/pumui-web/cart-parsers'

const require = createRequire(import.meta.url)

beforeAll(async () => {
  const wasm = join(dirname(require.resolve('@rhwp/core')), 'rhwp_bg.wasm')
  await init({ module_or_path: readFileSync(wasm) })
})

const TINY_PNG_B64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4//8/AAX+Av4N70a4AAAAAElFTkSuQmCC'
const TINY_PNG = Uint8Array.from(atob(TINY_PNG_B64), (c) => c.charCodeAt(0))

function reply(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  })
}

describe('parsePumuiAiRequest', () => {
  it('accepts text-only requests and one valid cart screenshot', () => {
    expect(parsePumuiAiRequest({ system: '지시', text: '장바구니', maxTokens: 4000 })).toEqual({
      ok: true,
      request: { system: '지시', text: '장바구니', maxTokens: 4000 },
    })
    expect(
      parsePumuiAiRequest({
        system: '지시',
        text: '사진 읽어 줘',
        images: [{ mime: 'image/png', base64: TINY_PNG_B64 }],
      }),
    ).toEqual({
      ok: true,
      request: {
        system: '지시',
        text: '사진 읽어 줘',
        maxTokens: 4000,
        images: [{ mime: 'image/png', base64: TINY_PNG_B64 }],
      },
    })
  })

  it('refuses multiple images, unsupported MIME types, and invalid base64', () => {
    expect(
      parsePumuiAiRequest({
        system: '지시',
        text: '사진',
        images: [
          { mime: 'image/png', base64: TINY_PNG_B64 },
          { mime: 'image/png', base64: TINY_PNG_B64 },
        ],
      }).ok,
    ).toBe(false)
    expect(
      parsePumuiAiRequest({
        system: '지시',
        text: '사진',
        images: [{ mime: 'image/svg+xml', base64: TINY_PNG_B64 }],
      }).ok,
    ).toBe(false)
    expect(
      parsePumuiAiRequest({
        system: '지시',
        text: '사진',
        images: [{ mime: 'image/png', base64: 'not base64!!!' }],
      }).ok,
    ).toBe(false)
  })
})

describe('generateRecordText with images and 401 refresh', () => {
  const okAnswer = {
    candidates: [{ content: { parts: [{ text: '모나미 볼펜 / 수량 5 / 3,600원' }] } }],
  }

  it('sends inlineData parts when images are included', async () => {
    const bodies: Record<string, unknown>[] = []
    const out = await generateRecordText(
      {
        system: '이미지 읽기',
        text: '옮겨 줘',
        maxTokens: 1000,
        images: [{ mime: 'image/png', base64: TINY_PNG_B64 }],
      },
      {
        chain: () => ['gemini-3.1-flash-lite'],
        token: async () => 'tok',
        baseUrl: 'https://vertex.test',
        fetch: async (_url: string, init: RequestInit) => {
          bodies.push(JSON.parse(String(init.body)))
          return reply(200, okAnswer)
        },
      },
    )
    expect(out).toBe('모나미 볼펜 / 수량 5 / 3,600원')
    expect(bodies[0]).toMatchObject({
      contents: [
        {
          role: 'user',
          parts: [
            { text: '옮겨 줘' },
            { inlineData: { mimeType: 'image/png', data: TINY_PNG_B64 } },
          ],
        },
      ],
    })
  })

  it('clears a stale token and retries once on HTTP 401', async () => {
    let calls = 0
    let cleared = 0
    const tokens = ['expired-token', 'fresh-token']
    const authHeaders: (string | null)[] = []
    const out = await generateRecordText(
      { system: '지시', text: '장바구니', maxTokens: 500 },
      {
        chain: () => ['gemini-3.1-flash-lite'],
        token: async () => tokens[Math.min(cleared, tokens.length - 1)]!,
        onUnauthorized: () => {
          cleared += 1
        },
        baseUrl: 'https://vertex.test',
        fetch: async (_url: string, init: RequestInit) => {
          calls += 1
          const auth = new Headers(init.headers).get('Authorization')
          authHeaders.push(auth)
          return auth === 'Bearer expired-token'
            ? reply(401, { error: 'UNAUTHENTICATED' })
            : reply(200, okAnswer)
        },
      },
    )
    expect(out).toBe('모나미 볼펜 / 수량 5 / 3,600원')
    expect(cleared).toBe(1)
    expect(calls).toBe(2)
    expect(authHeaders).toEqual(['Bearer expired-token', 'Bearer fresh-token'])
  })
})

describe('light 품의서 browser cart file parsers', () => {
  const deps = {
    readXlsx: async () => '품명 | 수량 | 단가\n볼펜 | 5 | 1000',
    readPdf: async () => '비커 500ml 수량 3 단가 4000원',
    readHwp: async (bytes: Uint8Array) => extractHwpText(bytes, { HwpDocument }),
  }

  it('reads image, CSV, Excel, PDF, and Hangul files cleanly in the browser', async () => {
    const img = await fileToCartResult(new File([TINY_PNG as BlobPart], 'cart.png'), 'image', deps)
    expect(img).toEqual({
      ok: true,
      kind: 'image',
      name: 'cart.png',
      mime: 'image/png',
      base64: bytesToBase64(TINY_PNG),
    })

    const csv = await fileToCartResult(
      new File([new TextEncoder().encode('품명,수량,단가\n연필,10,500')], '장바구니.csv'),
      'excel',
      deps,
    )
    expect(csv).toMatchObject({ ok: true, kind: 'text', name: '장바구니.csv', truncated: false })
    expect(csv.ok && csv.kind === 'text' && csv.text).toContain('연필')

    const xlsx = await fileToCartResult(new File(['dummy'], '견적.xlsx'), 'excel', deps)
    expect(xlsx).toMatchObject({ ok: true, kind: 'text', name: '견적.xlsx' })
    expect(xlsx.ok && xlsx.kind === 'text' && xlsx.text).toContain('볼펜')

    const pdf = await fileToCartResult(new File(['%PDF-1.7'], '견적서.pdf'), 'pdf', deps)
    expect(pdf).toMatchObject({ ok: true, kind: 'text', name: '견적서.pdf' })
    expect(pdf.ok && pdf.kind === 'text' && pdf.text).toContain('비커')

    const doc = HwpDocument.createEmpty()
    let hwpx: Uint8Array
    try {
      doc.insertText(0, 0, 0, '모나미 볼펜 12개입 3,600원')
      hwpx = doc.exportHwpx()
    } finally {
      doc.free()
    }
    const hwp = await fileToCartResult(new File([hwpx as BlobPart], '물품목록.hwpx'), 'hwp', deps)
    expect(hwp).toMatchObject({ ok: true, kind: 'text', name: '물품목록.hwpx' })
    expect(hwp.ok && hwp.kind === 'text' && hwp.text).toContain('모나미 볼펜')
  })

  it('refuses wrong kinds, legacy .xls, oversized images, and empty PDFs, and truncates long text', async () => {
    const wrong = await fileToCartResult(new File(['x'], 'photo.png'), 'pdf', deps)
    expect(wrong.ok).toBe(false)

    const oldExcel = await fileToCartResult(new File(['x'], 'old.xls'), 'excel', deps)
    expect(!oldExcel.ok && oldExcel.error).toContain('.xls')

    const bigImg = new File([new Uint8Array(CART_IMAGE_MAX_BYTES + 1)], 'huge.png')
    const bigRes = await fileToCartResult(bigImg, 'image', deps)
    expect(!bigRes.ok && bigRes.error).toContain('5MB')

    const emptyPdf = await fileToCartResult(new File(['%PDF-1.7'], 'scan.pdf'), 'pdf', {
      ...deps,
      readPdf: async () => '   ',
    })
    expect(!emptyPdf.ok && emptyPdf.error).toContain('사진으로 된 PDF')

    const longText = await fileToCartResult(new File(['x'], 'long.xlsx'), 'excel', {
      ...deps,
      readXlsx: async () => '가'.repeat(CART_TEXT_MAX_CHARS + 50),
    })
    expect(longText).toMatchObject({ ok: true, kind: 'text', truncated: true })
    expect(longText.ok && longText.kind === 'text' && longText.text.length).toBe(
      CART_TEXT_MAX_CHARS,
    )
  })
})
