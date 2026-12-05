import test from 'node:test'
import assert from 'node:assert/strict'
import { fixture, base } from '../bootstrap/https-fixture.js'

test('TC-001, TC-002, TC-014: invitation ownership, revisions, and private rooms', async t => {
  const f = await fixture()
  t.after(f.app.close)
  const r = await f.room()
  assert.equal(r.created.status, 201)
  assert.equal(r.joined.body.my_side, 'B')
  assert.equal((await r.b(r.path + '/join', 'POST', { invite_code: r.invited.body.invite_code })).status, 200)
  const c = await f.participant()
  assert.equal((await c(r.path + '/join', 'POST', { invite_code: r.invited.body.invite_code })).status, 404)
  assert.equal((await c(r.path)).status, 404)
  assert.equal((await f.call(r.path)).status, 401)
  assert.equal((await r.b(r.path + '/preparation', 'PATCH', { expected_revision: 1, judge_style: 'gamer' })).status, 403)
  const patch = await r.a(r.path + '/preparation', 'PATCH', {
    expected_revision: 1, judge_style: 'detective', common_text: '예약금을 냈어요.',
    third_party: { text: '가상 참고 의견', author_relationship: '참가자 친구' }
  })
  assert.equal(patch.status, 200)
  assert.equal(patch.body.preparation.third_party.submitted_by, 'A')
  const first = patch.body.preparation.common_revision
  for (const as of [r.a, r.b]) assert.equal((await as(r.path + '/common-confirmation/me', 'PUT', { common_revision: first, confirmed: true })).status, 200)
  assert.deepEqual((await r.view()).preparation.confirmed, { A: true, B: true })
  await r.a(r.path + '/preparation', 'PATCH', { expected_revision: 2, common_text: '다른 문구' })
  const stale = await r.b(r.path + '/common-confirmation/me', 'PUT', { common_revision: first, confirmed: true })
  assert.equal(stale.body.error.code, 'REVISION_CONFLICT')
  assert.deepEqual((await r.view()).preparation.confirmed, { A: false, B: false })
  assert(!JSON.stringify(f.logs).includes(r.invited.body.invite_code))
  assert.equal((await r.a(base + '/missing')).status, 404)
})
