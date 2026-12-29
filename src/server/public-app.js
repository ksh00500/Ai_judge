import { createServer } from 'node:https'
import fs from 'node:fs/promises'
import { resolve, extname, sep } from 'node:path'
import { pipeline } from 'node:stream/promises'
import { fileURLToPath } from 'node:url'
import { createAssetCache } from './public-api/asset-cache.js'
import { createMembershipFromEnv } from './public-api/accounts.js'
import { createPublicRouter } from './public-api/router.js'
import { PublicError, send } from './public-api/common.js'
import { createPublicRequestLimits } from './store/postgres/request-limits.js'

const publicRoot = fileURLToPath(new URL('../../public/', import.meta.url))

// Only this public clip supports seeking. Never pass a request path to fs.open.
async function introVideo(request, response) {
  const file = await fs.open(resolve(publicRoot, 'intro/media/intro.mp4'), 'r').catch(() => {
    throw new PublicError('NOT_FOUND')
  })
  try {
    const stat = await file.stat()
    if (!stat.isFile()) throw new PublicError('NOT_FOUND')
    const { size } = stat
    const headers = { 'Content-Type': 'video/mp4', 'Accept-Ranges': 'bytes', 'Cache-Control': 'no-store' }
    let start = 0
    let end = size - 1
    // HEAD describes the full representation. We do not issue If-Range validators.
    const range = request.method === 'GET' && !request.headers['if-range'] && request.headers.range
    if (range) {
      const match = /^bytes=(\d*)-(\d*)$/i.exec(range)
      if (match) {
        start = match[1] ? Number(match[1]) : Math.max(0, size - Number(match[2]))
        if (match[1] && match[2]) end = Math.min(end, Number(match[2]))
      }
      if (!match || start > end) {
        response.writeHead(416, { ...headers, 'Content-Range': 'bytes */' + size, 'Content-Length': 0 })
        return response.end()
      }
      headers['Content-Range'] = 'bytes ' + start + '-' + end + '/' + size
    }
    response.writeHead(range ? 206 : 200, { ...headers, 'Content-Length': end - start + 1 })
    if (request.method === 'HEAD' || !size) return response.end()
    await pipeline(file.createReadStream({ start, end }), response)
  } finally {
    await file.close()
  }
}

export async function createPublicApplication({ db, authorizeOperator = () => null,
  membership = createMembershipFromEnv(), evaluationMode = 'fixture', publicationReady = () => true, logger = () => {}, auditLogger, resolvePeer }) {
  let origin
  let server
  if (membership && evaluationMode === 'openai' && !membership.project) {
    if (!/^proj_[a-zA-Z0-9_-]+$/.test(process.env.OPENAI_PROJECT_ID ?? '')) throw new Error('회원 공방 예산 프로젝트가 필요합니다.')
    membership = { ...membership, project: process.env.OPENAI_PROJECT_ID }
  }
  const { prefix, assets } = await createAssetCache(publicRoot)
  const styles = ['public', ...(membership ? ['members', 'lobby', 'email-login'] : []), 'sound', 'effects', 'share']
    .map(file => '<link rel="stylesheet" href="' + prefix + 'design/' + file + '.css">').join('\n  ')
  const checkLimits = createPublicRequestLimits(db)
  const api = createPublicRouter({ db, membership, getOrigin: () => origin, authorizeOperator, publicationReady, checkLimits,
    logger, auditLogger, resolvePeer })
  const publicTypes = {
    '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8',
    '.js': 'text/javascript; charset=utf-8', '.svg': 'image/svg+xml; charset=utf-8',
    '.png': 'image/png', '.webp': 'image/webp', '.woff2': 'font/woff2',
    '.mp3': 'audio/mpeg', '.wav': 'audio/wav'
  }
  async function handle(request, response) {
    response.setHeader('X-Content-Type-Options', 'nosniff')
    response.setHeader('Referrer-Policy', 'no-referrer')
    response.setHeader('Content-Security-Policy', "default-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; style-src 'self' 'unsafe-inline'")
    try {
      const url = new URL(request.url, origin)
      if (url.origin !== origin) throw new PublicError('ACTION_FORBIDDEN')
      // A membership ingress must fail closed when pointed at a legacy server.
      if (url.pathname === '/membership-ready') {
        response.writeHead(membership ? 204 : 403, { 'Cache-Control': 'no-store' })
        return response.end()
      }
      if (url.pathname.startsWith('/api/')) return await api(request, response, url)
      if (request.method === 'GET' || request.method === 'HEAD') {
        if (url.pathname === '/intro') {
          response.writeHead(308, { Location: '/intro/' + url.search, 'Cache-Control': 'no-store' })
          return response.end()
        }
        if (url.pathname === '/intro/media/intro.mp4') return await introVideo(request, response)
      }
      if (url.pathname.startsWith('/static/')) {
        const name = url.pathname.slice(prefix.length)
        const data = assets.get(name)
        if (!url.pathname.startsWith(prefix) || !data || !['GET', 'HEAD'].includes(request.method)) {
          throw new PublicError('NOT_FOUND')
        }
        response.writeHead(200, { 'Content-Type': publicTypes[extname(name)], 'Content-Length': data.length,
          'Cache-Control': 'private, max-age=31536000, immutable' })
        return response.end(request.method === 'HEAD' ? undefined : data)
      }
      const intro = url.pathname === '/intro/'
      const relative = url.pathname === '/' || url.pathname === '/public' || url.pathname === '/moderation' || (membership && ['/admin', '/rooms'].includes(url.pathname)) ||
        /^\/p\/[0-9a-f-]+$/i.test(url.pathname) ? 'index.html' : intro ? 'intro/index.html' : url.pathname.slice(1)
      const target = resolve(publicRoot, relative)
      const type = publicTypes[extname(target)]
      if ((request.method !== 'GET' && !(intro && request.method === 'HEAD')) || !target.startsWith(resolve(publicRoot) + sep) ||
          !/^[a-z0-9][a-z0-9/.-]*$/.test(relative) || !type) throw new PublicError('NOT_FOUND')
      let data
      try { data = await fs.readFile(target) } catch { throw new PublicError('NOT_FOUND') }
      if (intro) response.setHeader('Content-Length', data.length)
      if (relative === 'index.html') {
        data = data.toString('utf8')
          .replace('data-evaluation-mode="fixture"', 'data-api-version="v2" data-membership="' +
            (membership ? 'on' : 'off') + '" data-evaluation-mode="' +
            (evaluationMode === 'openai' ? 'openai' : 'fixture') + '"')
          .replace('<link rel="stylesheet" href="/app.css">', styles +
            (membership ? '\n  <link rel="modulepreload" href="' + prefix + 'members/member.js">' : '') +
            (membership && url.pathname === '/' && !url.searchParams.has('case')
              ? ['justice', 'gamer', 'detective'].map(judge => '\n  <link rel="preload" as="image" href="' +
                  prefix + 'intro/media/' + judge + '.webp">').join('') : ''))
          .replace('src="/app.js"', 'src="' + prefix + 'preparation/public-app.js"')
      }
      const cache = /\.(?:webp|png|svg|woff2)$/.test(relative) ? 'private, max-age=86400' : 'no-store'
      response.writeHead(200, { 'Content-Type': type, 'Cache-Control': cache })
      response.end(data)
    } catch (error) {
      const status = error instanceof PublicError ? error.status : 503
      if (!response.headersSent) send(response, { status, body: { code: status === 404 ? 'NOT_FOUND' : 'REQUEST_ERROR' } })
      else response.end()
    }
  }
  return {
    listen(tls, port = 0) {
      return new Promise((resolveUrl, reject) => {
        server = createServer(tls, handle)
        server.once('error', reject)
        server.listen(port, '127.0.0.1', () => {
          origin = 'https://127.0.0.1:' + server.address().port
          resolveUrl(origin)
        })
      })
    },
    async close() {
      if (server?.listening) await new Promise(done => {
        server.close(done)
        server.closeAllConnections()
      })
    }
  }
}
