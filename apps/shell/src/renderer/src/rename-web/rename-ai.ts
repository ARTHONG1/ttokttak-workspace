/**
 * 똑딱파일명: asking the AI (POST /__web/rename-ai, gateway.mjs) with names only.
 * At most BATCH names go in one request; the request and the masked names are all it sends.
 */
import { maskStem, parseAiAnswer, type AiPlan, type MaskTable } from './rename-core'
import { exampleSchoolAliases, type SchoolRule } from './rename-privacy'

// smaller batches answer sooner and run side by side (TtokRename PARALLEL); the server takes up to 100
export const BATCH = 50

export interface AiName {
  id: string
  stem: string
}

export interface AiExample {
  from: string
  to: string
}

/** what goes to the AI for these names (shown under 「AI에 보내는 내용 보기」) */
export function aiPayload(
  instruction: string,
  stems: Array<{ id: string; stem: string }>,
  table: MaskTable,
  examples: AiExample[] = [],
  format = '',
  schoolRule?: SchoolRule | null,
  mask = true,
): {
  version: 1
  format?: string
  instruction: string
  examples?: AiExample[]
  names: AiName[]
} {
  const clean = (s: string) => s.normalize('NFC')
  const shown = examples.slice(0, 5).map(({ from, to }) => ({
    from: mask ? maskStem(from, table) : clean(from),
    to: mask
      ? maskStem(to, table, exampleSchoolAliases(from, table.selected, schoolRule))
      : clean(to),
  }))
  return {
    version: 1,
    ...(format.trim()
      ? { format: mask ? maskStem(format.trim(), table) : clean(format.trim()) }
      : {}),
    instruction: mask ? maskStem(instruction.trim(), table) : clean(instruction.trim()),
    ...(shown.length ? { examples: shown } : {}),
    names: stems.map(({ id, stem }) => ({ id, stem: mask ? maskStem(stem, table) : clean(stem) })),
  }
}

export class RenameAiError extends Error {}

function failureText(status: number, body: { error?: string }): string {
  if (status === 429 || status === 503) return 'AI 사용량이 많아요. 잠시 뒤 다시 해 주세요.'
  if (status === 504) return 'AI 답이 늦어요. 다시 해 주세요.'
  if (body.error && status < 500) return body.error
  return 'AI가 답하지 못했어요. 다시 해 주세요.'
}

/** one request → a checked plan; throws RenameAiError with a sentence for the person */
export async function askRenameAi(
  payload: ReturnType<typeof aiPayload>,
  signal: AbortSignal,
): Promise<AiPlan> {
  let res: Response
  try {
    res = await fetch('/__web/rename-ai', {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json' },
      signal,
      body: JSON.stringify(payload),
    })
  } catch (err) {
    if (signal.aborted) throw err
    throw new RenameAiError('인터넷 연결을 확인해 주세요.')
  }
  const body = (await res.json().catch(() => ({}))) as { text?: string; error?: string }
  if (!res.ok) throw new RenameAiError(failureText(res.status, body))
  const plan = parseAiAnswer(body.text ?? '')
  if (!plan)
    throw new RenameAiError('AI 답을 규칙으로 읽지 못했어요. 요청을 조금 바꿔 다시 해 주세요.')
  return plan
}
