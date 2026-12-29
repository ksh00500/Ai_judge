import assert from 'node:assert/strict'
import { randomUUID, randomBytes } from 'node:crypto'
import test from 'node:test'
import { publicFixture, testDatabase } from '../bootstrap/public-fixture.js'
import { walletRoute, wallet, spendPair } from '../../src/server/public-api/wallet.js'
import { refundPair } from '../../src/server/store/postgres/tickets.js'

const options = { skip: !testDatabase && 'requires isolated PostgreSQL', timeout: 20_000 }

async function setup(t) {
  const f = await publicFixture()
  t.after(() => f.close())
  const { db, now, setTime } = f
  setTime(Date.UTC(2026, 11, 10, 14, 59, 59))
  async function account(nickname, admin = false) {
    const id = randomBytes(32).toString('hex')
    await db.query('INSERT INTO member_account(id,nickname,google_sub_hash,created_at) VALUES ($1,$2,$3,$4)',
      [id, nickname, randomBytes(32).toString('hex'), new Date(now())])
    return { id, nickname, admin }
  }
  const admin = await account('관리자', true)
  const a = await account('참가A')
  const b = await account('참가B')
  async function route(user, path, input, query) {
    const result = await db.transaction(client => walletRoute({
      account: user, method: input ? 'POST' : 'GET', path, params: new URLSearchParams(query), client, now, input
    }))
    return result.body
  }
  const issue = (overrides = {}) => route(admin, '/admin/coupons', {
    name: '부스 행사', kind: 'shared', tickets: 3, capacity: 1, expires_at: new Date(now() + 1000).toISOString(),
    request_id: randomUUID(), ...overrides
  })
  const totals = async user => {
    const { free, extra } = await wallet(db, user.id, now())
    return [free, extra]
  }
  const pair = async (left, right) => {
    const id = randomUUID()
    await db.query(`INSERT INTO debate_case(id,owner_id,create_id,create_title,created_at)
      VALUES ($1,$2,$3,'시험',$4)`, [id, left.id, randomUUID(), new Date(now())])
    await db.query("INSERT INTO participant VALUES ($1,'A',$2),($1,'B',$3)", [id, left.id, right.id])
    return id
  }
  return { db, now, setTime, admin, a, b, route, issue, totals, pair,
    charge: id => db.transaction(client => spendPair(client, id, now())),
    refund: id => db.transaction(client => refundPair(client, id, now())) }
}

test('coupon capacity, per-campaign redemption, expiration, stop and admin-only actions', options, async t => {
  const { a, b, admin, route, issue, totals, now, setTime } = await setup(t)
  await assert.rejects(route(a, '/admin/coupons'), { code: 'ACTION_FORBIDDEN' })
  await assert.rejects(route(a, '/admin/adjust', {}), { code: 'ACTION_FORBIDDEN' })
  const { codes: [code] } = await issue({ code: 'INDEX2026' })
  await assert.rejects(route(b, '/coupons/redeem', { code, expected_account_id: a.id }), { code: 'STATE_CONFLICT' })
  assert.deepEqual(await totals(b), [1, 0])
  const preview = await route(a, '/coupons/preview', { code: code.toLowerCase() })
  assert.equal(preview.tickets, 3)
  assert.deepEqual(await totals(a), [1, 0])
  const redeem = (user, value) => route(user, '/coupons/redeem', { code: value })
  const results = await Promise.allSettled([redeem(a, code), redeem(b, code)])
  assert.equal(results.filter(r => r.status === 'fulfilled').length, 1)
  assert.equal(results.find(r => r.status === 'rejected').reason.code, 'COUPON_EXHAUSTED')
  const winner = results[0].status === 'fulfilled' ? a : b
  await assert.rejects(redeem(winner, code), { code: 'COUPON_USED' })
  assert.deepEqual(await totals(winner), [1, 3])
  const batch = await issue({ kind: 'individual', capacity: 2 })
  await redeem(a, batch.codes[0])
  await assert.rejects(redeem(a, batch.codes[1]), { code: 'COUPON_USED' })
  await assert.rejects(redeem(b, batch.codes[0]), { code: 'COUPON_EXHAUSTED' })
  await route(admin, '/admin/coupons/stop', { id: batch.id, reason: '행사 종료' })
  await assert.rejects(redeem(b, batch.codes[1]), { code: 'COUPON_INVALID' })
  const expiring = await issue()
  setTime(now() + 1000)
  await assert.rejects(redeem(b, expiring.codes[0]), { code: 'COUPON_EXPIRED' })
  const board = await route(admin, '/admin/coupons')
  assert.equal(board.campaigns.length, 3)
  assert.equal(board.audit.length, 4)
  assert.ok(!JSON.stringify(board).includes(code))
  assert.ok(!JSON.stringify(board).includes(batch.codes[0]))
})

test('paired debit across KST midnight, one-time compensation and simultaneous starts', options, async t => {
  const { a, b, admin, route, totals, now, setTime, pair, charge, refund } = await setup(t)
  const adjustment = { id: a.id, amount: 2, request_id: randomUUID(), reason: '행사 지급' }
  await route(admin, '/admin/adjust', adjustment)
  await assert.rejects(route(admin, '/admin/adjust', adjustment), { code: 'STATE_CONFLICT' })
  const room1 = await pair(a, b)
  const room2 = await pair(b, a)
  const result = await Promise.allSettled([charge(room1), charge(room2)])
  assert.equal(result.filter(r => r.status === 'fulfilled').length, 1)
  assert.equal(result.find(r => r.status === 'rejected').reason.code, 'NO_TICKETS')
  const winner = result[0].status === 'fulfilled' ? room1 : room2
  await charge(winner)
  assert.deepEqual(await totals(a), [0, 2])
  assert.deepEqual(await totals(b), [0, 0])
  await assert.rejects(route(admin, '/admin/adjust', { ...adjustment, amount: -2, request_id: randomUUID() }),
    { code: 'STATE_CONFLICT' }, 'cannot consume the last tickets of a member in a waiting room')
  setTime(now() + 1000)
  assert.deepEqual(await totals(b), [1, 0])
  assert.equal(await refund(winner), 2)
  assert.equal(await refund(winner), 0)
  assert.deepEqual(await totals(a), [1, 3])
  assert.deepEqual(await totals(b), [1, 1])
  const sameDay = await pair(a, b)
  await charge(sameDay)
  assert.deepEqual(await totals(b), [0, 1])
  const extra = await pair(a, b)
  await charge(extra)
  assert.deepEqual(await totals(b), [0, 0])
  await refund(extra)
  await refund(sameDay)
  assert.deepEqual(await totals(b), [1, 1])
  const search = await route(admin, '/admin/members', null, { q: '참가B' })
  assert.deepEqual(search.members, [{ id: b.id, nickname: b.nickname, free: 1, extra: 1 }])
  assert.equal((await route(admin, '/admin/history', null, { id: b.id })).history.length, 6)
})
