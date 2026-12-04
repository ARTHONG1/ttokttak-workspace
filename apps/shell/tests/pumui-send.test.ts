import { describe, expect, it } from 'vitest'
import { EXTENSION_ID } from '@genoffice/ttokttak-extension/ids'
import { parsePumuiPackage } from '@genoffice/ttokttak-extension/package'
import {
  NO_EXTENSION,
  pumuiPackageFromWork,
  sendPumui,
  workProblem,
  type WorkRow,
} from '../src/renderer/src/pumui-send'

const rows: WorkRow[] = [
  {
    description: '모나미 153 볼펜',
    specification: '흑색 12개입',
    unit: '세트',
    quantity: 5,
    unitPrice: 3600,
    amount: 18000,
  },
  {
    description: '배송비',
    specification: '',
    unit: '개',
    quantity: 1,
    unitPrice: 3000,
    amount: 3000,
  },
]
const work = {
  title: '교무실 사무용품 구입',
  estimateData: rows,
  generatedArticle: '1. 관련:\n2. 구입하고자 합니다.',
}

describe('품의 목록 → 품의 패키지', () => {
  it('carries the 기안문 as the summary and every row, delivery fee included', () => {
    const pkg = pumuiPackageFromWork(work, new Date('2026-11-03T00:00:00Z'))
    const parsed = parsePumuiPackage(JSON.stringify(pkg), new Date('2026-11-03T00:00:00Z'))
    expect(parsed).toMatchObject({ ok: true })
    expect(pkg.summary).toBe(work.generatedArticle)
    expect(pkg.items.map((i) => i.description)).toEqual(['모나미 153 볼펜', '배송비'])
    expect(pkg.total).toBe(21000)
  })

  it('names what to fix before sending', () => {
    expect(workProblem('짧은제목', rows)).toBe('품의 제목을 5자 이상 입력해주세요.')
    expect(workProblem(work.title, [])).toBe('품의 목록이 비어 있어요.')
    expect(workProblem(work.title, [{ ...rows[0], amount: 17000 }])).toBe(
      '1번째 줄의 금액이 수량×단가와 달라요. 수량이나 단가를 고쳐 주세요.',
    )
    expect(workProblem(work.title, rows)).toBeNull()
  })
})

describe('sendPumui', () => {
  const text = JSON.stringify(pumuiPackageFromWork(work))

  it('sends the 품의 through the desktop driver', async () => {
    const sent: string[][] = []
    const extension: unknown[] = []
    const out = await sendPumui(text, {
      web: false,
      directTransfer: async (f, t) => (
        sent.push([f, t]),
        { ok: true, route: 'direct', message: '품목 입력 완료', written: 2, next: 2 }
      ),
      // an extension in the same browser is never used by the desktop app
      runtime: { sendMessage: (...args: unknown[]) => void extension.push(args) },
    })
    expect(out).toMatchObject({ ok: true, route: 'direct', message: '품목 입력 완료' })
    expect(extension).toEqual([])
    expect(sent).toEqual([['edufine-pumui', text]])
  })

  it("passes on the desktop driver's refusal", async () => {
    const out = await sendPumui(text, {
      web: false,
      directTransfer: async () => ({
        ok: false,
        route: 'direct',
        message: '품의를 읽지 못했어요.',
      }),
    })
    expect(out).toEqual({ ok: false, route: 'direct', message: '품의를 읽지 못했어요.' })
  })

  it('tells the web app user how to open the destination and fill the stored work', async () => {
    const runtime = {
      sendMessage: (_i: string, msg: { type: string }, cb: (r: unknown) => void) =>
        cb(
          msg.type === 'work:capabilities'
            ? { ok: true, manualFillProtocol: 1 }
            : { ok: true, stored: true },
        ),
    }
    const out = await sendPumui(text, { web: true, runtime })
    expect(out).toMatchObject({ ok: true, route: 'extension' })
    expect(out.message).toContain('확장 프로그램에 담았어요')
    expect(out.message).toContain('[K-에듀파인으로 보내기]')
    expect(out.message).toContain('저장은 확인한 뒤 직접')
  })

  it('gives the 품의 to the extension from the web app, never to the server queue', async () => {
    const calls: unknown[] = []
    const runtime = {
      sendMessage: (id: string, msg: { type: string }, cb: (r: unknown) => void) => {
        calls.push([id, msg])
        cb(
          msg.type === 'work:capabilities'
            ? { ok: true, manualFillProtocol: 1 }
            : { ok: true, stored: true },
        )
      },
    }
    let direct = false
    const out = await sendPumui(text, {
      web: true,
      runtime,
      directTransfer: async () => (
        (direct = true),
        { ok: true, route: 'direct', message: '', written: 0, next: 0 }
      ),
    })
    expect(out).toMatchObject({ ok: true, route: 'extension' })
    expect(calls).toEqual([
      [EXTENSION_ID, { type: 'work:capabilities' }],
      [
        EXTENSION_ID,
        {
          type: 'work:send',
          feature: 'edufine-pumui',
          text,
          requestId: expect.stringMatching(/^[a-f0-9-]{36}$/i),
        },
      ],
    ])
    expect(direct).toBe(false)
  })

  it('does not send work to an extension without the manual fill protocol', async () => {
    const calls: unknown[] = []
    const runtime = {
      sendMessage: (_id: string, msg: unknown, cb: (r: unknown) => void) => {
        calls.push(msg)
        cb({ ok: false, reason: '알 수 없는 요청이에요.' })
      },
    }
    const out = await sendPumui(text, { web: true, runtime })
    expect(out).toMatchObject({ ok: false, route: 'none' })
    expect(out.message).toContain('최신 똑딱 확장 프로그램으로 업데이트')
    expect(calls).toEqual([{ type: 'work:capabilities' }])
  })

  it('says the extension is missing when the browser has none or it does not answer', async () => {
    expect(await sendPumui(text, { web: true })).toEqual({
      ok: false,
      route: 'none',
      message: NO_EXTENSION,
    })
    const silent = { sendMessage: () => {} }
    expect(await sendPumui(text, { web: true, runtime: silent, timeoutMs: 10 })).toEqual({
      ok: false,
      route: 'none',
      message: NO_EXTENSION,
    })
    const failing = {
      sendMessage: (_i: string, _m: unknown, cb: (r: unknown) => void) => cb(undefined),
      lastError: { message: 'Could not establish connection' },
    }
    expect(await sendPumui(text, { web: true, runtime: failing })).toMatchObject({
      ok: false,
      message: NO_EXTENSION,
    })
  })

  it('passes on the extension refusing a 품의', async () => {
    const runtime = {
      sendMessage: (_i: string, msg: { type: string }, cb: (r: unknown) => void) =>
        cb(
          msg.type === 'work:capabilities'
            ? { ok: true, manualFillProtocol: 1 }
            : { ok: false, reason: '합계가 품목 금액의 합과 달라요.' },
        ),
    }
    expect(await sendPumui(text, { web: true, runtime })).toEqual({
      ok: false,
      route: 'none',
      message: '합계가 품목 금액의 합과 달라요.',
    })
  })
})
