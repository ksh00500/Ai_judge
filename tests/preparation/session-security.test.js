import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { get } from 'node:https'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { base, fixture } from '../bootstrap/https-fixture.js'

const logout = '/api/v1/session/logout'
const newCase = () => ({ title: '가상 사건', create_id: randomUUID() })

test('ASVS 2.4.1: limits case creation, invitation and joining before parsing a request', async t => {
  const f = await fixture()
  t.after(f.app.close)
  const a = await f.participant()
  const b = await f.participant()
  const start = f.time()
  const rooms = await Promise.all(Array.from({ length: 7 }, () => a(base, 'POST', newCase())))
  assert.equal(rooms.filter(room => room.status === 201).length, 6)
  const limited = rooms.find(room => room.status === 429)
  assert.equal(limited.body.error.code, 'REQUEST_RATE_LIMITED')
  assert.equal(limited.headers['retry-after'], '60')
  const malformed = await f.call(base, { method: 'POST', cookie: a.cookie })
  assert.equal(malformed.status, 429)
  assert.equal(malformed.headers['cache-control'], 'no-store')
  const independent = await b(base, 'POST', newCase())
  assert.equal(independent.status, 201)

  const path = base + '/' + rooms.find(room => room.status === 201).body.case_id
  const codes = await Promise.all(Array.from({ length: 11 }, () => a(path + '/invite', 'POST', {})))
  assert.equal(codes.filter(result => result.status === 201).length, 10)
  assert.equal(codes.filter(result => result.status === 429).length, 1)
  const denied = await Promise.all(Array.from({ length: 13 }, () => b(path + '/join', 'POST', { invite_code: 'invalid' })))
  assert.equal(denied.filter(result => result.status === 404).length, 12)
  assert.equal(denied.filter(result => result.status === 429).length, 1)

  f.at(start + 59_200)
  assert.equal((await a(base, 'POST', newCase())).headers['retry-after'], '1')
  f.at(start + 60_000)
  assert.equal((await a(base, 'POST', newCase())).status, 201)
})

test('ASVS 2.4.1: new guest sessions share the actual peer limit across forwarded headers', async t => {
  const f = await fixture()
  t.after(f.app.close)
  const a = await f.participant()
  for (let index = 1; index < 120; index++) {
    const result = await f.call('/', { headers: { 'x-forwarded-for': '192.0.2.' + index } })
    assert.equal(result.status, 200)
    assert(result.headers['set-cookie'])
  }
  const blocked = await f.call('/', { headers: { 'x-forwarded-for': '192.0.2.200' } })
  assert.equal(blocked.status, 429)
  assert.equal(blocked.headers['set-cookie'], undefined)
  assert.equal((await a('/')).status, 200)
  assert.equal((await f.call('/?signed_out=1')).headers['set-cookie'], undefined)
  f.at(f.time() + 60_000)
  assert.equal((await f.call('/')).status, 200)
})

test('ASVS 7.4.4: logout closes existing subscriptions and revokes the token across restarts', async t => {
  const directory = mkdtempSync(join(tmpdir(), 'aj-session-'))
  const databasePath = join(directory, 'session.sqlite')
  const apps = []
  t.after(async () => {
    for (const app of apps) await app.close()
    rmSync(directory, { recursive: true, force: true })
  })
  const f = await fixture({ databasePath })
  apps.push(f.app)
  const { a, b, path, ready, send } = await f.room()
  await ready()
  const message = '가상의 접수 문장'
  assert.equal((await send(a, message)).status, 201)
  const crossOrigin = await f.call(logout, { method: 'POST', cookie: a.cookie, data: {}, headers: { origin: 'https://example.test' } })
  assert.equal(crossOrigin.status, 403)
  assert.equal(crossOrigin.headers['set-cookie'], undefined)
  assert.equal((await a(path)).status, 200)

  const { ended } = await new Promise((resolve, reject) => {
    const request = get(f.url + path + '/events', { ca: f.ca, headers: { cookie: a.cookie } }, response => {
      if (response.statusCode !== 200) {
        response.resume()
        reject(new Error('Expected an open event subscription, received ' + response.statusCode))
        return
      }
      let data = ''
      const ended = new Promise((end, fail) => {
        response.setEncoding('utf8')
        response.on('data', chunk => { data += chunk })
        response.on('end', () => end(data))
        response.on('error', fail)
      })
      resolve({ ended })
    })
    request.setTimeout(2500, () => request.destroy(new Error('Logout event timeout')))
    request.on('error', reject)
  })
  const signedOut = await a(logout, 'POST', {})
  assert.equal(signedOut.status, 200)
  assert.match(signedOut.headers['set-cookie'][0], /^aj_session=;.*HttpOnly; Secure; SameSite=Lax; Max-Age=0$/)
  assert.match(await ended, /event: session.revoked/)
  assert.equal((await a(path)).status, 401)
  assert.equal((await a(path + '/events')).status, 401)
  assert.equal((await send(a, '허가되지 않은 가상 전송')).status, 401)
  assert.equal((await a(logout, 'POST', {})).status, 200)
  assert.equal((await b(path)).status, 200)
  assert.equal((await b(path + '/messages?through_seq=1')).body.items[0].text, message)
  await f.app.close()

  const reopened = await fixture({ databasePath })
  apps.push(reopened.app)
  assert.equal((await reopened.call(path, { cookie: a.cookie })).status, 401)
  assert.equal((await reopened.call(path, { cookie: b.cookie })).status, 200)
  const guest = await reopened.participant()
  assert.equal((await guest(path)).status, 404)
})
