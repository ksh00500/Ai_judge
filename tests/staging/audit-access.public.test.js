import assert from 'node:assert/strict'
import { randomBytes, randomUUID } from 'node:crypto'
import test from 'node:test'
import { openDatabase } from '../../src/server/store/postgres/connection.js'
import { migrateDatabase } from '../../src/server/store/postgres/migrate.js'
import { readAuditLifecycle, restrictAuditRole } from '../../scripts/staging/audit-access.mjs'

const testDatabase = process.env.AI_JUDGE_TEST_DATABASE_URL

async function deny(client, sql, code = '42501') {
  await client.query('SAVEPOINT denied_operation')
  try {
    await assert.rejects(client.query(sql), { code })
  } finally {
    await client.query('ROLLBACK TO SAVEPOINT denied_operation')
    await client.query('RELEASE SAVEPOINT denied_operation')
  }
}

test('the staging audit collector reads only projected events and service roles cannot change recorded events', {
  skip: !testDatabase && 'requires isolated PostgreSQL'
}, async () => {
  const schema = 'ajtest_' + randomBytes(12).toString('hex')
  const db = openDatabase(testDatabase, { schema })
  const rollbackFixture = new Error('Discard isolated fixture')
  try {
    await migrateDatabase(db)
    await assert.rejects(db.transaction(async client => {
      for (const role of ['audit', 'web', 'worker', 'reconciliation']) {
        await client.query('CREATE ROLE ajstage_' + role + ' NOLOGIN')
        await client.query(`GRANT USAGE ON SCHEMA ${schema} TO ajstage_${role}`)
      }
      // Seed the earlier staging grants so the test also covers an installed database upgrade.
      await client.query(`
        GRANT SELECT ON moderation_action TO ajstage_audit;
        GRANT SELECT, INSERT, UPDATE ON publication_event TO ajstage_web;
        GRANT SELECT, INSERT ON moderation_action TO ajstage_web;
        GRANT USAGE ON SEQUENCE publication_event_id_seq TO ajstage_web;
      `)
      await restrictAuditRole(client)

      const caseId = randomUUID()
      const revisionId = randomUUID()
      const reportId = randomUUID()
      const actionId = randomUUID()
      const caseInput = 'Private synthetic argument'
      const moderationReason = 'Private synthetic moderation reason'
      await client.query(`INSERT INTO debate_case (id, owner_id, create_id, create_title, created_at)
        VALUES ($1,'fixture',$2,$3,now())`, [caseId, randomUUID(), caseInput])
      await client.query(`INSERT INTO publication_revision (id, case_id, public_id, request_id, preview, created_at)
        VALUES ($1,$2,$3,$4,'{}',now())`, [revisionId, caseId, randomUUID(), randomUUID()])
      await client.query(`INSERT INTO report (id,case_id,public_id,revision_id,request_id,category,received_at)
        SELECT $1,case_id,public_id,id,$3,'privacy',now() FROM publication_revision WHERE id=$2`,
      [reportId, revisionId, randomUUID()])
      await client.query(`INSERT INTO moderation_action VALUES ($1,$2,'private-operator','hide',$3,now(),'{}')`,
        [reportId, actionId, moderationReason])

      await client.query('SET LOCAL ROLE ajstage_web')
      await client.query(`INSERT INTO publication_event (case_id,revision_id,action,happened_at)
        VALUES ($1,$2,'published',now()), ($1,$2,'withdrawn',now() - interval '91 days'), ($1,$2,'preview',now())`,
      [caseId, revisionId])
      await deny(client, "UPDATE publication_event SET action='hidden'")
      await deny(client, 'DELETE FROM publication_event')
      await deny(client, "UPDATE moderation_action SET reason='changed'")
      await deny(client, 'DELETE FROM moderation_action')
      await client.query('RESET ROLE')

      await client.query('SET LOCAL ROLE ajstage_audit')
      const events = (await readAuditLifecycle(client)).sort((a, b) => a.event.localeCompare(b.event))
      assert.equal(events.length, 2)
      const [{ occurred_at: moderatedAt, ...moderation }, { occurred_at: publishedAt, ...publication }] = events
      assert.ok(Number.isFinite(Date.parse(moderatedAt)))
      assert.ok(Number.isFinite(Date.parse(publishedAt)))
      assert.deepEqual(moderation, { event: 'moderation', report_id: reportId, request_id: actionId, action: 'hide' })
      assert.deepEqual(publication, { event: 'publication', case_id: caseId, revision_id: revisionId, action: 'published' })
      for (const table of ['debate_case', 'debate_message', 'moderation_action', 'publication_event']) {
        await deny(client, 'SELECT * FROM ' + table)
      }
      const { rows: [{ writable }] } = await client.query(`
        SELECT has_table_privilege('audit_lifecycle_event','INSERT, UPDATE, DELETE, TRUNCATE') AS writable
      `)
      assert.equal(writable, false)
      await deny(client, 'DELETE FROM audit_lifecycle_event', '55000')
      await deny(client, 'INSERT INTO publication_event (case_id) VALUES (gen_random_uuid())')
      await client.query('RESET ROLE')

      for (const role of ['worker', 'reconciliation']) {
        await client.query('SET LOCAL ROLE ajstage_' + role)
        await deny(client, 'SELECT * FROM audit_lifecycle_event')
        await deny(client, 'DELETE FROM moderation_action')
        await client.query('RESET ROLE')
      }
      throw rollbackFixture
    }), error => error === rollbackFixture)
  } finally {
    try {
      await db.query('DROP SCHEMA IF EXISTS ' + schema + ' CASCADE')
    } finally {
      await db.close()
    }
  }
})
