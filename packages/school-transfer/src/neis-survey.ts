/**
 * 화면 조사: what the NEIS page shows around the menu labels a transfer looks for, so the next
 * change can follow the real screen instead of a guess. Serialized into each NEIS frame.
 *
 * It reads menu and screen labels (the same words on every school's NEIS), element kinds,
 * attribute names and short attribute values, and the eXBuilder6 control types and ids under
 * those labels. It never reads a student grid's cells, an input's value, cookies or storage.
 */
export function surveyNeisScreen(labels: string[]) {
  const norm = (s: string | null | undefined) => (s ?? '').replace(/[\s·ㆍ･∙]/g, '')
  const short = (s: unknown, max = 60) => String(s ?? '').slice(0, max)
  const wanted = new Set(labels.map(norm))
  const visible = (el: Element) => el.getClientRects().length > 0
  const describe = (el: Element) => ({
    tag: el.tagName.toLowerCase(),
    id: short(el.id),
    cls: short(el.getAttribute('class'), 100),
    role: el.getAttribute('role') ?? undefined,
    attrs: Array.from(el.attributes)
      .filter((a) => !['class', 'id', 'style', 'role'].includes(a.name))
      .slice(0, 12)
      .map((a) => a.name + '=' + short(a.value, 40)),
  })
  // eXBuilder6 controls under a point: type, id and the methods that look like item handling
  const platform = (window as unknown as { cpr?: any }).cpr?.core?.Platform?.INSTANCE
  const controlsAt = (el: Element) => {
    if (!platform || typeof platform.findControlsAt !== 'function') return undefined
    try {
      const box = el.getBoundingClientRect()
      const found = platform.findControlsAt(box.x + box.width / 2, box.y + box.height / 2) ?? []
      return Array.from(found as any[])
        .slice(0, 4)
        .map((control) => {
          const chain: string[] = []
          for (let c = control, i = 0; c && i < 5; c = c.getParent?.(), i++)
            chain.push(short(c.type ?? c.constructor?.name) + '#' + short(c.id, 40))
          const methods = new Set<string>()
          for (
            let p = Object.getPrototypeOf(control), i = 0;
            p && i < 4;
            p = Object.getPrototypeOf(p), i++
          )
            for (const key of Object.getOwnPropertyNames(p))
              if (/item|select|menu|open|expand|click|focus/i.test(key)) methods.add(key)
          return { chain, methods: [...methods].slice(0, 40) }
        })
    } catch {
      return 'error'
    }
  }
  const matches: Record<string, unknown[]> = {}
  for (const el of Array.from(document.querySelectorAll('body *'))) {
    if (el.closest('.cl-grid-row,input,textarea,select')) continue
    const text = norm(el.textContent)
    if (!wanted.has(text)) continue
    // the deepest element that still holds just this label
    if (Array.from(el.children).some((child) => norm(child.textContent) === text)) continue
    const list = (matches[text] ??= [])
    if (list.length >= 4) continue
    const ancestors: unknown[] = []
    for (let p = el.parentElement, i = 0; p && i < 4; p = p.parentElement, i++)
      ancestors.push(describe(p))
    list.push({ ...describe(el), visible: visible(el), ancestors, controls: controlsAt(el) })
  }
  const runningApps = (): string[] | string => {
    try {
      const running = platform?.getAllRunningAppInstances?.() ?? []
      return Array.from(running as any[])
        .slice(0, 20)
        .map((app) => short(app?.app?.id ?? app?.id, 80))
    } catch {
      return 'error'
    }
  }
  const globals = Object.keys(window)
    .filter((key) => /menu|open|move|navi/i.test(key))
    .slice(0, 40)
  return {
    page: location.host + location.pathname,
    eXBuilder6: Boolean(platform),
    apps: runningApps(),
    globals,
    labels: matches,
  }
}
