/**
 * The light 품의서 생성 page (/ttokpumui) runs the 품의서 screen without a work space: what
 * the screen asks of window.aiOffice is answered here in the browser. Text extraction and
 * cart-screenshot OCR go to the server's /__web/pumui-ai (gateway.mjs, record-ai.mjs);
 * Excel/CSV, PDF and Hangul files are parsed directly in this browser (cart-parsers.ts).
 */
import { webWorkAi } from '../web-work-ai'
import type { CartFileKind, CartFileResult, HomeApi } from '../../../shared/home-api'
import { CART_ACCEPT, fileToCartResult } from './cart-parsers'

const WEB_AI_SETTINGS = { provider: 'gemini' }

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
    ...webWorkAi,
    readCartFile,
  }
  window.aiOffice = bridge as unknown as HomeApi
}
