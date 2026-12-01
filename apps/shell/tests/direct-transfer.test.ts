import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { acquireTransferLock } from '@genoffice/school-transfer/transfer-lock'
import { describe, expect, it } from 'vitest'
import type { BrowserContext } from 'playwright-core'
import { buildPumuiPackage } from '@genoffice/ttokttak-extension/package'
import { buildRecordPackage } from '@genoffice/ttokttak-extension/record'
import {
  directTransferRequest,
  PlaywrightDirectTransferDriver,
  type DirectTransferDriver,
} from '../src/main/direct-transfer'

describe('데스크톱 직접 전송', () => {
  it('공통 잠금은 취소된 브라우저의 정리가 끝날 때까지 유지된다', async () => {
    const lockDir = mkdtempSync(join(tmpdir(), 'school-transfer-'))
    let finishLaunch!: (context: BrowserContext) => void
    let finishClose!: () => void
    const driver = new PlaywrightDirectTransferDriver(
      { userDataDir: 'unused', lockDir },
      () =>
        new Promise((resolve) => {
          finishLaunch = resolve
        }),
    )
    const controller = new AbortController()
    const checkLocked = () => {
      const probe = acquireTransferLock(lockDir)
      if (probe.ok) probe.release()
      expect(probe.ok).toBe(false)
    }
    try {
      const sending = driver.send(
        'neis-record',
        buildRecordPackage({
          mode: 'subject',
          title: '과학',
          students: [{ name: '김하늘', text: '관찰함.' }],
        }),
        { signal: controller.signal },
      )
      controller.abort()
      expect(await sending).toMatchObject({ ok: false, reason: expect.stringContaining('취소') })
      checkLocked()
      finishLaunch({
        close: () =>
          new Promise<void>((resolve) => {
            finishClose = resolve
          }),
      } as unknown as BrowserContext)
      await expect.poll(() => typeof finishClose).toBe('function')
      checkLocked()
      finishClose()
      await driver.close()
      const probe = acquireTransferLock(lockDir)
      if (probe.ok) probe.release()
      expect(probe.ok).toBe(true)
    } finally {
      finishLaunch?.({ close: async () => {} } as unknown as BrowserContext)
      finishClose?.()
      await driver.close()
      rmSync(lockDir, { recursive: true, force: true })
    }
  })

  it('브라우저 시작 중 취소해도 즉시 돌아오고 늦게 열린 브라우저는 정리한다', async () => {
    let finishLaunch!: (context: BrowserContext) => void
    let launches = 0
    let finishClose!: () => void
    const driver = new PlaywrightDirectTransferDriver(
      { userDataDir: 'unused', waitTimeoutMs: 50 },
      () => {
        if (++launches > 1) return Promise.reject(new Error('두 번째 실행 확인'))
        return new Promise((resolve) => {
          finishLaunch = resolve
        })
      },
    )
    const controller = new AbortController()
    const pkg = buildRecordPackage({
      mode: 'subject',
      title: '과학',
      students: [{ name: '김하늘', text: '관찰함.' }],
    })
    const work = driver.send('neis-record', pkg, { signal: controller.signal })
    controller.abort()
    const result = await Promise.race([
      work,
      new Promise<never>((_, reject) => setTimeout(() => reject(new Error('취소 응답 지연')), 150)),
    ])
    expect(result).toMatchObject({ ok: false, reason: expect.stringContaining('취소') })
    const next = driver.send('neis-record', pkg)
    expect(launches).toBe(1)
    finishLaunch({
      close: () =>
        new Promise<void>((resolve) => {
          finishClose = resolve
        }),
    } as unknown as BrowserContext)
    await Promise.resolve()
    expect(launches).toBe(1)
    finishClose()
    await next
    expect(launches).toBe(2)
    await driver.close()
  })

  it('탐색 중 취소하면 이전 창을 닫은 뒤에만 다음 전송용 프로필을 연다', async () => {
    let beginNavigation!: () => void
    const navigationStarted = new Promise<void>((resolve) => {
      beginNavigation = resolve
    })
    let finishClose!: () => void
    let launches = 0
    const page = {
      frames: () => [],
      url: () => 'about:blank',
      goto: () => {
        beginNavigation()
        return new Promise<null>(() => {})
      },
    }
    const context = {
      on: () => {},
      setDefaultTimeout: () => {},
      pages: () => [page],
      close: () =>
        new Promise<void>((resolve) => {
          finishClose = resolve
        }),
    } as unknown as BrowserContext
    const driver = new PlaywrightDirectTransferDriver({ userDataDir: 'unused' }, async () => {
      if (++launches > 1) throw new Error('두 번째 실행 확인')
      return context
    })
    const pkg = buildRecordPackage({
      mode: 'subject',
      title: '과학',
      students: [{ name: '김하늘', text: '관찰함.' }],
    })
    const controller = new AbortController()
    const work = driver.send('neis-record', pkg, { signal: controller.signal })
    await navigationStarted
    controller.abort()
    expect(await work).toMatchObject({ ok: false, reason: expect.stringContaining('취소') })
    const next = driver.send('neis-record', pkg)
    expect(launches).toBe(1)
    finishClose()
    await next
    expect(launches).toBe(2)
  })
  it('이름 누락과 바이트 초과는 브라우저에 보내기 전에 차단한다', async () => {
    let calls = 0
    const driver: DirectTransferDriver = {
      async send() {
        calls++
        return { ok: true, written: 1, next: 1 }
      },
    }
    for (const student of [
      { name: '', text: '관찰함.' },
      { name: '김하늘', text: '가'.repeat(501) },
    ]) {
      const pkg = buildRecordPackage({ mode: 'subject', title: '과학', students: [student] })
      expect(await directTransferRequest('neis-record', JSON.stringify(pkg), driver)).toMatchObject(
        { ok: false },
      )
    }
    expect(calls).toBe(0)
  })
  it('브라우저 오류에 학생 내용이나 접속 토큰을 표시하지 않는다', async () => {
    const driver: DirectTransferDriver = {
      async send() {
        throw new Error('private-token')
      },
    }
    const pkg = buildRecordPackage({
      mode: 'subject',
      title: '과학',
      students: [{ name: '김하늘', text: '관찰함.' }],
    })
    const result = await directTransferRequest('neis-record', JSON.stringify(pkg), driver)
    expect(result.ok).toBe(false)
    expect(result.message).not.toContain('private-token')
  })
  it.each(['subject', 'behavior', 'activity'] as const)(
    '%s 전송은 작성 목록과 기존 학급 자료를 모두 받는다',
    async (mode) => {
      const calls: unknown[] = []
      const driver: DirectTransferDriver = {
        async send(feature, payload) {
          calls.push([feature, payload])
          return { ok: true, written: 1, next: 1 }
        },
      }
      const students = [{ name: '김하늘', text: '관찰함.' }]
      const draft = buildRecordPackage({ mode, title: '국어', students })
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
      for (const payload of ['{']) {
        expect(await directTransferRequest('neis-record', payload, driver)).toMatchObject({
          ok: false,
          route: 'direct',
        })
      }
      expect(calls).toEqual([])
      expect(
        await directTransferRequest('neis-record', JSON.stringify(draft), driver),
      ).toMatchObject({ ok: true })
      const payload = JSON.stringify(modern)
      expect(await directTransferRequest('neis-record', payload, driver)).toMatchObject({
        ok: true,
        route: 'direct',
        written: 1,
        next: 1,
      })
      const expected = expect.objectContaining({
        kind: 'ttokttak.neis-record',
        version: 1,
        mode,
        title: modern.identity.item,
        students,
        createdAt: expect.any(String),
      })
      expect(calls).toEqual([
        ['neis-record', draft],
        ['neis-record', expected],
      ])
    },
  )

  it('품의 패키지는 K-에듀파인 어댑터로만 보내고 AI나 확장 경로를 호출하지 않는다', async () => {
    const seen: string[] = []
    const driver: DirectTransferDriver = {
      async send(feature) {
        seen.push(feature)
        return { ok: true, written: 2, next: 2 }
      },
    }
    const payload = JSON.stringify(
      buildPumuiPackage({
        title: '교무실 사무용품 구입',
        summary: '구입합니다.',
        items: [
          {
            description: '볼펜',
            specification: '',
            unit: '개',
            quantity: 2,
            unitPrice: 1000,
            amount: 2000,
          },
        ],
      }),
    )

    await expect(directTransferRequest('edufine-pumui', payload, driver)).resolves.toMatchObject({
      ok: true,
      route: 'direct',
    })
    expect(seen).toEqual(['edufine-pumui'])
    await expect(
      directTransferRequest('edufine-pumui', payload, {
        async send() {
          return { ok: true, written: 0, next: 1, alreadyApplied: true }
        },
      }),
    ).resolves.toMatchObject({
      ok: true,
      written: 0,
      message: expect.stringContaining('이미 일치'),
    })
    await expect(
      directTransferRequest('edufine-pumui', payload, {
        async send() {
          throw Error('connection lost')
        },
      }),
    ).resolves.toMatchObject({
      ok: false,
      message: expect.stringContaining('자동 재전송하지 말고'),
    })
  })

  it('지원하지 않는 업무나 손상된 패키지는 브라우저를 열지 않는다', async () => {
    let called = false
    const driver: DirectTransferDriver = {
      async send() {
        called = true
        return { ok: true, written: 1, next: 1 }
      },
    }
    await expect(directTransferRequest('unknown', '{}', driver)).resolves.toMatchObject({
      ok: false,
    })
    await expect(directTransferRequest('neis-record', '{', driver)).resolves.toMatchObject({
      ok: false,
    })
    expect(called).toBe(false)
  })
})
