import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { members } from '../bootstrap/member-fixture.js'
import { testDatabase } from '../bootstrap/public-fixture.js'

const options = { skip: !testDatabase && 'requires isolated PostgreSQL', timeout: 25_000 }
const post = (user, path, body = {}) => user.send(path, { method: 'POST', body })
const withdraw = async user => post(user, '/account/withdraw', { confirm: '탈퇴', expected_account_id: (await account(user))?.id })
const account = async user => (await user.send('/account')).data.account
const create = user => post(user, '/cases', {
  create_id: randomUUID(), title: '마지막 한 조각', listed_publicly: true
})

test('Withdrawal requires a confirmed same-origin request, a regular member and no active seat', options, async t => {
  const f = await members()
  t.after(() => f.close())
  assert.equal((await withdraw(f.browser())).status, 401)
  const staff = await f.login('staff')
  assert.equal((await withdraw(staff)).data.code, 'ACTION_FORBIDDEN')
  const user = await f.login('alpha')
  assert.equal((await post(user, '/account/withdraw', {
    confirm: '탈퇴', expected_account_id: (await account(staff)).id
  })).data.code, 'STATE_CONFLICT')
  for (const body of [{}, { confirm: '취소' }, { confirm: '탈퇴', id: (await account(staff)).id }]) {
    assert.equal((await post(user, '/account/withdraw', body)).status, 400)
  }
  const crossSite = await user.send('/account/withdraw', {
    method: 'POST', body: { confirm: '탈퇴' }, headers: { Origin: 'https://other.example' }
  })
  assert.equal(crossSite.status, 403)
  const room = await create(user)
  assert.equal(room.status, 201)
  assert.equal((await withdraw(user)).data.code, 'ACCOUNT_BUSY')
  assert.equal((await post(user, '/c/' + room.data.case_id + '/leave')).status, 204)
  assert.equal((await withdraw(user)).status, 204)
  assert.equal((await account(await f.login('alpha'))).free, 1)
  assert.equal((await account(staff)).admin, true)
})

test('Withdrawal revokes all sessions and separates new membership from spent daily and campaign benefits', options, async t => {
  const f = await members()
  t.after(() => f.close())
  const midnight = Date.parse('2026-12-02T00:00:00+09:00')
  f.setTime(midnight - 600_000)
  const a = await f.login('alpha')
  const second = await f.login('alpha')
  const b = await f.login('bravo')
  const staff = await f.login('staff')
  const original = await account(a)
  const path = '/c/' + (await create(a)).data.case_id
  assert.equal((await post(b, path + '/join-public')).status, 200)
  for (const user of [a, b]) {
    const ready = await user.send(path + '/readiness/me', {
      method: 'PUT', body: { preparation_revision: 1, ready: true, opening_text: '나눠 먹어요.' }
    })
    assert.equal(ready.status, 200)
  }
  assert.equal((await withdraw(second)).data.code, 'ACCOUNT_BUSY')
  f.setTime(f.now() + 181_000)
  await f.worker.tick({ wait: true })
  const issued = await post(staff, '/admin/coupons', {
    request_id: randomUUID(), name: '추가 참여', kind: 'shared',
    capacity: 2, tickets: 3, expires_at: new Date(midnight + 86_400_000).toISOString()
  })
  assert.equal(issued.status, 201)
  const coupon = { code: issued.data.codes[0] }
  assert.equal((await post(a, '/coupons/redeem', coupon)).status, 200)
  assert.equal((await post(staff, '/admin/adjust', {
    id: original.id, amount: 1, reason: '참여권 확인', request_id: randomUUID()
  })).status, 200)
  assert.equal((await account(second)).extra, 4)
  assert.equal((await account(second)).free, 0)
  const savedCookie = a.cookie()
  const rev = randomUUID()
  const roomId = path.split('/').at(-1)
  await f.db.query('INSERT INTO publication_revision VALUES ($1,$2,$3,$4,$5,$6)',
    [rev,roomId,randomUUID(),randomUUID(),{},new Date(f.now())])
  await f.db.query("INSERT INTO publication_state(case_id,revision_id,status) VALUES ($1,$2,'awaiting_consent')",[roomId,rev])
  await f.db.query("INSERT INTO publication_consent VALUES ($1,'A',$2,$3)",[rev,randomUUID(),new Date(f.now())])
  const result = await withdraw(a)
  assert.equal(result.status, 204)
  assert.equal((await f.db.query('SELECT 1 FROM publication_consent WHERE revision_id=$1',[rev])).rowCount,0)
  assert.equal(await account(a), null)
  assert.equal(await account(second), null)
  const replay = await f.browser().send('/account', { headers: { Cookie: savedCookie } })
  assert.equal(replay.data.account, null)
  assert.equal((await f.db.query('SELECT id FROM member_account WHERE id=$1', [original.id])).rowCount, 0)
  assert.equal((await f.db.query('SELECT id FROM member_session WHERE account_id=$1', [original.id])).rowCount, 0)
  assert.equal((await f.db.query('SELECT id FROM ticket_entry WHERE account_id=$1', [original.id])).rowCount, 0)
  const audit = (await staff.send('/admin/coupons')).data.audit.find(row => row.action === 'adjust')
  assert.ok(audit)
  assert.notEqual(audit.name, original.nickname)
  assert.notEqual(audit.subject_id, original.id)
  const fresh = await f.login('alpha')
  const profile = await account(fresh)
  assert.notEqual(profile.id, original.id)
  assert.equal(profile.extra, 0)
  assert.equal(profile.free, 0)
  assert.equal((await create(fresh)).data.code, 'NO_TICKETS')
  for (const route of ['/coupons/preview', '/coupons/redeem']) {
    assert.equal((await post(fresh, route, coupon)).data.code, 'COUPON_USED')
  }
  f.setTime(midnight - 1)
  assert.equal((await account(fresh)).free, 0)
  f.setTime(midnight)
  assert.equal((await account(fresh)).free, 1)
  assert.equal((await post(fresh, '/coupons/redeem', coupon)).data.code, 'COUPON_USED')
  assert.equal((await post(b, '/coupons/redeem', coupon)).status, 200)
  const third = await f.login('charlie')
  assert.equal((await post(third, '/coupons/redeem', coupon)).data.code, 'COUPON_EXHAUSTED')
  await f.db.query("UPDATE benefit_guard SET expires_at=now()-interval '1 minute'")
  await f.db.query("UPDATE member_audit SET at=now()-interval '91 days' WHERE action='adjust'")
  await f.db.query("UPDATE member_audit SET at=now() WHERE action='issue'")
  await f.db.query('SELECT purge_member_records()')
  assert.equal((await f.db.query('SELECT 1 FROM benefit_guard')).rowCount,0)
  assert.deepEqual((await f.db.query('SELECT action FROM member_audit')).rows,[{ action:'issue' }])
})
