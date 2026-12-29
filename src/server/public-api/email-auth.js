import { createHmac, randomBytes, randomInt, scrypt } from 'node:crypto'
import { promisify } from 'node:util'
import { currentAccount, isGoogleAdmin, issueSession, validNickname } from './accounts.js'
import { addMs, constantMatch, cookieToken, fields, isText, one, PublicError, reply, requireValue } from './common.js'
import { participantCookie } from '../store/postgres/participants.js'

const derive = promisify(scrypt)
const minute = 60_000
const hex = length => randomBytes(length).toString('hex')
const mac = (secret, ...parts) => createHmac('sha256', secret).update(JSON.stringify(parts)).digest('hex')
const accepted = { authenticated: true }
let hashing = 0

async function passwordHash(password, salt) {
  // Each derivation needs about 32 MiB. Leave worker-pool capacity for other requests.
  if (hashing >= 3) throw new PublicError('RATE_LIMITED', 2)
  hashing++
  try {
    const bytes = await derive(password, Buffer.from(salt, 'hex'), 32, {
      N: 32768, r: 8, p: 3, maxmem: 48 * 1024 * 1024
    })
    return bytes.toString('hex')
  } finally { hashing-- }
}

function address(value, secret) {
  requireValue(isText(value, 254) && !/[\r\n]/.test(value))
  const email = value.trim().toLowerCase()
  const pieces = email.split('@')
  const [local, domain] = pieces
  requireValue(pieces.length === 2 && /^[a-z0-9_+%-]+(?:\.[a-z0-9_+%-]+)*$/.test(local) &&
    local.length <= 64 && domain.includes('.') && domain.split('.').every(label =>
      /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label)))
  // Google consumer aliases share a wallet. Do not assume that other providers
  // (including Workspace on a custom domain) ignore periods or plus tags.
  let canonical = email
  if (domain === 'gmail.com' || domain === 'googlemail.com') {
    const name = local.split('+')[0].replaceAll('.', '')
    requireValue(name)
    canonical = name + '@gmail.com'
  }
  return { email, hash: mac(secret, 'address', canonical) }
}

function validate(path, input) {
  if (path === '/auth/email/login') {
    fields(input, ['email', 'password'])
    requireValue(isText(input.password, 128), 'EMAIL_LOGIN_FAILED')
    return
  }
  const purpose = input?.purpose
  requireValue(['signup', 'login', 'reset', 'link'].includes(purpose))
  const required = ['email', 'purpose']
  if (purpose === 'link') required.push('expected_account_id')
  if (path === '/auth/email/verify') {
    required.push('code')
    requireValue(typeof input.code === 'string' && /^\d{6}$/.test(input.code), 'EMAIL_CODE_INVALID')
    if (purpose === 'signup') required.push('nickname')
    if (purpose !== 'login') {
      required.push('password')
      requireValue(isText(input.password, 128) && Array.from(input.password).length >= 15)
    }
  }
  fields(input, required)
}

// A failed password check consumes the same allowance for known and unknown mailboxes.
// Roll back the entire request if any quota is full, including any earlier reservations.
async function reserve(client, bucket, now, limit, duration) {
  const row = await one(client, `INSERT INTO member_email_limit(bucket,hits,expires_at)
    VALUES ($1,1,$2) ON CONFLICT (bucket) DO UPDATE SET
      hits=CASE WHEN member_email_limit.expires_at<=$3 THEN 1 ELSE member_email_limit.hits+1 END,
      expires_at=CASE WHEN member_email_limit.expires_at<=$3 THEN excluded.expires_at ELSE member_email_limit.expires_at END
    WHERE member_email_limit.expires_at<=$3 OR member_email_limit.hits<$4 RETURNING hits`,
  [bucket, addMs(now, duration), new Date(now), limit])
  if (row) return
  const current = await one(client, 'SELECT expires_at FROM member_email_limit WHERE bucket=$1', [bucket])
  throw new PublicError('RATE_LIMITED', Math.max(1, Math.ceil((current.expires_at.getTime() - now) / 1000)))
}

async function linkTarget(ctx) {
  const { client, request, membership, input } = ctx
  const current = await currentAccount(client, request, await ctx.now(), membership)
  if (input.purpose !== 'link') {
    requireValue(!current, 'STATE_CONFLICT')
    return null
  }
  requireValue(current, 'LOGIN_REQUIRED')
  requireValue(!current.admin, 'ACTION_FORBIDDEN')
  requireValue(current.id === input.expected_account_id, 'STATE_CONFLICT')
  requireValue(await one(client, 'SELECT id FROM member_account WHERE id=$1 AND google_sub_hash IS NOT NULL FOR UPDATE',
    [current.id]), 'ACTION_FORBIDDEN')
  const session = cookieToken(request, participantCookie)
  requireValue(await one(client, `SELECT 1 FROM member_session
    WHERE id=$1 AND account_id=$2 AND NOT via_email AND expires_at>$3`,
  [session, current.id, new Date(await ctx.now())]), 'LOGIN_REQUIRED')
  requireValue(!await one(client, 'SELECT 1 FROM member_email WHERE account_id=$1', [current.id]), 'EMAIL_ALREADY_LINKED')
  return { accountId: current.id, session }
}

const proof = (auth, nonce, code) => mac(auth.secret, 'code', auth.email, auth.purpose, auth.session, nonce, code)

async function requestCode(ctx, auth) {
  const { client, db, membership } = ctx
  const { secret, email, hash, session, purpose } = auth
  const now = await ctx.now()
  await reserve(client, mac(secret, 'cooldown', hash, purpose), now, 1, minute)
  await reserve(client, mac(secret, 'sends', hash), now, 8, 60 * minute)
  await reserve(client, mac(secret, 'mail-service'), now, 240, 60 * minute)
  const nonce = hex(16)
  const code = String(randomInt(1_000_000)).padStart(6, '0')
  await client.query(`INSERT INTO member_email_challenge(email_hash,purpose,link_session,nonce,proof,expires_at)
    VALUES ($1,$2,$3,$4,$5,$6) ON CONFLICT (email_hash,purpose) DO UPDATE SET link_session=excluded.link_session,
    nonce=excluded.nonce,proof=excluded.proof,attempts=0,delivered=false,expires_at=excluded.expires_at`,
  [hash, purpose, session, nonce, proof(auth, nonce, code), addMs(now, 10 * minute)])
  // Even an unregistered mailbox receives the same proof request. Only its owner
  // can learn whether an account exists. The code never goes to SQL or a log.
  return { ...reply(200, { sent: true }), async afterCommit() {
    try { await membership.email.send({ email, purpose, code }) }
    catch { throw new PublicError('TEMPORARY_UNAVAILABLE') }
    const delivered = await db.query(`UPDATE member_email_challenge SET delivered=true
      WHERE email_hash=$1 AND purpose=$2 AND nonce=$3 AND expires_at>$4`,
    [hash, purpose, nonce, new Date(await db.now())])
    requireValue(delivered.rowCount === 1, 'STATE_CONFLICT')
  } }
}

async function consumeCode(ctx, auth) {
  const { client, input } = ctx
  const keys = [auth.hash, auth.purpose]
  const challenge = await one(client, `SELECT proof,nonce,link_session,delivered,attempts,expires_at
    FROM member_email_challenge WHERE email_hash=$1 AND purpose=$2 FOR UPDATE`, keys)
  if (!challenge?.delivered || challenge.attempts >= 5 || challenge.link_session !== auth.session ||
      challenge.expires_at.getTime() <= await ctx.now()) return false
  if (!constantMatch(challenge.proof, proof(auth, challenge.nonce, input.code))) {
    await client.query('UPDATE member_email_challenge SET attempts=attempts+1 WHERE email_hash=$1 AND purpose=$2', keys)
    return false
  }
  await client.query('DELETE FROM member_email_challenge WHERE email_hash=$1 AND purpose=$2', keys)
  return true
}

async function signIn(ctx, accountId) {
  const cookies = await issueSession(ctx.client, ctx.request, accountId, await ctx.now(), true)
  return reply(200, accepted, { 'Set-Cookie': cookies })
}

async function byPassword(ctx, auth, owner) {
  const { client, membership, input } = ctx
  await reserve(client, auth.failures, await ctx.now(), 8, 15 * minute)
  // Run the same expensive derivation even for unknown or ineligible accounts.
  const hash = await passwordHash(input.password, owner?.password_salt ?? hex(16))
  if (!constantMatch(hash, owner?.password_hash ?? hex(32)) || !owner ||
      isGoogleAdmin(owner.google_sub_hash, membership)) return new PublicError('EMAIL_LOGIN_FAILED')
  await client.query('DELETE FROM member_email_limit WHERE bucket=$1', [auth.failures])
  return signIn(ctx, owner.id)
}

async function byCode(ctx, auth, owner) {
  const { client, input, membership } = ctx
  const { hash, purpose } = auth
  const nickname = purpose === 'signup' ? validNickname(input.nickname) : null
  if (!await consumeCode(ctx, auth)) return new PublicError('EMAIL_CODE_INVALID')
  const registration = purpose === 'signup' || purpose === 'link'
  if (registration) {
    if (owner) return new PublicError('EMAIL_ALREADY_LINKED')
  } else if (!owner || isGoogleAdmin(owner.google_sub_hash, membership)) {
    return new PublicError('EMAIL_NOT_REGISTERED')
  }
  if (purpose === 'login') return signIn(ctx, owner.id)
  const salt = hex(16)
  const derived = await passwordHash(input.password, salt)
  const id = auth.accountId ?? owner?.id ?? hex(32)
  if (purpose === 'signup') {
    await client.query('INSERT INTO member_account(id,nickname,created_at) VALUES ($1,$2,$3)',
      [id, nickname, new Date(await ctx.now())])
  }
  if (registration) {
    await client.query(`INSERT INTO member_email(account_id,email_hash,password_salt,password_hash)
      VALUES ($1,$2,$3,$4)`, [id, hash, salt, derived])
  } else {
    await client.query('UPDATE member_email SET password_salt=$1,password_hash=$2 WHERE account_id=$3', [salt, derived, id])
    await client.query('DELETE FROM member_session WHERE account_id=$1', [id])
  }
  // Requests issued before registration, linking or recovery cannot sign into the new identity.
  await client.query('DELETE FROM member_email_challenge WHERE email_hash=$1', [hash])
  await client.query('DELETE FROM member_email_limit WHERE bucket=$1', [auth.failures])
  return purpose === 'link' ? reply(200, accepted) : signIn(ctx, id)
}

export async function emailRoute(ctx) {
  const { client, db, input, membership, path } = ctx
  requireValue(membership.email, 'NOT_FOUND')
  validate(path, input)
  const { secret } = membership.email
  const { email, hash } = address(input.email, secret)
  // Serialize both existing and not-yet-registered identities across web processes.
  await client.query('SELECT pg_advisory_xact_lock(hashtext($1),hashtext($2))', [db.schema + ':email', hash])
  const target = await linkTarget(ctx)
  const auth = { secret, email, hash, purpose: input.purpose, session: target?.session ?? null,
    accountId: target?.accountId, failures: mac(secret, 'failures', hash) }
  if (path === '/auth/email/request') return requestCode(ctx, auth)
  // Lock the target account before its challenges, matching the withdrawal order.
  // Linking never locks a second member or merges their wallet.
  const owner = target
    ? await one(client, 'SELECT 1 FROM member_email WHERE email_hash=$1', [hash])
    : await one(client, `SELECT m.id,m.google_sub_hash,e.password_salt,e.password_hash FROM member_account m
      JOIN member_email e ON e.account_id=m.id WHERE e.email_hash=$1 FOR UPDATE OF m`, [hash])
  return path === '/auth/email/login' ? byPassword(ctx, auth, owner) : byCode(ctx, auth, owner)
}
