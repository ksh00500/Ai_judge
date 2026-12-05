import { randomUUID } from 'node:crypto'
import { addMs, one } from '../../public-api/common.js'
import { addEvent, snapshotAt } from './debate.js'
import { roomById, preparationOf } from './participants.js'
import { publicFallbackVerdict } from '../../judgment/judgment.js'
import { PUBLIC_ROUND_MS } from '../../../shared/contracts/protocol.js'

const provisionalTimeoutMs = 12_000

export async function claimFinal(db) {
  return db.transaction(async client => {
    const now = await db.now(client)
    const job = await one(client, "SELECT j.*,s.data FROM evaluation_job j JOIN close_snapshot s ON s.id=j.close_id " +
      "WHERE j.status='queued' OR (j.status='running' AND j.lease_until <= $1) " +
      'ORDER BY s.closed_at,j.case_id LIMIT 1 FOR UPDATE OF j SKIP LOCKED', [new Date(now)])
    if (!job) return null
    job.lease_token = randomUUID()
    job.processing_until ??= addMs(now, 35_000)
    await client.query("UPDATE evaluation_job SET status='running',processing_until=$2,lease_token=$3,lease_until=$4 WHERE case_id=$1",
      [job.case_id, job.processing_until, job.lease_token, addMs(now, 17_000)])
    const room = await roomById(client, job.case_id)
    const prep = await preparationOf(client, room)
    return { ...job, style: prep.judge_style }
  })
}

export async function takeFinalSlot(db, job) {
  return db.transaction(async client => {
    const now = await db.now(client)
    const slot = await one(client, "UPDATE evaluation_job SET slots=slots+1,lease_until=$3 " +
      "WHERE case_id=$1 AND lease_token=$2 AND status='running' AND slots<2 AND lease_until>$4 " +
      'AND processing_until>$4 RETURNING slots',
    [job.case_id, job.lease_token, addMs(now, 17_000), new Date(now)])
    return slot?.slots ?? null
  })
}

export async function finishFinal(db, job, result) {
  return db.transaction(async client => {
    const room = await roomById(client, job.case_id, true)
    if (!room) return false
    const now = await db.now(client)
    const active = await one(client, "SELECT * FROM evaluation_job WHERE case_id=$1 AND status='running' " +
      'AND lease_token=$2 AND lease_until>$3 FOR UPDATE', [job.case_id, job.lease_token, new Date(now)])
    if (!active) return false
    if (result.verdict && !result.verdict.fallback && active.processing_until.getTime() < now) {
      const reason = 'provider_unavailable'
      result = { status: 'completed', reason, verdict: publicFallbackVerdict(job, reason) }
    }
    await client.query('UPDATE evaluation_job SET status=$2,reason_code=$3,can_retry=$4,verdict=$5,lease_token=NULL,lease_until=NULL ' +
      'WHERE case_id=$1', [job.case_id, result.status, result.reason ?? null, Boolean(result.retry), result.verdict ?? null])
    await addEvent(client, room, 'verdict.updated', { attempt: active.attempt, status: result.status }, now)
    return true
  })
}

export async function claimProvisional(db) {
  return db.transaction(async client => {
    const now = await db.now(client)
    const { rows } = await client.query("SELECT * FROM debate_case WHERE phase='live' AND last_seq>0 " +
      "AND started_at BETWEEN $1 AND $2 AND (NOT EXISTS (SELECT 1 FROM provisional_slot p " +
      "WHERE p.case_id=debate_case.id AND p.lease_until>$3 " +
      "AND p.through_seq>coalesce((debate_case.provisional->>'evaluated_through_seq')::integer,0))) " +
      "AND NOT EXISTS (SELECT 1 FROM provisional_slot p " +
      "WHERE p.case_id=debate_case.id AND p.through_seq>=debate_case.last_seq) ORDER BY started_at LIMIT 32 FOR UPDATE SKIP LOCKED",
    [addMs(now, -42_000), addMs(now, -6000), new Date(now)])
    for (const room of rows) {
      const elapsed = now - room.started_at.getTime()
      const duration = room.deadline_at.getTime() - room.started_at.getTime()
      const times = duration >= PUBLIC_ROUND_MS ? [6000, 22000, 41000] : [6000, 14000, 22000]
      const index = times.findIndex(time => elapsed >= time && elapsed < time + 1000)
      if (index < 0) continue
      const expires = Math.min(now + provisionalTimeoutMs, room.deadline_at.getTime())
      const slot = await one(client, 'INSERT INTO provisional_slot VALUES ($1,$2,$3,$4) ' +
        'ON CONFLICT DO NOTHING RETURNING position', [room.id, index + 1, room.last_seq, new Date(expires)])
      if (!slot) continue
      const prep = await preparationOf(client, room)
      return { caseId: room.id, position: slot.position, snapshot: await snapshotAt(client, room),
        style: prep.judge_style, expires, previousHighlights: room.provisional?.highlighted_seqs ?? [] }
    }
    return null
  })
}

export async function finishProvisional(db, entry, provisional) {
  return db.transaction(async client => {
    const room = await roomById(client, entry.caseId, true)
    const now = await db.now(client)
    const through = provisional.evaluated_through_seq
    if (!room || room.phase !== 'live' || now >= room.deadline_at.getTime() || now >= entry.expires ||
        through <= (room.provisional?.evaluated_through_seq ?? 0)) return false
    await client.query('UPDATE debate_case SET provisional=$2 WHERE id=$1', [room.id, provisional])
    await addEvent(client, room, 'judgment.provisional', { evaluated_through_seq: through }, now)
    return true
  })
}
