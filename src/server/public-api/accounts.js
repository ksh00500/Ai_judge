import { createHash, randomBytes } from 'node:crypto'
import { addMs, cookieToken, digestToken, fields, isText, isToken, one, randomToken,
  reply, requireValue, sessionCookie } from './common.js'
import { participantCookie } from '../store/postgres/participants.js'
import { createEmailDelivery } from './email-delivery.js'

const loginCookie = '__Host-aj-login'
const loginLifetime = 600
const sessionLifetime = 86_400
const redirect = (Location, cookies) => reply(303, undefined, { Location, 'Set-Cookie': cookies })
const clearLogin = () => sessionCookie(loginCookie, '', 0)
const challengeFor = verifier => createHash('sha256').update(verifier).digest('base64url')

// Pin Google's OIDC endpoints. No request data may select the token destination or redirect.
export function createMembershipFromEnv(env = process.env, http = fetch) {
  if (!env.AI_JUDGE_MEMBERSHIP || env.AI_JUDGE_MEMBERSHIP === '0') return null
  const clientId = env.AI_JUDGE_GOOGLE_CLIENT_ID?.trim()
  const clientSecret = env.AI_JUDGE_GOOGLE_CLIENT_SECRET?.trim()
  const origin = env.AI_JUDGE_PUBLIC_ORIGIN
  if (env.AI_JUDGE_MEMBERSHIP !== '1' || !clientId || !clientSecret ||
      !origin?.startsWith('https://') || URL.parse(origin)?.origin !== origin) {
    throw new Error('Google 로그인 설정과 서비스 주소를 확인해 주세요.')
  }
  const redirectUri = origin + '/api/v2/auth/callback'
  const adminSubjects = new Set((env.AI_JUDGE_ADMIN_GOOGLE_SUBS ?? '').split(',').map(v => v.trim()).filter(Boolean))
  const provider = {
    authorizationUrl({ state, challenge }) {
      const params = new URLSearchParams({
        client_id: clientId, redirect_uri: redirectUri, response_type: 'code', scope: 'openid email',
        state, code_challenge_method: 'S256', code_challenge: challenge, prompt: 'select_account'
      })
      return 'https://accounts.google.com/o/oauth2/v2/auth?' + params
    },
    async exchange({ code, verifier }) {
      const signal = AbortSignal.timeout(6000)
      const response = await http('https://oauth2.googleapis.com/token', {
        method: 'POST', redirect: 'error', signal,
        body: new URLSearchParams({
          grant_type: 'authorization_code', code, code_verifier: verifier, client_id: clientId,
          client_secret: clientSecret, redirect_uri: redirectUri
        })
      })
      if (!response.ok) throw new Error('Google 인증 실패')
      const { access_token: token, token_type: type } = await response.json()
      if (type !== 'Bearer' || !isText(token, 8192)) throw new Error('Google 토큰 오류')
      // Read the subject over authenticated HTTPS. Do not accept a client-supplied profile
      // or decode an unverified ID token. Discard email, tokens and all other fields.
      const profile = await http('https://openidconnect.googleapis.com/v1/userinfo', {
        headers: { Authorization: 'Bearer ' + token }, redirect: 'error', signal
      })
      if (!profile.ok) throw new Error('Google 계정 확인 실패')
      return (await profile.json()).sub
    }
  }
  return { adminSubjects, provider, email: createEmailDelivery(env) }
}

export function isGoogleAdmin(hash, membership) {
  return Boolean(hash) && Array.from(membership.adminSubjects ?? []).some(subject =>
    subject === 'sha256:' + hash || digestToken(subject) === hash)
}

export async function currentAccount(client, request, now, membership) {
  const id = cookieToken(request, participantCookie)
  if (!id || !membership) return null
  const row = await one(client, 'SELECT a.id, a.nickname, a.google_sub_hash, s.via_email FROM member_session s ' +
    'JOIN member_account a ON a.id=s.account_id WHERE s.id=$1 AND s.expires_at>$2', [id, new Date(now)])
  if (!row) return null
  const admin = isGoogleAdmin(row.google_sub_hash, membership)
  if (row.via_email && (!membership.email || admin)) return null
  return { id: row.id, nickname: row.nickname, admin }
}

async function beginLogin({ client, membership, request }, now) {
  const state = randomToken()
  const cookie = randomToken()
  // cookieToken() hashes the random HttpOnly cookie on return. The DB holds only
  // a second hash, so it cannot itself be used as the PKCE verifier.
  const verifier = digestToken(cookie)
  const prior = cookieToken(request, loginCookie)
  await client.query('DELETE FROM member_login_attempt WHERE expires_at<=$1 OR verifier_hash=$2',
    [new Date(now), prior ? digestToken(prior) : null])
  await client.query('DELETE FROM member_session WHERE expires_at<=$1', [new Date(now)])
  await client.query('INSERT INTO member_login_attempt(state_hash, verifier_hash, expires_at) VALUES ($1,$2,$3)',
    [digestToken(state), digestToken(verifier), addMs(now, loginLifetime * 1000)])
  const url = membership.provider.authorizationUrl({ state, challenge: challengeFor(verifier) })
  return redirect(url, sessionCookie(loginCookie, cookie, loginLifetime))
}

async function finishLogin({ client, membership, request, params }, now) {
  const state = params.get('state')
  const verifier = cookieToken(request, loginCookie)
  const failed = () => redirect('/?auth=failed', clearLogin())
  if (!verifier || !isToken(state) || params.getAll('state').length !== 1) return failed()
  const attempt = await one(client, 'DELETE FROM member_login_attempt WHERE state_hash=$1 AND verifier_hash=$2 ' +
    'AND expires_at>$3 RETURNING expires_at', [digestToken(state), digestToken(verifier), new Date(now)])
  if (!attempt) return failed()
  if (params.get('error') === 'access_denied') return redirect('/?auth=cancelled', clearLogin())
  const code = params.get('code')
  if (params.has('error') || params.getAll('code').length !== 1 || !isText(code, 4096)) return failed()
  let subject
  try {
    subject = await membership.provider.exchange({ code, verifier })
  } catch {
    // Return normally to commit consumption of the attempt. Never log provider data.
    return failed()
  }
  if (!isText(subject, 255)) return failed()
  const accountId = randomBytes(32).toString('hex')
  const account = await one(client, 'INSERT INTO member_account(id,nickname,google_sub_hash,created_at) ' +
    'VALUES ($1,$2,$3,$4) ON CONFLICT (google_sub_hash) DO UPDATE SET google_sub_hash=EXCLUDED.google_sub_hash ' +
    'RETURNING id', [accountId, '참가자' + accountId.slice(0, 6), digestToken(subject), new Date(now)])
  return redirect('/', await issueSession(client, request, account.id, now, false))
}

export async function issueSession(client, request, accountId, now, viaEmail) {
  await client.query('DELETE FROM member_session WHERE id=$1', [cookieToken(request, participantCookie)])
  const token = randomToken()
  await client.query('INSERT INTO member_session(id,account_id,expires_at,via_email) VALUES ($1,$2,$3,$4)',
    [digestToken(token), accountId, addMs(now, sessionLifetime * 1000), viaEmail])
  return [sessionCookie(participantCookie, token, sessionLifetime), clearLogin()]
}

export function validNickname(value) {
  requireValue(isText(value, 64))
  const nickname = value.normalize('NFC').trim()
  requireValue(/^[\p{L}\p{N} _-]{1,16}$/u.test(nickname) && /[\p{L}\p{N}]/u.test(nickname))
  return nickname
}

export async function accountRoute(ctx) {
  const { client, request, method, path, membership, input } = ctx
  requireValue(membership, 'NOT_FOUND')
  const now = await ctx.now()
  if (method === 'GET' && path === '/auth/google') return beginLogin(ctx, now)
  if (method === 'GET' && path === '/auth/callback') return finishLogin(ctx, now)
  if (method === 'POST' && path === '/account/withdraw') {
    const account = await currentAccount(client, request, now, membership)
    requireValue(account, 'LOGIN_REQUIRED')
    requireValue(!account.admin, 'ACTION_FORBIDDEN')
    fields(input, ['confirm', 'expected_account_id'])
    requireValue(input.confirm === '탈퇴')
    requireValue(account.id === input.expected_account_id, 'STATE_CONFLICT')
    requireValue(await one(client, 'SELECT id FROM member_account WHERE id=$1 FOR UPDATE', [account.id]), 'LOGIN_REQUIRED')
    const instant = await ctx.now()
    const current = await currentAccount(client, request, instant, membership)
    requireValue(current?.id === account.id, 'LOGIN_REQUIRED')
    const busy = await one(client, `SELECT 1 FROM participant p JOIN debate_case c ON c.id=p.case_id
      WHERE p.session_id=$1 AND (c.phase='live' OR
        (c.phase='preparing' AND c.created_at>$2::timestamptz-interval '24 hours') OR
        EXISTS (SELECT 1 FROM evaluation_job j WHERE j.case_id=c.id AND j.status IN ('queued','running')))
      LIMIT 1`, [account.id, new Date(instant)])
    requireValue(!busy, 'ACCOUNT_BUSY')
    // Publication writers lock the room before reading the session and counting consents.
    await client.query(`SELECT c.id FROM debate_case c JOIN participant p ON p.case_id=c.id
      WHERE p.session_id=$1 ORDER BY c.id FOR UPDATE OF c`, [account.id])
    await client.query('SELECT withdraw_member($1,$2)', [account.id, new Date(instant)])
    const verifier = cookieToken(request, loginCookie)
    if (verifier) await client.query('DELETE FROM member_login_attempt WHERE verifier_hash=$1', [digestToken(verifier)])
    return reply(204, undefined, { 'Set-Cookie': [sessionCookie(participantCookie, '', 0), clearLogin()] })
  }
  if (method === 'POST' && path === '/auth/logout') {
    fields(input, [])
    await client.query('DELETE FROM member_session WHERE id=$1', [cookieToken(request, participantCookie)])
    const verifier = cookieToken(request, loginCookie)
    if (verifier) await client.query('DELETE FROM member_login_attempt WHERE verifier_hash=$1', [digestToken(verifier)])
    return reply(204, undefined, { 'Set-Cookie': [sessionCookie(participantCookie, '', 0), clearLogin()] })
  }
  requireValue(method === 'PATCH' && path === '/account', 'NOT_FOUND')
  const account = await currentAccount(client, request, now, membership)
  requireValue(account, 'SESSION_REQUIRED')
  fields(input, ['nickname'])
  const nickname = validNickname(input.nickname)
  await client.query('UPDATE member_account SET nickname=$1 WHERE id=$2', [nickname, account.id])
  return reply(200, { ...account, nickname })
}
