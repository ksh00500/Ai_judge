import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { createServer as createTlsServer } from 'node:https'
import { once } from 'node:events'
import test from 'node:test'
import { localCertificate } from '../../scripts/local/dev.js'
import { autheliaConnection, createOperatorGate } from '../../scripts/staging/ingress/operator-gate.mjs'
import { openOperatorSessions, operatorSessionCookie } from '../../scripts/staging/ingress/operator-sessions.mjs'

test('Authelia TLS uses the service hostname while keeping the public HTTP host', async t => {
  const { pfx, passphrase, ca } = localCertificate()
  const server = createTlsServer({ pfx, passphrase }, (request, response) => {
    response.writeHead(401, { 'X-Fixture-Host': request.headers.host })
    response.end()
  })
  const listening = once(server, 'listening')
  server.listen(0, '127.0.0.1')
  await listening
  t.after(() => new Promise(resolve => server.close(resolve)))
  const options = { hostname: 'localhost', port: server.address().port }
  const headers = { Host: 'judgefight.example.invalid' }
  const trusted = await autheliaConnection(ca, options)('/api/authz/auth-request', 'GET', headers)
  assert.equal(trusted.status, 401)
  assert.equal(trusted.headers['x-fixture-host'], 'judgefight.example.invalid')
  await assert.rejects(autheliaConnection(undefined, options)('/api/authz/auth-request', 'GET', headers),
    { code: 'DEPTH_ZERO_SELF_SIGNED_CERT' })
})

test('operator ingress requires both a verified provider session and a fresh second-factor ticket', async t => {
  let time = 70_000
  let successful = 0
  const identities = new Map([['old-a', 'fixture-a']])
  const sessions = openOperatorSessions(':memory:', () => time)
  const make = (status, headers = {}, value = {}) => ({ status, headers, body: Buffer.from(JSON.stringify(value)) })
  const upstream = async (path, method, headers, body) => {
    assert.equal(headers.Host, 'judgefight.example.invalid')
    assert.equal(headers.Authorization, undefined)
    assert.ok(!headers.Cookie.includes(operatorSessionCookie))
    const provider = /(?:^|; )provider=([^;]+)/.exec(headers.Cookie)?.[1]
    if (path === '/api/authz/auth-request') {
      assert.equal(method, 'GET')
      const identity = identities.get(provider)
      return identity ? make(200, { 'remote-user': identity, 'remote-groups': 'judgefight-operators' }) : make(401)
    }
    assert.equal(path, '/auth/api/secondfactor/totp')
    if (!['first-a', 'first-b', 'old-a'].includes(provider) || JSON.parse(body).code !== 'synthetic-valid-otp') return make(401)
    const next = 'fresh-' + ++successful
    identities.set(next, provider === 'first-b' ? 'fixture-b' : 'fixture-a')
    return make(200, { 'set-cookie': ['provider=' + next + '; Path=/; Secure'] }, { status: 'OK' })
  }
  const server = createServer(createOperatorGate({ sessions, upstream, clock: () => time }))
  const listening = once(server, 'listening')
  server.listen(0, '127.0.0.1')
  await listening
  t.after(() => new Promise(resolve => server.close(() => { sessions.close(); resolve() })))
  const base = 'http://127.0.0.1:' + server.address().port
  const validate = (cookie, original = 'https://judgefight.example.invalid/moderation') => fetch(base + '/validate', {
    headers: { Cookie: cookie, 'X-Original-URL': original, 'Remote-User': 'fixture-a' }, redirect: 'manual'
  })
  const factor = (cookie, code = 'synthetic-valid-otp') => fetch(base + '/auth/api/secondfactor/totp', {
    method: 'POST', headers: { Cookie: cookie, 'Content-Type': 'application/json' }, body: JSON.stringify({ code })
  })
  const cookiesFrom = response => response.headers.getSetCookie().map(line => line.split(';', 1)[0]).join('; ')

  assert.equal((await validate('provider=old-a')).status, 401)
  assert.equal((await validate('provider=old-a', 'https://wrong.example/moderation')).status, 403)
  assert.equal((await factor('provider=first-a', 'synthetic-wrong-otp')).status, 401)
  const response = await factor('provider=old-a')
  assert.equal(response.status, 200)
  assert.ok(!cookiesFrom(response).includes(operatorSessionCookie))

  const firstA = cookiesFrom(await factor('provider=first-a'))
  const secondA = cookiesFrom(await factor('provider=first-a'))
  const firstB = cookiesFrom(await factor('provider=first-b'))
  assert.match(firstA, /__Host-judge-operator=/)
  assert.match(firstB, /__Host-judge-operator=/)
  assert.equal((await validate(firstA)).status, 200)
  assert.equal((await validate(firstB)).headers.get('remote-user'), 'fixture-b')
  assert.equal((await validate(firstB.split('; ')[0] + '; ' + firstA.split('; ')[1])).status, 401)

  time++
  sessions.change('disable', 'fixture-a')
  assert.equal((await validate(firstA)).status, 401)
  assert.equal((await validate(firstB)).status, 200)
  time++
  sessions.change('enable', 'fixture-a')
  assert.equal((await validate(secondA)).status, 401)
  time++
  const reauthenticated = cookiesFrom(await factor('provider=first-a'))
  assert.equal((await validate(reauthenticated)).status, 200)
  sessions.change('revoke')
  assert.equal((await validate(reauthenticated)).status, 401)
  assert.equal((await validate(firstB)).status, 401)
})
