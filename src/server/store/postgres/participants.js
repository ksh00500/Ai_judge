import { addMs, cookieToken, one, requireValue } from '../../public-api/common.js'
import { LEGACY_PUBLIC_ROUND_SECONDS } from '../../../shared/contracts/protocol.js'

export const participantCookie = '__Host-ajv2'

export async function readSession(client, request, now) {
  const id = cookieToken(request, participantCookie)
  if (!id) return null
  if (request.membershipEnabled) {
    const account = await one(client, 'SELECT s.account_id,s.via_email,a.google_sub_hash FROM member_session s ' +
      'JOIN member_account a ON a.id=s.account_id WHERE s.id=$1 AND s.expires_at>$2',
      [id, new Date(now)])
    if (account && (!account.via_email || request.allowEmailSession?.(account.google_sub_hash))) return account.account_id
  }
  // Pre-upgrade cookies can still finish an existing debate, but cannot take a new seat.
  const session = await one(client, 'SELECT id FROM browser_session WHERE id=$1 AND expires_at>$2',
    [id, new Date(now)])
  return session?.id ?? null
}

export async function requireParticipant(client, request, caseId, now) {
  const id = await readSession(client, request, now)
  requireValue(id, 'SESSION_REQUIRED')
  const seat = await one(client, 'SELECT side FROM participant WHERE case_id=$1 AND session_id=$2', [caseId, id])
  requireValue(seat, 'NOT_FOUND')
  return seat.side
}

export async function roomById(client, id, lock = false) {
  return one(client, 'SELECT * FROM debate_case WHERE id=$1' + (lock ? ' FOR UPDATE' : ''), [id])
}

export async function preparationOf(client, room) {
  const row = await one(client, 'SELECT data FROM preparation_revision WHERE case_id=$1 AND revision=$2',
    [room.id, room.revision])
  return row.data
}

export function newPreparation(title, roundSeconds) {
  return { revision: 1, title, round_seconds: roundSeconds, judge_style: 'standard', third_party: null,
    common_text: null, common_revision: 0, confirmed: { A: false, B: false }, ready: { A: false, B: false } }
}

export async function roomView(client, room, side, now) {
  const { opening, ...preparation } = await preparationOf(client, room)
  preparation.round_seconds = room.started_at && room.deadline_at
    ? (room.deadline_at.getTime() - room.started_at.getTime()) / 1000
    : preparation.round_seconds ?? LEGACY_PUBLIC_ROUND_SECONDS
  if (room.phase === 'preparing') {
    preparation.ready = {
      A: Boolean(preparation.ready.A && opening?.A),
      B: Boolean(preparation.ready.B && opening?.B)
    }
  }
  const b = await one(client, "SELECT side FROM participant WHERE case_id=$1 AND side='B'", [room.id])
  const job = room.phase === 'closed'
    ? await one(client, 'SELECT close_id, attempt, status, reason_code, can_retry FROM evaluation_job WHERE case_id=$1',
      [room.id])
    : null
  return {
    case_id: room.id, title: preparation.title, my_side: side, b_joined: Boolean(b), phase: room.phase,
    listed_publicly: room.listed_publicly,
    preparation, my_opening_text: opening?.[side] ?? null,
    server_now: new Date(now), started_at: room.started_at, deadline_at: room.deadline_at,
    last_message_seq: room.last_seq, last_event_id: room.last_event, provisional: room.provisional,
    evaluation: job ? { ...job, review_until: addMs(room.deadline_at, 15000) } : null
  }
}
