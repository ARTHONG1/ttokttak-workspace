/**
 * The light 똑딱퀴즈 page (/ttokquiz) runs QuizGenerator without a work space:
 * AI generation and translation go to /__web/quiz-ai, YouTube captions go to /__web/quiz-youtube,
 * templates load from /__web/quiz-asset/, PDF and Hangul files are parsed directly in the browser,
 * and exports download as Blob files.
 */
import { webWorkAi } from '../web-work-ai'
import { CART_ACCEPT, fileToCartResult } from '../pumui-web/cart-parsers'
import type { HomeApi, QuizSaveRequest, QuizSourceResult } from '../../../shared/home-api'

const WEB_AI_SETTINGS = { provider: 'gemini' }

const QUIZ_EXTERNAL_LINKS: Record<string, string> = {
  blooket: 'https://www.blooket.com/',
  quizn: 'https://quizn.show/',
}

const MIME_BY_EXT: Record<string, string> = {
  pdf: 'application/pdf',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  csv: 'text/csv;charset=utf-8',
  webm: 'video/webm',
  mp4: 'video/mp4',
  png: 'image/png',
  txt: 'text/plain;charset=utf-8',
}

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

async function readQuizFile(kind: 'pdf' | 'hwp'): Promise<QuizSourceResult | null> {
  const accept = CART_ACCEPT[kind]
  if (!accept) return { ok: false, error: '지원하지 않는 파일 종류예요.' }
  const file = await pickFile(accept)
  if (!file) return null
  const result = await fileToCartResult(file, kind)
  if (!result.ok) return result
  if (result.kind !== 'text') return { ok: false, error: file.name + '에서 글을 읽지 못했어요.' }
  return { ok: true, name: result.name, text: result.text, truncated: result.truncated }
}

async function readYoutubeTranscript(url: string): Promise<QuizSourceResult> {
  try {
    const res = await fetch('/__web/quiz-youtube', {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ url }),
    })
    const body = (await res.json().catch(() => null)) as QuizSourceResult | null
    if (body && typeof body.ok === 'boolean') return body
    return { ok: false, error: '유튜브 자막을 읽지 못했어요. 다시 시도해 주세요.' }
  } catch {
    return { ok: false, error: '유튜브에 연결하지 못했어요. 인터넷 연결을 확인해 주세요.' }
  }
}

async function readFeatureAsset(name: string): Promise<Uint8Array | null> {
  try {
    const res = await fetch('/__web/quiz-asset/' + encodeURIComponent(name), {
      credentials: 'same-origin',
    })
    if (!res.ok) return null
    return new Uint8Array(await res.arrayBuffer())
  } catch {
    return null
  }
}

async function saveFeatureFile(request: QuizSaveRequest): Promise<string | null> {
  const ext = request.extensions[0]?.toLowerCase() ?? ''
  const mime = MIME_BY_EXT[ext] ?? 'application/octet-stream'
  const copy = new Uint8Array(request.bytes.byteLength)
  copy.set(request.bytes)
  const blob = new Blob([copy], { type: mime })
  const url = URL.createObjectURL(blob)
  try {
    const anchor = document.createElement('a')
    anchor.href = url
    anchor.download = request.name
    anchor.style.display = 'none'
    document.body.appendChild(anchor)
    anchor.click()
    anchor.remove()
    return request.name
  } finally {
    setTimeout(() => URL.revokeObjectURL(url), 10_000)
  }
}

async function openFeatureLink(site: string): Promise<void> {
  const target = QUIZ_EXTERNAL_LINKS[site]
  if (target) window.open(target, '_blank', 'noopener,noreferrer')
}

export function installQuizWebBridge(): void {
  const bridge = {
    aiGetSettings: async () => WEB_AI_SETTINGS,
    getAiSettings: async () => WEB_AI_SETTINGS,
    onAiSettingsChanged: () => () => {},
    ...webWorkAi,
    readQuizFile,
    readYoutubeTranscript,
    readFeatureAsset,
    saveFeatureFile,
    openFeatureLink,
  }
  window.aiOffice = bridge as unknown as HomeApi
}
