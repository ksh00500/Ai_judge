import test from 'node:test'
import assert from 'node:assert/strict'
import { fixture } from '../bootstrap/https-fixture.js'

test('TC-008: stale cursor requests a resync and history remains ordered', async t => {
  const f = await fixture({ eventRetention: 2 })
  t.after(f.app.close)
  const r = await f.room()
  const start = await r.ready()
  await r.send(r.a, '첫 문장')
  await r.send(r.b, '첫 반박')
  await r.send(r.a, '둘째 문장')
  const stale = await r.a(r.path + '/events?after=0')
  assert.equal(stale.status, 200)
  assert.match(stale.body, /event: resync_required/)
  const snapshot = await r.view()
  assert.equal(snapshot.deadline_at, start.deadline_at)
  const last = snapshot.last_message_seq
  const first = (await r.a(r.path + '/messages?through_seq=' + last + '&limit=1')).body
  assert.deepEqual(first.items.map(item => item.seq), [1])
  const next = (await r.a(r.path + '/messages?after_seq=' + first.next_after_seq + '&through_seq=' + last)).body
  assert.deepEqual(next.items.map(item => item.seq), [2, 3])
  assert.equal(next.next_after_seq, null)
})
