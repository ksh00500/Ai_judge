import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { createServer } from 'node:https'
import { join } from 'node:path'

const origin = 'https://judgefight.example.invalid'
const cookieName = '__Host-judgefight-invite'
const lifetime = 12 * 60 * 60
const secrets = process.env.AI_JUDGE_INVITE_SECRETS_DIR ?? '/secrets'
const tls = process.env.AI_JUDGE_INVITE_TLS_DIR ?? '/run/judgefight-service-tls'
const code = readFileSync(join(secrets, 'access-code'), 'utf8').trim()
const seed = readFileSync(join(secrets, 'signing-key'), 'utf8').trim()
const css = readFileSync(new URL('./invite.css', import.meta.url))
const inviteScript = readFileSync(new URL('./invite.js', import.meta.url))
const digest = value => createHash('sha256').update(value).digest()
if (!code || !/^[a-f0-9]{64}$/.test(seed)) throw new Error('Invalid invite settings')
const expectedCode = digest(code)
const signingKey = Buffer.from(seed, 'hex')
const sign = value => createHmac('sha256', signingKey).update(value).digest('base64url')

function hasInvite(request) {
  const entry = request.headers.cookie?.split(';').find(item => item.trimStart().startsWith(cookieName + '='))
  const value = entry?.trimStart().slice(cookieName.length + 1)
  const parts = /^([0-9]{10})\.([a-f0-9]{24})\.([A-Za-z0-9_-]{43})$/.exec(value ?? '')
  if (!parts) return false
  const [, expires, nonce, signature] = parts
  const now = Math.floor(Date.now() / 1000)
  return Number(expires) > now && Number(expires) <= now + lifetime &&
    timingSafeEqual(Buffer.from(signature), Buffer.from(sign(expires + '.' + nonce)))
}

function continueTo(value) {
  if (!value?.startsWith('/') || /^(?:\/\/)|[\\\u0000-\u0020\u007f]/.test(value)) return '/'
  const target = new URL(value, origin)
  if (target.origin !== origin || target.pathname === '/enter') return '/'
  return target.pathname + target.search
}

const escapeHtml = value => value.replaceAll('&', '&amp;').replaceAll('"', '&quot;').replaceAll('<', '&lt;')

function form(response, target, invalid = false) {
  response.writeHead(invalid ? 400 : 200, {
    'Content-Type': 'text/html; charset=utf-8',
    'Referrer-Policy': 'same-origin',
    'Content-Security-Policy': "default-src 'none'; style-src 'self'; script-src 'self'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'"
  })
  response.end('' +
    '<!doctype html><html lang="ko"><head><meta charset="utf-8">' +
    '<meta name="viewport" content="width=device-width, initial-scale=1">' +
    '<title>Judgefight 입장</title><link rel="stylesheet" href="/design/public.css">' +
    '<link rel="stylesheet" href="/invite.css"><script src="/invite.js" defer></script></head><body>' +
    '<main class="invite-card"><span class="invite-brand">JUDGEFIGHT</span>' +
    '<h1>입장 키를 입력해 주세요</h1><form method="post" action="' + origin + '/enter">' +
    '<input type="hidden" name="next" value="' + escapeHtml(target) + '">' +
    '<label for="invite-key">입장 키</label><input id="invite-key" name="code" type="password" ' +
    'maxlength="64" autocomplete="off" required autofocus' +
    (invalid ? ' aria-invalid="true" aria-describedby="invite-error"' : '') + '>' +
    (invalid ? '<p id="invite-error" role="alert">입장 키를 다시 확인해 주세요.</p>' : '') +
    '<button type="submit">입장하기</button></form></main></body></html>')
}

function reply(response, status, headers = {}) {
  response.writeHead(status, headers).end()
}

async function handle(request, response) {
  response.setHeader('Cache-Control', 'private, no-store')
  response.setHeader('X-Content-Type-Options', 'nosniff')
  response.setHeader('Referrer-Policy', 'no-referrer')
  const url = new URL(request.url, origin)
  if (url.pathname === '/validate') {
    if (hasInvite(request)) return reply(response, 204)
    const target = continueTo(request.headers['x-invite-return'])
    return reply(response, 401, { Location: origin + '/enter?next=' + encodeURIComponent(target) })
  }
  if (url.pathname === '/invite.css') {
    response.writeHead(200, { 'Content-Type': 'text/css; charset=utf-8' }).end(css)
    return
  }
  if (url.pathname === '/invite.js') {
    response.writeHead(200, { 'Content-Type': 'text/javascript; charset=utf-8' }).end(inviteScript)
    return
  }
  if (url.pathname !== '/enter') return reply(response, 404)
  if (request.method === 'GET') {
    const target = continueTo(url.searchParams.get('next'))
    if (hasInvite(request)) return reply(response, 303, { Location: target })
    return form(response, target)
  }
  if (request.method !== 'POST') return reply(response, 405, { Allow: 'GET, POST' })
  if (request.headers.origin !== origin) return reply(response, 403)
  if (!/^application\/x-www-form-urlencoded(?:;|$)/.test(request.headers['content-type'] ?? '')) {
    return reply(response, 415)
  }
  let body = ''
  for await (const chunk of request) {
    body += chunk
    if (body.length > 2048) return reply(response, 413)
  }
  const input = new URLSearchParams(body)
  const target = continueTo(input.get('next'))
  if (!timingSafeEqual(digest(input.get('code') ?? ''), expectedCode)) return form(response, target, true)
  const value = (Math.floor(Date.now() / 1000) + lifetime) + '.' + randomBytes(12).toString('hex')
  const cookie = cookieName + '=' + value + '.' + sign(value)
  return reply(response, 303, {
    Location: target,
    'Set-Cookie': cookie + '; Path=/; Max-Age=' + lifetime + '; HttpOnly; Secure; SameSite=Lax'
  })
}

createServer({
  cert: readFileSync(join(tls, 'cert.pem')),
  key: readFileSync(join(tls, 'key.pem')),
  minVersion: 'TLSv1.2'
}, (request, response) => {
  handle(request, response).catch(() => {
    if (!response.headersSent) reply(response, 500)
    else response.destroy()
  })
}).listen(Number(process.env.AI_JUDGE_INVITE_PORT ?? 8090), process.env.AI_JUDGE_INVITE_HOST ?? '0.0.0.0',
  function ready() { console.log(JSON.stringify({ listener: this.address().port })) })
