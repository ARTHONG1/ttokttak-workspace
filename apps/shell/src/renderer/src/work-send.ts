/** Stores work in the extension inbox for explicit filling on the destination page. */
import { EXTENSION_ID } from '@genoffice/ttokttak-extension/ids'

export interface ExtensionRuntime {
  sendMessage(id: string, msg: unknown, cb: (reply: unknown) => void): void
  lastError?: { message?: string }
}

/** null: no extension answered */
export type ExtensionReply = {
  ok?: boolean
  reason?: string
  moved?: unknown
  stored?: boolean
  manualFillProtocol?: number
} | null

function ask(rt: ExtensionRuntime, msg: unknown, timeoutMs: number): Promise<ExtensionReply> {
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve(null), timeoutMs)
    try {
      rt.sendMessage(EXTENSION_ID, msg, (r: unknown) => {
        clearTimeout(timer)
        resolve(rt.lastError ? null : ((r ?? null) as ExtensionReply))
      })
    } catch {
      clearTimeout(timer)
      resolve(null)
    }
  })
}

export async function sendWorkToExtension(
  feature: string,
  text: string,
  rt: ExtensionRuntime,
  timeoutMs = 4000,
): Promise<ExtensionReply> {
  const capability = await ask(rt, { type: 'work:capabilities' }, timeoutMs)
  if (!capability) return null
  if (!capability.ok || capability.manualFillProtocol !== 1)
    return {
      ok: false,
      reason: '수동 입력을 지원하는 최신 똑딱 확장 프로그램으로 업데이트해 주세요.',
    }
  const message = { type: 'work:send', feature, text, requestId: crypto.randomUUID() }
  const reply = (await ask(rt, message, timeoutMs)) ?? (await ask(rt, message, timeoutMs))
  if (reply?.ok && !reply.stored) return { ok: false, reason: '작업 보관 여부를 확인할 수 없어요.' }
  return reply
}
