import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { publicFixture, testDatabase } from './public-fixture.js'
import { openDatabase } from '../../src/server/store/postgres/connection.js'

const integration = { skip: !testDatabase && 'requires isolated PostgreSQL', timeout: 20_000 }

test('TC-038–043: durable v2 setup, authorization, cutoff, replay and SSE notifications', integration, async t => {
  const f = await publicFixture()
  t.after(() => f.close())
  const room = await f.room()
  const fresh = openDatabase(testDatabase, { schema: f.schema })
  try {
    const stored = (await fresh.query('SELECT create_title FROM debate_case WHERE id=$1',[room.caseId])).rows[0]
    assert.equal(stored.create_title, '피자 마지막 조각')
  } finally { await fresh.close() }
  const outsider = f.browser()
  assert.equal((await outsider.send(room.base)).status, 401)
  await outsider.send('/session', { method:'POST' })
  assert.equal((await outsider.send(room.base)).status, 404)
  const prep = await room.a.send(room.base + '/preparation', { method:'PATCH',
    body:{expected_revision:1, common_text:'남은 피자는 한 조각이에요.'} })
  assert.equal(prep.status, 200)
  assert.equal(prep.data.preparation.revision, 2)
  assert.equal((await room.b.send(room.base+'/readiness/me', {method:'PUT',
    body:{preparation_revision:1,ready:true,opening_text:'기존 준비 내용에 동의해요.'}})).status, 409)
  const common = prep.data.preparation.common_revision
  for (const user of [room.a,room.b]) {
    assert.equal((await user.send(room.base+'/common-confirmation/me',{method:'PUT',
      body:{common_revision:common,confirmed:true}})).status, 200)
  }
  const openingA = '한 조각은 먼저 양보했어요.'
  assert.equal((await room.a.send(room.base+'/readiness/me', {method:'PUT',
    body:{preparation_revision:2,ready:true}})).status, 400)
  const waiting = await room.a.send(room.base+'/readiness/me', {method:'PUT',
    body:{preparation_revision:2,ready:true,opening_text:openingA}})
  assert.equal(waiting.data.phase, 'preparing')
  assert.equal(waiting.data.deadline_at, null)
  assert.ok(!JSON.stringify((await room.b.send(room.base)).data).includes(openingA))
  assert.deepEqual((await room.b.send(room.base+'/messages')).data.items, [])
  f.setTime(f.now()+12_000)
  const starts = await room.ready(2, [openingA, '남은 한 조각은 같이 나눠요.'])
  const live = (await room.a.send(room.base)).data
  assert.equal(starts, f.now())
  assert.equal(Date.parse(live.deadline_at) - starts, 60_000)
  assert.deepEqual((await room.b.send(room.base+'/messages')).data.items.map(item => item.author_side), ['A', 'B'])
  f.setTime(starts+59_900)
  const key = randomUUID()
  assert.equal((await room.send(room.a,'상자에 한 조각 남았어요.',key)).status,201)
  const stream = await room.b.send(room.base+'/events?after=0',{raw:true})
  assert.equal(stream.status, 200)
  let received = ''
  for await (const piece of stream.response) {
    received += piece
    if (received.includes('message.accepted')) { stream.response.destroy(); break }
  }
  assert.match(received, /"seq":1/)
  assert.ok(!received.includes('상자에 한 조각 남았어요.'))
  f.setTime(starts+60_000)
  const closed = await room.send(room.b,'새 요청이에요.')
  assert.equal(closed.status,409)
  assert.equal(closed.data.code,'DEBATE_CLOSED')
  const recovered = await room.send(room.a,'상자에 한 조각 남았어요.',key)
  assert.equal(recovered.status,200)
  assert.equal(recovered.data.seq,3)
  await f.worker.tick({wait:true})
  const records = await room.b.send(room.base + '/messages?after_seq=0&through_seq=3')
  assert.deepEqual(records.data.items.map(item => item.seq),[1, 2, 3])
  assert.equal((await f.db.query('SELECT count(*)::int AS n FROM close_snapshot')).rows[0].n,1)
  assert.equal((await room.a.send('/session/logout',{method:'POST'})).status,204)
  assert.equal((await room.a.send(room.base)).status,401)
})
