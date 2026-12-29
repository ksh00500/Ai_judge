import { digestToken, PublicError } from '../../public-api/common.js'
import { REQUEST_WINDOW_MS, requestLimitPolicies } from '../../session/request-limits.js'
import { readSession } from './participants.js'

const emailPolicies = {
  'email-send': { total: 30, peer: 8 },
  'email-auth': { total: 240, peer: 40 }
}

function bucketsFor(action, peer, subject, window) {
  const policy = emailPolicies[action] ?? requestLimitPolicies[action]
  const buckets = [[action, policy.total], [action + ':peer:' + digestToken(window + ':' + peer), policy.peer]]
  if (subject) buckets.push([action + ':subject:' + digestToken(window + ':' + subject), policy.session])
  return buckets
}

export function createPublicRequestLimits(db) {
  return async function checkLimits(actions, peer, request) {
    const retryAfter = await db.transaction(async client => {
      // Coordinate the short counter transaction across web processes. Read time after
      // acquiring the lock so requests queued at a window boundary use the new window.
      await client.query('SELECT pg_advisory_xact_lock(hashtext($1), hashtext($2))',
        ['ai-judge-public-rate-limit', db.schema])
      const now = await db.now(client)
      const window = Math.floor(now / REQUEST_WINDOW_MS) * REQUEST_WINDOW_MS
      await client.query('DELETE FROM public_request_limit WHERE window_start < $1', [window])

      for (const [action, caseId] of actions) {
        const subject = ['case-create', 'member-code'].includes(action) ? await readSession(client, request, now) : caseId
        const buckets = bucketsFor(action, peer, subject, window)
        const keys = buckets.map(([key]) => key)
        const { rows } = await client.query(
          'SELECT bucket, hits FROM public_request_limit WHERE window_start = $1 AND bucket = ANY($2::text[])',
          [window, keys])
        const hits = new Map(rows.map(row => [row.bucket, row.hits]))
        if (buckets.some(([key, maximum]) => (hits.get(key) ?? 0) >= maximum)) {
          // Earlier limits, including the general API quota, count this rejected attempt.
          return Math.ceil((window + REQUEST_WINDOW_MS - now) / 1000)
        }
        await client.query(
          'INSERT INTO public_request_limit (bucket, window_start, hits) ' +
          'SELECT key, $1, 1 FROM unnest($2::text[]) AS keys(key) ' +
          'ON CONFLICT (bucket, window_start) DO UPDATE SET hits = public_request_limit.hits + 1',
          [window, keys])
      }
      return null
    })
    if (retryAfter !== null) throw new PublicError('RATE_LIMITED', retryAfter)
  }
}
