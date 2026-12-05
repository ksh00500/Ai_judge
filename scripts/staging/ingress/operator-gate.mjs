import { readFileSync } from 'node:fs'
import { createServer, request as httpsRequest } from 'node:https'
import { pathToFileURL } from 'node:url'
import { openOperatorSessions, operatorSessionCookie, operatorTicketHeader } from './operator-sessions.mjs'

const site = 'https://judgefight.example.invalid'
const operatorPage = site + '/moderation'
const authPath = '/api/authz/auth-request'
const totpPath = '/auth/api/secondfactor/totp'
const group = 'judgefight-operators'

function parseCookies(value) {
  const entries = (value ?? '').split(';').map(part => part.trim())
  const result = new Map()
  for (const part of entries) {
    const split = part.indexOf('=')
    if (split > 0) result.set(part.slice(0, split), part.slice(split + 1))
  }
  return result
}

function responseCookies(response) {
  return response.headers['set-cookie'] ?? []
}

function refreshedCookies(previousCookies, setCookies) {
  const all = parseCookies(previousCookies)
  for (const line of setCookies) {
    const [[name, value] = []] = parseCookies(line.split(';', 1)[0])
    if (name) all.set(name, value)
  }
  return Array.from(all, ([name, value]) => `${name}=${value}`).join('; ')
}

function requestMeta(request) {
  const cookies = parseCookies(request.headers.cookie)
  cookies.delete(operatorSessionCookie)
  return {
    Host: 'judgefight.example.invalid',
    'X-Forwarded-Host': 'judgefight.example.invalid',
    'X-Forwarded-Proto': 'https',
    'X-Forwarded-For': request.headers['x-forwarded-for'] ?? '',
    Cookie: Array.from(cookies, ([name, value]) => `${name}=${value}`).join('; ')
  }
}

function operatorIdentity(result) {
  const groups = result.headers['remote-groups']?.split(',').map(value => value.trim())
  return result.status === 200 && groups?.includes(group) ? result.headers['remote-user'] : null
}

async function bodyOf(request) {
  let size = 0
  const parts = []
  for await (const chunk of request.iterator({ destroyOnReturn: false })) {
    size += chunk.length
    if (size > 64 * 1024) return null
    parts.push(chunk)
  }
  return Buffer.concat(parts)
}

function send(response, status, headers = {}, body) {
  response.writeHead(status, { 'Cache-Control': 'private, no-store', ...headers })
  response.end(body)
}

export function createOperatorGate({ sessions, upstream, clock = Date.now }) {
  const authorize = (metadata, url, method) => upstream(authPath, 'GET', {
    ...metadata, 'X-Original-URL': url, 'X-Original-Method': method, 'X-Requested-With': 'XMLHttpRequest'
  })
  return async function handle(request, response) {
    try {
      if (request.method === 'GET' && request.url === '/health') return send(response, 204)
      const metadata = requestMeta(request)
      if (request.url === '/validate') {
        const target = new URL(request.headers['x-original-url'] ?? operatorPage)
        if (target.origin !== site || (target.pathname !== '/moderation' && !target.pathname.startsWith('/api/v2/moderation/'))) {
          return send(response, 403)
        }
        const result = await authorize(metadata, target.href, request.headers['x-original-method'] ?? 'GET')
        const operator = operatorIdentity(result)
        if (!operator) {
          const location = result.headers.location || site + '/auth/?rd=' + encodeURIComponent(operatorPage)
          return send(response, result.status === 403 ? 403 : 401, { Location: location })
        }
        if (!sessions.accepts(operator, parseCookies(request.headers.cookie).get(operatorSessionCookie))) {
          return send(response, 401, { Location: site + '/auth/logout?rd=' + encodeURIComponent(operatorPage) })
        }
        return send(response, 200, { 'Remote-User': operator, 'Remote-Groups': group })
      }
      if (request.url !== totpPath || request.method !== 'POST') return send(response, 404)
      const started = clock()
      const body = await bodyOf(request)
      if (body === null) return send(response, 413)
      const before = await authorize(metadata, operatorPage, 'GET')
      const result = await upstream(totpPath, 'POST', {
        ...metadata, 'X-Forwarded-URI': totpPath, 'X-Original-URL': site + totpPath,
        'Content-Type': request.headers['content-type'] ?? 'application/json', 'Content-Length': body.length,
        'X-CSRF-Token': request.headers['x-csrf-token'] ?? '', Origin: request.headers.origin ?? site
      }, body)
      const cookies = responseCookies(result)
      if ([401, 403].includes(before.status) && result.status === 200 && JSON.parse(result.body.toString('utf8')).status === 'OK') {
        const after = await authorize({ ...metadata, Cookie: refreshedCookies(metadata.Cookie, cookies) }, operatorPage, 'GET')
        const operator = operatorIdentity(after)
        const ticket = operator ? sessions.issue(operator, started) : null
        if (ticket) cookies.push(operatorTicketHeader(ticket))
      }
      const headers = { 'Content-Type': result.headers['content-type'] ?? 'application/json' }
      if (cookies.length) headers['Set-Cookie'] = cookies
      if (result.headers.location) headers.Location = result.headers.location
      return send(response, result.status, headers, result.body)
    } catch {
      if (!response.headersSent) send(response, 503)
      else response.end()
    }
  }
}

export function autheliaConnection(ca, { hostname = 'auth', port = 9091 } = {}) {
  return (path, method, headers, body) => new Promise((resolve, reject) => {
    const outgoing = httpsRequest({ hostname, port, servername: hostname, path, method, headers, ca,
      minVersion: 'TLSv1.2', timeout: 4000 }, reply => {
      const parts = []
      reply.on('data', chunk => parts.push(chunk))
      reply.on('error', reject)
      reply.on('end', () => resolve({ status: reply.statusCode, headers: reply.headers, body: Buffer.concat(parts) }))
    })
    outgoing.on('error', reject)
    outgoing.on('timeout', () => outgoing.destroy(new Error('Authelia request timed out.')))
    outgoing.end(body)
  })
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  process.umask(0o077)
  const sessions = openOperatorSessions('/state/sessions.sqlite3')
  const dir = '/run/judgefight-service-tls'
  const upstream = autheliaConnection(readFileSync('/run/judgefight-auth.pem'))
  const server = createServer({ key: readFileSync(dir + '/key.pem'), cert: readFileSync(dir + '/cert.pem'),
    minVersion: 'TLSv1.2' }, createOperatorGate({ sessions, upstream }))
  server.listen(8082, '0.0.0.0')
}
