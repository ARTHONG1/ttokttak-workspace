import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  DEFAULT_DOWNLOAD_REASON,
  NeisSettingsStore,
  VAULT_MAX_WRONG,
  isNeisWork,
  isPortal,
  officeOf,
  pinProblem,
  sealSignIn,
  unsealSignIn,
} from '../src/main/neis-0135/vault'
import { probeTeacherBrowserStatus, pureBrowserArgs } from '../src/main/neis-0135/browser-connect'

const dirs: string[] = []
function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'saenggibu-vault-'))
  dirs.push(dir)
  return dir
}

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

describe('neis-0135 설정 및 PIN 금고', () => {
  it('교육청 호스트와 URL을 정확히 판별한다', () => {
    expect(isPortal('https://ice.eduptl.kr/')).toBe(true)
    expect(isPortal('http://ice.eduptl.kr/')).toBe(false)
    expect(isNeisWork('https://ice.neis.go.kr/nxui/index.html')).toBe(true)
    expect(isNeisWork('https://open.neis.go.kr/')).toBe(false)
    expect(isNeisWork('https://www.neis.go.kr/')).toBe(false)
    expect(officeOf('https://sen.eduptl.kr/login')).toBe('sen')
    expect(officeOf('https://goe.neis.go.kr/')).toBe('goe')
    expect(officeOf('https://unknown.neis.go.kr/')).toBeUndefined()
  })

  it('약한 PIN을 거부하고 강한 PIN으로 암호화·복호화한다', async () => {
    expect(pinProblem('12345')).toContain('6자')
    expect(pinProblem('111111')).toContain('같은 숫자')
    expect(pinProblem('123456')).toContain('이어지는')
    expect(pinProblem('987654')).toContain('이어지는')
    expect(pinProblem('482917')).toBeNull()

    const sealed = await sealSignIn({ id: 'teacher1', password: 'secret!password' }, '482917', 1000)
    expect(sealed.data).not.toContain('secret')
    expect(await unsealSignIn(sealed, '482917')).toEqual({
      id: 'teacher1',
      password: 'secret!password',
    })
    expect(await unsealSignIn(sealed, '999999')).toBeNull()
  })

  it('설정과 PIN 금고를 0o600 파일에 저장하고 5회 오입력 시 삭제한다', async () => {
    const dir = tempDir()
    const store = new NeisSettingsStore(dir, { iterations: 1000 })
    expect(store.getSettings().reason).toBe(DEFAULT_DOWNLOAD_REASON)
    expect(store.setSettings({ office: 'bad' }).ok).toBe(false)
    expect(store.setSettings({ office: 'ice', reason: '생활기록부 입력' }).ok).toBe(true)
    expect(store.getSettings()).toMatchObject({ office: 'ice', reason: '생활기록부 입력' })

    expect(store.vaultState()).toEqual({ saved: false, open: false })
    const saved = await store.saveVault({ id: 'kim', password: 'pw1234', pin: '482917' })
    expect(saved.ok).toBe(true)
    expect(store.vaultState()).toEqual({ saved: true, open: true })
    expect(store.openSignIn()).toEqual({ id: 'kim', password: 'pw1234' })

    const file = join(dir, 'neis-settings.json')
    expect(existsSync(file)).toBe(true)
    expect(readFileSync(file, 'utf8')).not.toContain('pw1234')
    if (process.platform !== 'win32') {
      expect(statSync(file).mode & 0o777).toBe(0o600)
    }

    // 앱 재시작 시뮬레이션: 디스크에는 잠긴 채로 남고 메모리에는 없다
    const reopened = new NeisSettingsStore(dir, { iterations: 1000 })
    expect(reopened.vaultState()).toEqual({ saved: true, open: false })
    expect(reopened.openSignIn()).toBeNull()
    expect((await reopened.openVault('482917')).ok).toBe(true)
    expect(reopened.openSignIn()).toEqual({ id: 'kim', password: 'pw1234' })

    reopened.lockVault()
    expect(reopened.openSignIn()).toBeNull()

    for (let i = 1; i < VAULT_MAX_WRONG; i++) {
      const reply = await reopened.openVault('739104')
      expect(reply.ok).toBe(false)
      expect(reopened.vaultState().saved).toBe(true)
    }
    const last = await reopened.openVault('739104')
    expect(last.ok).toBe(false)
    expect(reopened.vaultState()).toEqual({ saved: false, open: false })
  })
})

describe('neis-0135 브라우저 연결기', () => {
  it('순정 크롬 실행 인자에 자동화 플래그를 넣지 않는다', () => {
    const args = pureBrowserArgs('/tmp/profile')
    expect(args).toContain('--user-data-dir=/tmp/profile')
    expect(args).toContain('--remote-debugging-port=0')
    expect(args.join(' ')).not.toContain('--enable-automation')
  })

  it('살아 있는 DevToolsActivePort와 닫힌 포트를 구별한다', async () => {
    const dir = tempDir()
    const chromeDir = join(dir, 'Google', 'Chrome')
    const server = createServer()
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()))
    const port = (server.address() as { port: number }).port
    try {
      const store = new NeisSettingsStore(chromeDir)
      store.rememberOffice('ice')
      writeFileSync(join(chromeDir, 'DevToolsActivePort'), `${port}\n/devtools/browser/test-id\n`)
      const live = await probeTeacherBrowserStatus([chromeDir])
      expect(live.teacherConnected).toBe(true)
      expect(live.teacherBrowser).toBe('chrome')
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()))
    }
    const dead = await probeTeacherBrowserStatus([chromeDir])
    expect(dead.teacherConnected).toBe(false)
  })
})
