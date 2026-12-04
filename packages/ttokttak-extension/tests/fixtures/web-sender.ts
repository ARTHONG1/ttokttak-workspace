// Browser test page standing in for the 똑딱작업실 web app: hands work to the extension,
// and offers work to the popup's [웹앱에서 가져오기] the way the web app's pages do.
import { EXTENSION_ID } from '../../src/core/ids'

const ask = (message: unknown) =>
  new Promise((resolve) =>
    (window as any).chrome.runtime.sendMessage(EXTENSION_ID, message, resolve),
  )

Object.assign(window, {
  /** what web apps before task names send */
  sendToExtension: (text: string) => ask({ type: 'pumui:send', text }),
  sendWork: (feature: string, text: string) => ask({ type: 'work:send', feature, text }),
  /** the work this page has ready (window.__ttokttakWork) */
  offer: (feature: string, text: string) => {
    ;(window as any).__ttokttakWork = () => [{ feature, text }]
  },
})
