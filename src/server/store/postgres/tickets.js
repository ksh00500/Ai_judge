import { one, requireValue } from '../../public-api/common.js'

export function balance(client, accountId, now) {
  return one(client, 'SELECT free,extra FROM ticket_balance($1,$2)', [accountId, new Date(now)])
}

export async function wallet(client, accountId, now) {
  const totals = await balance(client, accountId, now)
  const { rows: history } = await client.query(`
    SELECT t.kind,t.amount,t.at,t.daily,c.name
    FROM ticket_entry t LEFT JOIN coupon_campaign c ON t.campaign_id=c.id
    WHERE t.account_id=$1 ORDER BY t.at DESC,t.id DESC LIMIT 50`, [accountId])
  return { ...totals, history }
}

// Run in the same transaction as the transition to live. All writers lock
// member rows in the same order, then read balances in a fresh statement.
export async function spendPair(client, caseId, now) {
  const { rows } = await client.query(`
    SELECT m.id FROM member_account m JOIN participant p ON p.session_id=m.id
    WHERE p.case_id=$1 ORDER BY m.id FOR UPDATE OF m`, [caseId])
  if (!rows.length) return false
  requireValue(rows.length === 2, 'SESSION_REQUIRED')
  const ids = rows.map(row => row.id)
  const billed = await one(client, `SELECT 1 FROM ticket_entry
    WHERE case_id=$1 AND kind IN ('free','extra')`, [caseId])
  if (billed) return true
  const other = await one(client, `SELECT 1 FROM participant p JOIN debate_case c ON c.id=p.case_id
    WHERE p.session_id=ANY($1::text[]) AND c.phase='live' AND c.id<>$2`, [ids, caseId])
  requireValue(!other, 'ALREADY_PLAYING')
  const balances = []
  for (const id of ids) balances.push(await balance(client, id, now))
  requireValue(balances.every(({ free, extra }) => free > 0 || extra > 0), 'NO_TICKETS')
  for (const [i, id] of ids.entries()) {
    const daily = balances[i].free > 0
    await client.query(`INSERT INTO ticket_entry(account_id,case_id,kind,daily,amount,at)
      VALUES ($1,$2,$3,$4,-1,$5)`, [id, caseId, daily ? 'free' : 'extra', daily, new Date(now)])
  }
  return true
}

// Only terminal failure or a fallback verdict reaches here, never a pending retry.
export async function refundPair(client, caseId, now) {
  await client.query(`SELECT m.id FROM member_account m JOIN ticket_entry t ON t.account_id=m.id
    WHERE t.case_id=$1 AND t.kind IN ('free','extra') ORDER BY m.id FOR UPDATE OF m`, [caseId])
  const { rowCount } = await client.query(`
    INSERT INTO ticket_entry(account_id,case_id,kind,daily,amount,at)
    SELECT account_id,case_id,'refund',
      daily AND (at AT TIME ZONE 'Asia/Seoul')::date=($2::timestamptz AT TIME ZONE 'Asia/Seoul')::date,1,$2
    FROM ticket_entry WHERE case_id=$1 AND kind IN ('free','extra')
    ON CONFLICT DO NOTHING`, [caseId, new Date(now)])
  return rowCount
}
