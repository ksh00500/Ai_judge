import assert from 'node:assert/strict'
import { createHash, randomUUID } from 'node:crypto'
import test from 'node:test'
import { publicFixture, testDatabase } from '../bootstrap/public-fixture.js'
import { archiveDuePublishedCases } from '../../src/server/store/postgres/publication-retention.js'
import { holdRestoredDatabase, replayRecoveryJournal } from '../../src/server/store/postgres/recovery.js'

test('archives private content after 30 days while both saved receipts still withdraw the public copy', {
  skip: !testDatabase && 'requires isolated PostgreSQL', timeout: 20_000
}, async t => {
  const f = await publicFixture()
  t.after(() => f.close())
  const room = await f.room('Synthetic private title')
  const started = await room.ready(1, ['Private A argument', 'Private B argument'])
  const deadline = started + 60_000
  const beforeArchive = deadline + 15_000
  f.setTime(beforeArchive)
  await f.worker.tick({ wait: true })
  const path = room.base + '/publication'
  const draft = await room.a.send(path + '/revisions', { method: 'POST', body: {
    request_id: randomUUID(), expected_revision_id: null, title: 'Public version', aliases: { a: 'A', b: 'B' },
    summary: 'Approved summary', excerpts: [{ source_ref_id: 'm-1', text: 'Approved excerpt' }]
  } })
  assert.equal(draft.status, 201)
  const revisionId = draft.data.revision_id
  for (const user of [room.a, room.b]) {
    const consent = await user.send(path + '/consent/me', { method: 'PUT', body: { revision_id: revisionId, request_id: randomUUID() } })
    assert.equal(consent.status, 200)
  }
  const { public_id: publicId } = (await room.a.send(path)).data
  const visitor = f.browser()
  const publicPath = '/p/' + publicId
  const visibleBefore = (await visitor.send(publicPath)).data
  const excerptPath = publicPath + '/excerpts/' + visibleBefore.excerpts[0].excerpt_id
  const report = await visitor.send(publicPath + '/reports', { method: 'POST', body: { request_id: randomUUID(), category: 'privacy' } })
  assert.equal(report.status, 201)

  const issue = async user => {
    const result = await user.send(path + '/recovery/issue', { method: 'POST', body: { long_term: true } })
    assert.equal(result.status, 201)
    return result.data.recovery_code
  }
  const codeBody = (method, code) => ({ method, body: { recovery_code: code } })
  const confirm = (user, code) => user.send(path + '/recovery/confirm', codeBody('POST', code))
  const redeem = (user, code) => user.send(path + '/recovery/redeem', codeBody('POST', code))
  const aCode = await issue(room.a)
  assert.equal((await redeem(visitor, aCode)).status, 404)
  assert.equal((await confirm(room.b, aCode)).status, 404)
  assert.equal((await confirm(room.a, aCode)).status, 204)
  assert.equal((await confirm(room.a, aCode)).status, 204)
  const pendingA = await issue(room.a)
  const oldestB = await issue(room.b)
  assert.equal((await confirm(room.b, oldestB)).status, 204)
  const bCode = await issue(room.b)
  assert.equal((await confirm(room.b, bCode)).status, 204)
  assert.equal((await redeem(visitor, oldestB)).status, 404)

  const due = deadline + 30 * 86_400_000
  f.setTime(due - 1)
  assert.equal(await archiveDuePublishedCases(f.db), 0)
  f.setTime(due)
  const archived = await Promise.all([archiveDuePublishedCases(f.db), archiveDuePublishedCases(f.db)])
  assert.equal(archived[0] + archived[1], 1)
  assert.equal(await archiveDuePublishedCases(f.db), 0)

  for (const table of ['participant', 'participant_invite', 'preparation_revision', 'debate_message', 'case_event',
    'close_snapshot', 'evaluation_job', 'recovery_code', 'recovery_grant']) {
    assert.equal((await f.db.query('SELECT 1 FROM ' + table + ' WHERE case_id=$1', [room.caseId])).rowCount, 0, table)
  }
  const { rows: [remaining] } = await f.db.query('SELECT create_title,private_purged_at FROM debate_case WHERE id=$1', [room.caseId])
  assert.equal(remaining.create_title, '보관 기간이 지난 사건')
  assert.equal(remaining.private_purged_at.getTime(), due)
  const { rows: [recorded] } = await f.db.query("SELECT item FROM audit_lifecycle_event WHERE item->>'action'='published_private_deleted'")
  assert.equal(recorded.item.case_id, room.caseId)
  assert.equal((await f.db.query('SELECT 1 FROM report WHERE id=$1', [report.data.report_id])).rowCount, 1)
  assert.deepEqual((await visitor.send(publicPath)).data, visibleBefore)
  assert.equal((await visitor.send(excerptPath)).data.text, 'Approved excerpt')
  const { rows: [revision] } = await f.db.query('SELECT preview FROM publication_revision WHERE id=$1', [revisionId])
  assert.ok(!Object.hasOwn(revision.preview.excerpts[0], 'source_ref_id'))

  // Reinsert an older private snapshot of this case while preserving the confirmed keys it already had.
  await f.db.query("UPDATE debate_case SET private_purged_at=NULL,create_title='Synthetic backup private title' WHERE id=$1", [room.caseId])
  await f.db.query('INSERT INTO preparation_revision VALUES ($1,1,$2)', [room.caseId, { title: 'Synthetic backup private title' }])
  await holdRestoredDatabase(f.db)
  assert.equal((await visitor.send(publicPath)).status, 404)
  const window = { backupFloor: new Date(due - 1000).toISOString(), writesStoppedAt: new Date(due + 1000).toISOString() }
  const journal = Buffer.from(JSON.stringify({ version: 1, backup_floor: window.backupFloor,
    writes_stopped_at: window.writesStoppedAt, archive_checkpoint: window.writesStoppedAt,
    events: [{ event: 'retention', action: 'published_private_deleted', case_id: room.caseId, occurred_at: new Date(due).toISOString() }] }))
  assert.deepEqual(await replayRecoveryJournal(f.db, journal, createHash('sha256').update(journal).digest('hex'), window),
    { replayed: 1, alreadyVerified: false })
  assert.equal((await f.db.query('SELECT 1 FROM preparation_revision WHERE case_id=$1', [room.caseId])).rowCount, 0)
  assert.equal((await visitor.send(publicPath)).status, 200)

  const browserA = f.browser()
  const browserB = f.browser()
  assert.equal((await redeem(browserA, pendingA)).status, 404)
  assert.equal((await redeem(browserA, aCode)).status, 200)
  assert.equal((await redeem(browserB, bCode)).status, 200)
  const rights = await browserA.send(path)
  assert.equal(rights.status, 200)
  assert.ok(!rights.data.preview)
  assert.equal((await browserA.send(room.base + '/messages')).status, 401)
  const vote = { revision_id: revisionId, request_id: randomUUID() }
  assert.equal((await browserA.send(path + '/consent/me', { method: 'PUT', body: vote })).status, 401)
  assert.equal((await browserB.send(path + '/withdraw', { method: 'POST', body: vote })).status, 200)
  assert.equal((await visitor.send(publicPath)).status, 404)
  assert.equal((await visitor.send(excerptPath)).status, 404)
  assert.equal((await redeem(visitor, aCode)).status, 404)
})
