import assert from 'node:assert/strict'
import { createHash, randomUUID } from 'node:crypto'
import test from 'node:test'
import { publicFixture, testDatabase } from '../bootstrap/public-fixture.js'
import { holdRestoredDatabase, replayRecoveryJournal } from '../../src/server/store/postgres/recovery.js'

const digest = bytes => createHash('sha256').update(bytes).digest('hex')

test('a restored database stays private until verified withdrawals and deletions replay atomically', {
  skip: !testDatabase && 'requires isolated PostgreSQL', timeout: 20_000
}, async t => {
  const fixture = await publicFixture()
  t.after(() => fixture.close())
  const { db } = fixture
  const now = fixture.now()
  const earlier = new Date(now - 31 * 86_400_000)
  const stalePrivate = await fixture.room('private synthetic recovery fixture')
  await db.query('UPDATE debate_case SET created_at=$2 WHERE id=$1', [stalePrivate.caseId, earlier])

  async function createPublicCopy(title) {
    const caseId = randomUUID()
    const revisionId = randomUUID()
    const publicId = randomUUID()
    const excerptId = randomUUID()
    await db.query(`INSERT INTO debate_case (id,owner_id,create_id,create_title,phase,created_at,started_at,deadline_at)
      VALUES ($1,'recovery-fixture',$2,$3,'closed',$4,$4,$5)`, [caseId, randomUUID(), title, earlier,
      new Date(earlier.getTime() + 60_000)])
    await db.query('INSERT INTO publication_revision VALUES ($1,$2,$3,$4,$5,$6)',
      [revisionId, caseId, publicId, randomUUID(), { title, aliases: { a: 'A', b: 'B' }, summary: title,
        outcome: 'a', ratio: { a: 60, b: 40 }, excerpts: [{ excerpt_id: excerptId, text: title }] }, earlier])
    await db.query('INSERT INTO publication_state VALUES ($1,$2,\'published\',1,$3)', [caseId, revisionId, earlier])
    return { caseId, revisionId, publicPath: '/p/' + publicId, excerptId }
  }

  const withdrawn = await createPublicCopy('stale public copy')
  const preserved = await createPublicCopy('different current revision')
  const visitor = fixture.browser()
  assert.equal((await visitor.send(withdrawn.publicPath)).status, 200)
  assert.equal((await stalePrivate.a.send(stalePrivate.base)).status, 200)

  await holdRestoredDatabase(db)
  async function blocked() {
    assert.deepEqual((await visitor.send('/public/verdicts')).data.items, [])
    assert.equal((await visitor.send(withdrawn.publicPath)).status, 404)
    assert.equal((await visitor.send(withdrawn.publicPath + '/excerpts/' + withdrawn.excerptId)).status, 404)
    assert.equal((await stalePrivate.a.send(stalePrivate.base)).status, 503)
  }
  await blocked()

  const window = { backupFloor: new Date(now - 3_600_000).toISOString(), writesStoppedAt: new Date(now + 1000).toISOString() }
  const at = new Date(now).toISOString()
  const events = [
    { event: 'publication', action: 'withdrawn', occurred_at: at, case_id: withdrawn.caseId,
      revision_id: withdrawn.revisionId },
    { event: 'publication', action: 'superseded', occurred_at: at, case_id: preserved.caseId,
      revision_id: randomUUID() },
    { event: 'retention', action: 'private_case_deleted', occurred_at: at, case_id: stalePrivate.caseId }
  ]
  const journal = overrides => Buffer.from(JSON.stringify({ version: 1, backup_floor: window.backupFloor,
    writes_stopped_at: window.writesStoppedAt, archive_checkpoint: new Date(now + 2000).toISOString(), events,
    ...overrides }))
  const good = journal()
  await assert.rejects(replayRecoveryJournal(db, good, '0'.repeat(64), window), /digest does not match/)
  const stale = journal({ archive_checkpoint: at })
  await assert.rejects(replayRecoveryJournal(db, stale, digest(stale), window), /does not cover/)
  const conflicting = journal({ events: [events[0], events[2], { ...events[2], case_id: preserved.caseId }] })
  await assert.rejects(replayRecoveryJournal(db, conflicting, digest(conflicting), window), /conflicts with the restored/)
  await blocked()
  assert.equal((await db.query('SELECT status FROM publication_state WHERE case_id=$1', [withdrawn.caseId])).rows[0].status,
    'published', 'a conflict must roll back a prior withdrawal')
  assert.equal((await db.query('SELECT id FROM debate_case WHERE id=$1', [stalePrivate.caseId])).rowCount, 1,
    'a conflict must roll back a prior deletion')

  assert.deepEqual(await replayRecoveryJournal(db, good, digest(good), window), { replayed: 3, alreadyVerified: false })
  assert.equal((await visitor.send(withdrawn.publicPath)).status, 404)
  assert.equal((await visitor.send(withdrawn.publicPath + '/excerpts/' + withdrawn.excerptId)).status, 404)
  assert.equal((await visitor.send(preserved.publicPath)).status, 200)
  assert.equal((await stalePrivate.a.send(stalePrivate.base)).status, 404)
  assert.deepEqual(await replayRecoveryJournal(db, good, digest(good), window), { replayed: 0, alreadyVerified: true })
  assert.equal((await db.query("SELECT 1 FROM publication_event WHERE action='withdrawn'")).rowCount, 1)
  assert.equal((await db.query('SELECT 1 FROM case_retention_event')).rowCount, 1)
})
