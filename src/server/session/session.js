import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { expect, fields, iso, uuid, validText } from '../../shared/contracts/protocol.js'

const HOUR = 3_600_000
const digest = value => createHash('sha256').update(value).digest('hex')
const token = () => randomBytes(24).toString('base64url')
const COOKIE = 'aj_session'
const cookieOptions = '; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age='

export function createSessions(store, clock) {
  function valid(id) {
    const row = id && store.session(id)
    const now = clock()
    return Boolean(row && row.revoked === null && now < row.used + 2 * HOUR && now < row.created + 24 * HOUR)
  }
  function read(request) {
    const value = request.headers.cookie?.split(';').map(part => part.trim())
      .find(part => part.startsWith(COOKIE + '='))?.slice(COOKIE.length + 1)
    if (!value || !/^[A-Za-z0-9_-]{32}$/.test(value)) return null
    const id = digest(value)
    return valid(id) ? id : null
  }
  function ensure(request, response, authorizeIssue) {
    if (read(request)) return
    authorizeIssue()
    const value = token()
    store.newSession(digest(value), clock())
    response.setHeader('Set-Cookie', COOKIE + '=' + value + cookieOptions + '86400')
  }
  function requireSession(request) {
    const id = read(request)
    expect(id, 'SESSION_REQUIRED')
    store.touchSession(id, clock())
    return id
  }
  function revoke(request, response) {
    const id = read(request)
    if (id) store.revokeSession(id, clock())
    response.setHeader('Set-Cookie', COOKIE + '=' + cookieOptions + '0')
    return id
  }
  return { valid, ensure, requireSession, revoke }
}

export function sideOf(room, session) {
  if (room?.a === session) return 'A'
  if (room?.b === session) return 'B'
  return null
}

export function createCase(store, session, body, manualEvaluation = false) {
  fields(body, ['title', 'create_id'])
  expect(validText(body.title, 100) && uuid(body.create_id))
  const prior = store.created(session, body.create_id)
  if (prior) {
    expect(prior.title === body.title, 'STATE_CONFLICT')
    return { room: prior, status: 200 }
  }
  const room = {
    id: randomUUID(), title: body.title, a: session, b: null, invite: null,
    ...(manualEvaluation && { manualEvaluation }),
    phase: 'preparing', started: null, deadline: null, lastSeq: 0, lastEvent: 0,
    commonVersion: 0, preparation: {
      revision: 1, judge_style: 'standard', third_party: null, common_text: null,
      common_revision: null, confirmed: { A: false, B: false }, ready: { A: false, B: false }
    },
    profile: null, evaluation: null, provisional: null, verdict: null
  }
  store.insertCase(room, session, body.create_id)
  return { room, status: 201 }
}

export function invite(room, side, body, now) {
  fields(body, [])
  expect(side === 'A', 'ACTION_FORBIDDEN')
  expect(room.phase === 'preparing' && !room.b, 'STATE_CONFLICT')
  const value = token()
  const expires = now + 15 * 60_000
  room.invite = { hash: digest(value), expires }
  return { invite_code: value, expires_at: iso(expires) }
}

export function join(room, session, body, now) {
  fields(body, ['invite_code'])
  expect(validText(body.invite_code, 128))
  expect(room?.invite?.hash === digest(body.invite_code), 'NOT_FOUND')
  if (room.b === session) return false
  expect(!room.b && room.a !== session && room.phase === 'preparing' && now < room.invite.expires, 'NOT_FOUND')
  room.b = session
  return true
}
