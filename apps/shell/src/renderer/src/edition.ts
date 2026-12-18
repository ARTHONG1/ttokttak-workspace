/**
 * The web edition (program/web) runs these same pages in browser frames; its
 * frame bootstrap marks the document with data-edition="web" before any page
 * script runs. Features that need this PC (subscription programs, the agent
 * window, links to local coding agents) stay out of the web edition's screens.
 */
export function isWebEdition(): boolean {
  return typeof document !== 'undefined' && document.documentElement.dataset.edition === 'web'
}

export type WorkFeatureId =
  'proposal' | 'quiz' | 'sign' | 'convert' | 'organize' | 'record' | 'rename'

const WORK_FEATURE_IDS = new Set<string>([
  'proposal',
  'quiz',
  'sign',
  'convert',
  'organize',
  'record',
  'rename',
])

const NEW_DOC_EXTS = new Set<string>(['hwp', 'docx', 'xlsx', 'pptx', 'pdf', 'md', 'html', 'xmind'])

function topLocation(): Location | null {
  try {
    return window.top?.location ?? null
  } catch {
    return null
  }
}

/**
 * The web addresses that open a page straight away (links shared on Instagram, or handoffs from
 * the light home at /): /saenggibu, /ttokpumui, /ttoksign, /ttokrename, /ttokquiz, or /app?open=<feature>.
 * The pages run in frames of the same origin, so the address is the top window's.
 */
export function webAddressFeature(): WorkFeatureId | null {
  if (!isWebEdition()) return null
  const loc = topLocation()
  if (!loc) return null
  if (/^\/saenggibu\/?$/.test(loc.pathname)) return 'record'
  if (/^\/ttokpumui\/?$/.test(loc.pathname)) return 'proposal'
  if (/^\/ttoksign\/?$/.test(loc.pathname)) return 'sign'
  if (/^\/ttokrename\/?$/.test(loc.pathname)) return 'rename'
  if (/^\/ttokquiz\/?$/.test(loc.pathname)) return 'quiz'
  const open = new URLSearchParams(loc.search).get('open')
  if (open && WORK_FEATURE_IDS.has(open)) return open as WorkFeatureId
  return null
}

/** once that page is open the address goes back to a clean URL so 처음 화면 and reload work cleanly */
export function clearWebAddressFeature(): void {
  if (webAddressFeature() === null) return
  try {
    const loc = window.top?.location
    if (!loc) return
    const params = new URLSearchParams(loc.search)
    if (params.has('open')) {
      params.delete('open')
      const qs = params.toString()
      window.top?.history.replaceState(null, '', loc.pathname + (qs ? '?' + qs : ''))
      return
    }
    window.top?.history.replaceState(null, '', '/' + (loc.search ?? ''))
  } catch {
    // the address stays; the page is already open
  }
}

/** one-shot ?new=<ext> handoff from the light home (/) to the full work space (/app) */
export function consumeWebPendingNewDoc(): string | null {
  if (!isWebEdition()) return null
  const loc = topLocation()
  if (!loc) return null
  const params = new URLSearchParams(loc.search)
  const ext = params.get('new')
  if (!ext || !NEW_DOC_EXTS.has(ext)) return null
  try {
    params.delete('new')
    const qs = params.toString()
    window.top?.history.replaceState(null, '', loc.pathname + (qs ? '?' + qs : ''))
  } catch {
    // ignore history restriction
  }
  return ext
}

/** one-shot ?openPendingFile=1 handoff from the light home (/) to the full work space (/app) */
export function consumeWebPendingOpenFile(): boolean {
  if (!isWebEdition()) return false
  const loc = topLocation()
  if (!loc) return false
  const params = new URLSearchParams(loc.search)
  if (params.get('openPendingFile') !== '1') return false
  try {
    params.delete('openPendingFile')
    const qs = params.toString()
    window.top?.history.replaceState(null, '', loc.pathname + (qs ? '?' + qs : ''))
  } catch {
    // ignore history restriction
  }
  return true
}
