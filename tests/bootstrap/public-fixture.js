import assert from 'node:assert/strict'
import { randomBytes, randomUUID } from 'node:crypto'
import { request } from 'node:https'
import { createPublicApplication } from '../../src/server/app.js'
import { localCertificate } from '../../scripts/local/dev.js'
import { createPublicWorker } from '../../src/server/evaluation/worker.js'
import { friendlyFixture } from '../../src/server/fixtures/friendly.js'
import { openDatabase } from '../../src/server/store/postgres/connection.js'
import { migrateDatabase } from '../../src/server/store/postgres/migrate.js'

export const testDatabase = process.env.AI_JUDGE_TEST_DATABASE_URL

export async function publicFixture({ liveClock = false, provider, maxConcurrent, allowPublication,
  delayJitter, logger, auditLogger, membership = null } = {}) {
  assert.ok(testDatabase, 'AI_JUDGE_TEST_DATABASE_URL is required')
  const schema = 'ajtest_' + randomBytes(12).toString('hex')
  let instant = Date.UTC(2026, 10, 30, 23, 58)
  const clock = liveClock ? undefined : () => instant
  const db = openDatabase(testDatabase, { schema, clock })
  let app, worker
  try {
    await migrateDatabase(db)
    const setup = openDatabase(testDatabase, { schema, clock })
    try { assert.deepEqual(await migrateDatabase(setup), []) } finally { await setup.close() }
    app = await createPublicApplication({ db, membership, logger, auditLogger, publicationReady: allowPublication,
      authorizeOperator: request => request.headers.authorization === 'Bearer isolated-preview-operator'
        ? 'test-operator' : null })
    const tls = localCertificate()
    const origin = await app.listen(tls)
    worker = createPublicWorker({ db, maxConcurrent, jitter: delayJitter, provider: typeof provider === 'function'
      ? provider(db) : friendlyFixture })
    function browser({ operator = false } = {}) {
      let cookie
      return {
        cookie: () => cookie,
        async send(path, { method = 'GET', body, headers = {}, raw = false } = {}) {
          const options = { method, ca: tls.ca, headers: { ...headers } }
          if (cookie) options.headers.Cookie = cookie
          if (operator) options.headers.Authorization = 'Bearer isolated-preview-operator'
          if (method !== 'GET') {
            options.headers.Origin ??= origin
            options.headers['Content-Type'] ??= 'application/json'
          }
          return new Promise((resolve, reject) => {
            const req = request(origin + '/api/v2' + path, options, response => {
              if (response.headers['set-cookie']) cookie = response.headers['set-cookie'][0].split(';')[0]
              if (raw) { resolve({ status: response.statusCode, headers: response.headers, response }); return }
              let text = ''
              response.setEncoding('utf8')
              response.on('data', chunk => { text += chunk })
              response.on('end', () => {
                try { resolve({ status: response.statusCode, headers: response.headers, data: text ? JSON.parse(text) : null }) }
                catch (error) { reject(error) }
              })
              response.on('error', reject)
            })
            req.on('error', reject)
            req.end(method === 'GET' ? undefined : JSON.stringify(body ?? {}))
          })
        }
      }
    }

    async function room(title = '피자 마지막 조각', roundSeconds = 60) {
      const a = browser()
      const b = browser()
      await Promise.all([a.send('/session', { method: 'POST' }), b.send('/session', { method: 'POST' })])
      const body = { create_id: randomUUID(), title }
      if (roundSeconds !== null) body.round_seconds = roundSeconds
      const created = await a.send('/cases', { method: 'POST', body })
      assert.equal(created.status, 201)
      const base = '/c/' + created.data.case_id
      const invite = await a.send(base + '/invite', { method: 'POST' })
      assert.equal(invite.status, 201)
      const joined = await b.send(base + '/join', { method: 'POST', body: { invite_code: invite.data.invite_code } })
      assert.equal(joined.status, 200)
      return { a, b, base, caseId: created.data.case_id,
        async ready(revision = 1, openings = ['A 쪽의 첫 의견이에요.', 'B 쪽의 첫 의견이에요.']) {
          const values = await Promise.all([a,b].map((user, index) => user.send(base + '/readiness/me', {
            method: 'PUT', body: { preparation_revision: revision, ready: true, opening_text: openings[index] }
          })))
          assert.deepEqual(values.map(value => value.status), [200,200])
          const live = (await a.send(base)).data
          assert.equal(live.phase, 'live')
          return Date.parse(live.started_at)
        },
        send(user, text, id = randomUUID()) {
          return user.send(base + '/messages', { method: 'POST', body: { client_message_id: id, text } })
        }
      }
    }
    return { db, browser, room, worker, origin, schema, ca: tls.ca, now: () => liveClock ? Date.now() : instant,
      setTime(value) { assert.ok(!liveClock); instant = value },
      async close() {
        await app.close()
        await worker.close()
        await db.query('DROP SCHEMA "' + schema + '" CASCADE')
        await db.close()
      }
    }
  } catch (error) {
    await app?.close()
    await worker?.close()
    await db.query('DROP SCHEMA IF EXISTS "' + schema + '" CASCADE').catch(() => {})
    await db.close()
    throw error
  }
}
