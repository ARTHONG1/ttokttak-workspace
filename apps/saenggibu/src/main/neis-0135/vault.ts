/**
 * 똑딱생기부 나이스 설정 및 PIN 잠금 로그인 금고 (0.13.5 vault.ts · route-map.ts 이식).
 * 교육청·다운로드 사유·암호화된 업무포털 로그인 정보는 이 컴퓨터의 userData 폴더에만
 * 저장되며(0o600), 복호화된 로그인 정보는 앱이 켜져 있는 동안 메모리에만 유지된다.
 */
import { webcrypto } from 'node:crypto'
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'

export interface OfficeInfo {
  code: string
  name: string
}

export const OFFICES: readonly OfficeInfo[] = [
  { code: 'sen', name: '서울' },
  { code: 'pen', name: '부산' },
  { code: 'dge', name: '대구' },
  { code: 'ice', name: '인천' },
  { code: 'gen', name: '광주' },
  { code: 'dje', name: '대전' },
  { code: 'use', name: '울산' },
  { code: 'sje', name: '세종' },
  { code: 'goe', name: '경기' },
  { code: 'gwe', name: '강원' },
  { code: 'cbe', name: '충북' },
  { code: 'cne', name: '충남' },
  { code: 'jbe', name: '전북' },
  { code: 'jne', name: '전남' },
  { code: 'gbe', name: '경북' },
  { code: 'gne', name: '경남' },
  { code: 'jje', name: '제주' },
] as const

export const DEFAULT_DOWNLOAD_REASON = '학교생활기록부 작성'
export const VAULT_ROUNDS = 600_000
export const VAULT_MAX_WRONG = 5
export const VAULT_MIN_PIN = 6

export const isOffice = (code: unknown): code is string =>
  typeof code === 'string' && OFFICES.some((o) => o.code === code)

export const portalUrl = (code: string): string => `https://${code}.eduptl.kr/`
export const neisWorkUrl = (code: string): string => `https://${code}.neis.go.kr/`

export function isPortalHost(hostname: string): boolean {
  return /^[a-z]+\.eduptl\.kr$/i.test(hostname)
}

export function isNeisHost(hostname: string): boolean {
  const host = hostname.toLowerCase()
  if (host === 'open.neis.go.kr') return false
  return host === 'neis.go.kr' || host.endsWith('.neis.go.kr')
}

export function isNeisWork(url: string | undefined): boolean {
  try {
    const u = new URL(String(url))
    return u.protocol === 'https:' && OFFICES.some((o) => u.hostname === `${o.code}.neis.go.kr`)
  } catch {
    return false
  }
}

export function isPortal(url: string | undefined): boolean {
  try {
    const u = new URL(String(url))
    return u.protocol === 'https:' && isPortalHost(u.hostname)
  } catch {
    return false
  }
}

export function officeOf(url: string | undefined): string | undefined {
  try {
    const host = new URL(String(url))
    if (host.protocol !== 'https:') return undefined
    const match = /^([a-z]+)\.(?:eduptl|neis\.go)\.kr$/i.exec(host.hostname)
    const code = match?.[1]?.toLowerCase()
    return code && isOffice(code) ? code : undefined
  } catch {
    return undefined
  }
}

export interface SignInCredentials {
  id: string
  password: string
}

export interface SealedVault {
  v: 1
  iterations: number
  salt: string
  iv: string
  data: string
}

export function pinProblem(pin: string): string | null {
  if (pin.length < VAULT_MIN_PIN) return `PIN은 ${VAULT_MIN_PIN}자 이상으로 정해 주세요.`
  if (/^(\d)\1+$/.test(pin) || '0123456789'.includes(pin) || '9876543210'.includes(pin)) {
    return '같은 숫자나 이어지는 숫자만으로 된 PIN은 쓸 수 없어요.'
  }
  return null
}

const toB64 = (bytes: Uint8Array): string => Buffer.from(bytes).toString('base64')
const fromB64 = (text: string): Uint8Array => new Uint8Array(Buffer.from(text, 'base64'))

async function keyFrom(pin: string, salt: Uint8Array, iterations: number) {
  const base = await webcrypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(pin),
    'PBKDF2',
    false,
    ['deriveKey'],
  )
  return webcrypto.subtle.deriveKey(
    { name: 'PBKDF2', hash: 'SHA-256', salt, iterations },
    base,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt'],
  )
}

export async function sealSignIn(
  signIn: SignInCredentials,
  pin: string,
  iterations = VAULT_ROUNDS,
): Promise<SealedVault> {
  const salt = webcrypto.getRandomValues(new Uint8Array(16))
  const iv = webcrypto.getRandomValues(new Uint8Array(12))
  const key = await keyFrom(pin, salt, iterations)
  const plain = new TextEncoder().encode(
    JSON.stringify({ id: signIn.id, password: signIn.password }),
  )
  const encrypted = new Uint8Array(
    await webcrypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, plain),
  )
  return { v: 1, iterations, salt: toB64(salt), iv: toB64(iv), data: toB64(encrypted) }
}

export async function unsealSignIn(
  sealed: SealedVault,
  pin: string,
): Promise<SignInCredentials | null> {
  try {
    const key = await keyFrom(pin, fromB64(sealed.salt), sealed.iterations)
    const plain = await webcrypto.subtle.decrypt(
      { name: 'AES-GCM', iv: fromB64(sealed.iv) },
      key,
      fromB64(sealed.data),
    )
    const got = JSON.parse(new TextDecoder().decode(plain)) as Record<string, unknown>
    return typeof got.password === 'string'
      ? { id: typeof got.id === 'string' ? got.id : '', password: got.password }
      : null
  } catch {
    return null
  }
}

export function isSealedVault(value: unknown): value is SealedVault {
  if (!value || typeof value !== 'object') return false
  const v = value as Record<string, unknown>
  return (
    v.v === 1 &&
    typeof v.iterations === 'number' &&
    v.iterations > 0 &&
    typeof v.salt === 'string' &&
    v.salt.length > 0 &&
    typeof v.iv === 'string' &&
    v.iv.length > 0 &&
    typeof v.data === 'string' &&
    v.data.length > 0
  )
}

interface StoredFile {
  office?: string
  lastOffice?: string
  reason?: string
  vault?: SealedVault
  wrong?: number
}

export interface NeisSettingsData {
  office?: string
  lastOffice?: string
  reason: string
  offices: readonly OfficeInfo[]
}

export interface NeisVaultStatus {
  saved: boolean
  open: boolean
}

export type ActionReply = { ok: true; message: string } | { ok: false; reason: string }

export class NeisSettingsStore {
  private readonly filePath: string
  private readonly iterations: number
  private unlocked: SignInCredentials | null = null

  constructor(userDataDir: string, options: { iterations?: number } = {}) {
    this.filePath = join(userDataDir, 'neis-settings.json')
    this.iterations = options.iterations ?? VAULT_ROUNDS
  }

  private read(): StoredFile {
    try {
      if (!existsSync(this.filePath)) return {}
      const raw = JSON.parse(readFileSync(this.filePath, 'utf8'))
      return raw && typeof raw === 'object' ? (raw as StoredFile) : {}
    } catch {
      return {}
    }
  }

  private write(data: StoredFile): void {
    mkdirSync(dirname(this.filePath), { recursive: true, mode: 0o700 })
    const tmp = `${this.filePath}.${process.pid}.${Date.now()}.tmp`
    writeFileSync(tmp, JSON.stringify(data, null, 2), { mode: 0o600 })
    renameSync(tmp, this.filePath)
    try {
      chmodSync(this.filePath, 0o600)
    } catch {}
  }

  getSettings(): NeisSettingsData {
    const stored = this.read()
    return {
      ...(isOffice(stored.office) ? { office: stored.office } : {}),
      ...(isOffice(stored.lastOffice) ? { lastOffice: stored.lastOffice } : {}),
      reason:
        typeof stored.reason === 'string' && stored.reason.trim()
          ? stored.reason.trim()
          : DEFAULT_DOWNLOAD_REASON,
      offices: OFFICES,
    }
  }

  setSettings(change: { office?: string; reason?: string }): ActionReply {
    const stored = this.read()
    if (change.office !== undefined && change.office !== '' && !isOffice(change.office)) {
      return { ok: false, reason: '교육청을 골라 주세요.' }
    }
    const next: StoredFile = { ...stored }
    if (change.office !== undefined) {
      if (change.office === '') delete next.office
      else next.office = change.office
    }
    if (change.reason !== undefined) {
      const cleaned = String(change.reason).trim().slice(0, 100)
      next.reason = cleaned || DEFAULT_DOWNLOAD_REASON
    }
    this.write(next)
    return { ok: true, message: '저장했어요.' }
  }

  rememberOffice(office: string): void {
    if (!isOffice(office)) return
    const stored = this.read()
    if (stored.lastOffice === office) return
    this.write({ ...stored, lastOffice: office })
  }

  vaultState(): NeisVaultStatus {
    const saved = isSealedVault(this.read().vault)
    return { saved, open: saved && this.unlocked !== null }
  }

  async saveVault(input: { id?: string; password?: string; pin?: string }): Promise<ActionReply> {
    const password = String(input.password ?? '')
    const pin = String(input.pin ?? '')
    if (!password) return { ok: false, reason: '비밀번호를 넣어 주세요.' }
    const problem = pinProblem(pin)
    if (problem) return { ok: false, reason: problem }
    const signIn: SignInCredentials = { id: String(input.id ?? '').trim(), password }
    const sealed = await sealSignIn(signIn, pin, this.iterations)
    const stored = this.read()
    this.write({ ...stored, vault: sealed, wrong: 0 })
    this.unlocked = signIn
    return { ok: true, message: '이 PC에만 잠가 두었어요. 앱을 닫으면 다시 잠겨요.' }
  }

  async openVault(pinRaw: string): Promise<ActionReply> {
    const stored = this.read()
    if (!isSealedVault(stored.vault)) {
      return { ok: false, reason: '저장한 로그인 정보가 없어요. 먼저 저장해 주세요.' }
    }
    const signIn = await unsealSignIn(stored.vault, String(pinRaw ?? ''))
    if (signIn) {
      this.write({ ...stored, wrong: 0 })
      this.unlocked = signIn
      return { ok: true, message: '잠금을 풀었어요. 앱을 닫을 때까지 로그인을 채워 드려요.' }
    }
    const wrong = Number(stored.wrong ?? 0) + 1
    if (wrong >= VAULT_MAX_WRONG) {
      this.clearVault()
      return {
        ok: false,
        reason: `PIN이 ${VAULT_MAX_WRONG}번 틀려 저장한 로그인 정보를 지웠어요. 다시 저장해 주세요.`,
      }
    }
    this.write({ ...stored, wrong })
    return { ok: false, reason: `PIN이 맞지 않아요. (${wrong}/${VAULT_MAX_WRONG})` }
  }

  lockVault(): ActionReply {
    this.unlocked = null
    return { ok: true, message: '잠갔어요.' }
  }

  clearVault(): ActionReply {
    this.unlocked = null
    const stored = this.read()
    const next: StoredFile = { ...stored }
    delete next.vault
    delete next.wrong
    this.write(next)
    return { ok: true, message: '저장한 로그인 정보를 지웠어요.' }
  }

  openSignIn(): SignInCredentials | null {
    return this.unlocked && this.unlocked.password ? { ...this.unlocked } : null
  }
}
