import { RequestError } from '../../shared/contracts/protocol.js'

export const REQUEST_WINDOW_MS = 60_000
export const requestLimitPolicies = {
  session: { total: 600, peer: 120 },
  api: { total: 3600, peer: 600 },
  'case-create': { total: 120, peer: 30, session: 6 },
  'member-code': { total: 240, peer: 36, session: 12 },
  invite: { total: 240, peer: 60, session: 10 },
  join: { total: 360, peer: 90, session: 12 }
}

export function createRequestLimits(clock) {
  const counts = new Map()
  let resetAt = 0

  return function check(action, peer, session) {
    const now = clock()
    if (now >= resetAt) {
      counts.clear()
      resetAt = now + REQUEST_WINDOW_MS
    }
    const policy = requestLimitPolicies[action]
    const buckets = [[action, policy.total], [action + ':peer:' + peer, policy.peer]]
    if (session) buckets.push([action + ':session:' + session, policy.session])

    if (buckets.some(([key, max]) => (counts.get(key) ?? 0) >= max)) {
      const error = new RequestError('REQUEST_RATE_LIMITED')
      error.retryAfter = Math.ceil((resetAt - now) / 1000)
      throw error
    }
    for (const [key] of buckets) counts.set(key, (counts.get(key) ?? 0) + 1)
  }
}
