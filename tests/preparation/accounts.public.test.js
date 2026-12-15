import assert from 'node:assert/strict'
import test from 'node:test'
import { createHash } from 'node:crypto'
import { createMembershipFromEnv } from '../../src/server/public-api/accounts.js'
import { digestToken } from '../../src/server/public-api/common.js'
import { publicFixture, testDatabase } from '../bootstrap/public-fixture.js'

const settings = {
  AI_JUDGE_MEMBERSHIP: '1',
  AI_JUDGE_PUBLIC_ORIGIN: 'https://game.example',
  AI_JUDGE_GOOGLE_CLIENT_ID: 'local-fixture-client',
  AI_JUDGE_GOOGLE_CLIENT_SECRET: 'synthetic-credential'
}
const dbOptions = { skip: !testDatabase && 'requires isolated PostgreSQL', timeout: 20_000 }

test('Google provider requires fixed HTTPS callback, PKCE and server-side userinfo', async () => {
  assert.equal(createMembershipFromEnv({}), null)
  assert.throws(() => createMembershipFromEnv({ AI_JUDGE_MEMBERSHIP: '1' }))
  for (const origin of ['http://game.example', 'https://game.example/evil', 'https://user@game.example']) {
    assert.throws(() => createMembershipFromEnv({ ...settings, AI_JUDGE_PUBLIC_ORIGIN: origin }))
  }
  const calls = []
  const { provider } = createMembershipFromEnv(settings, async (url, options) => {
    calls.push({ url, ...options })
    return Response.json(calls.length === 1
      ? { access_token: 'synthetic-access', token_type: 'Bearer' }
      : { sub: 'fixture-subject', email: 'hidden@example.invalid' })
  })
  const auth = new URL(provider.authorizationUrl({ state: 'state-test', challenge: 'test-challenge' }))
  assert.equal(auth.origin + auth.pathname, 'https://accounts.google.com/o/oauth2/v2/auth')
  assert.equal(auth.searchParams.get('redirect_uri'), 'https://game.example/api/v2/auth/callback')
  assert.equal(auth.searchParams.get('state'), 'state-test')
  assert.equal(auth.searchParams.get('code_challenge_method'), 'S256')
  assert.equal(auth.searchParams.get('code_challenge'), 'test-challenge')
  assert.ok(!auth.href.includes(settings.AI_JUDGE_GOOGLE_CLIENT_SECRET))
  const subject = await provider.exchange({ code: 'code-test', verifier: 'verifier-test' })
  assert.equal(subject, 'fixture-subject')
  assert.equal(calls[0].url, 'https://oauth2.googleapis.com/token')
  assert.equal(calls[0].body.get('code_verifier'), 'verifier-test')
  assert.equal(calls[0].body.get('redirect_uri'), auth.searchParams.get('redirect_uri'))
  assert.equal(calls[1].url, 'https://openidconnect.googleapis.com/v1/userinfo')
  assert.equal(calls[1].headers.Authorization, 'Bearer synthetic-access')
  assert.ok(calls.every(call => call.redirect === 'error'))
  const denied = createMembershipFromEnv(settings, async () => new Response('', { status: 401 }))
  await assert.rejects(denied.provider.exchange({ code: 'invalid', verifier: 'invalid' }))
})

test('Login binds each attempt to one browser, rejects replays and rotates independent sessions', dbOptions, async t => {
  const subject = 'synthetic-google-account'
  const challenges = new Map()
  const audit = []
  let exchanges = 0
  const membership = { adminSubjects: new Set(['sha256:' + digestToken(subject)]), provider: {
    authorizationUrl({ state, challenge }) {
      challenges.set(state, challenge)
      return '/api/v2/auth/callback?state=' + state + '&code=' + state
    },
    async exchange({ code, verifier }) {
      exchanges++
      if (challenges.get(code) !== createHash('sha256').update(verifier).digest('base64url')) throw new Error('PKCE')
      return subject
    }
  } }
  const f = await publicFixture({ membership, auditLogger: event => audit.push(event) })
  t.after(() => f.close())
  async function start(browser) {
    const response = await browser.send('/auth/google')
    assert.equal(response.status, 303)
    assert.match(response.headers['set-cookie'][0], /Secure; HttpOnly; SameSite=Lax/)
    return response.headers.location.slice('/api/v2'.length)
  }
  const patch = (browser, nickname = '김 참가자', extra = {}) =>
    browser.send('/account', { method: 'PATCH', body: { nickname, ...extra } })
  const a = f.browser()
  const next = await start(a)
  const original = a.cookie()
  assert.equal((await f.browser().send(next)).headers.location, '/?auth=failed')
  assert.equal(exchanges, 0)
  const login = await a.send(next)
  assert.equal(login.status, 303)
  assert.equal(login.headers.location, '/')
  assert.match(login.headers['set-cookie'][0], /^__Host-ajv2=.*; Secure; HttpOnly; SameSite=Lax/)
  const replay = await f.browser().send(next, { headers: { Cookie: original } })
  assert.equal(replay.headers.location, '/?auth=failed')
  assert.equal(exchanges, 1)
  const renamed = await patch(a)
  assert.equal(renamed.status, 200)
  assert.equal(renamed.data.nickname, '김 참가자')
  assert.equal(renamed.data.admin, true)
  assert.deepEqual(Object.keys(renamed.data).sort(), ['admin', 'id', 'nickname'])
  assert.equal((await patch(a, '<입력>')).status, 400)
  assert.equal((await patch(a, '가'.repeat(17))).status, 400)
  assert.equal((await patch(a, '홍길동', { admin: true })).status, 400)
  const b = f.browser()
  assert.equal((await b.send(await start(b))).headers.location, '/')
  assert.notEqual(a.cookie(), b.cookie())
  membership.adminSubjects.clear()
  const second = await patch(b)
  assert.equal(second.data.id, renamed.data.id)
  assert.equal(second.data.admin, false)
  const stolen = a.cookie()
  assert.equal((await a.send('/auth/logout', { method: 'POST' })).status, 204)
  const afterLogout = await f.browser().send('/account', {
    method: 'PATCH', headers: { Cookie: stolen }, body: { nickname: 'invalid' }
  })
  assert.equal(afterLogout.status, 401)
  assert.equal((await patch(b)).status, 200)
  f.setTime(f.now() + 86_400_000)
  assert.equal((await patch(b)).status, 401)
  assert.ok(!JSON.stringify(audit).includes(subject))
  assert.ok(!JSON.stringify(audit).includes(original))
  assert.ok(!JSON.stringify(audit).includes(next.split('=')[1].split('&')[0]))
})

test('Expired, cancelled, malformed and failed login attempts cannot create an account', dbOptions, async t => {
  let exchanges = 0
  const membership = { provider: {
    authorizationUrl: ({ state }) => '/api/v2/auth/callback?state=' + state,
    async exchange() { exchanges++; throw new Error('Google unavailable') }
  } }
  const f = await publicFixture({ membership })
  t.after(() => f.close())
  for (const suffix of ['&error=access_denied', '&state=duplicate&code=fake', '&code=a&code=b', '&code=expired', '&code=fake']) {
    const browser = f.browser()
    const start = await browser.send('/auth/google')
    if (suffix === '&code=expired') f.setTime(f.now() + 600_000)
    const result = await browser.send(start.headers.location.slice('/api/v2'.length) + suffix)
    assert.equal(result.headers.location, suffix.startsWith('&error=') ? '/?auth=cancelled' : '/?auth=failed')
  }
  assert.equal(exchanges, 1)
  assert.equal((await f.db.query('SELECT * FROM member_account')).rowCount, 0)
  assert.equal((await f.db.query('SELECT * FROM member_session')).rowCount, 0)
})
