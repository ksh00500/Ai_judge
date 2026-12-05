import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { publicFixture, testDatabase } from '../bootstrap/public-fixture.js'

test('TC-057–060: publication revisions, visitor boundaries, recovery and target-specific moderation',
  { skip: !testDatabase && 'requires isolated PostgreSQL', timeout: 20_000 }, async t => {
    let allow=true
    const audit=[]
    const f=await publicFixture({allowPublication:()=>allow,auditLogger:event=>audit.push(event)})
    t.after(()=>f.close())
    const r=await f.room()
    const start=await r.ready(1,['한 조각을 먼저 양보했어요.','한 조각을 둘이 나눠요.'])
    f.setTime(start+75_000)
    await f.worker.tick({wait:true})
    const path=r.base+'/publication'
    const guest=f.browser()
    const draft=expected_revision_id=>({request_id:randomUUID(),expected_revision_id,
      title:'피자 판결',aliases:{a:'청록',b:'주홍'},summary:'남은 피자를 두고 의견을 나눴어요.',
      excerpts:[{source_ref_id:'m-1',text:'한 조각을 먼저 양보했어요.'}]})
    const create=async prior=>(await r.a.send(path+'/revisions',{method:'POST',body:draft(prior)})).data
    const consent=(user,revision_id)=>user.send(path+'/consent/me',{method:'PUT',body:{revision_id,request_id:randomUUID()}})
    const revision1=await create(null)
    await consent(r.a,revision1.revision_id)
    assert.deepEqual((await guest.send('/public/verdicts')).data.items,[])
    const revision2=await create(revision1.revision_id)
    assert.equal((await consent(r.b,revision1.revision_id)).status,409)
    const concurrent=await Promise.all([r.a,r.b].map(user=>consent(user,revision2.revision_id)))
    assert.ok(concurrent.every(value=>value.status===200))
    const publicId=(await r.a.send(path)).data.public_id
    const published=(await guest.send('/p/'+publicId)).data
    assert.equal(published.title,'피자 판결')
    assert.ok(!JSON.stringify(published).includes('m-1'))
    const excerpt=published.excerpts[0].excerpt_id
    const report=await guest.send('/p/'+publicId+'/reports',{method:'POST',body:{request_id:randomUUID(),category:'privacy'}})
    assert.equal(report.status,201)
    assert.equal((await guest.send('/moderation/reports')).status,403)
    const op=f.browser({operator:true})
    assert.equal((await op.send('/moderation/reports')).data.items[0].report_id,report.data.report_id)
    allow=false
    assert.equal((await guest.send('/p/'+publicId)).status,404)
    assert.deepEqual((await guest.send('/public/verdicts')).data.items,[])
    allow=true
    const recovery=(await r.a.send(path+'/recovery/issue',{method:'POST'})).data.recovery_code
    const manager=f.browser()
    assert.equal((await manager.send(path+'/recovery/redeem',{method:'POST',body:{recovery_code:recovery}})).status,200)
    assert.equal((await guest.send(path+'/recovery/redeem',{method:'POST',body:{recovery_code:recovery}})).status,404)
    const can=await manager.send(path)
    assert.equal(can.status,200)
    assert.ok(!can.data.preview)
    assert.equal((await manager.send(r.base+'/verdict/sources/m-1')).status,401)
    assert.equal((await consent(manager,revision2.revision_id)).status,401)
    assert.equal((await manager.send(path+'/withdraw',{method:'POST',body:{
      revision_id:revision2.revision_id,request_id:randomUUID()
    }})).status,200)
    assert.equal((await guest.send('/p/'+publicId+'/excerpts/'+excerpt)).status,404)
    const revision3=await create(revision2.revision_id)
    await consent(r.a,revision3.revision_id)
    await consent(r.b,revision3.revision_id)
    const id3=(await r.a.send(path)).data.public_id
    assert.notEqual(id3,publicId)
    assert.equal((await op.send('/moderation/reports/'+report.data.report_id+'/decisions',{method:'POST',body:{
      request_id:randomUUID(),expected_version:1,action:'hide',reason:'이전 개정 검토'
    }})).status,200)
    assert.equal((await guest.send('/p/'+id3)).status,200)
    const next=await guest.send('/p/'+id3+'/reports',{method:'POST',body:{request_id:randomUUID(),category:'other'}})
    assert.equal((await op.send('/moderation/reports/'+next.data.report_id+'/decisions',{method:'POST',body:{
      request_id:randomUUID(),expected_version:1,action:'hide',reason:'현재 개정 검토'
    }})).status,200)
    assert.equal((await guest.send('/p/'+id3)).status,404)
    for (const [action,outcome] of [
      ['session_start','succeeded'], ['invite_issue','succeeded'], ['participant_join','succeeded'],
      ['recovery_issue','succeeded'], ['recovery_redeem','succeeded'], ['recovery_redeem','rejected'],
      ['operator_access','succeeded'], ['operator_access','rejected']
    ]) {
      assert.ok(audit.some(entry=>entry.event==='authentication' && entry.action===action && entry.outcome===outcome),
        action+' '+outcome)
    }
    assert.ok(audit.some(entry=>entry.event==='authorization_rejected' && entry.status===403))
    const logged=JSON.stringify(audit)
    for (const confidential of [r.a.cookie(),recovery,'isolated-preview-operator','한 조각을 먼저 양보했어요.']) {
      assert.ok(!logged.includes(confidential))
    }
  })
