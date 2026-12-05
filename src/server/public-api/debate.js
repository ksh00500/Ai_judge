import { fields, isText, isUuid, one, reply, requireValue } from './common.js'
import { roomById, requireParticipant } from '../store/postgres/participants.js'
import { appendMessage } from '../store/postgres/debate.js'

function integer(value) {
  requireValue(typeof value === 'string' && /^\d{1,10}$/.test(value) && Number(value) <= 2_147_483_647)
  return Number(value)
}

export async function caseMessages(ctx) {
  const { client, caseId, request, method, params, input } = ctx
  const room = await roomById(client, caseId, method === 'POST')
  requireValue(room, 'NOT_FOUND')
  const now = await ctx.now()
  const side = await requireParticipant(client, request, caseId, now)
  if (method === 'GET') {
    const after = integer(params.get('after_seq') ?? '0')
    const through = integer(params.get('through_seq') ?? String(room.last_seq))
    const limit = integer(params.get('limit') ?? '50')
    requireValue(through <= room.last_seq && after <= through && limit >= 1 && limit <= 100)
    const { rows } = await client.query('SELECT client_message_id,seq,event_id,author_side,text,accepted_at ' +
      'FROM debate_message WHERE case_id=$1 AND seq>$2 AND seq<=$3 ORDER BY seq LIMIT $4',
    [caseId, after, through, limit + 1])
    const items = rows.slice(0, limit)
    return reply(200, { items, next_after_seq: rows.length > limit ? items.at(-1).seq : null, through_seq: through })
  }
  fields(input, ['client_message_id', 'text'])
  requireValue(isUuid(input.client_message_id) && isText(input.text, 2000))
  const prior = await one(client, 'SELECT client_message_id,seq,event_id,author_side,text,accepted_at FROM debate_message ' +
    'WHERE case_id=$1 AND author_side=$2 AND client_message_id=$3', [caseId, side, input.client_message_id])
  if (prior) {
    requireValue(prior.text === input.text, 'MESSAGE_ID_CONFLICT')
    return reply(200, { ...prior, server_now: new Date(now) })
  }
  requireValue(room.phase === 'live' && now >= room.started_at.getTime() && now < room.deadline_at.getTime(), 'DEBATE_CLOSED')
  const { n, chars } = await one(client, 'SELECT count(*)::int AS n, coalesce(sum(char_length(text)),0)::int AS chars ' +
    'FROM debate_message WHERE case_id=$1 AND author_side=$2', [caseId, side])
  requireValue(n < 30 && chars + Array.from(input.text).length <= 6000, 'RATE_LIMITED')
  const data = await appendMessage(client, room, side, input.client_message_id, input.text, now)
  return reply(201, { ...data, server_now: new Date(now) })
}
