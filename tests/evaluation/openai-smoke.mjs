import { mkdtempSync, rmSync, rmdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { fixture } from '../bootstrap/https-fixture.js'
import { evaluateFixture } from '../../src/server/fixtures/refund.js'
import { openStore } from '../../src/server/store/sqlite.js'

const endpoint = 'https://api.openai.com/v1/responses'
// One Luna call plus at most two Terra calls at the approved maximum token counts.
const smokeCap = 272_256_000
const synthetic = {
  a: '가상의 예약금 표에 결제 후 24시간 이내 취소하면 환불된다고 적혀 있어요.',
  b: '가상의 취소 접수 기록에는 24시간이 지난 뒤에 접수됐다고 적혀 있어요.',
  third: '가상의 예약 메시지에는 A측과 B측이 같은 예약을 확인했다는 답장이 있어요.',
  common: '가상의 공동 예약금 2만 원을 냈다는 점은 양쪽이 인정해요.'
}

async function mockResponse(path, request) {
  if (path === endpoint + '/input_tokens') return Response.json({ input_tokens: 1500 })
  const input = JSON.parse(JSON.parse(request.body).input[0].content)
  return Response.json({ status: 'completed', usage: { input_tokens: 1500, output_tokens: 240 }, output: [
    { type: 'message', content: [{ type: 'output_text', text: JSON.stringify(evaluateFixture(input)) }] }
  ] })
}

async function run(live, credentials) {
  const directory = live ? null : mkdtempSync(join(tmpdir(), 'aj-openai-smoke-'))
  const databasePath = directory ? join(directory, 'smoke.sqlite') :
    resolve(process.env.AI_JUDGE_DB_PATH ?? '.local/ai-judge-openai.sqlite')
  const calls = []
  let f

  async function transport(path, request) {
    const type = path === endpoint ? 'generation' : 'count'
    const entry = { type, model: JSON.parse(request.body).model }
    calls.push(entry)
    const started = performance.now()
    try {
      const response = await (live ? fetch(path, request) : mockResponse(path, request))
      entry.status = response.status
      if (response.ok && type === 'generation') {
        const { usage } = await response.clone().json().catch(() => ({}))
        if (Number.isInteger(usage?.input_tokens) && Number.isInteger(usage?.output_tokens)) {
          entry.usage = { input_tokens: usage.input_tokens, output_tokens: usage.output_tokens }
        }
      }
      return response
    } finally { entry.elapsed_ms = Math.round(performance.now() - started) }
  }

  async function evaluateAt(caseId, time) {
    if (live) {
      while (Date.now() < time) await delay(time - Date.now())
    } else {
      f.at(time)
    }
    f.app.worker.tick(caseId)
    await f.app.worker.settle()
  }

  try {
    f = await fixture({ databasePath, logger: () => {}, manualEvaluation: true, ...(live && { clock: Date.now }),
      openAi: { ...credentials, transport } })
    const room = await f.room()
    expectStatus(room.created, 201, 'case_creation')
    expectStatus(room.joined, 200, 'case_join')
    const prepared = await room.a(room.path + '/preparation', 'PATCH', {
      expected_revision: 1, common_text: synthetic.common,
      third_party: { text: synthetic.third, author_relationship: '가상 공동 예약 참가자' }
    })
    expectStatus(prepared, 200, 'preparation')
    for (const participant of [room.a, room.b]) {
      const confirmed = await participant(room.path + '/common-confirmation/me', 'PUT', {
        common_revision: prepared.body.preparation.common_revision, confirmed: true
      })
      expectStatus(confirmed, 200, 'common_statement')
    }
    const round = await room.ready()
    if (round.phase !== 'live' || round.evaluation_mode !== 'openai') throw new Error('round_profile')
    expectStatus(await room.send(room.a, synthetic.a), 201, 'accept_a')
    expectStatus(await room.send(room.b, synthetic.b), 201, 'accept_b')
    await evaluateAt(room.id, Date.parse(round.started_at) + 6000)
    const preview = (await room.view()).provisional
    await evaluateAt(room.id, Date.parse(round.deadline_at))
    const [a, b] = await Promise.all([room.a, room.b].map(as => as(room.path + '/verdict')))
    expectStatus(a, 200, 'verdict_a')
    expectStatus(b, 200, 'verdict_b')
    const verdict = a.body.verdict
    const commonRef = 'c-' + prepared.body.preparation.common_revision
    const known = { 'm-1': synthetic.a, 'm-2': synthetic.b,
      ['p-' + round.preparation.revision]: synthetic.third, [commonRef]: synthetic.common }
    const issueRefs = new Set(verdict?.issues.flatMap(issue => issue.ref_ids))
    const citations = new Set(issueRefs)
    if (verdict?.common_statement_ref_id) citations.add(verdict.common_statement_ref_id)
    const sources = await Promise.all([...citations].map(async ref => {
      const source = await room.b(room.path + '/verdict/sources/' + encodeURIComponent(ref))
      return source.status === 200 && known[ref] !== undefined && source.body.text === known[ref]
    }))

    const ledger = openStore(databasePath)
    let accounted
    try {
      const now = live ? Date.now() : f.time()
      accounted = ledger.openAiTotals(room.id, now, now, now).per_case
    } finally { ledger.close() }
    const generation = calls.filter(call => call.type === 'generation')
    const checks = {
      provisional: preview?.evaluated_through_seq === 2,
      verdict: a.body.evaluation.status === 'completed' && Boolean(verdict?.outcome === 'held'
        ? verdict.ratio === null && verdict.additional_information.length
        : verdict?.ratio?.a + verdict?.ratio?.b === 100 && issueRefs.size),
      shared_verdict: Boolean(verdict) && JSON.stringify(verdict) === JSON.stringify(b.body.verdict),
      citations: verdict?.common_statement_ref_id === commonRef && sources.length > 0 && sources.every(Boolean),
      models: generation.filter(call => call.model === 'gpt-6-luna').length === 1 &&
        [1, 2].includes(generation.filter(call => call.model === 'gpt-6.1-terra').length) && generation.length <= 3,
      accounted_usage: accounted > 0 && accounted <= smokeCap &&
        generation.some(call => call.model === 'gpt-6-luna' && call.usage) &&
        generation.some(call => call.model === 'gpt-6.1-terra' && call.usage)
    }
    return { mode: live ? 'live' : 'simulated', passed: Object.values(checks).every(Boolean), checks,
      evaluation_status: a.body.evaluation.status, verdict_outcome: verdict?.outcome ?? null,
      citation_count: citations.size, accounted_usd_upper_bound: accounted / 1e9,
      trial_usd_upper_bound: smokeCap / 1e9, external_requests: live ? calls.length : 0, calls }
  } finally {
    await f?.app.close()
    if (directory) {
      for (const file of [databasePath, databasePath + '-shm', databasePath + '-wal']) rmSync(file, { force: true })
      rmdirSync(directory)
    }
  }
}

function expectStatus(response, status, step) {
  if (response.status !== status) throw new Error(step)
}

const args = process.argv.slice(2)
const live = args.length === 1 && args[0] === '--live'
if (args.length !== 0 && !live) {
  console.error('npm run test:openai 또는 npm run test:openai:live로 실행해 주세요.')
  process.exitCode = 2
} else {
  const credentials = live ? { apiKey: process.env.OPENAI_API_KEY, project: process.env.OPENAI_PROJECT_ID } :
    { apiKey: 'example-key', project: 'proj_example' }
  if (!credentials.apiKey?.trim() || !credentials.project?.trim()) {
    console.error('실제 검증에는 OPENAI_API_KEY와 OPENAI_PROJECT_ID 설정이 필요합니다.')
    process.exitCode = 2
  } else {
    try {
      const result = await run(live, credentials)
      console.log(JSON.stringify(result, null, 2))
      if (!result.passed) process.exitCode = 1
    } catch (error) {
      console.error('OpenAI 검증을 완료하지 못했습니다. 단계: ' +
        (/^[a-z]+(?:_[a-z]+)*$/.test(error.message) ? error.message : 'startup_or_transport'))
      process.exitCode = 1
    }
  }
}
