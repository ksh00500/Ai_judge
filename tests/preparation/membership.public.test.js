import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { members } from '../bootstrap/member-fixture.js'
import { testDatabase } from '../bootstrap/public-fixture.js'
import { createPostgresBudget } from '../../src/server/store/postgres/budget.js'
import { roomCostCeiling } from '../../src/server/evaluation/openai.js'

const options = { skip: !testDatabase && 'requires isolated PostgreSQL', timeout: 25000 }
const post = (u,path,body = {}) => u.send(path,{ method: 'POST', body })
const me = async u => (await u.send('/account')).data.account
const balance = async u => {
  const { free, extra } = await me(u)
  return [free,extra]
}
const create = (u,listed = true) => post(u,'/cases',{
  create_id: randomUUID(), title: '약속 시간', listed_publicly: listed
})
const ready = (u, path, extra = false) => u.send(path+'/readiness/me', { method: 'PUT', body: {
  preparation_revision: 1, ready: true, opening_text: '늦으면 미리 알려야 해요.', ...(extra && { use_extra: true })
} })

test('Member room lifecycle, cross-device seats, daily gate, invitation rotation and paid-ticket consent', options, async t => {
  const f = await members()
  t.after(() => f.close())
  const guest = f.browser()
  assert.equal((await post(guest, '/session')).status,401)
  assert.equal((await create(guest)).status,401)
  assert.equal(await me(guest),null)
  const a = await f.login('alpha')
  const other = await f.login('alpha')
  const b = await f.login('bravo')
  const staff = await f.login('staff')
  assert.equal((await a.send('/admin/summary')).status,403)
  assert.equal((await post(a,'/admin/coupons')).status,403)
  const two = await Promise.all([create(a),create(other)])
  assert.deepEqual(two.map(x=>x.status).sort(),[201,409])
  const id = two.find(x=>x.status===201).data.case_id
  const path = '/c/'+id
  assert.equal((await me(other)).active_case_id,id)
  assert.deepEqual((await guest.send('/rooms')).data.rooms,[
    { case_id:id, title:'약속 시간', judge_style:'standard',round_seconds:180 }
  ])
  assert.equal((await post(other,path+'/join-public')).status,404)
  assert.equal((await post(guest,path+'/join-public')).status,401)
  assert.equal((await post(b,path+'/join-public')).status,200)
  assert.equal((await ready(b,path)).status,200)
  assert.equal((await post(b,path+'/leave')).status,204)
  assert.equal((await b.send(path)).status,404)
  assert.equal((await a.send(path)).data.preparation.ready.B,false)
  assert.equal((await post(a,path+'/leave')).status,204)
  assert.deepEqual(await balance(b),[1,0])
  const room = '/c/'+(await create(a,false)).data.case_id
  const invite = async () => (await post(a,room+'/invite')).data
  const first = await invite()
  const second = await invite()
  const joinCode = u => post(u, '/rooms/join-code', { code:second.room_code })
  assert.equal((await post(b, '/rooms/join-code', { code:first.room_code })).status,404)
  assert.equal((await post(b,room+'/join',{invite_code:first.invite_code})).status,404)
  assert.equal((await joinCode(b)).status,200)
  assert.equal((await joinCode(staff)).status,404)
  assert.equal((await ready(a,room)).data.phase,'preparing')
  assert.deepEqual(await balance(other),[1,0])
  const responses = await Promise.all([ready(b,room),ready(b,room)])
  assert.deepEqual(responses.map(x=>x.data.phase),['live','live'])
  assert.deepEqual(await balance(other),[0,0])
  assert.deepEqual(await balance(b),[0,0])
  assert.equal((await other.send(room)).data.last_message_seq,2)
  assert.equal((await post(a,room+'/leave')).status,409)
  f.setTime(f.now()+181000)
  await f.worker.tick({wait:true})
  assert.equal((await f.db.query('SELECT * FROM room_budget_hold')).rowCount,0)
  assert.equal((await create(other)).data.code,'NO_TICKETS')
  assert.equal((await staff.send('/admin/summary')).data.plays_today,1)
  const issued = await post(staff,'/admin/coupons',{request_id:randomUUID(),name:'하루 더',kind:'shared',
    capacity:2,tickets:3,expires_at:new Date(f.now()+86400000).toISOString()})
  const coupon = { code:issued.data.codes[0] }
  for (const user of [a,b]) {
    assert.equal((await post(user,'/coupons/preview',coupon)).data.tickets,3)
    assert.equal((await post(user,'/coupons/redeem',coupon)).status,200)
    assert.equal((await post(user,'/coupons/redeem',coupon)).data.code,'COUPON_USED')
    assert.deepEqual(await balance(user),[0,3])
  }
  const next = '/c/'+(await create(a)).data.case_id
  assert.equal((await post(b,next+'/join-public')).status,200)
  assert.equal((await ready(a,next)).status,409)
  assert.equal((await ready(a,next,true)).status,200)
  assert.equal((await ready(b,next,true)).data.phase,'live')
  assert.deepEqual(await balance(other),[0,2])
  assert.deepEqual(await balance(b),[0,2])
})

test('Maintenance, halted project, concurrent budget holds and provider fallback preserve tickets', options, async t => {
  const f = await members({ provider: () => async () => { throw new Error('fixture offline') } })
  t.after(() => f.close())
  const a = await f.login('alpha')
  const b = await f.login('bravo')
  const staff = await f.login('staff')
  const pause = (u, paused) => post(u,'/admin/settings',{paused,reason:'점검 시험'})
  assert.equal((await pause(a,true)).status,403)
  assert.equal((await pause(staff,true)).status,200)
  assert.equal((await create(a)).data.code,'ROOMS_PAUSED')
  assert.equal((await pause(staff,false)).status,200)
  const room = '/c/'+(await create(a)).data.case_id
  await post(b,room+'/join-public')
  await ready(a,room)
  await f.db.query('INSERT INTO ai_project_budget VALUES ($1,true)',[f.project])
  assert.equal((await ready(b,room)).data.code,'BUDGET_LIMIT')
  assert.deepEqual(await balance(a),[1,0])
  assert.deepEqual(await balance(b),[1,0])
  assert.equal((await a.send(room)).data.phase,'preparing')
  await f.db.query('UPDATE ai_project_budget SET halted=false')
  const budget = createPostgresBudget(f.db,f.project)
  const id = room.slice(3)
  const paid = await create(staff)
  const peer = paid.data.case_id
  // Leave just enough monthly funds for one projected game this UTC month.
  await f.db.query(`INSERT INTO ai_call_ledger
    (id,project,case_id,mode,model,profile,reserved,actual,status,reserved_at)
    VALUES($1,$2,NULL,'final','synthetic','synthetic',$3,$3,'settled',$4)`,
  [randomUUID(),f.project,9000000000-roomCostCeiling,new Date(f.now())])
  assert.equal((await ready(b,room)).data.phase,'live')
  assert.equal(await budget.canCover(peer,1),false)
  assert.equal(await budget.canCover(id,roomCostCeiling),true)
  const call = await budget.reserve(id,100,'test','final','test')
  assert.ok(call)
  assert.equal(await budget.canCover(peer,1),false)
  assert.equal(await budget.canCover(id,roomCostCeiling-100),true)
  f.setTime(f.now()+181000)
  await f.worker.tick({wait:true})
  assert.equal((await f.db.query('SELECT * FROM room_budget_hold')).rowCount,0)
  assert.deepEqual(await balance(a),[1,0])
  assert.deepEqual(await balance(b),[1,0])
  assert.equal((await me(a)).history.filter(x=>x.kind==='refund').length,1)
})

test('Member creation stores selected judge atomically and paginates older campaigns', options, async t => {
  const f = await members()
  t.after(() => f.close())
  const user = await f.login('staff')
  const body = { create_id: randomUUID(), title: '첫 판', judge_style:'detective', listed_publicly:true }
  const room = await post(user, '/cases', body)
  assert.equal(room.data.preparation.judge_style,'detective')
  assert.equal((await f.browser().send('/rooms')).data.rooms[0].judge_style,'detective')
  assert.equal((await post(user,'/cases',body)).status,200)
  assert.equal((await post(user,'/cases',{ ...body, judge_style:'gamer' })).status,409)
  await f.db.query(`INSERT INTO coupon_campaign(id,name,kind,tickets,capacity,starts_at,expires_at,created_at)
    SELECT gen_random_uuid(),'시연 '||n,'shared',1,1,now(),now()+interval '1 day',now()
    FROM generate_series(1,26) AS n`)
  const first = (await user.send('/admin/coupons')).data
  assert.equal(first.campaigns.length,25)
  const last = (await user.send('/admin/coupons?before='+first.next)).data
  assert.equal(last.next,null)
  assert.equal(last.campaigns.length,1)
  assert.ok(!first.campaigns.some(c => c.id === last.campaigns[0].id))
  assert.equal((await post(user,'/admin/coupons/stop',{id:last.campaigns[0].id,reason:'시험'})).status,200)
})
