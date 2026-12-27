import { fields, isUuid, one, positiveInt, reply, requireValue, addMs } from './common.js'
import { requireParticipant, roomById } from '../store/postgres/participants.js'
import { addEvent } from '../store/postgres/debate.js'

export function verdictPayload(job, room, now) {
  if (!job) return { evaluation: null, verdict: null }
  const review = addMs(room.deadline_at, 15_000)
  const { close_id, attempt, status, can_retry, reason_code } = job
  return { evaluation: { close_id, attempt, status, can_retry, reason_code, review_until: review },
    verdict: now >= review.getTime() ? job.verdict : null }
}

export async function caseVerdict(ctx) {
  const { client, caseId, request, method, input, ref } = ctx
  const room = await roomById(client, caseId, method === 'POST')
  requireValue(room, 'NOT_FOUND')
  const now = await ctx.now()
  await requireParticipant(client, request, caseId, now)
  const job = await one(client, 'SELECT * FROM evaluation_job WHERE case_id=$1' + (method === 'POST' ? ' FOR UPDATE' : ''),
    [caseId])
  const payload = verdictPayload(job, room, now)
  if (ref) {
    requireValue(payload.verdict, 'NOT_FOUND')
    const cited = payload.verdict.decisive?.ref_id === ref ||
      payload.verdict.issues.some(issue => issue.ref_ids.includes(ref))
    requireValue(cited, 'NOT_FOUND')
    const snapshot = await one(client, 'SELECT data FROM close_snapshot WHERE id=$1', [job.close_id])
    const source = snapshot.data.evidence.find(item => item.ref_id === ref)
    requireValue(source, 'NOT_FOUND')
    return reply(200, source)
  }
  if (method === 'GET') return reply(200, payload)
  fields(input, ['close_id', 'failed_attempt', 'request_id'])
  requireValue(isUuid(input.close_id) && isUuid(input.request_id) && positiveInt(input.failed_attempt))
  requireValue(job && input.close_id === job.close_id, 'RETRY_UNAVAILABLE')
  if (input.failed_attempt === 1 && job.attempt === 2) return reply(200, payload)
  requireValue(job.attempt === 1 && job.attempt === input.failed_attempt && job.status === 'failed' &&
    job.can_retry, 'RETRY_UNAVAILABLE')
  const updated = await one(client, "UPDATE evaluation_job SET status='queued',attempt=2,slots=0,can_retry=false," +
    'reason_code=NULL,processing_until=NULL,lease_token=NULL,lease_until=NULL WHERE case_id=$1 RETURNING *', [caseId])
  await addEvent(client, room, 'verdict.updated', { attempt: 2, status: 'queued' }, now)
  return reply(202, verdictPayload(updated, room, now))
}
