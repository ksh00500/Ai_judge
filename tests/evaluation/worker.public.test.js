import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { setTimeout as wait } from 'node:timers/promises'
import { publicFixture, testDatabase } from '../bootstrap/public-fixture.js'
import { createPublicWorker } from '../../src/server/evaluation/worker.js'
import { createPublicOpenAiProvider } from '../../src/server/evaluation/openai.js'
import { friendlyFixture } from '../../src/server/fixtures/friendly.js'
import { createPostgresBudget } from '../../src/server/store/postgres/budget.js'

test('TC-046, TC-050–052: provisional, fixed snapshot, retry ceiling, and ratio after the review gate',
  { skip: !testDatabase && 'requires isolated PostgreSQL', timeout: 20_000 }, async t => {
    const calls = []
    let failed = true
    const f = await publicFixture({ delayJitter: () => 0, provider: () => (snapshot, { mode }) => {
      calls.push([mode,snapshot])
      if (mode === 'final' && failed) throw Object.assign(new Error('fixture'), {
        reason:'provider_rate_limited', transient:true, retryAfter:1
      })
      const analysis = friendlyFixture(snapshot)
      return mode === 'final' ? { ...analysis, evidence_gaps: ['시간 기록의 원본을 확인하면 더 정확해요.'] } : analysis
    } })
    t.after(() => f.close())
    const r = await f.room()
    const begins = await r.ready()
    await r.send(r.a,'내가 먼저 양보했어요.')
    f.setTime(begins+6000)
    await f.worker.tick({wait:true})
    await f.worker.tick({wait:true})
    assert.equal(calls.filter(([mode])=>mode==='provisional').length,1)
    await r.send(r.b,'지금은 같이 나누면 돼요.')
    f.setTime(begins+22000)
    await f.worker.tick({wait:true})
    assert.equal(calls.filter(([mode])=>mode==='provisional').length,2)
    f.setTime(begins+60000)
    await f.worker.tick({wait:true})
    let state = (await r.a.send(r.base+'/verdict')).data
    assert.equal(state.verdict,null)
    assert.equal(state.evaluation.status,'completed')
    assert.equal(state.evaluation.can_retry,false)
    assert.equal(state.evaluation.reason_code,'provider_rate_limited')
    assert.equal(calls.filter(([mode])=>mode==='final').length,2)
    const finalSnapshots=calls.filter(([mode])=>mode==='final').map(([,snapshot])=>snapshot)
    assert.deepEqual(finalSnapshots[0],finalSnapshots[1])
    f.setTime(begins+74900)
    state=(await r.b.send(r.base+'/verdict')).data
    assert.equal(state.evaluation.status,'completed')
    assert.equal(state.verdict,null)
    f.setTime(begins+75000)
    const fallback=(await r.a.send(r.base+'/verdict')).data.verdict
    assert.deepEqual(fallback.ratio,{a:50,b:50})
    assert.equal(fallback.fallback,true)
    assert.equal((await r.a.send(r.base+'/verdict/retry',{method:'POST',body:{
      close_id:state.evaluation.close_id,failed_attempt:1,request_id:randomUUID()
    }})).status,409)

    failed = false
    const second = await f.room()
    const starts = await second.ready(1,['내가 먼저 양보했어요.','지금은 같이 나누면 돼요.'])
    f.setTime(starts+75_000)
    await f.worker.tick({wait:true})
    const a=(await second.a.send(second.base+'/verdict')).data.verdict
    const b=(await second.b.send(second.base+'/verdict')).data.verdict
    assert.deepEqual(a,b)
    assert.deepEqual(a.ratio,{a:68,b:32})
    assert.equal(a.decisive.side,'A')
    assert.equal(a.decisive.ref_id,'m-1')
    assert.equal(a.decisive.criterion,'support')
    assert.equal(a.additional_information.length,1)
    assert.equal((await second.b.send(second.base+'/verdict/sources/m-1')).data.text,'내가 먼저 양보했어요.')
    assert.equal((await second.b.send(second.base+'/verdict/sources/m-999')).status,404)
  })

test('a disputed final is capped for both players while keeping the source and disclosing the limit',
  { skip: !testDatabase && 'requires isolated PostgreSQL', timeout: 20_000 }, async t => {
    const f = await publicFixture({ provider: () => snapshot => ({
      ...friendlyFixture(snapshot), disputed_only: true, evidence_gaps: ['당시 상황을 확인할 자료가 없어요.']
    }) })
    t.after(() => f.close())
    const room = await f.room()
    const start = await room.ready()
    f.setTime(start + 75_000)
    await f.worker.tick({ wait: true })
    for (const player of [room.a, room.b]) {
      const { verdict } = (await player.send(room.base + '/verdict')).data
      assert.deepEqual(verdict.ratio, { a: 60, b: 40 })
      assert.equal(verdict.decisive.ref_id, 'm-1')
      assert.match(verdict.additional_information[0], /60대40/)
      assert.equal(verdict.additional_information[1], '당시 상황을 확인할 자료가 없어요.')
      assert.equal(Object.hasOwn(verdict, 'disputed_only'), false)
    }
  })

test('OpenAI key spend and prepaid balance limits finish the case without a provider retry',
  { skip: !testDatabase && 'requires isolated PostgreSQL', timeout: 20_000 }, async t => {
    for (const [code, rejectAtCount] of [['api_key_spend_limit_exceeded', false], ['credit_balance_exhausted', true]]) {
      await t.test(code, async t => {
        const calls = []
        const project = 'proj_fixture_spend_limit'
        const f = await publicFixture({ delayJitter: () => 0, provider: db => createPublicOpenAiProvider({
          apiKey: 'synthetic-key', project, budget: createPostgresBudget(db, project),
          transport: async url => {
            const count = url.endsWith('/input_tokens')
            calls.push(count ? 'count' : 'generate')
            if (count && !rejectAtCount) return Response.json({ input_tokens: 1200 })
            return Response.json({ error: { code } }, { status: 429,
              headers: { 'retry-after': '1', 'x-request-id': 'req_fixture_spend_limit' } })
          }
        }) })
        t.after(() => f.close())
        const room = await f.room()
        const starts = await room.ready()
        f.setTime(starts + 60_000)
        await f.worker.tick({ wait: true })
        f.setTime(starts + 75_000)
        const { reason_code: reason, status } = (await room.a.send(room.base + '/verdict')).data.evaluation
        const verdict = (await room.b.send(room.base + '/verdict')).data.verdict
        assert.equal(reason, 'budget_limited')
        assert.equal(status, 'completed')
        assert.deepEqual(verdict.ratio, { a: 50, b: 50 })
        assert.equal(verdict.fallback, true)
        assert.deepEqual(calls, rejectAtCount ? ['count'] : ['count', 'generate'])
        const ledger = (await f.db.query('SELECT status,actual,request_id FROM ai_call_ledger WHERE project=$1', [project])).rows
        assert.deepEqual(ledger, rejectAtCount ? [] : [{ status: 'uncertain', actual: null, request_id: 'req_fixture_spend_limit' }])
      })
    }
  })

test('TC-052: a second worker reclaims the lease and ignores an older result',
  { skip: !testDatabase && 'requires isolated PostgreSQL', timeout: 20_000 }, async t => {
    let begin, release
    const entered = new Promise(resolve => { begin = resolve })
    const pending = new Promise(resolve => { release = resolve })
    const f = await publicFixture({ provider: () => async snapshot => {
      begin(snapshot)
      return pending
    } })
    const next = createPublicWorker({ db:f.db, provider:snapshot => ({
      ...friendlyFixture(snapshot), summary:'유효한 워커가 확정한 판단이에요.'
    }) })
    t.after(async () => {
      release(null)
      await next.close()
      await f.close()
    })
    const r=await f.room()
    const starts=await r.ready()
    await r.send(r.a,'규칙에 적혀 있어요.')
    await r.send(r.b,'다른 조건도 확인해요.')
    f.setTime(starts+60000)
    await f.worker.tick()
    const snapshot = await entered
    const pendingJob = (await f.db.query('SELECT lease_token,processing_until FROM evaluation_job')).rows[0]
    f.setTime(starts+78000)
    await next.tick({wait:true})
    release({ ...friendlyFixture(snapshot), summary:'만료된 워커의 늦은 판단이에요.' })
    await f.worker.tick({wait:true})
    const current=(await r.a.send(r.base+'/verdict')).data
    const completed=(await f.db.query('SELECT slots,processing_until FROM evaluation_job')).rows[0]
    assert.equal(current.verdict.conclusion,'유효한 워커가 확정한 판단이에요.')
    assert.equal(completed.slots,2)
    assert.equal(completed.processing_until.getTime(),pendingJob.processing_until.getTime())
  })

test('TC-046: Luna can publish after three seconds and never changes the result at cutoff',
  { skip: !testDatabase && 'requires isolated PostgreSQL', timeout: 20_000 }, async t => {
    let starts
    let late = false
    const f = await publicFixture({ provider: () => async (snapshot, { signal }) => {
      if (late) f.setTime(starts + 60_000)
      else {
        await wait(3200, undefined, { signal })
        f.setTime(starts + 9400)
      }
      return friendlyFixture(snapshot)
    } })
    t.after(() => f.close())
    const room = await f.room()
    starts = await room.ready()
    await room.send(room.a, '첫 번째 검수용 근거입니다.')
    f.setTime(starts + 6000)
    await f.worker.tick({ wait: true })
    const before = (await f.db.query('SELECT provisional FROM debate_case WHERE id=$1', [room.caseId])).rows[0]
    assert.equal(before.provisional?.evaluated_through_seq, 3)

    await room.send(room.b, '두 번째 검수용 근거입니다.')
    f.setTime(starts + 22_000)
    late = true
    await f.worker.tick({ wait: true })
    const after = (await f.db.query('SELECT provisional FROM debate_case WHERE id=$1', [room.caseId])).rows[0]
    assert.deepEqual(after, before)
  })

