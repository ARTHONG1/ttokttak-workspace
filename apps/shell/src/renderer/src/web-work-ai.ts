/** Shared by the light pages and work tools inside /app. No provider settings cross the wire. */
import type { AiStreamChunk } from '@genoffice/ai-provider'
import type { DraftKey } from '../../../../../web/runtime/record-policy.mjs'
import type { SchoolLevel } from './record/record-core'

export type WebRecordDraft = DraftKey & {
  school: SchoolLevel | ''
  grade: number | null
  notes: string
  custom: boolean
  subject?: string
  unit?: string
  task?: string
  standard?: string
  level?: string
  area?: string
  activity?: string
  content?: string
}

type StreamRequest = {
  requestId: string
  system: string
  messages: { text: string; images?: { base64: string; mime: string }[] }[]
  maxTokens?: number
  feature?: string
  draft?: WebRecordDraft
}

const listeners = new Set<(chunk: AiStreamChunk) => void>()
const running = new Map<string, AbortController>()

function emit(chunk: AiStreamChunk): void {
  for (const listener of listeners) listener(chunk)
}

/** the server's refusal as the error the tool shows (special-common.tsx aiErrorText) */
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
    // The quiz and word search call askAi without a feature tag. Only cart OCR sends images.
    const route =
      request.feature === 'school_record'
        ? 'record'
        : request.feature === 'pumui' || images.length
          ? 'pumui'
          : 'quiz'
    const res = await fetch('/__web/' + route + '-ai', {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json' },
      signal: controller.signal,
      body: JSON.stringify({
        system: request.system,
        text: request.messages.map((message) => message.text).join('\n\n'),
        maxTokens: request.maxTokens,
        ...(route === 'record' && request.draft ? { draft: request.draft } : {}),
        ...(images.length > 0 ? { images } : {}),
      }),
    })
    const body = (await res.json().catch(() => ({}))) as { text?: string; error?: string }
    if (controller.signal.aborted) return emit({ requestId, type: 'done' })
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

export const webWorkAi = {
  aiStream,
  onAiStream(handler: (chunk: AiStreamChunk) => void) {
    listeners.add(handler)
    return () => listeners.delete(handler)
  },
  aiStreamCancel: async (requestId: string) => running.get(requestId)?.abort(),
}
