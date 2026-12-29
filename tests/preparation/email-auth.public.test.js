import test from 'node:test'
import assert from 'node:assert/strict'
import { randomBytes, randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { publicFixture, testDatabase } from '../bootstrap/public-fixture.js'
import { emailRoute } from '../../src/server/public-api/email-auth.js'

const options = { skip: !testDatabase && 'requires isolated PostgreSQL', timeout: 30000 }
const email = 'member@example.org'
const password = '온종일 산책하는 고양이 네 마리'
const nickname = '산책하는고양이'
const post = (u, path, body) => u.send(path, { method: 'POST', body })
const me = async u => (await u.send('/account')).data.account
const request = (u, purpose, address = email, link = {}) =>
  post(u, '/auth/email/request', { purpose, email: address, ...link })
const verify = (u, purpose, code, fields = {}) =>
  post(u, '/auth/email/verify', { purpose, code, email, ...fields })
const signin = (u, pw = password, address = email) =>
  post(u, '/auth/email/login', { email: address, password: pw })

async function setup(t) {
  const inbox = []
  const logs = []
  let subject
  const membership = {
    adminSubjects: new Set(['staff']),
    provider: {
      authorizationUrl: ({ state }) => '/api/v2/auth/callback?state=' + state + '&code=' + subject,
      exchange: async ({ code }) => code
    },
    email: { secret: randomBytes(32).toString('hex'), send: async mail => { inbox.push(mail) } }
  }
  const f = await publicFixture({ membership, logger: v => logs.push(v), auditLogger: v => logs.push(v) })
  t.after(() => f.close())
  return { ...f, inbox, logs, membership, code: () => inbox.at(-1).code,
    async google(name) {
      const user = f.browser()
      subject = name
      const first = await user.send('/auth/google')
      const result = await user.send(first.headers.location.slice('/api/v2'.length))
      assert.equal(result.headers.location, '/')
      return user
    },
    async signup(address = email) {
      const user = f.browser()
      assert.equal((await request(user, 'signup', address)).status, 200)
      const result = await verify(user, 'signup', inbox.at(-1).code, { email: address, password, nickname })
      assert.deepEqual(result.data, { authenticated: true })
      return user
    }
  }
}

test('Email signup, password and code sessions share a wallet. Reset revokes other sessions and codes', options, async t => {
  const f = await setup(t)
  const guest = f.browser()
  assert.deepEqual((await guest.send('/account')).data, { email_auth: true, account: null })
  const first = await f.signup(' Member@Example.org ')
  const account = await me(first)
  assert.deepEqual(account, { id: account.id, nickname, email_linked: true, admin: false,
    free: 1, extra: 0, history: [], active_case_id: null })
  const signed = await signin(guest)
  assert.equal(signed.status, 200)
  assert.match(signed.headers['set-cookie'][0], /Secure; HttpOnly; SameSite=Lax/)
  assert.deepEqual(await me(guest), account)
  assert.equal((await guest.send('/admin/members')).status, 403)
  const other = f.browser()
  assert.equal((await request(other, 'login')).status, 200)
  const code = f.code()
  assert.match(code, /^\d{6}$/)
  assert.equal((await verify(other, 'login', code)).status, 200)
  assert.deepEqual(await me(other), account)
  assert.equal((await verify(f.browser(), 'login', code)).data.code, 'EMAIL_CODE_INVALID')
  const reset = f.browser()
  f.setTime(f.now() + 60000)
  await request(reset, 'login')
  const old = f.code()
  await request(reset, 'reset')
  const updated = password + '!'
  assert.equal((await verify(reset, 'reset', f.code(), { password: updated })).status, 200)
  assert.deepEqual(await me(reset), account)
  for (const user of [first, guest, other]) assert.equal(await me(user), null)
  assert.equal((await verify(first, 'login', old)).data.code, 'EMAIL_CODE_INVALID')
  assert.equal((await signin(first)).data.code, 'EMAIL_LOGIN_FAILED')
  assert.equal((await signin(first, updated)).status, 200)
  const stored = (await f.db.query('SELECT * FROM member_email')).rows
  assert.equal(stored.length, 1)
  for (const secret of [email, password, f.code(), code]) {
    assert.ok(!JSON.stringify(f.logs).includes(JSON.stringify(secret)))
    assert.ok(!JSON.stringify(stored).includes(JSON.stringify(secret)))
  }
})

test('Origin, input and rate checks, expiry, five wrong guesses and concurrent signup', options, async t => {
  const f = await setup(t)
  const user = f.browser()
  const fields = { password, nickname }
  assert.equal((await user.send('/auth/email/request', { method: 'POST',
    headers: { Origin: 'https://other.invalid' }, body: { purpose: 'signup', email } })).status, 403)
  for (const invalid of [email + '\r\nbcc:other@example.org', 'a..b@site.net', 'a@@site.org', 'x@localhost']) {
    assert.equal((await request(user, 'signup', invalid)).status, 400)
  }
  assert.equal(f.inbox.length, 0)
  assert.deepEqual((await request(user, 'signup')).data, { sent: true })
  const code = f.code()
  const retry = await request(user, 'signup')
  assert.equal(retry.status, 429)
  assert.equal(retry.headers['retry-after'], '60')
  assert.equal(f.inbox.length, 1)
  for (const pw of ['💫'.repeat(14), 'a'.repeat(129)]) {
    assert.equal((await verify(user, 'signup', code, { nickname, password: pw })).status, 400)
  }
  assert.equal((await verify(user, 'signup', code, { nickname: '<script>', password })).status, 400)
  assert.equal((await verify(user, 'login', code)).data.code, 'EMAIL_CODE_INVALID')
  const wrong = code === '000000' ? '111111' : '000000'
  for (let i = 0; i < 5; i++) {
    assert.equal((await verify(user, 'signup', wrong, fields)).data.code, 'EMAIL_CODE_INVALID')
  }
  assert.equal((await verify(user, 'signup', code, fields)).data.code, 'EMAIL_CODE_INVALID')
  f.setTime(f.now() + 60000)
  await request(user, 'signup')
  f.setTime(f.now() + 600000)
  assert.equal((await verify(user, 'signup', f.code(), fields)).data.code, 'EMAIL_CODE_INVALID')
  await request(user, 'signup')
  const race = await Promise.all([user, f.browser()].map(u => verify(u, 'signup', f.code(), fields)))
  assert.deepEqual(race.map(r => r.status).sort(), [200, 400])
  assert.equal((await f.db.query('SELECT * FROM member_account')).rowCount, 1)
  const guest = f.browser()
  f.setTime(f.now() + 60000)
  assert.deepEqual((await request(guest, 'signup')).data, { sent: true })
  assert.equal((await verify(guest, 'signup', f.code(), fields)).data.code, 'EMAIL_ALREADY_LINKED')
  assert.equal((await verify(guest, 'signup', f.code(), fields)).data.code, 'EMAIL_CODE_INVALID')
})

test('Google link requires the requesting member session and never enables email administrator access', options, async t => {
  const f = await setup(t)
  const staff = await f.google('staff')
  const first = await f.google('alpha')
  const member = await me(first)
  const other = await f.google('alpha')
  const link = { expected_account_id: member.id }
  assert.equal(member.email_linked, false)
  assert.equal((await request(staff, 'link', email, { expected_account_id: (await me(staff)).id })).status, 403)
  assert.equal((await request(f.browser(), 'link', email, link)).status, 401)
  assert.equal((await request(first, 'link', email, { expected_account_id: 'stale' })).status, 409)
  assert.equal((await request(first, 'link', email, link)).status, 200)
  const code = f.code()
  assert.equal((await verify(other, 'link', code, { password, ...link })).data.code, 'EMAIL_CODE_INVALID')
  assert.equal((await verify(first, 'link', code, { password, ...link })).status, 200)
  const linked = f.browser()
  assert.equal((await signin(linked)).status, 200)
  assert.deepEqual(await me(linked), { ...member, email_linked: true })
  assert.deepEqual(await me(other), await me(linked))
  const stranger = await f.google('bravo')
  const next = { expected_account_id: (await me(stranger)).id }
  f.setTime(f.now() + 60000)
  await request(stranger, 'link', email, next)
  assert.equal((await verify(stranger, 'link', f.code(), { password, ...next })).data.code, 'EMAIL_ALREADY_LINKED')
  assert.equal((await me(stranger)).email_linked, false)
  f.membership.adminSubjects.add('alpha')
  assert.equal(await me(linked), null)
  assert.equal((await linked.send('/admin/members')).status, 401)
  assert.equal((await signin(f.browser())).data.code, 'EMAIL_LOGIN_FAILED')
  const guest = f.browser()
  await request(guest, 'login')
  assert.notEqual((await verify(guest, 'login', f.code())).status, 200)
  assert.equal((await first.send('/admin/members')).status, 200)
})

test('Withdrawal erases email credentials and preserves both daily and campaign markers', options, async t => {
  const f = await setup(t)
  const staff = await f.google('staff')
  const owner = await f.google('member')
  const account = await me(owner)
  const expected = { expected_account_id: account.id }
  const issued = await post(staff, '/admin/coupons', { name: '출석', kind: 'shared', tickets: 3, capacity: 2,
    request_id: randomUUID(), expires_at: new Date(f.now() + 86400000).toISOString() })
  const coupon = { code: issued.data.codes[0] }
  assert.equal((await post(owner, '/coupons/redeem', coupon)).status, 200)
  await f.db.query("INSERT INTO ticket_entry(account_id,case_id,kind,daily,amount,at) VALUES ($1,$2,'free',true,-1,$3)",
    [account.id, randomUUID(), new Date(f.now())])
  await request(owner, 'link', email, expected)
  assert.equal((await verify(owner, 'link', f.code(), { ...expected, password })).status, 200)
  assert.equal((await me(owner)).extra, 3)
  const another = f.browser()
  await request(another, 'reset')
  const stale = f.code()
  assert.equal((await post(owner, '/account/withdraw', { ...expected, confirm: '탈퇴' })).status, 204)
  assert.equal((await f.db.query('SELECT * FROM member_email')).rowCount, 0)
  assert.equal((await verify(another, 'reset', stale, { password })).data.code, 'EMAIL_CODE_INVALID')
  for (const returning of [await f.signup(), await f.google('member')]) {
    const next = await me(returning)
    assert.notEqual(next.id, account.id)
    assert.deepEqual([next.free, next.extra], [0, 0])
    assert.equal((await post(returning, '/coupons/redeem', coupon)).data.code, 'COUPON_USED')
  }
})

test('Disabled delivery, failed delivery and unknown addresses do not leak identifiers', options, async t => {
  const f = await setup(t)
  const user = f.browser()
  const channel = f.membership.email
  f.membership.email = null
  assert.deepEqual((await user.send('/account')).data, { account: null })
  assert.equal((await request(user, 'login')).status, 404)
  f.membership.email = channel
  await request(user, 'login')
  assert.equal((await verify(user, 'login', f.code())).data.code, 'EMAIL_NOT_REGISTERED')
  f.membership.email.send = async mail => {
    f.inbox.push(mail)
    throw new Error('Mail undeliverable to ' + mail.email)
  }
  const result = await request(user, 'signup')
  assert.equal(result.status, 503)
  assert.equal((await verify(user, 'signup', f.code(), { password, nickname })).data.code, 'EMAIL_CODE_INVALID')
  assert.ok(!JSON.stringify([f.logs, result.data]).includes(email))
  for (let i = 0; i < 8; i++) assert.equal((await signin(user)).data.code, 'EMAIL_LOGIN_FAILED')
  assert.equal((await signin(user)).status, 429)
})

test('Gmail aliases have one identity and one cooldown. Disabled email sessions lose seat access', options, async t => {
  const f = await setup(t)
  const first = await f.signup('tester+one@gmail.com')
  const alias = 'tes.ter+two@googlemail.com'
  const other = f.browser()
  assert.equal((await request(other, 'signup', alias)).status, 429)
  assert.equal((await signin(other, password, alias)).status, 200)
  assert.equal((await me(first)).id, (await me(other)).id)
  const room = await post(first, '/cases', { title: '여름과 겨울', create_id: randomUUID() })
  assert.equal(room.status, 201)
  const path = '/c/' + room.data.case_id
  assert.equal((await other.send(path)).status, 200)
  f.membership.email = null
  assert.equal(await me(other), null)
  assert.equal((await other.send(path)).status, 401)
})

test('Staging web role can sign up, sign in and reset. Worker cannot read credentials', options, async t => {
  const f = await setup(t)
  const script = await readFile(new URL('../../scripts/staging/database.mjs', import.meta.url), 'utf8')
  const roles = 'email_' + randomBytes(8).toString('hex') + '_'
  const grants = script.slice(script.indexOf('GRANT SELECT, INSERT, UPDATE ON debate_case'),
    script.indexOf('GRANT SELECT ON ai_call_ledger TO ajstage_reconciliation')).replaceAll('ajstage_', roles)
  const rollback = new Error('discard test roles')
  await assert.rejects(f.db.transaction(async client => {
    for (const name of ['web', 'worker', 'reconciliation']) {
      await client.query('CREATE ROLE ' + roles + name + ' NOLOGIN')
      await client.query('GRANT USAGE ON SCHEMA ' + f.schema + ' TO ' + roles + name)
    }
    await client.query(grants)
    await client.query('SET LOCAL ROLE ' + roles + 'web')
    // Route and delivery status queries use the restricted client within this rollback fixture.
    const db = { ...f.db, query: (sql, values) => client.query(sql, values) }
    const call = (name, input) => emailRoute({ db, client, membership: f.membership, request: { headers: {} },
      now: f.now, path: '/auth/email/' + name, input: { email, ...input } })
    for (const purpose of ['signup', 'reset']) {
      const result = await call('request', { purpose })
      await result.afterCommit()
      const verified = await call('verify', { purpose, password, code: f.code(), ...(purpose === 'signup' && { nickname }) })
      assert.equal(verified.status, 200)
    }
    assert.equal((await call('login', { password })).status, 200)
    await client.query('SET LOCAL ROLE ' + roles + 'worker')
    for (const name of ['member_email', 'member_email_challenge', 'member_email_limit', 'member_benefit_identity']) {
      const check = await client.query("SELECT has_table_privilege($1,'SELECT') AS allowed", [name])
      assert.equal(check.rows[0].allowed, false)
    }
    throw rollback
  }), error => error === rollback)
})
