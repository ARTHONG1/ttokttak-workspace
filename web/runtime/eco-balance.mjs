const COOLDOWN_MS = 10 * 60_000
const PROBE_MS = 60_000

// Bound authentication as well as Firestore I/O, even if token() ignores cancellation.
async function bounded(parent, run) {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), 2_000)
  try {
    const signal = parent ? AbortSignal.any([parent, controller.signal]) : controller.signal
    signal.throwIfAborted()
    const stopped = new Promise((resolve) => {
      signal.addEventListener('abort', () => resolve(null), { once: true })
    })
    return await Promise.race([run(signal), stopped])
  } catch {
    return null
  } finally {
    clearTimeout(timer)
  }
}

// Precreate webAi/openGateway with integer blockedUntilMs = 0. A positive value
// always requires a probe, even after the cooldown or a crashed probe expires.
export function createEcoBalance({ project, token, fetch = globalThis.fetch, now = Date.now }) {
  if (typeof project !== 'string' || !/^[a-z][a-z0-9-]{4,28}[a-z0-9]$/.test(project)) {
    return { take: async () => null }
  }
  const url = `https://firestore.googleapis.com/v1/projects/${project}/databases/(default)/documents/webAi/openGateway`

  async function document(signal, version, until) {
    signal.throwIfAborted()
    const credential = await token()
    signal.throwIfAborted()
    if (typeof credential !== 'string' || !credential.trim()) return null
    const headers = { Authorization: `Bearer ${credential}` }
    const options = { signal, redirect: 'error', method: 'GET', headers }
    let query = ''
    if (version) {
      query = `?updateMask.fieldPaths=blockedUntilMs&currentDocument.updateTime=${encodeURIComponent(version)}`
      options.method = 'PATCH'
      headers['Content-Type'] = 'application/json'
      options.body = JSON.stringify({ fields: { blockedUntilMs: { integerValue: String(until) } } })
    }
    const response = await fetch(url + query, options)
    if (!response.ok) {
      await response.body?.cancel()
      return null
    }
    const { fields, updateTime } = await response.json()
    signal.throwIfAborted()
    const raw = fields?.blockedUntilMs?.integerValue
    if (typeof updateTime !== 'string' || !Number.isFinite(Date.parse(updateTime))) return null
    if (typeof raw !== 'string' || !/^\d+$/.test(raw) || !Number.isSafeInteger(Number(raw)))
      return null
    if (version && (version === updateTime || Number(raw) !== until)) return null
    return { updateTime, until: Number(raw) }
  }

  // Keep a failed cooldown write tied to the exact version that observed it.
  // Later requests can persist the original deadline, never a new ten minutes.
  let current
  function observe(state) {
    if (current?.updateTime !== state.updateTime) current = state
    return current
  }

  function permit(state) {
    const { updateTime: version, until } = state
    let finished = false
    return {
      async finish(status) {
        if (finished) return
        finished = true
        // The caller maps only insufficient_balance to 402. Other failures leave
        // the probe lease in place. Never retry a stale write with a fresh version.
        if (until && now() >= until) return
        if (status === 402) {
          state.pending ??= now() + COOLDOWN_MS
          await bounded(null, (signal) => document(signal, version, state.pending))
        } else if (until && Number.isInteger(status) && status >= 200 && status < 300) {
          await bounded(null, (signal) => document(signal, version, 0))
        }
      },
    }
  }

  return {
    async take(signal) {
      return bounded(signal, async (stop) => {
        const state = await document(stop)
        const time = now()
        if (!state || !Number.isSafeInteger(time) || time < state.until) return null
        const observed = observe(state)
        if (observed.pending) {
          await document(stop, state.updateTime, observed.pending)
          return null
        }
        if (state.until === 0) return permit(observed)
        const lease = await document(stop, state.updateTime, time + PROBE_MS)
        return lease ? permit(observe(lease)) : null
      })
    },
  }
}
