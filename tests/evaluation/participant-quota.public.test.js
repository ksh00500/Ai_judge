import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { publicFixture, testDatabase } from '../bootstrap/public-fixture.js'
import { createPostgresBudget } from '../../src/server/store/postgres/budget.js'
import { migrateDatabase } from '../../src/server/store/postgres/migrate.js'
import { initialParticipantLimits } from '../../src/server/store/postgres/participant-meter.js'
import { createPublicOpenAiProvider } from '../../src/server/evaluation/openai.js'
import { friendlyFixture } from '../../src/server/fixtures/friendly.js'
import { createPublicWorker } from '../../src/server/evaluation/worker.js'

const options = { skip: !testDatabase && 'requires isolated PostgreSQL', timeout: 20_000 }

async function joinAsOtherSide(fixture, shared) {
  const host = fixture.browser()
  assert.equal((await host.send('/session', { method: 'POST' })).status, 201)
  const { data } = await host.send('/cases', { method: 'POST', body: { create_id: randomUUID(), title: 'Synthetic shared quota' } })
  const base = '/c/' + data.case_id
  const invite = await host.send(base + '/invite', { method: 'POST' })
  assert.equal(invite.status, 201)
  assert.equal((await shared.send(base + '/join', { method: 'POST', body: { invite_code: invite.data.invite_code } })).status, 200)
  return data.case_id
}

test('two rooms share participant cost and token limits even as the participant changes sides', options, async t => {
  const f = await publicFixture()
  t.after(() => f.close())
  const first = await f.room()
  const second = await joinAsOtherSide(f, first.a)
  const independent = await f.room()
  const costProject = 'proj_participant_cost_fixture'
  const costMeter = createPostgresBudget(f.db, costProject, { participantLimits: { ...initialParticipantLimits, cost: 50 } })
  const reserve = (budget, caseId, value, input = 20, output = 10) =>
    budget.reserve(caseId, value, 'gpt-6.1-terra', 'final', 'synthetic', { input, output })
  const attempts = await Promise.all([reserve(costMeter, first.caseId, 30), reserve(costMeter, second, 30)])
  assert.equal(attempts.filter(Boolean).length, 1)
  const winning = attempts.find(Boolean)
  assert.ok(await costMeter.sent(winning))
  await costMeter.uncertain(winning)
  f.setTime(Date.UTC(2026, 11, 1, 0, 0, 5))
  assert.equal(await reserve(costMeter, second, 21), null)
  assert.ok(await reserve(costMeter, second, 20))
  assert.ok(await reserve(costMeter, independent.caseId, 50))
  const { rows: [ledger] } = await f.db.query(`SELECT count(*)::integer AS calls, sum(reserved)::text AS reserved
    FROM ai_call_ledger WHERE project=$1`, [costProject])
  assert.deepEqual(ledger, { calls: 3, reserved: '100' }, 'a shared call is billed once to the project')

  const tokenMeter = createPostgresBudget(f.db, 'proj_participant_token_fixture', {
    participantLimits: { ...initialParticipantLimits, input: 30, output: 20 }
  })
  assert.ok(await reserve(tokenMeter, first.caseId, 1))
  assert.equal(await reserve(tokenMeter, second, 1, 11, 10), null)
  assert.equal(await reserve(tokenMeter, second, 1, 10, 11), null)
  assert.ok(await reserve(tokenMeter, second, 1, 10, 10))
  assert.ok(await reserve(tokenMeter, independent.caseId, 1, 30, 20))
  const { rows } = await f.db.query('SELECT subject_hash FROM ai_participant_meter WHERE project=$1', [costProject])
  const { rows: actors } = await f.db.query('SELECT session_id FROM participant WHERE case_id=$1', [first.caseId])
  assert.ok(rows.every(row => actors.every(actor => row.subject_hash !== actor.session_id)))
})

test('the provider cannot send another input-count request once participant API calls are used', options, async t => {
  const f = await publicFixture()
  t.after(() => f.close())
  const first = await f.room()
  const second = await joinAsOtherSide(f, first.a)
  const unrelated = await f.room()
  const project = 'proj_participant_api_fixture'
  const budget = createPostgresBudget(f.db, project, { participantLimits: { ...initialParticipantLimits, calls: 2 } })
  const snapshot = { title: '합성 공방', preparation_revision: 1, evaluated_through_seq: 2,
    evidence: [{ ref_id: 'm-1', kind: 'message', submitted_by: 'A', text: '합성 A' },
      { ref_id: 'm-2', kind: 'message', submitted_by: 'B', text: '합성 B' }] }
  const calls = []
  const provider = createPublicOpenAiProvider({ apiKey: 'synthetic-only', project, budget, transport: async endpoint => {
    if (endpoint.endsWith('/input_tokens')) {
      calls.push('count')
      return Response.json({ input_tokens: 1000 })
    }
    calls.push('generate')
    return Response.json({ status: 'completed', usage: { input_tokens: 1000, output_tokens: 20 },
      output: [{ type: 'message', content: [{ type: 'output_text', text: JSON.stringify({
        ...friendlyFixture(snapshot), disputed_only: false
      }) }] }] })
  } })
  const evaluate = caseId => provider(snapshot, { mode: 'final', caseId, signal: AbortSignal.timeout(5000) })
  await evaluate(first.caseId)
  await assert.rejects(evaluate(second), { reason: 'budget_limited' })
  assert.deepEqual(calls, ['count', 'generate'])
  await evaluate(unrelated.caseId)
  assert.deepEqual(calls, ['count', 'generate', 'count', 'generate'])
  const { rows } = await f.db.query(`SELECT ledger_id IS NULL AS counted, count(*)::integer AS member_entries
    FROM ai_participant_meter WHERE project=$1 GROUP BY counted ORDER BY counted`, [project])
  assert.deepEqual(rows, [{ counted: false, member_entries: 4 }, { counted: true, member_entries: 4 }])

  const started = await first.ready()
  f.setTime(started + 75_000)
  const worker = createPublicWorker({ db: f.db, provider })
  try {
    await worker.tick({ wait: true })
    const result = await first.a.send(first.base + '/verdict')
    assert.equal(result.status, 200)
    assert.deepEqual(result.data.verdict.ratio, { a: 50, b: 50 })
    assert.equal(calls.length, 4, 'the worker did not call the provider once the participant limit was reached')
  } finally {
    await worker.close()
  }
})

test('an installed database carries unsettled participant reservations across the upgrade and UTC midnight', options, async t => {
  const f = await publicFixture()
  t.after(() => f.close())
  const first = await f.room()
  const second = await joinAsOtherSide(f, first.a)
  const project = 'proj_participant_upgrade_fixture'
  const earlier = createPostgresBudget(f.db, project)
  const id = await earlier.reserve(first.caseId, 30, 'gpt-6.1-terra', 'final', 'existing-release')
  assert.ok(id && await earlier.sent(id))

  await f.db.transaction(async client => {
    // Reconstruct the installed schema immediately before migration 017.
    await client.query('ALTER TABLE debate_case DROP COLUMN listed_publicly')
    await client.query(`ALTER TABLE debate_case DROP CONSTRAINT debate_case_round_duration_check,
      ADD CONSTRAINT debate_case_round_duration_check
        CHECK ((phase='preparing' AND started_at IS NULL AND deadline_at IS NULL) OR
          (phase<>'preparing' AND started_at IS NOT NULL AND deadline_at IS NOT NULL
            AND deadline_at-started_at IN (interval '30 seconds', interval '60 seconds')))`)
    await client.query('DROP FUNCTION withdraw_member(text,timestamptz), purge_member_records()')
    await client.query('DROP FUNCTION ticket_balance(text,timestamptz)')
    await client.query('DROP FUNCTION benefit_used(text,text,timestamptz)')
    await client.query('DROP VIEW member_benefit_identity')
    await client.query('DROP TABLE member_email_challenge,member_email_limit,member_email')
    await client.query('DROP TABLE benefit_guard')
    await client.query('DROP FUNCTION leave_waiting_seat(uuid,text)')
    await client.query('DROP INDEX member_active_seat')
    await client.query('DROP TABLE member_room_code,room_settings,room_budget_hold,member_audit,ticket_entry,' +
      'coupon_code,coupon_campaign,member_session,member_login_attempt,member_account')
    await client.query('DROP FUNCTION mark_deferred_free_start()')
    await client.query('DROP TABLE ai_participant_meter')
    await client.query("DELETE FROM applied_migration WHERE name >= '017_participant_meter.sql'")
  })
  assert.deepEqual(await migrateDatabase(f.db), [
    '017_participant_meter.sql', '018_public_waiting_rooms.sql', '019_configurable_round_duration.sql',
    '020_accounts.sql', '021_wallet.sql', '022_member_rooms.sql', '023_member_withdrawal.sql', '024_email_accounts.sql', '025_free_ticket_rollover.sql'
  ])
  assert.equal((await first.a.send(first.base)).data.listed_publicly, false)
  const { rows } = await f.db.query('SELECT input_tokens, output_tokens FROM ai_participant_meter WHERE ledger_id=$1', [id])
  assert.deepEqual(rows, [{ input_tokens: 96_000, output_tokens: 2000 }, { input_tokens: 96_000, output_tokens: 2000 }])

  f.setTime(Date.UTC(2026, 11, 1, 0, 0, 5))
  const current = createPostgresBudget(f.db, project, { participantLimits: { ...initialParticipantLimits, cost: 30 } })
  assert.equal(await current.reserve(second, 1, 'gpt-6.1-terra', 'final', 'updated-release'), null)
  assert.ok(await current.settle(id, 29, 100, 10))
  assert.ok(await current.reserve(second, 1, 'gpt-6.1-terra', 'final', 'updated-release'))
})

test('the unrestricted worker budget records more than ten requests for the same participants', options, async t => {
  const f = await publicFixture()
  t.after(() => f.close())
  const { caseId } = await f.room()
  const project = 'proj_participant_unrestricted_fixture'
  const budget = createPostgresBudget(f.db, project)
  for (let turn = 0; turn < 6; turn++) {
    assert.ok(await budget.reserveInputCount(caseId, 10, 1000, 20))
    const call = await budget.reserve(caseId, 10, 'gpt-6.1-terra', 'final', 'synthetic', { input: 1000, output: 20 })
    assert.ok(call && await budget.sent(call))
    assert.ok(await budget.settle(call, 10, 1000, 20))
  }
  const { rows } = await f.db.query(`SELECT count(*)::integer AS requests FROM ai_participant_meter
    WHERE project=$1 GROUP BY subject_hash`, [project])
  assert.deepEqual(rows, [{ requests: 12 }, { requests: 12 }])
})
