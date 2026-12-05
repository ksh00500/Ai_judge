import { requireValue } from './common.js'
import { requireParticipant, roomById } from '../store/postgres/participants.js'

export async function openPublicEvents({ db, request, response, params, caseId }) {
  const key = request.headers['last-event-id'] || params.get('after') || '0'
  requireValue(typeof key === 'string' && /^\d{1,10}$/.test(key))
  let latest = Number(key)
  const now = await db.now()
  const room = await roomById(db, caseId)
  requireValue(room, 'NOT_FOUND')
  await requireParticipant(db, request, caseId, now)
  response.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-store',
    'X-Accel-Buffering': 'no' })
  response.write(': ready\n\n')
  let stopped = false
  let timer
  let lastPing = Date.now()
  function stop() {
    stopped = true
    clearTimeout(timer)
    response.end()
  }
  response.once('close', stop)
  async function poll() {
    if (stopped) return
    try {
      const state = await db.transaction(async client => {
        const time = await db.now(client)
        await requireParticipant(client, request, caseId, time)
        const current = await roomById(client, caseId)
        const { rows } = await client.query('SELECT * FROM case_event WHERE case_id=$1 AND event_id>$2 ' +
          'AND occurred_at>=$3 ORDER BY event_id LIMIT 100', [caseId, latest, new Date(time - 86_400_000)])
        return { time, current, rows }
      })
      if (stopped) return
      const { time, current, rows } = state
      if (!current || latest > current.last_event ||
          (latest < current.last_event && rows[0]?.event_id !== latest + 1)) {
        response.write('event: resync_required\ndata: ' + JSON.stringify({
          server_now: new Date(time), reason: 'cursor_unavailable'
        }) + '\n\n')
        stop()
        return
      }
      for (const row of rows) {
        const next = 'id: ' + row.event_id + '\nevent: ' + row.name + '\ndata: ' +
          JSON.stringify({ ...row.data, server_now: new Date(time) }) + '\n\n'
        latest = row.event_id
        if (!response.write(next)) {
          response.once('drain', () => { if (!stopped) void poll() })
          return
        }
      }
      if (Date.now() - lastPing > 12_000) {
        response.write(': heartbeat\n\n')
        lastPing = Date.now()
      }
    } catch {
      stop()
      return
    }
    timer = setTimeout(poll, 150)
  }
  void poll()
}
