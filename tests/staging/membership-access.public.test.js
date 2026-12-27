import assert from 'node:assert/strict'
import { randomBytes, randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import { publicFixture, testDatabase } from '../bootstrap/public-fixture.js'
import { createPostgresBudget } from '../../src/server/store/postgres/budget.js'
import { spendPair, refundPair } from '../../src/server/store/postgres/tickets.js'
import { walletRoute } from '../../src/server/public-api/wallet.js'
import { reserveSeat } from '../../src/server/public-api/membership.js'

test('staging web and worker roles can reserve, debit, settle and refund without owning any tables',
  { skip: !testDatabase && 'requires isolated PostgreSQL' }, async t => {
    const f = await publicFixture()
    t.after(() => f.close())
    const source = await readFile(new URL('../../scripts/staging/database.mjs', import.meta.url),'utf8')
    const roles = 'member_' + randomBytes(8).toString('hex') + '_'
    const grants = source.slice(source.indexOf('GRANT SELECT, INSERT, UPDATE ON debate_case'),
      source.indexOf('GRANT SELECT ON ai_call_ledger TO ajstage_reconciliation'))
      .replaceAll('ajstage_', roles)
    const rollback = new Error('discard temporary roles')
    await assert.rejects(f.db.transaction(async client => {
      for (const name of ['web','worker','reconciliation']) {
        await client.query('CREATE ROLE ' + roles + name + ' NOLOGIN')
        await client.query('GRANT USAGE ON SCHEMA ' + f.schema + ' TO ' + roles + name)
      }
      await client.query(grants)
      await client.query('SET LOCAL ROLE ' + roles + 'web')
      const id = randomUUID()
      const now = f.now()
      const members = [randomBytes(32).toString('hex'),randomBytes(32).toString('hex')]
      const budget = createPostgresBudget(f.db, 'proj_membership')
      for (const account of members) {
        await client.query("INSERT INTO member_account(id,nickname,google_sub_hash) VALUES ($1,'테스트',$1)", [account])
        await reserveSeat(client,account,now)
      }
      const ctx = { client, account:{ id:members[0], admin:true }, method:'POST', now:f.now }
      const { body } = await walletRoute({ ...ctx,path:'/admin/coupons',input:{name:'발급',tickets:3,
        kind:'shared',capacity:2,request_id:randomUUID(),expires_at:new Date(now+60000).toISOString()} })
      await walletRoute({ ...ctx,path:'/coupons/redeem',input:{code:body.codes[0]} })
      await client.query(`INSERT INTO debate_case(id,owner_id,create_id,create_title,created_at)
        VALUES($1,$2,$1,'시험',$3)`, [id,members[0],new Date(now)])
      await client.query("INSERT INTO participant VALUES ($1,'A',$2),($1,'B',$3)", [id,...members])
      assert.equal(await spendPair(client,id,now),true)
      assert.equal(await budget.holdRoom(client,id,1000,now),true)
      await client.query('SET LOCAL ROLE ' + roles + 'worker')
      assert.equal(await refundPair(client,id,now),2)
      await client.query('DELETE FROM room_budget_hold WHERE case_id=$1',[id])
      await client.query('SET LOCAL ROLE ' + roles + 'web')
      assert.equal((await client.query("SELECT has_table_privilege('debate_case','DELETE') AS allowed")).rows[0].allowed,false)
      await client.query('SELECT leave_waiting_seat($1,$2)', [id,members[0]])
      assert.equal((await client.query('SELECT id FROM debate_case WHERE id=$1',[id])).rowCount,0)
      await client.query('SELECT withdraw_member($1,$2)', [members[0],new Date(now)])
      assert.equal((await client.query('SELECT id FROM member_account WHERE id=$1',[members[0]])).rowCount,0)
      assert.equal((await client.query("SELECT has_table_privilege('member_account','DELETE') AS allowed")).rows[0].allowed,false)
      throw rollback
    }), e => e === rollback)
  })
