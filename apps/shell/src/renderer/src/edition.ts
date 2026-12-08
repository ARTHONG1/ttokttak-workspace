/**
 * The web edition (program/web) runs these same pages in browser frames; its
 * frame bootstrap marks the document with data-edition="web" before any page
 * script runs. Features that need this PC (subscription programs, the agent
 * window, links to local coding agents) stay out of the web edition's screens.
 */
export function isWebEdition(): boolean {
  return typeof document !== 'undefined' && document.documentElement.dataset.edition === 'web'
}

/**
 * The web addresses that open a page straight away (links shared on Instagram):
 * /saenggibu opens 똑딱업무 › 생기부, /ttokpumui opens 똑딱업무 › 품의서 생성 and /ttoksign
 * opens 똑딱업무 › 똑딱서명. The pages run in frames of the same origin, so the address is the
 * top window's.
 */
export function webAddressFeature(): 'record' | 'sign' | 'proposal' | null {
  if (!isWebEdition()) return null
  try {
    const address = window.top?.location.pathname ?? ''
    if (/^\/saenggibu\/?$/.test(address)) return 'record'
    if (/^\/ttokpumui\/?$/.test(address)) return 'proposal'
    if (/^\/ttoksign\/?$/.test(address)) return 'sign'
    return null
  } catch {
    return null
  }
}

/** once that page is open the address goes back to /, so 처음 화면 and a reload work as usual */
export function clearWebAddressFeature(): void {
  if (webAddressFeature() === null) return
  try {
    window.top?.history.replaceState(null, '', '/' + (window.top?.location.search ?? ''))
  } catch {
    // the address stays; the page is already open
  }
}
