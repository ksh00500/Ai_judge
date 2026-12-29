import assert from 'node:assert/strict'
import { randomBytes, randomUUID } from 'node:crypto'
import test from 'node:test'
import { publicFixture, testDatabase } from '../bootstrap/public-fixture.js'
import { walletRoute } from '../../src/server/public-api/wallet.js'
import { balance, refundPair, spendPair } from '../../src/server/store/postgres/tickets.js'

const options = { skip: !testDatabase && 'requires isolated PostgreSQL', timeout: 25_000 }
const midnight = Date.parse('2026-12-02T00:00:00+09:00')
const day = 86_400_000
const hash = () => randomBytes(32).toString('hex')

async function setup(t) {
  const f = await publicFixture()
  t.after(() => f.close())
  const { db, now, setTime } = f
  setTime(midnight - 1)
  async function link(id, email) {
    await db.query('INSERT INTO member_email(account_id,email_hash,password_salt,password_hash) VALUES ($1,$2,$3,$4)',
      [id, email, hash().slice(0, 32), hash()])
  }
  async function join(google = hash(), email = null) {
    const id = hash()
    await db.query("INSERT INTO member_account(id,nickname,google_sub_hash,created_at) VALUES ($1,'참가자',$2,$3)",
      [id, google, new Date(now())])
    if (email) await link(id, email)
    return id
  }
  async function pair(a, b) {
    const id = randomUUID()
    await db.query(`INSERT INTO debate_case(id,owner_id,create_id,create_title,created_at)
      VALUES ($1,$2,$3,'시험',$4)`, [id, a, randomUUID(), new Date(now())])
    await db.query("INSERT INTO participant VALUES ($1,'A',$2),($1,'B',$3)", [id, a, b])
    return id
  }
  return { db, join, link, now, setTime, pair,
    debit: (id, at = now()) => db.query(`INSERT INTO ticket_entry(account_id,case_id,kind,daily,amount,at)
      VALUES ($1,$2,'free',true,-1,$3)`, [id, randomUUID(), new Date(at)]),
    totals: id => balance(db, id, now()),
    spend: id => db.transaction(client => spendPair(client, id, now())),
    refund: id => db.transaction(client => refundPair(client, id, now())) }
}

test('one free play on signup, +1 at each KST midnight, cap 3 without carrying overflow', options, async t => {
  const { join, setTime, totals, pair, spend } = await setup(t)
  const a = await join()
  const b = await join()
  assert.deepEqual(await totals(a), { free: 1, extra: 0 })
  setTime(midnight)
  assert.equal((await totals(a)).free, 2)
  setTime(midnight + day)
  assert.equal((await totals(a)).free, 3)
  setTime(midnight + 100 * day)
  assert.equal((await totals(a)).free, 3)
  const room = await pair(a, b)
  await Promise.all([spend(room), spend(room)])
  assert.equal((await totals(a)).free, 2)
  setTime(midnight + 101 * day - 1)
  assert.equal((await totals(a)).free, 2)
  setTime(midnight + 101 * day)
  assert.equal((await totals(a)).free, 3)
})

test('past daily debits are counted from signup, even across many consecutive days', options, async t => {
  const { debit, join, setTime, totals } = await setup(t)
  const id = await join()
  for (let i = 0; i < 10; i++) await debit(id, midnight + i * day - 1)
  setTime(midnight + 9 * day - 1)
  assert.equal((await totals(id)).free, 0)
  setTime(midnight + 9 * day)
  assert.equal((await totals(id)).free, 1)
  setTime(midnight + 10 * day)
  assert.equal((await totals(id)).free, 2)
})

test('competing debits cannot overspend three free plays and both types of refunds are idempotent', options, async t => {
  const { join, pair, totals, spend, refund, setTime } = await setup(t)
  const a = await join()
  const b = await join()
  setTime(midnight + 20 * day)
  const rooms = await Promise.all([pair(a,b), pair(b,a), pair(a,b), pair(b,a)])
  const results = await Promise.allSettled(rooms.map(spend))
  const winners = rooms.filter((_, i) => results[i].status === 'fulfilled')
  assert.equal(winners.length, 3)
  assert.equal(results.find(r => r.status === 'rejected').reason.code, 'NO_TICKETS')
  assert.equal((await totals(a)).free, 0)
  assert.equal((await totals(b)).free, 0)
  assert.equal(await refund(winners[0]), 2)
  assert.equal(await refund(winners[0]), 0)
  assert.deepEqual(await totals(a), { free: 1, extra: 0 })
  setTime(midnight + 21 * day)
  assert.equal(await refund(winners[1]), 2)
  assert.equal(await refund(winners[1]), 0)
  assert.deepEqual(await totals(b), { free: 2, extra: 1 })
})

test('redeemed coupon tickets stay separate and are used only when free plays run out', options, async t => {
  const { db, join, pair, totals, spend, setTime, now } = await setup(t)
  const a = await join()
  const b = await join()
  const post = (account, path, input) => db.transaction(client => walletRoute({
    account, client, now, path, input, method: 'POST'
  }))
  const issued = await post({ id: await join(), admin: true }, '/admin/coupons', {
    name: '행사', kind: 'shared', capacity: 2, tickets: 5, request_id: randomUUID(),
    expires_at: new Date(now() + day).toISOString()
  })
  for (const id of [a, b]) await post({ id }, '/coupons/redeem', { code: issued.body.codes[0] })
  setTime(midnight + 30 * day)
  assert.deepEqual(await totals(a), { free: 3, extra: 5 })
  for (let i = 0; i < 3; i++) await spend(await pair(a, b))
  assert.deepEqual(await totals(a), { free: 0, extra: 5 })
  await spend(await pair(a, b))
  assert.deepEqual(await totals(a), { free: 0, extra: 4 })
  setTime(midnight + 31 * day)
  assert.deepEqual(await totals(a), { free: 1, extra: 4 })
})

test('Google and email rejoin after exhaustion receive only one play after midnight, even after guard purge', options, async t => {
  const { db, debit, join, now, setTime, totals } = await setup(t)
  for (const [google, email] of [[hash(), null], [null, hash()]]) {
    setTime(midnight - 1)
    const old = await join(google, email)
    await debit(old)
    await db.query('SELECT withdraw_member($1,$2)', [old, new Date(now())])
    const fresh = await join(google, email)
    assert.equal((await totals(fresh)).free, 0)
    setTime(midnight)
    await db.query("UPDATE benefit_guard SET expires_at=now()-interval '1 minute'")
    await db.query('SELECT purge_member_records()')
    assert.equal((await totals(fresh)).free, 1)
    setTime(midnight + day)
    assert.equal((await totals(fresh)).free, 2)
  }
})

test('linking a previously exhausted email preserves all three earned tickets', options, async t => {
  const { db, debit, join, link, now, setTime, totals } = await setup(t)
  const google = await join()
  setTime(midnight + day)
  const email = hash()
  const old = await join(null, email)
  await debit(old)
  await db.query('SELECT withdraw_member($1,$2)', [old, new Date(now())])
  assert.equal((await totals(google)).free, 3)
  await link(google, email)
  assert.equal((await totals(google)).free, 3)
})

test('linking a previously exhausted email does not debit an existing Google account twice', options, async t => {
  const { db, debit, join, link, now, setTime, totals } = await setup(t)
  const email = hash()
  const old = await join(null, email)
  const google = await join()
  await debit(old)
  await debit(google)
  await db.query('SELECT withdraw_member($1,$2)', [old, new Date(now())])
  await link(google, email)
  assert.equal((await totals(google)).free, 0)
  setTime(midnight)
  assert.equal((await totals(google)).free, 1)
})
