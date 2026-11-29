import { describe, expect, it } from 'vitest'
import { neisRequest, isNeisTarget, type NeisDriver } from '../src/main/neis-driver'
import { buildRecordPackage } from '../src/shared/record-package'
import {
  createRecordSender,
  recordPackageFromWork,
  recordSendProblem,
} from '../src/renderer/src/record/record-send'
import type { NeisProgress, NeisResult } from '../src/shared/api'
import { emptyInfo, type Work } from '../src/renderer/src/record/record-core'

const pkg = (students: { name: string; text: string }[]) =>
  JSON.stringify(buildRecordPackage({ mode: 'behavior', title: '행발', students }))
const driver = (seen: unknown[] = []): NeisDriver => ({
  send: async (p) => (
    seen.push(p),
    { ok: true, written: p.students.length, next: p.students.length }
  ),
})

describe('나이스로 보내기', () => {
  it.each(['subject', 'behavior', 'activity'] as const)(
    '미검증 %s 직접 전송은 브라우저를 호출하지 않는다',
    async (mode) => {
      const seen: unknown[] = []
      const students = [{ name: '김하늘', text: '관찰함.' }]
      const legacy = buildRecordPackage({ mode, title: '국어', students })
      const modern = {
        kind: 'ttokttak.neis-record',
        version: 2,
        requestId: '00000000-0000-4000-8000-000000000001',
        identity: {
          school: 'fixture',
          year: 2026,
          grade: 5,
          classNo: 2,
          schoolLevel: 'elementary',
          term: 2,
          record: mode === 'subject' ? 'elementary-subject' : mode,
          item: mode === 'subject' ? '국어' : mode === 'activity' ? 'career' : '',
        },
        students: [{ number: 1, ...students[0] }],
      }
      for (const payload of [legacy, modern]) {
        expect(await neisRequest(JSON.stringify(payload), driver(seen))).toMatchObject({
          ok: false,
          route: 'direct',
          message: expect.stringContaining('입력 필드 검증'),
        })
      }
      expect(seen).toEqual([])
      const verified: unknown[] = []
      const verifyingDriver = {
        ...driver(seen),
        verify: async (payload: unknown) => {
          verified.push(payload)
          return { ok: true as const, written: 1, next: 1 }
        },
      }
      for (const payload of [JSON.stringify(legacy), '{', JSON.stringify(modern)]) {
        expect(await neisRequest(payload, verifyingDriver)).toMatchObject({
          ok: false,
          route: 'direct',
        })
      }
      expect(verified).toEqual([modern])
      expect(seen).toEqual([])
    },
  )

  it('needs every name, once each, and NEIS-sized texts', async () => {
    const d = driver()
    expect(await neisRequest(pkg([{ name: '', text: '가' }]), d)).toMatchObject({ ok: false })
    expect(
      await neisRequest(
        pkg([
          { name: '김하늘', text: '가' },
          { name: '김 하늘', text: '나' },
        ]),
        d,
      ),
    ).toMatchObject({ ok: false })
    expect(await neisRequest(pkg([{ name: '김하늘', text: '가'.repeat(501) }]), d)).toMatchObject({
      ok: false,
    })
    expect(await neisRequest('{', d)).toMatchObject({ ok: false })
  })

  it('types only into HTTPS NEIS work hosts', () => {
    expect(isNeisTarget('https://sen.neis.go.kr/x')).toBe(true)
    expect(isNeisTarget('http://sen.neis.go.kr/x')).toBe(false)
    expect(isNeisTarget('https://open.neis.go.kr/')).toBe(false)
    expect(isNeisTarget('https://neis.go.kr.example.com/')).toBe(false)
  })

  it("keeps an empty student's row in place and says when nothing can go", () => {
    const work: Work = {
      info: emptyInfo(),
      length: 'normal',
      instructions: '',
      students: [
        { id: 'a', name: '김하늘', level: '상', notes: '', result: '' },
        { id: 'b', name: '이바다', level: '상', notes: '', result: '발표를 잘함.' },
      ],
    } as unknown as Work
    expect(recordPackageFromWork('behavior', work).students.map((s) => s.name)).toEqual([
      '김하늘',
      '이바다',
    ])
    expect(recordSendProblem('behavior', { ...work, students: [work.students[0]!] })).toContain(
      '보낼 글이 없어요',
    )
  })
})

describe('나이스로 보내기: 창체', () => {
  const activityWork = (school: 'elementary' | 'high', result: string): Work =>
    ({
      info: { ...emptyInfo(), schoolLevel: school, area: 'career', activityContent: '진로 탐색' },
      length: 'medium',
      instructions: '',
      students: [{ id: 'a', name: '김하늘', level: '상', notes: '', result }],
    }) as Work

  it('초등 창체 글자 생성 제한과 직접 전송 검증을 구별한다', async () => {
    const long = '가'.repeat(600)
    expect(recordSendProblem('activity', activityWork('elementary', long))).toBeNull()
    expect(recordSendProblem('activity', activityWork('high', long))).toContain('1,500바이트')
    const text = JSON.stringify(recordPackageFromWork('activity', activityWork('elementary', long)))
    expect(await neisRequest(text, driver())).toMatchObject({ ok: false })
  })
})

it('전송 창을 다시 보여도 같은 요청을 쓰고 늦은 진행 알림과 응답을 무시한다', async () => {
  let receive!: (event: NeisProgress) => void
  const calls: { text: string; id: string; resolve: (result: NeisResult) => void }[] = []
  const focused: string[] = []
  const cancelled: string[] = []
  const finished: NeisResult[] = []
  const updates: (NeisProgress | null)[] = []
  const sender = createRecordSender(
    {
      sendToNeis: (text, id) => new Promise((resolve) => calls.push({ text, id, resolve })),
      focusNeisSend: async (id) => {
        focused.push(id)
      },
      cancelNeisSend: async (id) => {
        cancelled.push(id)
      },
      onNeisProgress: (handler) => {
        receive = handler
        return () => undefined
      },
    },
    (state) => updates.push(state),
    (_mode, result) => finished.push(result),
  )

  sender.start('subject', '처음 보낸 글')
  sender.focus('behavior')
  sender.focus('subject')
  const first = calls[0]
  expect(calls).toHaveLength(1)
  expect(focused).toEqual([first.id])
  sender.cancel()
  sender.cancel()
  expect(cancelled).toEqual([first.id])
  const stopped = { ok: false, route: 'direct', message: '취소' } as const
  first.resolve(stopped)
  await Promise.resolve()

  sender.start('behavior', '두 번째 글')
  const second = calls[1]
  receive({ requestId: first.id, stage: 'done', elapsedMs: 30 })
  await Promise.resolve()
  expect(updates.at(-1)).toMatchObject({ requestId: second.id, stage: 'browser-opening' })
  expect(finished).toEqual([stopped])

  sender.dispose()
  second.resolve(stopped)
  receive({ requestId: second.id, stage: 'cancelled', elapsedMs: 10 })
  await Promise.resolve()
  expect(cancelled).toEqual([first.id, second.id])
  expect(finished).toEqual([stopped])
})
