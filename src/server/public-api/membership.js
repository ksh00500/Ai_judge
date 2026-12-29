import { fields, isText, one, reply, requireValue } from './common.js'
import { accountRoute, currentAccount } from './accounts.js'
import { emailRoute } from './email-auth.js'
import { walletRoute } from './wallet.js'
import { balance, spendPair, wallet } from '../store/postgres/tickets.js'
import { createPostgresBudget } from '../store/postgres/budget.js'
import { roomCostCeiling } from '../evaluation/openai.js'

export const memberRoutes = new Map([
  ['GET /account', accountSummary], ['PATCH /account', accountRoute],
  ['POST /account/withdraw', accountRoute],
  ['GET /auth/google', accountRoute], ['GET /auth/callback', accountRoute], ['POST /auth/logout', accountRoute],
  ['POST /auth/email/request', emailRoute], ['POST /auth/email/verify', emailRoute],
  ['POST /auth/email/login', emailRoute],
  ['POST /coupons/preview', walletRoute], ['POST /coupons/redeem', walletRoute],
  ['GET /admin/summary', adminSummary], ['POST /admin/settings', setMaintenance],
  ['GET /admin/coupons', walletRoute], ['POST /admin/coupons', walletRoute],
  ['POST /admin/coupons/stop', walletRoute], ['GET /admin/members', walletRoute],
  ['GET /admin/history', walletRoute], ['POST /admin/adjust', walletRoute]
])

export async function memberRequest(ctx) {
  const action = memberRoutes.get(ctx.method + ' ' + ctx.path)
  if (action === accountRoute || action === emailRoute) return action(ctx)
  const account = await currentAccount(ctx.client, ctx.request, await ctx.now(), ctx.membership)
  if (action !== accountSummary) requireValue(account, 'LOGIN_REQUIRED')
  if (ctx.path.startsWith('/admin/')) requireValue(account.admin, 'ACTION_FORBIDDEN')
  return action({ ...ctx, account })
}

async function activeSeat(client, id, now) {
  return one(client, `SELECT c.id FROM participant p JOIN debate_case c ON c.id=p.case_id
    WHERE p.session_id=$1 AND (c.phase='live' OR
      (c.phase='preparing' AND c.created_at>$2::timestamptz - interval '24 hours'))
    ORDER BY c.created_at DESC LIMIT 1`, [id, new Date(now)])
}

async function accountSummary({ account, now, client, membership }) {
  const flags = membership.email ? { email_auth: true } : {}
  if (!account) return reply(200, { ...flags, account: null })
  if (membership.email) {
    account.email_linked = Boolean(await one(client, 'SELECT 1 FROM member_email WHERE account_id=$1', [account.id]))
  }
  const time = await now()
  const seat = await activeSeat(client, account.id, time)
  return reply(200, { ...flags, account: { ...account, ...await wallet(client, account.id, time),
    active_case_id: seat?.id ?? null } })
}

export async function checkAdmission(client) {
  const settings = await one(client, 'SELECT paused FROM room_settings WHERE singleton FOR SHARE')
  requireValue(settings && !settings.paused, 'ROOMS_PAUSED')
}

// Lock before checking occupancy. Multiple tabs of the same account must never
// claim two waiting rooms or both seats, even before a ticket has been spent.
export async function reserveSeat(client, id, now) {
  await checkAdmission(client)
  const member = await one(client, 'SELECT id FROM member_account WHERE id=$1 FOR UPDATE', [id])
  requireValue(member, 'LOGIN_REQUIRED')
  const active = await activeSeat(client, member.id, now)
  requireValue(!active, 'ACCOUNT_BUSY')
  const { free, extra } = await balance(client, id, now)
  requireValue(free + extra > 0, 'NO_TICKETS')
}

export async function admitPair(ctx, room, now) {
  await checkAdmission(ctx.client)
  requireValue(await spendPair(ctx.client, room.id, now), 'LOGIN_REQUIRED')
  // Roll both debits back if the project budget cannot cover this debate.
  if (ctx.membership.project) {
    const budget = createPostgresBudget(ctx.db, ctx.membership.project)
    requireValue(await budget.holdRoom(ctx.client, room.id, roomCostCeiling, now), 'BUDGET_LIMIT')
  }
}

async function adminSummary({ client, now, membership }) {
  const time = new Date(await now())
  const summary = await one(client, `SELECT paused, (SELECT count(*)::integer FROM member_account) members,
    (SELECT count(*)::integer FROM debate_case WHERE started_at >=
      date_trunc('day',$1::timestamptz,'Asia/Seoul')) plays_today,
    (SELECT coalesce(sum(actual),0)::double precision / 1000000000 FROM ai_call_ledger
      WHERE project=$2 AND status='settled' AND reserved_at >=
        date_trunc('day',$1::timestamptz,'Asia/Seoul')) cost_today_usd
    FROM room_settings WHERE singleton`, [time, membership.project ?? null])
  const { rows: rooms } = await client.query(`SELECT c.id case_id, c.phase, c.created_at,
      CASE WHEN c.listed_publicly THEN p.data->>'title' ELSE '비공개 공방' END title
    FROM debate_case c JOIN preparation_revision p ON c.id=p.case_id AND p.revision=c.revision
    WHERE c.phase='live' OR (c.phase='preparing' AND c.created_at>$1::timestamptz-interval '24 hours')
    ORDER BY c.created_at DESC LIMIT 30`, [time])
  return reply(200, { ...summary, rooms, server_now: time })
}

async function setMaintenance({ client, account, input, now }) {
  fields(input, ['paused', 'reason'])
  requireValue(typeof input.paused === 'boolean' && isText(input.reason, 200))
  await client.query('UPDATE room_settings SET paused=$1 WHERE singleton', [input.paused])
  await client.query(`INSERT INTO member_audit(actor_id,action,name,reason,at)
    VALUES ($1,'settings',$2,$3,$4)`, [account.id, input.paused ? '공방 중지' : '공방 재개',
    input.reason.trim(), new Date(await now())])
  return reply(200, { paused: input.paused })
}
