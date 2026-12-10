import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { publicFixture, testDatabase } from '../bootstrap/public-fixture.js'
import { claimProvisional } from '../../src/server/store/postgres/jobs.js'

const options = { skip: !testDatabase && 'requires isolated PostgreSQL', timeout: 20_000 }
const ready = (room, browser, revision) => browser.send(room.base + '/readiness/me', {
  method: 'PUT', body: { preparation_revision: revision, ready: true, opening_text: '이 시간으로 공방을 시작할게요.' }
})
const duration = response => Date.parse(response.data.deadline_at) - Date.parse(response.data.started_at)

test('new rooms default to three minutes and spread the existing three review slots over the round', options, async t => {
  const f = await publicFixture()
  t.after(() => f.close())
  const room = await f.room('기본 공방 시간', null)
  assert.equal((await room.a.send(room.base)).data.preparation.round_seconds, 180)
  assert.equal((await ready(room, room.a, 1)).data.deadline_at, null)
  const starts = await room.ready()
  assert.equal(duration(await room.a.send(room.base)), 180_000)
  assert.equal(duration(await room.b.send(room.base)), 180_000)

  f.setTime(starts + 17_999)
  assert.equal(await claimProvisional(f.db), null)
  for (const [index, elapsed] of [18_000, 66_000, 123_000].entries()) {
    f.setTime(starts + elapsed)
    assert.equal((await room.send(room.a, '공방 중 추가 의견 ' + index)).status, 201)
    const slot = await claimProvisional(f.db)
    assert.equal(slot?.caseId, room.caseId)
    assert.equal(slot.position, index + 1)
    assert.equal(await claimProvisional(f.db), null)
  }
  f.setTime(starts + 179_999)
  assert.equal((await room.send(room.b, '아직 이 의견은 접수할 수 있어요.')).status, 201)
  assert.equal(await claimProvisional(f.db), null)
  f.setTime(starts + 180_000)
  assert.equal((await room.send(room.b, '이미 마감된 새 의견입니다.')).data.code, 'DEBATE_CLOSED')
})

test('only a host can change the duration before start, and create retries keep the original input', options, async t => {
  const f = await publicFixture()
  t.after(() => f.close())
  const a = f.browser()
  const b = f.browser()
  await a.send('/session', { method: 'POST' })
  await b.send('/session', { method: 'POST' })
  const body = { create_id: randomUUID(), title: '공방 시간 선택', listed_publicly: true, round_seconds: 120 }
  assert.equal((await a.send('/cases', { method: 'POST', body: { ...body, round_seconds: null } })).status, 400)
  const result = await a.send('/cases', { method: 'POST', body })
  assert.equal(result.status, 201)
  const room = { base: '/c/' + result.data.case_id }
  assert.equal((await b.send(room.base + '/join-public', { method: 'POST' })).data.preparation.round_seconds, 120)
  const patch = (browser, seconds) => browser.send(room.base + '/preparation', {
    method: 'PATCH', body: { expected_revision: 1, round_seconds: seconds }
  })
  assert.equal((await patch(b, 300)).status, 403)
  assert.equal((await patch(a, 360)).status, 400)
  assert.equal((await ready(room, b, 1)).data.preparation.ready.B, true)
  const changed = await patch(a, 300)
  assert.deepEqual(changed.data.preparation.ready, { A: false, B: false })
  assert.equal(changed.data.preparation.revision, 2)
  assert.equal((await ready(room, b, 1)).data.code, 'REVISION_CONFLICT')
  const replay = await a.send('/cases', { method: 'POST', body })
  assert.equal(replay.status, 200)
  assert.equal(replay.data.preparation.round_seconds, 300)
  assert.equal((await a.send('/cases', { method: 'POST', body: { ...body, round_seconds: 300 } })).status, 409)
  assert.equal((await ready(room, a, 2)).data.phase, 'preparing')
  assert.equal(duration(await ready(room, b, 2)), 300_000)
  assert.equal((await a.send(room.base + '/preparation', { method: 'PATCH',
    body: { expected_revision: 2, round_seconds: 60 } })).status, 409)
})

test('rooms created by the older release retain their stored start and deadline', options, async t => {
  const f = await publicFixture()
  t.after(() => f.close())
  const room = await f.room('이전에 열린 공방')
  await f.db.query("UPDATE preparation_revision SET data=data-'round_seconds' WHERE case_id=$1", [room.caseId])
  assert.equal((await room.a.send(room.base)).data.preparation.round_seconds, 60)
  const starts = await room.ready()
  assert.equal(duration(await room.a.send(room.base)), 60_000)
  const { rows: [initial] } = await f.db.query('SELECT create_id,create_title FROM debate_case WHERE id=$1', [room.caseId])
  const replay = await room.a.send('/cases', { method: 'POST', body: { create_id: initial.create_id, title: initial.create_title } })
  assert.equal(replay.status, 200)
  assert.equal(replay.data.preparation.round_seconds, 60)
  await f.db.query("UPDATE debate_case SET deadline_at=started_at+interval '30 seconds' WHERE id=$1", [room.caseId])
  const earlier = await room.a.send(room.base)
  assert.equal(earlier.data.started_at, new Date(starts).toISOString())
  assert.equal(duration(earlier), 30_000)
  assert.equal(earlier.data.preparation.round_seconds, 30)
})
