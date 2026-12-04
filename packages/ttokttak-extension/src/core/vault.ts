/**
 * The teacher's 업무포털 sign-in, kept in this browser only and locked with a PIN of the
 * teacher's own. The secret is sealed with AES-GCM under a key drawn from the PIN (PBKDF2,
 * SHA-256, many rounds and a salt of its own), so what Chrome keeps on disk is unreadable
 * without the PIN. Nothing here is synced or sent anywhere; the background opens it only to fill
 * the sign-in box of the 업무포털 itself.
 */

export interface SignIn {
  /** the 업무포털 id, when its sign-in asks for one (a certificate sign-in does not) */
  id: string
  password: string
}

export interface Sealed {
  v: 1
  iterations: number
  salt: string
  iv: string
  data: string
}

/** PBKDF2 rounds: about half a second on a school PC, which slows guessing the PIN from a copy */
export const ROUNDS = 600_000
/** wrong PINs in a row before the kept sign-in is wiped */
export const MAX_WRONG = 5
export const MIN_PIN = 6

/** why a PIN cannot lock the sign-in, or null */
export function pinProblem(pin: string): string | null {
  if (pin.length < MIN_PIN) return 'PIN은 ' + MIN_PIN + '자 이상으로 정해 주세요.'
  if (/^(\d)\1+$/.test(pin) || '0123456789'.includes(pin) || '9876543210'.includes(pin))
    return '같은 숫자나 이어지는 숫자만으로 된 PIN은 쓸 수 없어요.'
  return null
}

const toB64 = (bytes: Uint8Array): string => btoa(String.fromCharCode(...bytes))
const fromB64 = (text: string): Uint8Array<ArrayBuffer> =>
  Uint8Array.from(atob(text), (c) => c.charCodeAt(0))

async function keyFrom(
  pin: string,
  salt: Uint8Array<ArrayBuffer>,
  iterations: number,
): Promise<CryptoKey> {
  const base = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(pin),
    'PBKDF2',
    false,
    ['deriveKey'],
  )
  return crypto.subtle.deriveKey(
    { name: 'PBKDF2', hash: 'SHA-256', salt, iterations },
    base,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt'],
  )
}

export async function seal(signIn: SignIn, pin: string, iterations = ROUNDS): Promise<Sealed> {
  const salt = crypto.getRandomValues(new Uint8Array(16))
  const iv = crypto.getRandomValues(new Uint8Array(12))
  const key = await keyFrom(pin, salt, iterations)
  const plain = new TextEncoder().encode(
    JSON.stringify({ id: signIn.id, password: signIn.password }),
  )
  const data = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, plain))
  return { v: 1, iterations, salt: toB64(salt), iv: toB64(iv), data: toB64(data) }
}

/** the sign-in a PIN opens; null for a wrong PIN or a damaged seal */
export async function unseal(sealed: Sealed, pin: string): Promise<SignIn | null> {
  try {
    const key = await keyFrom(pin, fromB64(sealed.salt), sealed.iterations)
    const plain = await crypto.subtle.decrypt(
      { name: 'AES-GCM', iv: fromB64(sealed.iv) },
      key,
      fromB64(sealed.data),
    )
    const got = JSON.parse(new TextDecoder().decode(plain)) as Partial<SignIn>
    return typeof got.password === 'string'
      ? { id: typeof got.id === 'string' ? got.id : '', password: got.password }
      : null
  } catch {
    return null
  }
}

export function isSealed(value: unknown): value is Sealed {
  const v = value as Partial<Sealed> | null
  return (
    !!v &&
    v.v === 1 &&
    typeof v.iterations === 'number' &&
    [v.salt, v.iv, v.data].every((s) => typeof s === 'string' && s.length > 0)
  )
}
