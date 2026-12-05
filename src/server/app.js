import { createServer } from 'node:https'
import { readFile } from 'node:fs/promises'
import { resolve, extname, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { randomUUID } from 'node:crypto'
import { openStore } from './store/sqlite.js'
import { createSessions, createCase, invite, join, sideOf } from './session/session.js'
import { createRequestLimits } from './session/request-limits.js'
import { confirmCommon, preparationEvent, updatePreparation } from './preparation/preparation.js'
import { acceptMessage, setReady } from './debate/debate.js'
import { createPublisher, messagePage, openEventStream } from './events/events.js'
import { createEvaluationWorker, publicEvaluation, requestRetry, verdictSource, verdictView } from './evaluation/evaluation.js'
import { createOpenAiProvider, OPENAI_PROFILE } from './evaluation/openai.js'
import { evaluateFixture } from './fixtures/refund.js'
import { expect, fields, iso, PROFILE, RequestError, uuid } from '../shared/contracts/protocol.js'

const publicRoot = fileURLToPath(new URL('../../public/', import.meta.url))
const types = { '.html': 'text/html', '.css': 'text/css', '.js': 'text/javascript', '.svg': 'image/svg+xml' }
const readOnly = method => method === 'GET'
const reply = (status, body) => ({ status, body })
const casesPath = '/api/v1/cases'
const logoutPath = '/api/v1/session/logout'

function limitedAction(method, path) {
  if (method !== 'POST') return null
  if (path === casesPath) return 'case-create'
  return /^\/api\/v1\/cases\/[^/]+\/(invite|join)$/.exec(path)?.[1]
}

function caseView(room, side, now, profile) {
  return {
    case_id: room.id, title: room.title, my_side: side, b_joined: Boolean(room.b), phase: room.phase,
    preparation: room.preparation, server_now: iso(now),
    started_at: room.started === null ? null : iso(room.started),
    deadline_at: room.deadline === null ? null : iso(room.deadline),
    last_message_seq: room.lastSeq, last_event_id: room.lastEvent, provisional: room.provisional,
    evaluation: publicEvaluation(room), evaluation_mode: (room.profile ?? profile) === OPENAI_PROFILE ? 'openai' : 'fixture'
  }
}

async function requestBody(request) {
  expect(/^application\/json(?:\s*;|$)/i.test(request.headers['content-type'] ?? ''), 'UNSUPPORTED_CONTENT_TYPE')
  const chunks = []
  let length = 0
  for await (const chunk of request.iterator({ destroyOnReturn: false })) {
    length += chunk.length
    if (length > 128 * 1024) {
      request.resume()
      throw new RequestError('BODY_TOO_LARGE')
    }
    chunks.push(chunk)
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'))
  } catch {
    throw new RequestError('INVALID_REQUEST')
  }
}

function json(response, status, body) {
  response.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' })
  response.end(JSON.stringify(body))
}

export function createApplication({ databasePath = ':memory:', clock = Date.now, eventRetention = 256,
  provider = evaluateFixture, openAi, logger = entry => console.log(JSON.stringify(entry)), automatic = true,
  manualEvaluation = false } = {}) {
  const store = openStore(databasePath)
  const providers = new Map([[PROFILE, provider]])
  const profile = openAi ? OPENAI_PROFILE : PROFILE
  if (openAi) {
    try { providers.set(OPENAI_PROFILE, createOpenAiProvider({ ...openAi, store, clock })) }
    catch (error) { store.close(); throw error }
  }
  const sessions = createSessions(store, clock)
  const checkLimit = createRequestLimits(clock)
  const publish = createPublisher(store, eventRetention)
  const worker = createEvaluationWorker({ store, clock, publish, providers, logger })
  let server
  let interval
  let origin
  let closed = false
  const subscriptions = new Map()

  function dispatch(session, method, path, params, body) {
    const now = clock()
    if (path === casesPath && method === 'POST') {
      const { room, status } = createCase(store, session, body, manualEvaluation)
      return reply(status, caseView(room, 'A', now, profile))
    }
    const match = /^\/api\/v1\/cases\/([^/]+)(.*)$/.exec(path)
    expect(match && uuid(match[1]), 'NOT_FOUND')
    const room = store.case(match[1])
    const tail = match[2]
    if (method === 'POST' && tail === '/join') {
      if (join(room, session, body, now)) {
        publish(room, 'preparation.updated', preparationEvent(room), now)
        store.save(room)
      }
      return reply(200, caseView(room, 'B', now, profile))
    }
    const side = sideOf(room, session)
    expect(side, 'NOT_FOUND')
    const route = method + ' ' + tail
    if (route === 'GET ') return reply(200, caseView(room, side, now, profile))
    if (route === 'GET /messages') return reply(200, messagePage(store, room, params))
    if (route === 'GET /events') return { stream: room }
    if (route === 'GET /verdict') return reply(200, verdictView(room, now))
    const source = /^\/verdict\/sources\/([a-z0-9-]+)$/.exec(tail)
    if (method === 'GET' && source) return reply(200, verdictSource(store, room, source[1]))
    if (route === 'POST /messages') return acceptMessage(store, room, side, body, now, publish)
    if (route === 'POST /invite') {
      const payload = invite(room, side, body, now)
      store.save(room)
      return reply(201, payload)
    }
    if (route === 'POST /verdict/retry') {
      const status = requestRetry(room, body, now, publish)
      store.save(room)
      return reply(status, verdictView(room, now))
    }
    if (route === 'PATCH /preparation' || route === 'PUT /common-confirmation/me') {
      const changed = route === 'PATCH /preparation'
        ? updatePreparation(room, side, body) : confirmCommon(room, side, body)
      if (changed) {
        publish(room, 'preparation.updated', preparationEvent(room), now)
        store.save(room)
      }
    } else if (route === 'PUT /readiness/me') {
      if (setReady(room, side, body, now, publish, profile)) store.save(room)
    } else {
      throw new RequestError('NOT_FOUND')
    }
    return reply(200, caseView(room, side, now, profile))
  }

  async function servePublic(request, response, url, peer) {
    expect(readOnly(request.method), 'NOT_FOUND')
    const path = url.pathname
    const relative = path === '/' ? 'index.html' : path.slice(1)
    const target = resolve(publicRoot, relative)
    const type = types[extname(target)]
    expect(target.startsWith(resolve(publicRoot) + sep) &&
      /^[a-z0-9][a-z0-9/.-]*$/.test(relative) && type, 'NOT_FOUND')
    let data
    try { data = await readFile(target) } catch { throw new RequestError('NOT_FOUND') }
    if (relative === 'index.html' && url.searchParams.get('signed_out') !== '1') {
      sessions.ensure(request, response, () => checkLimit('session', peer))
    }
    if (relative === 'index.html' && openAi) {
      data = data.toString('utf8').replace('data-evaluation-mode="fixture"', 'data-evaluation-mode="openai"')
    }
    response.writeHead(200, { 'Content-Type': type + '; charset=utf-8', 'Cache-Control': 'no-store' })
    response.end(data)
  }

  async function handle(request, response) {
    const requestId = randomUUID()
    const start = Date.now()
    response.setHeader('X-Content-Type-Options', 'nosniff')
    response.setHeader('Referrer-Policy', 'no-referrer')
    response.setHeader('Content-Security-Policy', "default-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; style-src 'self' 'unsafe-inline'")
    try {
      const url = new URL(request.url, origin)
      expect(url.origin === origin, 'ACTION_FORBIDDEN')
      const peer = request.socket.remoteAddress ?? 'unknown'
      if (!url.pathname.startsWith('/api/')) return await servePublic(request, response, url, peer)
      const isRead = readOnly(request.method)
      if (!isRead) expect(request.headers.origin === origin, 'ACTION_FORBIDDEN')
      if (request.method === 'POST' && url.pathname === logoutPath) {
        fields(await requestBody(request), [])
        const revoked = sessions.revoke(request, response)
        json(response, 200, { signed_out: true })
        if (revoked) {
          for (const [stop, owner] of subscriptions) if (owner === revoked) stop('signed_out')
        }
        logger({ request_id: requestId, status: 200, elapsed_ms: Date.now() - start })
        return
      }
      checkLimit('api', peer)
      const session = sessions.requireSession(request)
      const action = limitedAction(request.method, url.pathname)
      if (action) checkLimit(action, peer, session)
      const input = isRead ? null : await requestBody(request)
      expect(sessions.valid(session), 'SESSION_REQUIRED')
      const call = () => dispatch(session, request.method, url.pathname, url.searchParams, input)
      const result = isRead ? call() : store.transact(call)
      if (result.stream) {
        expect(!closed, 'TEMPORARY_UNAVAILABLE')
        const stop = openEventStream({
          request, response, room: result.stream, store, sessions, session, params: url.searchParams, clock
        })
        subscriptions.set(stop, session)
        response.once('close', () => subscriptions.delete(stop))
      } else {
        json(response, result.status, result.body)
        logger({ request_id: requestId, status: result.status, elapsed_ms: Date.now() - start })
      }
    } catch (error) {
      const safe = error instanceof RequestError ? error : new RequestError('TEMPORARY_UNAVAILABLE')
      if (safe.retryAfter) response.setHeader('Retry-After', String(safe.retryAfter))
      if (!response.headersSent) json(response, safe.status, {
        error: { code: safe.code, message: safe.message, request_id: requestId }
      })
      else response.end()
      logger({ request_id: requestId, status: safe.status, code: safe.code, elapsed_ms: Date.now() - start })
    }
  }

  function listen(tls, port = 0) {
    return new Promise((resolveUrl, reject) => {
      server = createServer(tls, handle)
      server.once('error', reject)
      server.listen(port, '127.0.0.1', () => {
        origin = 'https://127.0.0.1:' + server.address().port
        if (automatic) interval = setInterval(() => {
          try { worker.tick() } catch { logger({ event: 'worker_tick_failed' }) }
        }, 75)
        resolveUrl(origin)
      })
    })
  }
  async function close() {
    if (closed) return
    closed = true
    clearInterval(interval)
    worker.stop()
    for (const stop of subscriptions.keys()) stop()
    subscriptions.clear()
    if (server?.listening) await new Promise(resolveClose => {
      server.close(resolveClose)
      server.closeAllConnections()
    })
    await worker.settle()
    store.close()
  }
  return { listen, close, worker }
}

export { createPublicApplication } from './public-app.js'
