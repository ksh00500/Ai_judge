import test from 'node:test'
import assert from 'node:assert/strict'
import { randomBytes, randomUUID } from 'node:crypto'
import { request } from 'node:https'
import { localCertificate } from '../../scripts/local/dev.js'
import { createPublicApplication } from '../../src/server/public-app.js'
import { openDatabase } from '../../src/server/store/postgres/connection.js'
import { migrateDatabase } from '../../src/server/store/postgres/migrate.js'
import { proxyPeer } from '../../scripts/staging/proxy-peer.mjs'
import { publicFixture, testDatabase } from './public-fixture.js'

function post(origin, ca, path, input, headers = {}) {
  const body = JSON.stringify(input)
  return new Promise((resolve, reject) => {
    const outgoing = request(origin + '/api/v2' + path, {
      method: 'POST',
      ca,
      headers: { Origin: origin, 'Content-Type': 'application/json', ...headers }
    }, response => {
      response.on('error', reject)
      response.resume()
      response.once('end', () => resolve({ status: response.statusCode, retry: response.headers['retry-after'],
        cookie: response.headers['set-cookie']?.[0]?.split(';')[0] }))
    })
    outgoing.setTimeout(5_000, () => outgoing.destroy(new Error('Local request timed out.')))
    outgoing.on('error', reject)
    outgoing.end(body)
  })
}

function createRoom(origin, ca, cookie, headers) {
  return post(origin, ca, '/cases', { create_id: randomUUID(), title: '공유 한도 검증' }, { Cookie: cookie, ...headers })
}

test('public request quotas share one window across independent application listeners', {
  skip: !testDatabase && 'requires isolated PostgreSQL', timeout: 20_000
}, async t => {
  const fixture = await publicFixture()
  const otherDb = openDatabase(testDatabase, { schema: fixture.schema, clock: fixture.now })
  const other = await createPublicApplication({ db: otherDb })
  t.after(async () => {
    await other.close()
    await otherDb.close()
    await fixture.close()
  })
  const tls = localCertificate()
  const otherOrigin = await other.listen(tls)
  const browser = fixture.browser()
  const unrelated = fixture.browser()
  for (const session of [browser, unrelated]) {
    assert.equal((await session.send('/session', { method: 'POST' })).status, 201)
  }

  const requests = Array.from({ length: 12 }, (_, index) => index % 2
    ? createRoom(fixture.origin, fixture.ca, browser.cookie())
    : createRoom(otherOrigin, tls.ca, browser.cookie()))
  const results = await Promise.all(requests)
  assert.equal(results.filter(result => result.status === 201).length, 6)
  const rejected = results.filter(result => result.status === 429)
  assert.equal(rejected.length, 6)
  assert.ok(rejected.every(result => result.retry === '60'))
  assert.equal((await fixture.db.query('SELECT count(*)::integer AS count FROM debate_case')).rows[0].count, 6)

  const distinct = await createRoom(otherOrigin, tls.ca, unrelated.cookie())
  assert.equal(distinct.status, 201)
  const nextWindow = fixture.now() + 60_000
  fixture.setTime(nextWindow)
  const resumed = await createRoom(fixture.origin, fixture.ca, browser.cookie())
  assert.equal(resumed.status, 201)
  const { rows } = await fixture.db.query('SELECT DISTINCT window_start::text FROM public_request_limit')
  assert.deepEqual(rows, [{ window_start: String(nextWindow) }])
})

test('verified proxy visitors have independent peer limits across shared application listeners', {
  skip: !testDatabase && 'requires isolated PostgreSQL', timeout: 20_000
}, async t => {
  const schema = 'ajtest_' + randomBytes(12).toString('hex')
  const proxyToken = randomBytes(32).toString('hex')
  const resolvePeer = proxyPeer(proxyToken)
  const peers = [['192.0.2.10', proxyToken], ['192.0.2.11', proxyToken]]
  const clock = () => Date.UTC(2026, 11, 4)
  const databases = [openDatabase(testDatabase, { schema, clock }), openDatabase(testDatabase, { schema, clock })]
  const [db] = databases
  const apps = []
  t.after(async () => {
    await Promise.all(apps.map(app => app.close()))
    await db.query('DROP SCHEMA IF EXISTS ' + schema + ' CASCADE')
    await Promise.all(databases.map(database => database.close()))
  })
  await migrateDatabase(db)
  const tls = localCertificate()
  const origins = []
  for (const database of databases) {
    const app = await createPublicApplication({ db: database, resolvePeer })
    apps.push(app)
    origins.push(await app.listen(tls))
  }
  const headers = ([visitor, token]) => ({ 'X-Judgefight-Visitor-IP': visitor, 'X-Judgefight-Proxy-Peer-Token': token })
  const openSession = async (origin, peer) => {
    const result = await post(origin, tls.ca, '/session', {}, headers(peer))
    assert.equal(result.status, 201)
    return result.cookie
  }
  for (let session = 0; session < 5; session++) {
    const cookie = await openSession(origins[0], peers[0])
    const rooms = await Promise.all(origins.flatMap(origin =>
      Array.from({ length: 3 }, () => createRoom(origin, tls.ca, cookie, headers(peers[0])))))
    assert.ok(rooms.every(room => room.status === 201))
  }
  const blocked = await openSession(origins[1], peers[0])
  assert.equal((await createRoom(origins[1], tls.ca, blocked, headers(peers[0]))).status, 429)
  const allowed = await openSession(origins[0], peers[1])
  assert.equal((await createRoom(origins[0], tls.ca, allowed, headers(peers[1]))).status, 201)
  const direct = await openSession(origins[1], [peers[0][0], 'wrong-synthetic-token'])
  assert.equal((await createRoom(origins[1], tls.ca, direct,
    headers([peers[0][0], 'wrong-synthetic-token']))).status, 201)
  const { rows } = await db.query("SELECT hits FROM public_request_limit WHERE bucket LIKE 'case-create:peer:%' ORDER BY hits")
  assert.deepEqual(rows.map(row => row.hits), [1, 1, 30])
})

test('proxy peer accepts one valid address only on the authorized loopback path', () => {
  const token = randomBytes(32).toString('hex')
  const peer = proxyPeer(token)
  const inspect = (address, value = token, remoteAddress = '127.0.0.1') => peer({ socket: { remoteAddress },
    headers: { 'x-judgefight-visitor-ip': address, 'x-judgefight-proxy-peer-token': value,
      'x-forwarded-for': '203.0.113.3' } })
  assert.equal(inspect('2001:0DB8:0:0:0:0:0:8'), '2001:db8::8')
  assert.equal(inspect('192.0.2.2'), '192.0.2.2')
  assert.equal(inspect('192.0.2.2', token, '192.0.2.3'), '192.0.2.3')
  for (const address of [null, '192.0.2.2, 192.0.2.3', '192.0.2.2:80', 'fe80::1%eth0']) {
    assert.equal(inspect(address), '127.0.0.1')
  }
  assert.equal(inspect('192.0.2.2', ''), '127.0.0.1')
})
