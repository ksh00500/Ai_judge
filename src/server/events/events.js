import { countParam, expect, iso } from '../../shared/contracts/protocol.js'
import { sideOf } from '../session/session.js'

export function createPublisher(store, retention) {
  return (room, type, data, now) => {
    store.insertEvent(room.id, { id: ++room.lastEvent, type, data: { ...data, server_now: iso(now) } }, retention)
  }
}

export function messagePage(store, room, params) {
  const after = countParam(params, 'after_seq', 0)
  const through = countParam(params, 'through_seq')
  const limit = countParam(params, 'limit', 50)
  expect(after <= through && through <= room.lastSeq && limit >= 1 && limit <= 100)
  const results = store.messages(room.id, after, through, limit + 1)
  const items = results.slice(0, limit)
  return { items, next_after_seq: results.length > limit ? items.at(-1).seq : null }
}

export function openEventStream({ request, response, store, sessions, room, session, params, clock }) {
  let cursor = request.headers['last-event-id'] !== undefined
    ? countParam(new URLSearchParams({ cursor: request.headers['last-event-id'] }), 'cursor')
    : countParam(params, 'after', room.lastEvent)
  response.writeHead(200, {
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Accel-Buffering': 'no'
  })
  response.write(': connected\n\n')
  let lastPing = clock()
  function pump() {
    if (response.writableEnded || response.destroyed) return
    const latest = store.case(room.id)
    if (!sessions.valid(session) || !sideOf(latest, session)) return response.end()
    const first = store.firstEvent(room.id)
    if (cursor > latest.lastEvent || (first !== null && cursor < first - 1)) {
      response.end('event: resync_required\ndata: {}\n\n')
      return
    }
    if (response.writableNeedDrain) return
    for (const event of store.events(room.id, cursor)) {
      cursor = event.id
      const ready = response.write('id: ' + event.id + '\nevent: ' + event.type +
        '\ndata: ' + JSON.stringify(event.data) + '\n\n')
      if (!ready) break
    }
    const now = clock()
    if (now - lastPing >= 10_000 && !response.writableNeedDrain) {
      lastPing = now
      response.write(': ping\n\n')
    }
  }
  const timer = setInterval(pump, 30)
  response.once('close', () => clearInterval(timer))
  pump()
  return reason => {
    clearInterval(timer)
    if (response.destroyed || response.writableEnded) return
    if (reason === 'signed_out') response.end('event: session.revoked\ndata: {}\n\n')
    else response.end()
  }
}
