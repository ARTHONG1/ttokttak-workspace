/**
 * Isolated-world bridge: the page script cannot use chrome.*, so its requests come here
 * by postMessage and go on to the background. Only PAGE_REQUESTS pass. The one thing the
 * background sends the other way is a send from the popup: it goes to the page script, and
 * this frame answers only when the page script says the task's site runs here.
 */
import { PAGE_REQUESTS, PAGE_TAG } from './messages'

const allowed = new Set<string>(PAGE_REQUESTS)
/** how long a frame waits for its page script before it stays silent */
const ACK_MS = 2_500

chrome.runtime.onMessage.addListener(
  (
    msg: { type?: string; feature?: unknown; text?: unknown; tone?: unknown; stoppable?: unknown },
    _sender: unknown,
    sendResponse: (r: unknown) => void,
  ) => {
    // how the way to a NEIS screen goes: the page shows it in its panel
    if (msg?.type === 'status' && typeof msg.text === 'string') {
      window.postMessage(
        {
          [PAGE_TAG]: 'cmd',
          type: 'status',
          text: msg.text,
          tone: msg.tone,
          stoppable: msg.stoppable === true,
        },
        location.origin,
      )
      return false
    }
    if (msg?.type !== 'run' || typeof msg.feature !== 'string') return false
    const id = crypto.randomUUID()
    const onAck = (e: MessageEvent): void => {
      const d = e.data
      if (e.source !== window || !d || d[PAGE_TAG] !== 'ack' || d.id !== id) return
      window.removeEventListener('message', onAck)
      sendResponse({ ok: true })
    }
    window.addEventListener('message', onAck)
    // a frame without the task's site never answers; the background stops waiting
    setTimeout(() => window.removeEventListener('message', onAck), ACK_MS)
    window.postMessage(
      { [PAGE_TAG]: 'cmd', type: 'run', feature: msg.feature, id },
      location.origin,
    )
    return true
  },
)

window.addEventListener('message', (e) => {
  const d = e.data
  if (e.source !== window || !d || d[PAGE_TAG] !== 'req' || !allowed.has(d.type)) return
  const reply = (resp: unknown) =>
    window.postMessage({ [PAGE_TAG]: 'res', id: d.id, resp }, location.origin)
  try {
    chrome.runtime.sendMessage({ type: d.type, payload: d.payload }, (resp: unknown) => {
      const err = chrome.runtime.lastError
      reply(err ? { ok: false, reason: err.message } : resp)
    })
  } catch (err) {
    reply({
      ok: false,
      reason: '확장 프로그램과 연결이 끊겼어요. 화면을 새로 고쳐(F5) 주세요. (' + String(err) + ')',
    })
  }
})
