import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import test from 'node:test'
import { publicFixture, testDatabase } from '../bootstrap/public-fixture.js'
import { holdRestoredDatabase } from '../../src/server/store/postgres/recovery.js'

const options = { skip: !testDatabase && 'requires isolated PostgreSQL', timeout: 20_000 }
const post = (browser, path, body = {}) => browser.send(path, { method: 'POST', body })

async function browserWithSession(fixture) {
  const browser = fixture.browser()
  assert.equal((await post(browser, '/session')).status, 201)
  return browser
}

test('only opted-in waiting room titles can be listed by an active browser session', options, async t => {
  const f = await publicFixture()
  t.after(() => f.close())
  assert.equal((await f.browser().send('/rooms')).status, 401)
  const a = await browserWithSession(f)
  const visitor = await browserWithSession(f)
  const privateInput = { create_id: randomUUID(), title: '비공개 합성 제목' }
  const hidden = await post(a, '/cases', privateInput)
  assert.equal(hidden.status, 201)
  assert.equal(hidden.data.listed_publicly, false)
  assert.equal((await post(a, '/cases', { ...privateInput, listed_publicly: false })).status, 200)
  assert.equal((await post(a, '/cases', { ...privateInput, listed_publicly: true })).status, 409)
  assert.equal((await post(a, '/cases', { ...privateInput, listed_publicly: null })).status, 400)

  const publicInput = { create_id: randomUUID(), title: '공개 초기 제목', listed_publicly: true }
  const created = await post(a, '/cases', publicInput)
  assert.equal(created.status, 201)
  assert.equal(created.data.listed_publicly, true)
  assert.equal((await post(a, '/cases', publicInput)).data.case_id, created.data.case_id)
  const base = '/c/' + created.data.case_id
  const patched = await a.send(base + '/preparation', { method: 'PATCH', body: {
    expected_revision: 1, title: '공개 최신 제목', common_text: '비공개 준비 합성문',
    third_party: { text: '비공개 제삼자 합성문', author_relationship: '친구' }
  } })
  assert.equal(patched.status, 200)
  assert.equal((await post(a, base + '/invite')).status, 201)
  const listed = await visitor.send('/rooms')
  assert.equal(listed.status, 200)
  assert.equal(listed.headers['cache-control'], 'no-store')
  assert.deepEqual(listed.data, { rooms: [{ case_id: created.data.case_id, title: '공개 최신 제목' }] })
  assert.deepEqual((await a.send('/rooms')).data, { rooms: [] })
  assert.equal((await visitor.send(base)).status, 404)
  assert.equal((await post(visitor, '/c/' + hidden.data.case_id + '/join-public')).status, 404)
  assert.equal((await post(a, base + '/join-public')).status, 404)

  await f.db.query('UPDATE debate_case SET created_at=$2 WHERE id=$1',
    [created.data.case_id, new Date(f.now() - 86_400_000)])
  assert.deepEqual((await visitor.send('/rooms')).data, { rooms: [] })
  assert.equal((await post(visitor, base + '/join-public')).status, 404)
  await f.db.query('UPDATE debate_case SET created_at=$2 WHERE id=$1', [created.data.case_id, new Date(f.now())])
  assert.equal((await post(a, '/session/logout')).status, 204)
  assert.deepEqual((await visitor.send('/rooms')).data, { rooms: [] })
  assert.equal((await post(visitor, base + '/join-public')).status, 404)
})

test('concurrent public joins share one seat and preserve the existing invite and preparation flows', options, async t => {
  const audit = []
  const f = await publicFixture({ auditLogger: entry => audit.push(entry) })
  t.after(() => f.close())
  const a = await browserWithSession(f)
  const guests = await Promise.all([browserWithSession(f), browserWithSession(f)])
  const created = await post(a, '/cases', { create_id: randomUUID(), title: '간식 고르기', listed_publicly: true })
  assert.equal(created.status, 201)
  const base = '/c/' + created.data.case_id
  const invitation = await post(a, base + '/invite')
  assert.equal(invitation.status, 201)
  assert.equal((await post(f.browser(), base + '/join-public')).status, 401)
  assert.equal((await guests[0].send(base + '/join-public', {
    method: 'POST', headers: { Origin: 'https://invalid.example' }, body: {}
  })).status, 403)
  const results = await Promise.all(guests.map(guest => post(guest, base + '/join-public')))
  assert.deepEqual(results.map(result => result.status).sort(), [200, 404])
  const winner = results.findIndex(result => result.status === 200)
  const b = guests[winner]
  const other = guests[1 - winner]
  assert.equal(results[winner].data.my_side, 'B')
  assert.equal(results[winner].data.b_joined, true)
  assert.equal((await a.send(base)).data.b_joined, true)
  assert.deepEqual((await other.send('/rooms')).data, { rooms: [] })
  assert.equal((await post(b, base + '/join-public')).data.my_side, 'B')
  assert.equal((await post(other, base + '/join', { invite_code: invitation.data.invite_code })).status, 404)
  const { rows } = await f.db.query('SELECT consumed_at FROM participant_invite WHERE case_id=$1', [created.data.case_id])
  assert.ok(rows[0]?.consumed_at)
  const ready = browser => browser.send(base + '/readiness/me', { method: 'PUT', body: {
    preparation_revision: 1, ready: true, opening_text: '합성 참가자 예제 의견'
  } })
  assert.deepEqual((await Promise.all([ready(a), ready(b)])).map(result => result.status), [200, 200])
  assert.equal((await b.send(base)).data.phase, 'live')
  assert.equal((await post(b, base + '/join-public')).data.my_side, 'B')
  assert.ok(audit.some(entry => entry.action === 'participant_join' && entry.outcome === 'succeeded'))

  const throughLink = await f.room('기존 비공개 초대 방식')
  assert.equal((await throughLink.b.send(throughLink.base)).data.my_side, 'B')
})

test('waiting room routes use recovery lock and the shared join request limit', options, async t => {
  const f = await publicFixture()
  t.after(() => f.close())
  const a = await browserWithSession(f)
  const b = await browserWithSession(f)
  const created = await post(a, '/cases', { create_id: randomUUID(), title: '공개 후보' })
  assert.equal(created.status, 201)
  const base = '/c/' + created.data.case_id
  for (let i = 0; i < 12; i++) assert.equal((await post(b, base + '/join-public')).status, 404)
  assert.equal((await post(b, base + '/join-public')).status, 429)

  const publicRoom = await post(a, '/cases', { create_id: randomUUID(), title: '복구 잠금 확인', listed_publicly: true })
  assert.equal(publicRoom.status, 201)
  await holdRestoredDatabase(f.db)
  assert.equal((await b.send('/rooms')).status, 503)
  assert.equal((await post(b, '/c/' + publicRoom.data.case_id + '/join-public')).status, 503)
})
