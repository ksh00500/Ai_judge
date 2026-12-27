import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { publicFixture, testDatabase } from '../bootstrap/public-fixture.js'
import { createPostgresBudget } from '../../src/server/store/postgres/budget.js'
import { createPublicOpenAiProvider } from '../../src/server/evaluation/openai.js'
import { friendlyFixture } from '../../src/server/fixtures/friendly.js'

test('TC-047, TC-048, TC-053, TC-054: mock API, strict evidence, budget races and UTC rollover',
  { skip: !testDatabase && 'requires isolated PostgreSQL', timeout: 20_000 }, async t => {
    const f = await publicFixture()
    t.after(() => f.close())
    const first = await f.room()
    const other = await f.room()
    const budget = createPostgresBudget(f.db, 'proj_mock_limits')
    const reserve = (room, amount) => budget.reserve(room.caseId,amount,'gpt-6.1-terra','final','test')
    const concurrency = await Promise.all([reserve(first,2_000_000_000),reserve(first,2_000_000_000)])
    const booked = concurrency.find(Boolean)
    assert.ok(booked)
    assert.equal(concurrency.filter(Boolean).length,1)
    assert.ok(await budget.sent(booked))
    await budget.uncertain(booked, 'fixture-request')
    f.setTime(Date.UTC(2026,11,1,0,0,2))
    assert.equal(await reserve(first,1), null)
    assert.equal(await reserve(other,2_000_000_001), null)
    const otherBooking = await reserve(other,2_000_000_000)
    assert.ok(otherBooking)
    await budget.release(otherBooking)
    assert.equal(await budget.settle(booked,1,1,1,'fixture-request'), true)
    assert.equal(await budget.settle(booked,1,1,1,'fixture-request'), true)
    assert.ok(await reserve(other,600_000_000))
    const snapshot = { title:'간식', preparation_revision:1,evaluated_through_seq:2,
      evidence:[{ref_id:'m-1',kind:'message',submitted_by:'A',text:'이유와 가상 주소 test@example.test'},
        {ref_id:'m-2',kind:'message',submitted_by:'B',text:'포장지 설명을 확인해요.'}] }
    const calls=[]
    let bad=false
    const provider=createPublicOpenAiProvider({apiKey:'fixture-only',project:'proj_mock_openai',
      budget:createPostgresBudget(f.db,'proj_mock_openai'),transport:async (url,req)=>{
        const payload=JSON.parse(req.body)
        calls.push(payload)
        if (url.endsWith('/input_tokens')) return Response.json({input_tokens:1500})
        const result=friendlyFixture(snapshot)
        if (bad) result.issues[0].ref_ids.push('m-999')
        const usage = { input_tokens: 1500, output_tokens: 31,
          ...(payload.model === 'gpt-6.1-terra' && { input_tokens_details: {
            cached_tokens: 200, cache_write_tokens: 300,
            cache_write_tokens_details: { ttl_30m_tokens: 250, ttl_12h_tokens: 50 }
          } }) }
        return Response.json({status:'completed',usage,output:[{
          type:'message',content:[{type:'output_text',text:JSON.stringify(result)}]
        }]})
      }})
    await provider(snapshot,{mode:'provisional',caseId:first.caseId,signal:AbortSignal.timeout(2000)})
    await provider(snapshot,{mode:'final',caseId:first.caseId,signal:AbortSignal.timeout(2000)})
    assert.deepEqual(calls.map(p=>p.model),['gpt-6-luna','gpt-6-luna','gpt-6.1-terra','gpt-6.1-terra'])
    assert.deepEqual(calls.map(p=>p.reasoning.effort),['none','none','low','low'])
    assert.deepEqual(calls.filter(p=>p.store===false).map(p=>p.max_output_tokens),[512,2000])
    for (const [count, generation] of [[calls[0], calls[1]], [calls[2], calls[3]]]) {
      assert.equal(count.instructions, generation.instructions)
      assert.match(generation.instructions, /반복은 가산하지 않는다/)
      assert.match(generation.instructions, /짧은 한마디라도 4/)
      assert.match(generation.instructions, /근거 50, 연결 30, 반박 20/)
      assert.match(generation.instructions, /대등하면 동률/)
    }
    assert.match(calls[3].instructions, /직접 보낸 문장.*맨 앞에/)
    assert.match(calls[3].instructions, /원문을 복사하지 않고/)
    assert.ok(calls.every(p=>!JSON.stringify(p.input).includes('test@example.test') && !p.tools))
    bad=true
    await assert.rejects(provider(snapshot,{mode:'final',caseId:first.caseId,signal:AbortSignal.timeout(2000)}),
      error=>error.reason==='invalid_analysis')
    const rows=(await f.db.query("SELECT mode, status, reserved, actual FROM ai_call_ledger WHERE project='proj_mock_openai'")).rows
    assert.equal(rows.filter(row=>row.status==='settled').length,3)
    assert.equal(rows.find(row => row.mode === 'provisional').actual, '203000')
    for (const row of rows.filter(row => row.mode === 'final')) {
      assert.equal(row.reserved, '11875000')
      assert.equal(row.actual, '1602500')
    }
  })

test('TC-053: the monthly cap remains in force after increasing daily and per-case budgets',
  { skip: !testDatabase && 'requires isolated PostgreSQL', timeout: 20_000 }, async t => {
    const f = await publicFixture()
    t.after(() => f.close())
    const budget = createPostgresBudget(f.db, 'proj_mock_month')
    async function seed() {
      const id = randomUUID()
      await f.db.query('INSERT INTO debate_case (id,owner_id,create_id,create_title,created_at) VALUES ($1,$2,$3,$4,$5)',
        [id, 'synthetic-budget', id, '가상 원장', new Date(f.now())])
      return id
    }
    async function charge(amount) {
      const id = await budget.reserve(await seed(), amount, 'gpt-6.1-terra', 'final', 'test')
      assert.ok(id)
      assert.ok(await budget.sent(id))
      assert.ok(await budget.settle(id, amount, 10, 4, 'synthetic-month'))
    }
    f.setTime(Date.UTC(2026,11,1,0,0,1))
    for (let i=0;i<4;i++) await charge(2_000_000_000)
    await charge(1_000_000_000)
    assert.equal(await budget.reserve(await seed(),1,'gpt-6.1-terra','final','test'), null)
    f.setTime(Date.UTC(2026,11,2,0,0,1))
    assert.equal(await budget.reserve(await seed(),1,'gpt-6.1-terra','final','test'), null)
    f.setTime(Date.UTC(2027,0,1,0,0,1))
    assert.ok(await budget.reserve(await seed(),1,'gpt-6.1-terra','final','test'))
  })

