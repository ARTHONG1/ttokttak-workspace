/**
 * The light 생기부 page (/saenggibu) runs the 생기부 screen without a work space: what the
 * screen asks of window.aiOffice is answered here in the browser. The AI goes to the server's
 * /__web/record-ai (gateway.mjs, record-ai.mjs), which picks the model; a 명렬표 is read from a
 * file the user picks, with the same spreadsheet reader the desktop app uses.
 */
import type { AiStreamChunk } from '@genoffice/ai-provider'
import { xlsxToText } from '@genoffice/file-parse/xlsx'
import type { CartFileResult, HomeApi } from '../../../shared/home-api'
import { decodeCsvBytes } from '../record/record-core'

/** what the page's AI settings read as: a connected AI (not the built-in one), so a class is
 * written three students at a time (record-ai.ts studentsAtOnce) */
const WEB_AI_SETTINGS = { provider: 'gemini' }

/** the desktop app reads at most this much from a picked file (main/cart-file.ts) */
const ROSTER_MAX_BYTES = 50 * 1024 * 1024
const ROSTER_TEXT_MAX_CHARS = 30_000

type StreamRequest = {
  requestId: string
  system: string
  messages: { text: string }[]
  maxTokens?: number
}

const listeners = new Set<(chunk: AiStreamChunk) => void>()
const running = new Map<string, AbortController>()

function emit(chunk: AiStreamChunk): void {
  for (const listener of listeners) listener(chunk)
}

/** the server's refusal as the error the 생기부 screen shows (special-common.tsx aiErrorText) */
function failure(requestId: string, status: number, body: { error?: string }): AiStreamChunk {
  if (status === 429 || body.error === 'overloaded' || body.error === 'rate-limit')
    return { requestId, type: 'error', errorCode: 'overloaded' }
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
  try {
    const res = await fetch('/__web/record-ai', {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json' },
      signal: controller.signal,
      body: JSON.stringify({
        system: request.system,
        text: request.messages.map((message) => message.text).join('\n\n'),
        maxTokens: request.maxTokens,
      }),
    })
    const body = (await res.json().catch(() => ({}))) as { text?: string; error?: string }
    if (!res.ok) return emit(failure(requestId, res.status, body))
    if (body.text) emit({ requestId, type: 'delta', text: body.text })
    emit({ requestId, type: 'done' })
  } catch {
    // [멈추기] ends the request with what came so far (nothing), which the screen drops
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

/** a 명렬표 as text in the shape the desktop app reads it (main/cart-file.ts readCartFile) */
async function readRoster(): Promise<CartFileResult | null> {
  const file = await pickFile('.xlsx,.xlsm,.csv,.tsv,.xls')
  if (!file) return null
  const ext = file.name.split('.').pop()?.toLowerCase() ?? ''
  if (ext === 'xls')
    return {
      ok: false,
      error: '예전 엑셀 형식(.xls)은 읽을 수 없어요. 엑셀에서 .xlsx로 저장한 뒤 다시 골라 주세요.',
    }
  if (!['xlsx', 'xlsm', 'csv', 'tsv'].includes(ext))
    return { ok: false, error: file.name + '은(는) 이 버튼으로 읽을 수 없는 형식이에요.' }
  if (file.size > ROSTER_MAX_BYTES)
    return { ok: false, error: '파일이 너무 커요. 50MB 이하 파일을 골라 주세요.' }
  let text: string
  try {
    const bytes = new Uint8Array(await file.arrayBuffer())
    text = (ext === 'csv' || ext === 'tsv' ? decodeCsvBytes(bytes) : await xlsxToText(bytes)).trim()
  } catch {
    return { ok: false, error: file.name + '에서 글을 읽지 못했어요.' }
  }
  if (!text) return { ok: false, error: file.name + '에 읽을 글이 없어요.' }
  return {
    ok: true,
    kind: 'text',
    name: file.name,
    text: text.slice(0, ROSTER_TEXT_MAX_CHARS),
    truncated: text.length > ROSTER_TEXT_MAX_CHARS,
  }
}

export function installRecordWebBridge(): void {
  const bridge = {
    aiGetSettings: async () => WEB_AI_SETTINGS,
    getAiSettings: async () => WEB_AI_SETTINGS,
    aiStream,
    onAiStream(handler: (chunk: AiStreamChunk) => void) {
      listeners.add(handler)
      return () => listeners.delete(handler)
    },
    aiStreamCancel: async (requestId: string) => running.get(requestId)?.abort(),
    readCartFile: async (kind: string) =>
      kind === 'excel' ? readRoster() : { ok: false, error: '지원하지 않는 파일 종류예요.' },
  }
  window.aiOffice = bridge as unknown as HomeApi
}
