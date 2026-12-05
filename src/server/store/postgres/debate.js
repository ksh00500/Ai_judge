import { randomUUID } from 'node:crypto'
import { one } from '../../public-api/common.js'
import { preparationOf } from './participants.js'
import { evidenceSnapshot } from '../../judgment/judgment.js'

export async function addEvent(client, room, name, data, now) {
  const updated = await one(client, 'UPDATE debate_case SET last_event=last_event+1 WHERE id=$1 RETURNING last_event',
    [room.id])
  room.last_event = updated.last_event
  await client.query('INSERT INTO case_event VALUES ($1,$2,$3,$4,$5)',
    [room.id, room.last_event, name, data, new Date(now)])
  await client.query('DELETE FROM case_event WHERE case_id=$1 AND (event_id<=$2 OR occurred_at<$3)',
    [room.id, room.last_event - 1000, new Date(now - 86_400_000)])
  return room.last_event
}

export async function appendMessage(client, room, side, messageId, text, now) {
  const seq = room.last_seq + 1
  const event = await addEvent(client, room, 'message.accepted', { seq }, now)
  const message = await one(client, 'INSERT INTO debate_message VALUES ($1,$2,$3,$4,$5,$6,$7) ' +
    'RETURNING client_message_id,seq,event_id,author_side,text,accepted_at',
  [room.id, seq, event, side, messageId, text, new Date(now)])
  await client.query('UPDATE debate_case SET last_seq=$2 WHERE id=$1', [room.id, seq])
  room.last_seq = seq
  return message
}

export async function snapshotAt(client, room) {
  const { rows } = await client.query('SELECT * FROM debate_message WHERE case_id=$1 AND seq<=$2 ORDER BY seq',
    [room.id, room.last_seq])
  const preparation = await preparationOf(client, room)
  return evidenceSnapshot({ messages: () => rows }, { id: room.id, title: preparation.title, preparation }, room.last_seq)
}

export async function closeDue(db) {
  return db.transaction(async client => {
    const now = await db.now(client)
    const { rows } = await client.query("SELECT * FROM debate_case WHERE phase='live' AND deadline_at<=$1 " +
      'ORDER BY deadline_at LIMIT 16 FOR UPDATE SKIP LOCKED', [new Date(now)])
    for (const room of rows) {
      const id = randomUUID()
      const snapshot = await snapshotAt(client, room)
      await client.query("UPDATE debate_case SET phase='closed' WHERE id=$1", [room.id])
      await client.query('INSERT INTO close_snapshot VALUES ($1,$2,$3,$4,$5,$6,$7)',
        [id, room.id, room.revision, room.last_seq, room.deadline_at, new Date(now), snapshot])
      await client.query('INSERT INTO evaluation_job (case_id,close_id) VALUES ($1,$2)', [room.id, id])
      await addEvent(client, room, 'debate.closed', {
        close_id: id, preparation_revision: room.revision, last_message_seq: room.last_seq
      }, now)
    }
    return rows.length
  })
}
