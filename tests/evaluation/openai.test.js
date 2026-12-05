import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { fixture } from '../bootstrap/https-fixture.js'
import { evaluateFixture } from '../../src/server/fixtures/refund.js'
import { createOpenAiProvider } from '../../src/server/evaluation/openai.js'
import { createOpenAiBudget } from '../../src/server/evaluation/openai-budget.js'
import { openStore } from '../../src/server/store/sqlite.js'

const endpoint = 'https://api.openai.com/v1/responses'
const credentials = { apiKey: 'example-key', project: 'proj_example' }
const signal = () => new AbortController().signal
const million = 1_000_000
const start = Date.UTC(2026, 10, 26)

function result(input, usage = { input_tokens: 900, output_tokens: 400 }) {
  return Response.json({ status: 'completed', usage,
    output: [{ type: 'message', content: [{ type: 'output_text', text: JSON.stringify(evaluateFixture(input)) }] }] })
}

function addCase(store, id) {
  store.insertCase({ id }, 'owner', id)
  return id
}

test('OpenAI mode preserves the approved rubric, profiles, evidence boundary and case citations', async t => {
  const requests = []
  const f = await fixture({ openAi: { ...credentials, transport: async (url, req) => {
    const body = JSON.parse(req.body)
    requests.push({ url, ...req, body })
    return url.endsWith('/input_tokens')
      ? Response.json({ input_tokens: 1000 }) : result(JSON.parse(body.input[0].content))
  } } })
  t.after(f.app.close)
  assert.match((await f.call('/')).body, /data-evaluation-mode="openai"/)
  const r = await f.room()
  const prepared = await r.a(r.path + '/preparation', 'PATCH', { expected_revision: 1, judge_style: 'detective',
    common_text: '미확인 공동 문구', third_party: { text: '가상 제3자 관찰', author_relationship: '예약 참가자' } })
  assert.equal(prepared.status, 200)
  const live = await r.ready()
  assert.equal(live.evaluation_mode, 'openai')
  await r.send(r.a, '가상 A 주장, case@example.test')
  await r.send(r.b, '가상 B 반박, 010-1234-5678')
  f.at(Date.parse(live.started_at) + 6000)
  f.app.worker.tick()
  await f.app.worker.settle()
  f.at(Date.parse(live.deadline_at))
  f.app.worker.tick()
  await f.app.worker.settle()

  assert.deepEqual(requests.map(item => item.url), [endpoint + '/input_tokens', endpoint, endpoint + '/input_tokens', endpoint])
  for (const item of requests) {
    assert.equal(item.redirect, 'error')
    assert.equal(item.headers['OpenAI-Project'], credentials.project)
    const data = JSON.parse(item.body.input[0].content)
    assert.deepEqual(Object.keys(data), ['title', 'preparation_revision', 'evaluated_through_seq', 'evidence'])
    assert.deepEqual(data.evidence.map(entry => entry.kind), ['message', 'message', 'third_party'])
    assert.equal(data.evidence[2].author_relationship, '예약 참가자')
    const payload = JSON.stringify(item.body)
    for (const excluded of [r.id, r.a.cookie, r.invited.body.invite_code, 'detective', 'case@example.test',
      '010-1234-5678', '미확인 공동 문구', 'accepted_at', 'client_message_id']) assert(!payload.includes(excluded))
  }
  for (const [index, model, effort, maxOutput] of [[0, 'gpt-6-luna', 'none', 512], [2, 'gpt-6.1-terra', 'low', 2000]]) {
    const counted = requests[index].body
    const { max_output_tokens, store, service_tier, prompt_cache_options, ...generated } = requests[index + 1].body
    assert.deepEqual(generated, counted)
    assert.equal(store, false)
    assert.equal(service_tier, 'default')
    assert.deepEqual(prompt_cache_options, { ttl: '30m' })
    assert.equal(max_output_tokens, maxOutput)
    assert.equal(counted.model, model)
    assert.equal(counted.reasoning.effort, effort)
    assert.equal(counted.text.format.strict, true)
    assert.equal(counted.tools, undefined)
  }
  const verdict = await r.a(r.path + '/verdict')
  assert.equal(verdict.body.evaluation.status, 'completed')
  assert.deepEqual(verdict.body.verdict.ratio, { a: 60, b: 40 })
  assert.equal(verdict.body.verdict.presentation.judge_style, 'detective')
  assert.equal((await r.a(r.path + '/verdict/sources/m-1')).body.text, '가상 A 주장, case@example.test')
  assert(!JSON.stringify(f.logs).includes('example.test'))
})

test('budget reservations are atomic, durable and scoped by case, UTC day and UTC month', t => {
  const directory = mkdtempSync(join(tmpdir(), 'aj-openai-budget-'))
  const database = join(directory, 'ledger.sqlite')
  let store = openStore(database)
  t.after(() => { store.close(); rmSync(directory, { recursive: true, force: true }) })
  let now = Date.UTC(2026, 10, 1)
  let budget = createOpenAiBudget(store, () => now)
  store.newSession('owner', now)
  assert(store.bindOpenAiProject(credentials.project))
  const first = addCase(store, 'first')
  const second = addCase(store, 'second')
  const reserved = budget.reserve(first, 600 * million)
  assert(reserved)
  assert.equal(budget.reserve(first, 1), null)
  assert(budget.reserve(second, 400 * million))
  assert.equal(budget.reserve(second, 1), null)
  budget.settle(reserved, 100 * million)
  budget.settle(reserved, 0)
  const more = budget.reserve(first, 500 * million)
  assert(more)
  assert.equal(budget.reserve(second, 1), null)
  store.close()
  store = openStore(database)
  budget = createOpenAiBudget(store, () => now)
  assert(!store.bindOpenAiProject('proj_other'))
  assert.equal(budget.reserve(second, 1), null)

  for (let day = 2; day <= 9; day++) {
    now = Date.UTC(2026, 10, day)
    assert(budget.reserve(addCase(store, 'case-a-' + day), 600 * million))
    assert(budget.reserve(addCase(store, 'case-b-' + day), 400 * million))
  }
  now = Date.UTC(2026, 10, 10)
  assert.equal(budget.reserve(second, 1), null)
  now = Date.UTC(2026, 11, 1)
  assert(budget.reserve(second, 200 * million))
  assert.equal(budget.reserve(second, 1), null)
})

test('competing provider calls cannot spend the same budget and refusals keep unknown usage reserved', async t => {
  const store = openStore(':memory:')
  t.after(store.close)
  store.newSession('owner', start)
  const caseId = addCase(store, 'gated')
  const clock = () => start
  const budget = createOpenAiBudget(store, clock)
  assert(budget.reserve(caseId, 470 * million))
  let opens = 0
  let release
  let reached
  const inFlight = new Promise(resolve => { release = resolve })
  const running = new Promise(resolve => { reached = resolve })
  const provider = createOpenAiProvider({ ...credentials, store, clock, transport: async url => {
    if (url.endsWith('/input_tokens')) return Response.json({ input_tokens: 96_000 })
    opens += 1
    reached()
    await inFlight
    return Response.json({ status: 'completed', output: [{ type: 'message', content: [{ type: 'refusal' }] }] })
  } })
  const snapshot = { title: '가상 사례', preparation_revision: 1, evaluated_through_seq: 0, evidence: [] }
  const call = () => provider(snapshot, { mode: 'final', caseId, signal: signal() })
  const first = assert.rejects(call(), { reason: 'provider_result' })
  await running
  try { await assert.rejects(call(), { reason: 'budget_limited' }) }
  finally { release() }
  await first
  assert.equal(opens, 1)
  assert.equal(store.openAiTotals(caseId, start, start, start).per_case, 600 * million)
})

test('oversized input and out-of-snapshot references cannot produce a verdict', async t => {
  let count = 96_001
  let generations = 0
  const f = await fixture({ openAi: { ...credentials, transport: async (url, req) => {
    if (url.endsWith('/input_tokens')) return Response.json({ input_tokens: count })
    generations += 1
    const input = JSON.parse(JSON.parse(req.body).input[0].content)
    const raw = evaluateFixture(input)
    raw.issues[0].ref_ids.push('m-99999')
    return Response.json({ status: 'completed', output: [{ type: 'message',
      content: [{ type: 'output_text', text: JSON.stringify(raw) }] }] })
  } } })
  t.after(f.app.close)
  async function closeRoom() {
    const r = await f.room()
    const live = await r.ready()
    await r.send(r.a, '가상 접수')
    await r.send(r.b, '가상 반박')
    f.at(Date.parse(live.deadline_at))
    f.app.worker.tick()
    await f.app.worker.settle()
    return r
  }
  const large = await closeRoom()
  const blocked = (await large.a(large.path + '/verdict')).body
  assert.equal(blocked.verdict, null)
  assert.equal(blocked.evaluation.failure_reason, 'input_limit')
  assert.equal(generations, 0)
  const retry = await large.a(large.path + '/verdict/retry', 'POST', { close_id: blocked.evaluation.close_id, failed_attempt: 1 })
  assert.equal(retry.status, 409)
  count = 1000
  const badSource = await closeRoom()
  const failed = (await badSource.a(badSource.path + '/verdict')).body
  assert.equal(failed.verdict, null)
  assert.equal(failed.evaluation.status, 'failed')
  assert.equal(generations, 1)
})
