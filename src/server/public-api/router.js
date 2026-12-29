import { randomUUID } from 'node:crypto'
import { bodyOf, isUuid, PublicError, requireValue, send } from './common.js'
import { casePreparation, createCase, joinByCode, listPublicRooms, sessionRequest } from './preparation.js'
import { memberRequest, memberRoutes } from './membership.js'
import { isGoogleAdmin } from './accounts.js'
import { caseMessages } from './debate.js'
import { openPublicEvents } from './events.js'
import { caseVerdict } from './verdict.js'
import { casePublication, publicVerdicts } from './publication.js'
import { moderationRoute } from './moderation.js'
import { recoveryRoute } from './recovery.js'
import { auditPublicRequest } from './audit.js'
import { recoveryReady } from '../store/postgres/recovery.js'

const caseRoutes = new Map([
  ['GET ', casePreparation], ['POST /invite', casePreparation], ['POST /join', casePreparation],
  ['POST /join-public', casePreparation], ['POST /leave', casePreparation],
  ['PATCH /preparation', casePreparation], ['PUT /common-confirmation/me', casePreparation],
  ['PUT /readiness/me', casePreparation], ['GET /messages', caseMessages], ['POST /messages', caseMessages],
  ['GET /verdict', caseVerdict], ['POST /verdict/retry', caseVerdict],
  ['GET /publication', casePublication], ['POST /publication/revisions', casePublication],
  ['PUT /publication/consent/me', casePublication], ['POST /publication/withdraw', casePublication],
  ['POST /publication/recovery/issue', recoveryRoute], ['POST /publication/recovery/confirm', recoveryRoute],
  ['POST /publication/recovery/redeem', recoveryRoute]
])

function routes(method, path) {
  if (method === 'POST' && ['/session', '/session/logout'].includes(path)) {
    return { action: sessionRequest, tail: path.slice(8) }
  }
  if (method === 'POST' && path === '/cases') return { action: createCase }
  if (method === 'GET' && path === '/rooms') return { action: listPublicRooms }
  if (method === 'GET' && path === '/public/verdicts') return { action: publicVerdicts }
  const c = /^\/c\/([^/]+)(.*)$/.exec(path)
  if (c && isUuid(c[1])) {
    const base = { caseId: c[1], tail: c[2] }
    if (method === 'GET' && c[2] === '/events') return { ...base, action: openPublicEvents }
    const source = /^\/verdict\/sources\/([mpc]-[1-9][0-9]*)$/.exec(c[2])
    if (method === 'GET' && source) return { ...base, action: caseVerdict, ref: source[1] }
    return { ...base, action: caseRoutes.get(method + ' ' + c[2]) }
  }
  const pub = /^\/p\/([^/]+)(?:\/(reports|excerpts)(?:\/([^/]+))?)?$/.exec(path)
  if (pub && isUuid(pub[1])) {
    if (method === 'GET' && (!pub[2] || pub[2] === 'excerpts' && isUuid(pub[3]))) {
      return { action: publicVerdicts, publicId: pub[1], excerptId: pub[3] }
    }
    if (method === 'POST' && pub[2] === 'reports' && !pub[3]) {
      return { action: moderationRoute, publicId: pub[1] }
    }
  }
  if (method === 'GET' && path === '/moderation/reports') return { action: moderationRoute }
  const report = /^\/moderation\/reports\/([^/]+)\/decisions$/.exec(path)
  if (method === 'POST' && report && isUuid(report[1])) return { action: moderationRoute, reportId: report[1] }
  return {}
}

export function createPublicRouter({ db, membership = null, getOrigin, authorizeOperator, publicationReady, checkLimits, logger = () => {},
  auditLogger = () => {}, resolvePeer = request => request.socket.remoteAddress ?? '' }) {
  return async function handle(request, response, url) {
    const requestId = randomUUID()
    let route = {}
    let authentication
    const audit = (status, outcome) => auditPublicRequest(auditLogger, { requestId, status, outcome, authentication,
      privateCase: Boolean(route.action && route.caseId) })
    try {
      requireValue(url.pathname.startsWith('/api/v2/'), 'NOT_FOUND')
      const method = request.method
      const path = url.pathname.slice(7)
      request.membershipEnabled = Boolean(membership)
      route = routes(method, path)
      if (membership) {
        request.allowEmailSession = hash => Boolean(membership.email) && !isGoogleAdmin(hash, membership)
        if (memberRoutes.has(method + ' ' + path)) route = { action: memberRequest }
        if (method === 'POST' && path === '/rooms/join-code') route = { action: joinByCode }
        requireValue(route.action !== sessionRequest, 'LOGIN_REQUIRED')
        if (path === '/auth/google' || path === '/auth/email/request') authentication = 'session_start'
        if (['/auth/callback', '/auth/email/verify', '/auth/email/login'].includes(path)) authentication = 'member_login'
        if (path === '/auth/logout') authentication = 'session_logout'
        if (path.startsWith('/admin/')) authentication = 'operator_access'
      } else if (route.tail === '/leave') {
        requireValue(false, 'NOT_FOUND')
      }
      requireValue(route.action, 'NOT_FOUND')
      if (route.action === sessionRequest) authentication = route.tail ? 'session_logout' : 'session_start'
      if (route.tail === '/invite') authentication = 'invite_issue'
      const joining = route.tail === '/join' || route.tail === '/join-public'
      if (joining) authentication = 'participant_join'
      if (route.action === recoveryRoute) {
        if (route.tail.endsWith('/issue')) authentication = 'recovery_issue'
        if (route.tail.endsWith('/confirm')) authentication = 'recovery_confirm'
        if (route.tail.endsWith('/redeem')) authentication = 'recovery_redeem'
      }
      if (route.action === moderationRoute && !route.publicId) authentication = 'operator_access'
      const modifying = method !== 'GET'
      if (modifying) requireValue(request.headers.origin === getOrigin(), 'ACTION_FORBIDDEN')
      const peer = resolvePeer(request)
      const limits = [['api']]
      if (route.action === sessionRequest && !route.tail) limits.push(['session'])
      if (membership && path.startsWith('/auth/')) limits.push(['session'])
      if (membership && path.startsWith('/auth/email/')) {
        limits.push([path === '/auth/email/request' ? 'email-send' : 'email-auth'])
      }
      if (membership && (path.startsWith('/coupons/') || route.action === joinByCode)) limits.push(['member-code'])
      if (route.action === createCase) limits.push(['case-create'])
      if (route.tail === '/invite') limits.push(['invite', route.caseId])
      if (joining || route.action === recoveryRoute || route.publicId && modifying) {
        limits.push(['join', route.caseId])
      }
      await checkLimits(limits, peer, request)
      const ctx = { ...route, db, path, membership, request, response, method, params: url.searchParams,
        input: modifying ? await bodyOf(request) : null, authorizeOperator, publicationReady }
      if (route.action === openPublicEvents) {
        requireValue(await recoveryReady(db), 'TEMPORARY_UNAVAILABLE')
        return await openPublicEvents(ctx)
      }
      // A response calculated from several queries uses a single snapshot of the case.
      const result = await db.transaction(async client => {
        if (!modifying && !path.startsWith('/auth/')) await client.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY')
        const ready = await recoveryReady(client)
        if (route.action !== publicVerdicts && !route.publicId) requireValue(ready, 'TEMPORARY_UNAVAILABLE')
        return route.action({ ...ctx, client, now: () => db.now(client), publicationReady: () => ready && publicationReady() })
      })
      // Wrong challenges and passwords must commit their failure counters.
      if (result instanceof PublicError) throw result
      // Do not hold a database connection, member lock or transaction during SMTP delivery.
      if (result.afterCommit) await result.afterCommit()
      const redirected = authentication === 'member_login' && result.headers?.Location
      audit(result.status, redirected && redirected !== '/' ?
        (redirected === '/?auth=cancelled' ? 'cancelled' : 'rejected') : undefined)
      if (route.action === caseMessages && result.status === 201) {
        logger({ event: 'message_committed', case_id: ctx.caseId, seq: result.body.seq, observed_at: Date.now() })
      }
      send(response, result)
    } catch (error) {
      if (response.headersSent) return response.end()
      const safe = error instanceof PublicError ? error : new PublicError('TEMPORARY_UNAVAILABLE')
      audit(safe.status)
      if (safe.status >= 500) logger({ request_id: requestId, code: safe.code })
      const headers = {}
      if (safe.status === 401) headers['WWW-Authenticate'] = 'AiJudgeSession'
      if (safe.retryAfter) headers['Retry-After'] = String(safe.retryAfter)
      send(response, { status: safe.status, problem: true, headers,
        body: { type: 'about:blank', status: safe.status, title: safe.message, code: safe.code, request_id: requestId } })
    }
  }
}
