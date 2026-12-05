import { addMs, digestToken, fields, isToken, one, randomToken, reply, requireValue, sessionCookie } from './common.js'
import { requireParticipant, roomById } from '../store/postgres/participants.js'
import { readPublication } from '../store/postgres/publication.js'
import { recoveryCookie } from '../store/postgres/moderation.js'

export async function recoveryRoute(ctx) {
  const { client, caseId, tail, input, request } = ctx
  const room = await roomById(client, caseId, true)
  requireValue(room, 'NOT_FOUND')
  const now = await ctx.now()
  if (tail.endsWith('/issue')) {
    fields(input, [], ['long_term'])
    requireValue(input.long_term === undefined || typeof input.long_term === 'boolean')
    const side = await requireParticipant(client, request, caseId, now)
    const publication = await readPublication(client, caseId)
    requireValue(publication, 'STATE_CONFLICT')
    const recovery = randomToken()
    const expiry = addMs(now, 600_000)
    if (input.long_term) {
      requireValue(['awaiting_consent','published'].includes(publication.status), 'STATE_CONFLICT')
      await client.query('INSERT INTO publication_withdrawal_key (case_id,side,pending_hash,pending_until) VALUES ($1,$2,$3,$4) ' +
        'ON CONFLICT(case_id,side) DO UPDATE SET pending_hash=EXCLUDED.pending_hash,pending_until=EXCLUDED.pending_until',
      [caseId, side, digestToken(recovery), expiry])
      return reply(201, { recovery_code: recovery, confirm_by: expiry })
    }
    await client.query('INSERT INTO recovery_code VALUES ($1,$2,$3,$4,NULL) ON CONFLICT(case_id,side) ' +
      'DO UPDATE SET token_hash=EXCLUDED.token_hash,expires_at=EXCLUDED.expires_at,consumed_at=NULL',
    [caseId, side, digestToken(recovery), expiry])
    return reply(201, { recovery_code: recovery, expires_at: expiry })
  }
  fields(input, ['recovery_code'])
  requireValue(isToken(input.recovery_code), 'NOT_FOUND')
  const hash = digestToken(input.recovery_code)
  if (tail.endsWith('/confirm')) {
    const side = await requireParticipant(client, request, caseId, now)
    const confirmed = await one(client, 'UPDATE publication_withdrawal_key ' +
      'SET confirmed_hash=pending_hash,pending_hash=NULL,pending_until=NULL ' +
      'WHERE case_id=$1 AND side=$2 AND pending_hash=$3 AND pending_until>$4 RETURNING side',
    [caseId, side, hash, new Date(now)])
    const alreadyConfirmed = confirmed ?? await one(client,
      'SELECT side FROM publication_withdrawal_key WHERE case_id=$1 AND side=$2 AND confirmed_hash=$3', [caseId, side, hash])
    requireValue(alreadyConfirmed, 'NOT_FOUND')
    return reply(204)
  }
  const temporary = await one(client, 'UPDATE recovery_code SET consumed_at=$3 WHERE case_id=$1 AND token_hash=$2 ' +
    'AND expires_at>$3 AND consumed_at IS NULL RETURNING side', [caseId, hash, new Date(now)])
  const row = temporary ?? await one(client, "SELECT k.side FROM publication_withdrawal_key k JOIN publication_state p " +
    "ON p.case_id=k.case_id WHERE k.case_id=$1 AND k.confirmed_hash=$2 AND p.status='published'", [caseId, hash])
  requireValue(row, 'NOT_FOUND')
  const token = randomToken()
  const expiry = addMs(now, 3_600_000)
  await client.query('INSERT INTO recovery_grant VALUES ($1,$2,$3,$4)', [digestToken(token), caseId, row.side, expiry])
  return reply(200, { expires_at: expiry, scope: 'publication_withdrawal' },
    { 'Set-Cookie': sessionCookie(recoveryCookie, token, 3600) })
}
