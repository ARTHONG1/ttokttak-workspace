/** One pool per gateway. Only enable routes approved for these independent accounts.
 * Set HOONIFY_ENABLED=1 and list approved tools in HOONIFY_ROUTES (comma-separated
 * record, pumui, rename, quiz). Inject HOONIFY_API_KEYS from Secret Manager only.
 * HOONIFY_GATEWAYS must bound concurrent processes, including rollout overlap.
 * HOONIFY_MAX_IN_FLIGHT is per account across that many processes. This is static
 * partitioning, not a shared lock: cooldowns and ramp-up are local to each gateway.
 * Missing or invalid configuration leaves the original Bedrock chain in place. */
export function createHoonifyPool(env, now) {
  const accounts = (env.HOONIFY_API_KEYS ?? '').split(',').map((value) => value.trim())
  const routes = new Set((env.HOONIFY_ROUTES ?? '').split(',').map((route) => route.trim()))
  const gateways = Number(env.HOONIFY_GATEWAYS ?? (env.K_SERVICE ? 0 : 1))
  const max = Number(env.HOONIFY_MAX_IN_FLIGHT ?? 16)
  if (
    env.HOONIFY_ENABLED !== '1' ||
    // Keep the five-key version usable during the switch to seven accounts.
    ![5, 7].includes(accounts.length) ||
    new Set(accounts).size !== accounts.length ||
    accounts.some((key) => !key || /\s/.test(key)) ||
    !Number.isInteger(gateways) ||
    gateways < 1 ||
    !Number.isInteger(max) ||
    max < gateways ||
    max > 16
  )
    return null

  const ceiling = Math.floor(max / gateways)
  const slots = accounts.map((key, index) => ({
    key,
    index: index + 1,
    used: 0,
    until: 0,
    streak: 0,
    limit: Math.min(ceiling, Math.max(1, Math.floor(4 / gateways))),
  }))
  let cursor = 0

  // Claim synchronously, before any await. Rotate ties, not requests already in flight.
  function take(tried) {
    // PRIVACY.md limits the same request to five accounts, even in a larger pool.
    if (tried.size >= 5) return null
    const time = now()
    let best,
      room = 0
    for (let offset = 0; offset < slots.length; offset++) {
      const slot = slots[(cursor + offset) % slots.length]
      // Compare spare fractions so a warmed-up key cannot monopolize serial requests.
      const free = (slot.limit - slot.used) / slot.limit
      if (free > room && slot.until <= time && !tried.has(slot.index)) {
        best = slot
        room = free
      }
    }
    if (!best) return null
    cursor = best.index % slots.length
    tried.add(best.index)
    best.used++
    return best
  }

  function release(slot, result) {
    const full = slot.used >= slot.limit
    slot.used--
    if (!result || result.refused) return // cancellation or request-specific refusal
    const { text, status, retryAfter } = result
    const time = now()
    if (text) {
      if (full && slot.until <= time && slot.limit < ceiling && ++slot.streak >= slot.limit) {
        slot.limit++
        slot.streak = 0
      }
      return
    }
    slot.streak = 0
    let rest = retryAfter
    if ([401, 402, 403].includes(status)) rest = Math.max(rest, 600_000)
    if (status === 429) {
      slot.limit = Math.max(1, Math.floor(slot.limit / 2))
      rest = Math.max(rest, 10_000)
    }
    slot.until = Math.max(slot.until, time + rest)
  }
  return { routes, take, release }
}
