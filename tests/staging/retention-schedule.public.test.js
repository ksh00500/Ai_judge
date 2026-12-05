import assert from 'node:assert/strict'
import { randomBytes, randomUUID } from 'node:crypto'
import test from 'node:test'
import { grantRetentionAccess } from '../../scripts/staging/retention-access.mjs'
import { runRetentionSchedule } from '../../scripts/staging/retention.mjs'
import { openDatabase } from '../../src/server/store/postgres/connection.js'
import { migrateDatabase } from '../../src/server/store/postgres/migrate.js'
import { holdRestoredDatabase } from '../../src/server/store/postgres/recovery.js'

const testDatabase = process.env.AI_JUDGE_TEST_DATABASE_URL

test('scheduled retention waits for recovery, then removes only due content using the maintenance role', {
  skip: !testDatabase && 'requires isolated PostgreSQL', timeout: 20_000
}, async () => {
  const schema = 'ajtest_' + randomBytes(12).toString('hex')
  const now = Date.UTC(2026, 11, 4)
  const at = new Date(now)
  const due = new Date(now - 31 * 86_400_000)
  const db = openDatabase(testDatabase, { schema, clock: () => now })
  const stop = new AbortController()
  let schedule, roleCreated = false
  try {
    await migrateDatabase(db)
    await db.query('CREATE ROLE ajstage_retention NOLOGIN')
    roleCreated = true
    await db.query('GRANT USAGE ON SCHEMA ' + schema + ' TO ajstage_retention')
    await grantRetentionAccess(db)
    const retentionDb = {
      now: db.now,
      transaction: work => db.transaction(async client => {
        await client.query('SET LOCAL ROLE ajstage_retention')
        return work(client)
      }),
      query: (sql, params) => retentionDb.transaction(client => client.query(sql, params))
    }
    for (const query of ['SELECT text FROM debate_message', 'SELECT actual FROM ai_call_ledger',
      'UPDATE report SET category=\'privacy\'', 'DELETE FROM case_retention_event', 'DELETE FROM moderation_action']) {
      await assert.rejects(retentionDb.query(query), { code: '42501' })
    }

    const privateCase = randomUUID()
    const publishedCase = randomUUID()
    const recentCase = randomUUID()
    for (const [id, time, phase] of [[privateCase, due, 'preparing'], [publishedCase, due, 'closed'], [recentCase, at, 'preparing']]) {
      const deadline = phase === 'closed' ? due : null
      await db.query(`INSERT INTO debate_case (id,owner_id,create_id,create_title,phase,created_at,started_at,deadline_at)
        VALUES ($1,'fixture',$2,'Private original',$3,$4,$5,$6)`,
        [id, randomUUID(), phase, time, deadline && new Date(deadline.getTime() - 60_000), deadline])
    }
    const publicId = randomUUID()
    const revision = randomUUID()
    await db.query('INSERT INTO publication_revision VALUES ($1,$2,$3,$4,$5,$6)',
      [revision, publishedCase, publicId, randomUUID(), { excerpts: [{ text: 'Public excerpt', source_ref_id: 'm-1' }] }, due])
    await db.query("INSERT INTO publication_state (case_id,revision_id,status,published_at) VALUES ($1,$2,'published',$3)",
      [publishedCase, revision, due])
    await db.query("INSERT INTO publication_withdrawal_key VALUES ($1,'A','fixture-a',NULL,NULL),($1,'B','fixture-b',NULL,NULL)", [publishedCase])
    await db.query(`INSERT INTO debate_message (case_id,seq,event_id,author_side,client_message_id,text,accepted_at)
      VALUES ($1,1,1,'A',$2,'Private original',$3)`, [publishedCase, randomUUID(), due])
    await holdRestoredDatabase(db)

    const paused = Promise.withResolvers()
    const complete = Promise.withResolvers()
    const repeat = Promise.withResolvers()
    schedule = runRetentionSchedule({ db: retentionDb, signal: stop.signal, interval: 10, log(event) {
      if (event.event === 'retention_recovery_pending') paused.resolve()
      else if (event.event === 'retention_failed') {
        const error = new Error('Retention schedule failed with the restricted role')
        paused.reject(error)
        complete.reject(error)
        repeat.reject(error)
        stop.abort()
      } else if (event.private_cases_deleted || event.published_cases_redacted) complete.resolve(event)
      else repeat.resolve(event)
    } })
    const completion = Promise.all([complete.promise, repeat.promise])
    completion.catch(() => {})
    await paused.promise
    assert.equal((await db.query('SELECT count(*) FROM debate_case')).rows[0].count, '3')
    await db.query('UPDATE database_recovery SET journal_sha256=$1', ['a'.repeat(64)])
    const [first, second] = await completion
    assert.deepEqual(first, { event: 'retention_completed', private_cases_deleted: 1, published_cases_redacted: 1 })
    assert.deepEqual(second, { event: 'retention_completed', private_cases_deleted: 0, published_cases_redacted: 0 })
    assert.equal((await db.query('SELECT 1 FROM debate_case WHERE id=$1', [privateCase])).rowCount, 0)
    assert.equal((await db.query('SELECT 1 FROM debate_case WHERE id=$1', [recentCase])).rowCount, 1)
    assert.equal((await db.query('SELECT 1 FROM debate_message WHERE case_id=$1', [publishedCase])).rowCount, 0)
    assert.equal((await db.query('SELECT 1 FROM publication_withdrawal_key WHERE case_id=$1', [publishedCase])).rowCount, 2)
    assert.deepEqual((await db.query('SELECT preview FROM publication_revision WHERE id=$1', [revision])).rows[0].preview,
      { excerpts: [{ text: 'Public excerpt' }] })
    assert.deepEqual((await db.query("SELECT item->>'action' AS action FROM audit_lifecycle_event ORDER BY action")).rows,
      [{ action: 'private_case_deleted' }, { action: 'published_private_deleted' }])
  } finally {
    stop.abort()
    await schedule
    try {
      await db.query('DROP SCHEMA IF EXISTS ' + schema + ' CASCADE')
      if (roleCreated) await db.query('DROP ROLE ajstage_retention')
    } finally {
      await db.close()
    }
  }
})
