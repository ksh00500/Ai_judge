import { randomBytes, randomUUID } from 'node:crypto'
import { digestToken, fields, isText, isUuid, one, positiveInt, reply, requireValue } from './common.js'
import { balance, wallet } from '../store/postgres/tickets.js'
export { spendPair, wallet } from '../store/postgres/tickets.js'

const validAccount = id => typeof id === 'string' && /^[a-f0-9]{64}$/.test(id)
const hashCode = code => digestToken('judgefight:coupon:' + code)

function normalized(code) {
  requireValue(typeof code === 'string' && /^[a-z0-9]{6,32}$/i.test(code.trim()), 'COUPON_INVALID')
  return code.trim().toUpperCase()
}

function timestamp(value) {
  requireValue(typeof value === 'string' && /T.*(?:Z|[+-]\d\d:\d\d)$/.test(value) && Number.isFinite(Date.parse(value)))
  return new Date(value)
}

async function lockMember(client, id) {
  requireValue(validAccount(id))
  const member = await one(client, 'SELECT id,nickname FROM member_account WHERE id=$1 FOR UPDATE', [id])
  requireValue(member, 'NOT_FOUND')
  return member
}

async function coupon(ctx, redeem) {
  const { client, input, account } = ctx
  fields(input, ['code'], redeem ? ['expected_account_id'] : [])
  if (Object.hasOwn(input, 'expected_account_id')) requireValue(input.expected_account_id === account.id, 'STATE_CONFLICT')
  const hash = hashCode(normalized(input.code))
  // Serialize the last available redemption across every code in a campaign.
  // Recheck usage after acquiring the lock, not in the locking statement.
  const campaign = await one(client, `
    SELECT c.* FROM coupon_code k JOIN coupon_campaign c ON c.id=k.campaign_id
    WHERE k.code_hash=$1` + (redeem ? ' FOR UPDATE OF c' : ''), [hash])
  requireValue(campaign, 'COUPON_INVALID')
  if (redeem) await lockMember(client, account.id)
  const now = new Date(await ctx.now())
  requireValue(!campaign.stopped_at && campaign.starts_at <= now, 'COUPON_INVALID')
  requireValue(now < campaign.expires_at, 'COUPON_EXPIRED')
  const usage = await one(client, `SELECT count(*)::integer AS used,
    bool_or(account_id=$2) AS claimed, bool_or(code_hash=$3) AS spent
    FROM ticket_entry WHERE kind='coupon' AND campaign_id=$1`, [campaign.id, account.id, hash])
  requireValue(!usage.claimed && !(await one(client,
    'SELECT benefit_used($1,$2,$3) AS claimed', [account.id, campaign.id, now])).claimed, 'COUPON_USED')
  requireValue(usage.used < campaign.capacity && !(campaign.kind === 'individual' && usage.spent), 'COUPON_EXHAUSTED')
  const body = { name: campaign.name, tickets: campaign.tickets, expires_at: campaign.expires_at }
  if (redeem) {
    await client.query(`INSERT INTO ticket_entry(account_id,kind,amount,at,campaign_id,code_hash,single_use)
      VALUES ($1,'coupon',$2,$3,$4,$5,$6)`,
    [account.id, campaign.tickets, now, campaign.id, hash, campaign.kind === 'individual'])
    body.wallet = await wallet(client, account.id, now)
  }
  return reply(200, body)
}

async function audit(ctx, action, subject, name, reason, amount, before, after) {
  const { client, account, input } = ctx
  const inserted = await one(client, `INSERT INTO member_audit
    (actor_id,action,subject_id,name,reason,amount,before_value,after_value,request_id,at)
    VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) ON CONFLICT DO NOTHING RETURNING id`,
  [account.id, action, subject, name, reason, amount, before, after, input.request_id ?? null, new Date(await ctx.now())])
  requireValue(inserted, 'STATE_CONFLICT')
}

async function issue(ctx) {
  const { client, input } = ctx
  fields(input, ['name', 'kind', 'tickets', 'capacity', 'expires_at', 'request_id'], ['starts_at', 'code'])
  const { kind, tickets, capacity } = input
  requireValue(isUuid(input.request_id) && isText(input.name, 60) && ['shared', 'individual'].includes(kind) &&
    positiveInt(tickets) && tickets <= 100 && positiveInt(capacity) && capacity <= 1000)
  const now = new Date(await ctx.now())
  const starts = input.starts_at === undefined ? now : timestamp(input.starts_at)
  const expires = timestamp(input.expires_at)
  requireValue(expires > starts && expires > now && (kind === 'shared' || input.code === undefined))
  const id = randomUUID()
  const name = input.name.trim()
  const codes = Array.from({ length: kind === 'shared' ? 1 : capacity },
    () => input.code === undefined ? randomBytes(10).toString('hex').toUpperCase() : normalized(input.code))
  requireValue(!codes.some(code => name.toUpperCase().includes(code)))
  await audit(ctx, 'issue', id, name, '쿠폰 발급', tickets * capacity, 0, capacity)
  await client.query(`INSERT INTO coupon_campaign(id,name,kind,tickets,capacity,starts_at,expires_at,created_at)
    VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`, [id, name, kind, tickets, capacity, starts, expires, now])
  const inserted = await client.query(`INSERT INTO coupon_code(campaign_id,code_hash)
    SELECT $1,hash FROM unnest($2::text[]) AS codes(hash) ON CONFLICT DO NOTHING`, [id, codes.map(hashCode)])
  requireValue(inserted.rowCount === codes.length, 'STATE_CONFLICT')
  return reply(201, { id, codes })
}

async function stop(ctx) {
  const { client, input } = ctx
  fields(input, ['id', 'reason'])
  requireValue(isUuid(input.id) && isText(input.reason, 150))
  const campaign = await one(client, `UPDATE coupon_campaign SET stopped_at=$2
    WHERE id=$1 AND stopped_at IS NULL RETURNING name`, [input.id, new Date(await ctx.now())])
  requireValue(campaign, 'STATE_CONFLICT')
  await audit(ctx, 'stop', input.id, campaign.name, input.reason.trim(), 0, 1, 0)
  return reply(200, { id: input.id })
}

async function dashboard({ client, params }) {
  const cursor = params.get('before')
  requireValue(!cursor || isUuid(cursor))
  const { rows: campaigns } = await client.query(`
    SELECT c.id,c.name,c.kind,c.tickets,c.capacity,c.starts_at,c.expires_at,c.stopped_at,
      (SELECT count(*)::integer FROM ticket_entry t WHERE t.kind='coupon' AND t.campaign_id=c.id) AS redeemed
    FROM coupon_campaign c WHERE $1::uuid IS NULL OR (c.created_at,c.id) <
      (SELECT created_at,id FROM coupon_campaign WHERE id=$1)
    ORDER BY c.created_at DESC,c.id DESC LIMIT 26`, [cursor || null])
  const { rows: audit } = await client.query(`
    SELECT a.action,a.at,a.name,a.reason,a.amount,a.before_value,a.after_value,a.subject_id,
      coalesce(m.nickname,'탈퇴 회원') AS actor FROM member_audit a LEFT JOIN member_account m ON m.id=a.actor_id
    ORDER BY a.at DESC,a.id DESC LIMIT 100`)
  return reply(200, { campaigns: campaigns.slice(0,25), next: campaigns.length > 25 ? campaigns[24].id : null, audit })
}

async function adjust(ctx) {
  const { client, input } = ctx
  fields(input, ['id', 'amount', 'reason', 'request_id'])
  const { id, amount } = input
  requireValue(isUuid(input.request_id) && isText(input.reason, 150) &&
    Number.isSafeInteger(amount) && amount !== 0 && Math.abs(amount) <= 100)
  const member = await lockMember(client, id)
  const now = new Date(await ctx.now())
  const { free, extra } = await balance(client, id, now)
  requireValue(extra + amount >= 0, 'NO_TICKETS')
  if (!free && amount < 0 && extra + amount === 0) {
    const waiting = await one(client, `SELECT 1 FROM participant p JOIN debate_case c ON c.id=p.case_id
      WHERE p.session_id=$1 AND c.phase='preparing' AND c.created_at>$2::timestamptz-interval '24 hours'`,
    [id, now])
    requireValue(!waiting, 'STATE_CONFLICT')
  }
  await audit(ctx, 'adjust', id, member.nickname, input.reason.trim(), amount, extra, extra + amount)
  await client.query(`INSERT INTO ticket_entry(account_id,kind,amount,at) VALUES ($1,'adjust',$2,$3)`, [id, amount, now])
  return reply(200, await wallet(client, id, now))
}

async function members(ctx) {
  const q = ctx.params.get('q')?.trim() ?? ''
  requireValue(!q || isText(q, 64))
  const { rows } = await ctx.client.query(`
    SELECT m.id,m.nickname,b.free,b.extra
    FROM (SELECT id,nickname FROM member_account
      WHERE strpos(lower(nickname),lower($1))>0 OR id=$1 ORDER BY nickname,id LIMIT 50) m
    CROSS JOIN LATERAL ticket_balance(m.id,$2) b`, [q, new Date(await ctx.now())])
  return reply(200, { members: rows })
}

export async function walletRoute(ctx) {
  requireValue(ctx.account, 'SESSION_REQUIRED')
  const route = ctx.method + ' ' + ctx.path
  if (route === 'POST /coupons/preview') return coupon(ctx, false)
  if (route === 'POST /coupons/redeem') return coupon(ctx, true)
  requireValue(ctx.account.admin, 'ACTION_FORBIDDEN')
  if (route === 'GET /admin/coupons') return dashboard(ctx)
  if (route === 'POST /admin/coupons') return issue(ctx)
  if (route === 'POST /admin/coupons/stop') return stop(ctx)
  if (route === 'POST /admin/adjust') return adjust(ctx)
  if (route === 'GET /admin/members') return members(ctx)
  requireValue(route === 'GET /admin/history', 'NOT_FOUND')
  const id = ctx.params.get('id')
  requireValue(validAccount(id))
  requireValue(await one(ctx.client, 'SELECT 1 FROM member_account WHERE id=$1', [id]), 'NOT_FOUND')
  return reply(200, await wallet(ctx.client, id, await ctx.now()))
}
