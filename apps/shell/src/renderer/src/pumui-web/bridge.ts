/**
 * The light 품의서 생성 page (/ttokpumui) runs the 품의서 screen without a work space: what
 * the screen asks of window.aiOffice is answered here in the browser. Text extraction and
 * cart-screenshot OCR go to the server's /__web/pumui-ai (gateway.mjs, record-ai.mjs);
 * Excel/CSV, PDF and Hangul files are parsed directly in this browser (cart-parsers.ts).
 */
import type { AiStreamChunk } from '@genoffice/ai-provider'
import type { CartFileKind, CartFileResult, HomeApi } from '../../../shared/home-api'
import { CART_ACCEPT, fileToCartResult } from './cart-parsers'

const WEB_AI_SETTINGS = { provider: 'gemini' }

type StreamRequest = {
  requestId: string
  system: string
  messages: { text: string; images?: { base64: string; mime: string }[] }[]
  maxTokens?: number
}

const listeners = new Set<(chunk: AiStreamChunk) => void>()
const running = new Map<string, AbortController>()

function emit(chunk: AiStreamChunk): void {
  for (const listener of listeners) listener(chunk)
}

/** the server's refusal as the error ProposalGenerator shows (special-common.tsx aiErrorText) */
function failure(requestId: string, status: number, body: { error?: string }): AiStreamChunk {
  if (status === 429 || status === 503) return { requestId, type: 'error', errorCode: 'overloaded' }
  if (status === 504) return { requestId, type: 'error', errorCode: 'timeout' }
  return {
    requestId,
    type: 'error',
    error: body.error && status < 500 ? body.error : 'AI가 답하지 못했어요. 다시 해 주세요.',
  }
}

async function aiStream(request: StreamRequest): Promise<void> {
  const { requestId } = request
  const controller = new AbortController()
  running.set(requestId, controller)
  const images = request.messages.flatMap((m) => m.images ?? [])
  try {
    const res = await fetch('/__web/pumui-ai', {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json' },
      signal: controller.signal,
      body: JSON.stringify({
        system: request.system,
        text: request.messages.map((message) => message.text).join('\n\n'),
        maxTokens: request.maxTokens,
        ...(images.length > 0 ? { images } : {}),
      }),
    })
    const body = (await res.json().catch(() => ({}))) as { text?: string; error?: string }
    if (!res.ok) return emit(failure(requestId, res.status, body))
    if (body.text) emit({ requestId, type: 'delta', text: body.text })
    emit({ requestId, type: 'done' })
  } catch {
    if (controller.signal.aborted) return emit({ requestId, type: 'done' })
    emit({ requestId, type: 'error', errorCode: 'network' })
  } finally {
    running.delete(requestId)
  }
}

/** the file the user picks in the browser's file window, or null when the window is closed */
function pickFile(accept: string): Promise<File | null> {
  return new Promise((resolve) => {
    const input = document.createElement('input')
    input.type = 'file'
    input.accept = accept
    input.addEventListener('change', () => resolve(input.files?.[0] ?? null), { once: true })
    input.addEventListener('cancel', () => resolve(null), { once: true })
    input.click()
  })
}

async function readCartFile(kind: CartFileKind): Promise<CartFileResult | null> {
  const accept = CART_ACCEPT[kind]
  if (!accept) return { ok: false, error: '지원하지 않는 파일 종류예요.' }
  const file = await pickFile(accept)
  if (!file) return null
  return fileToCartResult(file, kind)
}

export function installPumuiWebBridge(): void {
  const bridge = {
    aiGetSettings: async () => WEB_AI_SETTINGS,
    getAiSettings: async () => WEB_AI_SETTINGS,
    onAiSettingsChanged: () => () => {},
    aiStream,
    onAiStream(handler: (chunk: AiStreamChunk) => void) {
      listeners.add(handler)
      return () => listeners.delete(handler)
    },
    aiStreamCancel: async (requestId: string) => running.get(requestId)?.abort(),
    readCartFile,
  }
  window.aiOffice = bridge as unknown as HomeApi
}
