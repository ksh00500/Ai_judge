import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import test from 'node:test'
import { publicFixture, testDatabase } from '../bootstrap/public-fixture.js'
import { createPostgresBudget } from '../../src/server/store/postgres/budget.js'
import { purgeDuePrivateCases } from '../../src/server/store/postgres/retention.js'
import { archiveDuePublishedCases } from '../../src/server/store/postgres/publication-retention.js'

test('retention removes due private rooms and preserves public cases, active jobs and billed usage', {
  skip: !testDatabase && 'requires isolated PostgreSQL', timeout: 20_000
}, async t => {
  const f = await publicFixture()
  t.after(() => f.close())
  const now = f.now()
  const day = 86_400_000
  const privateMarker = 'synthetic private retention marker'
  const addRoom = async (phase, age) => {
    const id = randomUUID()
    const date = new Date(now - age)
    const deadline = phase === 'preparing' ? null : date
    const start = deadline ? new Date(date.getTime() - 60_000) : null
    await f.db.query(`INSERT INTO debate_case (id,owner_id,create_id,create_title,phase,created_at,started_at,deadline_at)
      VALUES ($1,'fixture',$2,$3,$4,$5,$6,$7)`, [id, randomUUID(), privateMarker, phase, date, start, deadline])
    return id
  }
  const dueUnstarted = await addRoom('preparing', day)
  const notYetUnstarted = await addRoom('preparing', day - 1)
  const dueClosed = await addRoom('closed', 30 * day)
  const notYetClosed = await addRoom('closed', 30 * day - 1)
  const publicRoom = await addRoom('closed', 31 * day)
  const roomUnderReview = await addRoom('closed', 31 * day)
  const awaitingWorker = await addRoom('closed', 31 * day)

  await f.db.query("INSERT INTO participant (case_id,side,session_id) VALUES ($1,'A','fixture-session')", [dueUnstarted])
  await f.db.query("INSERT INTO participant_invite (case_id,token_hash,expires_at) VALUES ($1,'fixture-digest',$2)",
    [dueUnstarted, new Date(now)])
  await f.db.query('INSERT INTO preparation_revision VALUES ($1,1,$2)', [dueClosed, { title: privateMarker }])
  await f.db.query(`INSERT INTO debate_message (case_id,seq,event_id,author_side,client_message_id,text,accepted_at)
    VALUES ($1,1,1,'A',$2,$3,$4)`, [dueClosed, randomUUID(), privateMarker, new Date(now)])

  for (const [room, status] of [[dueClosed, 'completed'], [awaitingWorker, 'queued']]) {
    const closeId = randomUUID()
    await f.db.query('INSERT INTO close_snapshot VALUES ($1,$2,1,1,$3,$3,$4)',
      [closeId, room, new Date(now), { raw: privateMarker }])
    await f.db.query('INSERT INTO evaluation_job (case_id,close_id,status,verdict) VALUES ($1,$2,$3,$4)',
      [room, closeId, status, { explanation: privateMarker }])
  }
  const publicId = randomUUID()
  const originalPreview = { title: 'Approved public title', aliases: { a: 'A', b: 'B' },
    summary: 'Approved public summary', outcome: 'a', ratio: { a: 60, b: 40 }, excerpts: [] }
  for (const [room, id, status] of [[publicRoom, publicId, 'published'], [roomUnderReview, randomUUID(), 'withdrawn']]) {
    const revision = randomUUID()
    await f.db.query('INSERT INTO publication_revision VALUES ($1,$2,$3,$4,$5,$6)',
      [revision, room, id, randomUUID(), originalPreview, new Date(now)])
    await f.db.query('INSERT INTO publication_state (case_id,revision_id,status,published_at) VALUES ($1,$2,$3,$4)',
      [room, revision, status, status === 'published' ? new Date(now) : null])
    if (status === 'withdrawn') {
      await f.db.query(`INSERT INTO report (id,case_id,public_id,revision_id,request_id,category,received_at)
        VALUES ($1,$2,$3,$4,$5,'privacy',$6)`, [randomUUID(), room, id, revision, randomUUID(), new Date(now)])
    }
  }

  const budget = createPostgresBudget(f.db, 'retention-fixture')
  const chargeId = await budget.reserve(dueClosed, 580_000_000, 'fixture', 'final', 'fixture')
  assert.ok(chargeId)
  assert.ok(await budget.sent(chargeId))
  const dayOfCharge = new Date(now).toISOString().slice(0, 10)
  assert.equal(await budget.reconcile({ ledger_id: chargeId, matched_by: 'client_request_id', request_ref: chargeId,
    evidence_ref: 'fixture-charge', charge_date: dayOfCharge, charged_nanos: 580_000_000 }, 'fixture-auditor'), 'reconciled')

  const removed = await Promise.all([purgeDuePrivateCases(f.db), purgeDuePrivateCases(f.db)])
  assert.equal(removed[0] + removed[1], 2)
  assert.equal(await purgeDuePrivateCases(f.db), 0)
  assert.equal(await archiveDuePublishedCases(f.db), 0, 'previously published cases without saved codes stay protected')
  const { rows: cases } = await f.db.query('SELECT id FROM debate_case')
  assert.deepEqual(new Set(cases.map(row => row.id)),
    new Set([notYetUnstarted, notYetClosed, publicRoom, roomUnderReview, awaitingWorker]))
  for (const table of ['participant', 'participant_invite', 'preparation_revision', 'debate_message', 'close_snapshot', 'evaluation_job']) {
    const { rowCount } = await f.db.query('SELECT 1 FROM ' + table + ' WHERE case_id=ANY($1::uuid[])',
      [[dueUnstarted, dueClosed]])
    assert.equal(rowCount, 0, table + ' held expired data')
  }

  const { rows: journal } = await f.db.query('SELECT case_id,deleted_at FROM case_retention_event')
  assert.deepEqual(new Set(journal.map(row => row.case_id)), new Set([dueUnstarted, dueClosed]))
  assert.ok(journal.every(row => row.deleted_at.getTime() === now))
  const { rows: lifecycle } = await f.db.query("SELECT item FROM audit_lifecycle_event WHERE item->>'event'='retention'")
  assert.ok(lifecycle.every(({ item }) => item.action === 'private_case_deleted' && Object.keys(item).length === 4))
  assert.equal(lifecycle.length, 2)

  const { rows: [ledger] } = await f.db.query(`SELECT l.case_id,l.actual,r.evidence_ref FROM ai_call_ledger l
    JOIN ai_cost_reconciliation r ON r.call_id=l.id WHERE l.id=$1`, [chargeId])
  assert.deepEqual(ledger, { case_id: null, actual: '580000000', evidence_ref: 'fixture-charge' })
  // The deleted case's billed amount still consumes the project-wide monthly cap.
  for (const caseId of [notYetUnstarted, publicRoom, roomUnderReview, awaitingWorker]) {
    const charge = await budget.reserve(caseId, 2_000_000_000, 'gpt-6.1-terra', 'final', 'synthetic-retention')
    assert.ok(charge && await budget.sent(charge))
    assert.ok(await budget.settle(charge, 2_000_000_000, 1, 1))
  }
  assert.equal(await budget.canCover(notYetClosed, 430_000_000), false)
  assert.equal(await budget.canCover(notYetClosed, 420_000_000), true)

  const visitor = f.browser()
  const publicAfter = await visitor.send('/p/' + publicId)
  assert.equal(publicAfter.status, 200)
  assert.equal(publicAfter.data.summary, originalPreview.summary)
})
