import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { publicFixture, testDatabase } from '../bootstrap/public-fixture.js'
import { createPostgresBudget } from '../../src/server/store/postgres/budget.js'
import { createPublicOpenAiProvider } from '../../src/server/evaluation/openai.js'
import { friendlyFixture } from '../../src/server/fixtures/friendly.js'

const options = { skip: !testDatabase && 'requires isolated PostgreSQL', timeout: 20_000 }

test('BUG-011: reconcile confirmed zero and lost usage while preserving unknown reserves', options, async t => {
  const f = await publicFixture()
  t.after(() => f.close())
  const caseId = (await f.room()).caseId
  const project = 'proj_reconciliation_fixture'
  const budget = createPostgresBudget(f.db, project)
  const calls = []
  const snapshot = {
    title: '가상의 간식', preparation_revision: 1, evaluated_through_seq: 2,
    evidence: [{ ref_id: 'm-1', kind: 'message', submitted_by: 'A', text: '합성 의견 A' },
      { ref_id: 'm-2', kind: 'message', submitted_by: 'B', text: '합성 의견 B' }]
  }
  const provider = createPublicOpenAiProvider({
    apiKey: 'fixture-only', project, budget,
    transport: async (url, { headers }) => {
      const id = headers['X-Client-Request-Id']
      if (url.endsWith('/input_tokens')) {
        assert.equal(id, undefined)
        return Response.json({ input_tokens: 96_000 })
      }
      assert.match(id, /^[0-9a-f-]{36}$/)
      calls.push(id)
      const row = (await budget.pending()).items.find(item => item.ledger_id === id)
      assert.equal(row.client_request_id, id)
      assert.equal(row.status, 'sent')
      if (calls.length === 1) return Response.json({ error: { code: 'server_error' } },
        { status: 503, headers: { 'x-request-id': 'req_fixture_no_charge' } })
      if (calls.length <= 3) throw new Error('synthetic timeout or response loss')
      return Response.json({
        status: 'completed', usage: { input_tokens: 1000, output_tokens: 240 },
        output: [{ type: 'message', content: [{ type: 'output_text', text: JSON.stringify({
          ...friendlyFixture(snapshot), disputed_only: false
        }) }] }]
      })
    }
  })
  const evaluate = () => provider(snapshot, { mode: 'final', caseId, signal: AbortSignal.timeout(5000) })
  for (let i = 0; i < 3; i++) await assert.rejects(evaluate, { reason: 'provider_unavailable' })
  assert.equal((await budget.pending()).items.length, 3)
  f.setTime(Date.UTC(2026, 11, 1, 0, 0, 1))
  await evaluate()
  assert.equal(new Set(calls).size, 4)
  assert.equal(await budget.canCover(caseId, 1_800_000_000), false)
  const record = (ledger_id, evidence_ref, charged_nanos, values = {}) => ({
    ledger_id, evidence_ref, charged_nanos, charge_date: '2026-12-01',
    matched_by: 'client_request_id', request_ref: ledger_id, ...values
  })
  const resolve = evidence => budget.reconcile(evidence, 'fixture-operator')
  const rejected = record(calls[0], 'fixture-report:1', 0,
    { matched_by: 'request_id', request_ref: 'req_fixture_no_charge', charge_date: '2026-11-30' })
  const lost = record(calls[2], 'fixture-report:2', 1_625_000)
  assert.equal(await resolve({ ...lost, request_ref: randomUUID() }), 'unmatched_evidence')
  assert.equal(await resolve({ ...lost, charge_date: '2026-12-02' }), 'unmatched_evidence')
  assert.equal(await resolve({ ...lost, charge_date: '2026-11-31' }), 'invalid_evidence')
  assert.equal(await createPostgresBudget(f.db, 'proj_other').reconcile(lost, 'fixture-operator'), 'not_pending')
  assert.equal(await resolve(rejected), 'reconciled')
  assert.deepEqual((await Promise.all([resolve(lost),resolve(lost)])).sort(), ['already_reconciled','reconciled'])
  assert.equal(await resolve({ ...lost, charged_nanos: 0 }), 'conflicting_evidence')
  assert.equal(await resolve(record(calls[1], lost.evidence_ref, 0)), 'conflicting_evidence')
  assert.deepEqual((await budget.pending()).items.map(row => row.ledger_id), [calls[1]])
  assert.equal(await budget.settle(calls[2], 2_450_000, 1000, 240), true)
  assert.equal(await budget.canCover(caseId, 1_800_000_000), true)
  const records = (await f.db.query('SELECT evidence_ref,operator_id,charged_nanos FROM ai_cost_reconciliation ORDER BY evidence_ref')).rows
  assert.deepEqual(records, [
    { evidence_ref: 'fixture-report:1', operator_id: 'fixture-operator', charged_nanos: '0' },
    { evidence_ref: 'fixture-report:2', operator_id: 'fixture-operator', charged_nanos: '1625000' }
  ])
  const rows = (await f.db.query('SELECT id,status,actual FROM ai_call_ledger WHERE project=$1', [project])).rows
  const amounts = Object.fromEntries(rows.map(row => [row.id, [row.status, row.actual]]))
  assert.deepEqual(calls.map(id => amounts[id]), [
    ['settled', '0'], ['uncertain', null], ['settled', '1625000'], ['settled', '2450000']
  ])
})

test('BUG-011: legacy rows need an existing provider ID; unexpected cost halts the project', options, async t => {
  const f = await publicFixture()
  t.after(() => f.close())
  const r = await f.room()
  const project = 'proj_legacy_fixture'
  const budget = createPostgresBudget(f.db, project)
  const id = await budget.reserve(r.caseId, 100, 'gpt-6.1-terra', 'final', 'openai-v2')
  await f.db.query("UPDATE ai_call_ledger SET status='sent',request_id='req_fixture_legacy' WHERE id=$1", [id])
  const proof = {
    ledger_id: id, evidence_ref: 'legacy-statement:1', matched_by: 'client_request_id',
    request_ref: id, charge_date: '2026-11-30', charged_nanos: 101
  }
  assert.equal(await budget.reconcile(proof, 'fixture-operator'), 'unmatched_evidence')
  assert.equal(await budget.reconcile({ ...proof, matched_by: 'request_id', request_ref: 'req_fixture_legacy' },
    'fixture-operator'), 'reconciled')
  assert.deepEqual((await budget.pending()).items, [])
  assert.equal(await budget.reserve(r.caseId, 1, 'gpt-6.1-terra', 'final', 'openai-v2'), null)
})
