import { randomUUID } from 'node:crypto'
import { addMs, one } from '../../public-api/common.js'
import { addEvent, snapshotAt } from './debate.js'
import { roomById, preparationOf } from './participants.js'
import { refundPair } from './tickets.js'
import { publicFallbackVerdict } from '../../judgment/judgment.js'
import { LEGACY_PUBLIC_ROUND_SECONDS, PUBLIC_ROUND_CHOICES, ROUND_MS } from '../../../shared/contracts/protocol.js'

const provisionalTimeoutMs = 12_000
const legacySchedule = [6, 14, 22].map((offset, index) => [ROUND_MS / 1000, index + 1, offset])
const schedules = [...legacySchedule, ...PUBLIC_ROUND_CHOICES.flatMap(duration =>
  [6, 22, 41].map((offset, index) => [duration, index + 1, offset * duration / LEGACY_PUBLIC_ROUND_SECONDS]))]
const provisionalScheduleSql = schedules.map(row => '(' + row.join(',') + ')').join(',')
const provisionalWindowMs = (Math.max(...schedules.map(([, , offset]) => offset)) + 1) * 1000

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
    if (!result.retry) {
      if (result.verdict?.fallback || ['failed', 'budget_limited'].includes(result.status)) {
        await refundPair(client, job.case_id, now)
      }
      await client.query('DELETE FROM room_budget_hold WHERE case_id=$1', [job.case_id])
    }
    await addEvent(client, room, 'verdict.updated', { attempt: active.attempt, status: result.status }, now)
    return true
  })
}

export async function claimProvisional(db) {
  return db.transaction(async client => {
    const now = await db.now(client)
    const room = await one(client, `
      SELECT c.*, schedule.position FROM debate_case c
      JOIN (VALUES ${provisionalScheduleSql}) AS schedule(seconds, position, offset_seconds)
        ON c.deadline_at=c.started_at+make_interval(secs=>schedule.seconds)
        AND c.started_at<=$1::timestamptz-make_interval(secs=>schedule.offset_seconds)
        AND c.started_at>$1::timestamptz-make_interval(secs=>schedule.offset_seconds+1)
      WHERE c.phase='live' AND c.last_seq>0 AND c.deadline_at>$1 AND c.started_at BETWEEN $2 AND $3
        AND NOT EXISTS (
          SELECT 1 FROM provisional_slot p WHERE p.case_id=c.id AND (
            p.position=schedule.position OR p.through_seq>=c.last_seq OR
            (p.lease_until>$1 AND p.through_seq>coalesce((c.provisional->>'evaluated_through_seq')::integer,0))
          )
        )
      ORDER BY c.started_at, c.id LIMIT 1 FOR UPDATE OF c SKIP LOCKED
    `, [new Date(now), addMs(now, -provisionalWindowMs), addMs(now, -6000)])
    if (!room) return null
    const expires = Math.min(now + provisionalTimeoutMs, room.deadline_at.getTime())
    const slot = await one(client, 'INSERT INTO provisional_slot VALUES ($1,$2,$3,$4) ' +
      'ON CONFLICT DO NOTHING RETURNING position', [room.id, room.position, room.last_seq, new Date(expires)])
    if (!slot) return null
    const prep = await preparationOf(client, room)
    return { caseId: room.id, position: slot.position, snapshot: await snapshotAt(client, room),
      style: prep.judge_style, expires, previousHighlights: room.provisional?.highlighted_seqs ?? [] }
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
