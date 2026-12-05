import { randomUUID } from 'node:crypto'
import { expect, fields, iso, positiveInteger, ROUND_MS, textLength, uuid, validText } from '../../shared/contracts/protocol.js'

export function setReady(room, side, body, now, publish, profile) {
  fields(body, ['preparation_revision', 'ready'])
  expect(positiveInteger(body.preparation_revision) && typeof body.ready === 'boolean')
  const current = room.preparation
  expect(current.revision === body.preparation_revision, 'REVISION_CONFLICT')
  if (current.ready[side] === body.ready) return false
  expect(room.phase === 'preparing', 'STATE_CONFLICT')
  current.ready[side] = body.ready
  publish(room, 'preparation.updated', { preparation: current, b_joined: Boolean(room.b) }, now)
  if (room.b && current.ready.A && current.ready.B) {
    room.started = now
    room.deadline = now + ROUND_MS
    room.phase = 'live'
    room.profile = profile
    room.provisionalTicks = []
    publish(room, 'debate.started', { started_at: iso(now), deadline_at: iso(room.deadline) }, now)
  }
  return true
}

export function acceptMessage(store, room, side, body, now, publish) {
  fields(body, ['client_message_id', 'text'])
  expect(uuid(body.client_message_id) && validText(body.text, 2000))
  const previous = store.priorMessage(room.id, side, body.client_message_id)
  if (previous) {
    expect(previous.text === body.text, 'MESSAGE_ID_CONFLICT')
    return { status: 200, body: { ...previous, server_now: iso(now) } }
  }
  expect(room.phase !== 'preparing', 'STATE_CONFLICT')
  expect(room.phase === 'live' && now >= room.started && now < room.deadline, 'DEBATE_CLOSED')
  const existing = store.messages(room.id, 0, room.lastSeq, 200).filter(message => message.author_side === side)
  const total = existing.reduce((sum, message) => sum + textLength(message.text), 0)
  expect(existing.length < 30 && total + textLength(body.text) <= 6000, 'RATE_LIMITED')
  const message = {
    client_message_id: body.client_message_id, seq: ++room.lastSeq, event_id: room.lastEvent + 1,
    author_side: side, text: body.text, accepted_at: iso(now)
  }
  store.insertMessage(room.id, message)
  publish(room, 'message.accepted', message, now)
  store.save(room)
  return { status: 201, body: { ...message, server_now: iso(now) } }
}

export function closeDebate(room, now, publish) {
  if (room.phase !== 'live' || now < room.deadline) return false
  room.phase = 'closed'
  room.evaluation = {
    close_id: randomUUID(), attempt: 1, status: 'queued',
    through: room.lastSeq, preparation_revision: room.preparation.revision
  }
  publish(room, 'debate.closed', {
    close_id: room.evaluation.close_id, last_message_seq: room.lastSeq,
    preparation_revision: room.preparation.revision
  }, now)
  return true
}
