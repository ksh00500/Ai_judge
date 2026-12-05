import { createHash, randomBytes, timingSafeEqual } from 'node:crypto'

const codes = {
  INVALID_REQUEST: [400, '입력값을 확인해 주세요.'],
  SESSION_REQUIRED: [401, '현재 세션을 확인해 주세요.'],
  ACTION_FORBIDDEN: [403, '이 동작을 할 권한이 없어요.'],
  NOT_FOUND: [404, '요청한 내용을 찾을 수 없어요.'],
  REVISION_CONFLICT: [409, '최신 상태를 다시 확인해 주세요.'],
  MESSAGE_ID_CONFLICT: [409, '같은 전송 번호에 다른 문장이 들어왔어요.'],
  DEBATE_CLOSED: [409, '공방이 마감됐어요.'],
  RETRY_UNAVAILABLE: [409, '이 평가를 다시 요청할 수 없어요.'],
  PUBLICATION_STALE: [409, '현재 공개본을 다시 확인해 주세요.'],
  STATE_CONFLICT: [409, '현재 상태에서는 진행할 수 없어요.'],
  BODY_TOO_LARGE: [413, '보낸 자료가 너무 길어요.'],
  UNSUPPORTED_CONTENT_TYPE: [415, 'JSON 형식으로 보내 주세요.'],
  RATE_LIMITED: [429, '요청이 많아요. 잠시 후 다시 시도해 주세요.'],
  TEMPORARY_UNAVAILABLE: [503, '잠시 후 다시 시도해 주세요.']
}

export class PublicError extends Error {
  constructor(code, retryAfter = undefined) {
    const [status, title] = codes[code]
    super(title)
    Object.assign(this, { code, status, retryAfter })
  }
}

export function requireValue(condition, code = 'INVALID_REQUEST') {
  if (!condition) throw new PublicError(code)
}

export const digestToken = value => createHash('sha256').update(value).digest('hex')
export const randomToken = () => randomBytes(32).toString('base64url')
export const isToken = value => typeof value === 'string' && /^[A-Za-z0-9_-]{43}$/.test(value)
export const isUuid = value => typeof value === 'string' && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(value)
export const isText = (value, max) => typeof value === 'string' && value.isWellFormed() && value.trim().length > 0 &&
  !value.includes('\0') && Array.from(value).length <= max
export const positiveInt = value => Number.isSafeInteger(value) && value > 0
export const addMs = (value, period) => new Date(new Date(value).getTime() + period)
export const reply = (status, body, headers) => ({ status, body, headers })
export const one = async (client, sql, params) => (await client.query(sql, params)).rows[0] ?? null
export const constantMatch = (left, right) => Boolean(left && right &&
  timingSafeEqual(Buffer.from(digestToken(left), 'hex'), Buffer.from(digestToken(right), 'hex')))

export function fields(body, needed, optional = []) {
  requireValue(body && typeof body === 'object' && !Array.isArray(body))
  requireValue(needed.every(key => Object.hasOwn(body, key)) &&
    Object.keys(body).every(key => needed.includes(key) || optional.includes(key)))
}

export function cookieToken(request, name) {
  const value = request.headers.cookie?.split(';').map(item => item.trim())
    .find(item => item.startsWith(name + '='))?.slice(name.length + 1)
  return isToken(value) ? digestToken(value) : null
}

export const sessionCookie = (name, value, age) =>
  name + '=' + value + '; Max-Age=' + age + '; Path=/; Secure; HttpOnly; SameSite=Lax'

export async function bodyOf(request) {
  requireValue(/^application\/json(?:\s*;|$)/i.test(request.headers['content-type'] ?? ''), 'UNSUPPORTED_CONTENT_TYPE')
  const limit = 48_000
  requireValue(Number(request.headers['content-length'] ?? 0) <= limit, 'BODY_TOO_LARGE')
  let bytes = 0
  const chunks = []
  for await (const chunk of request.iterator({ destroyOnReturn: false })) {
    bytes += chunk.length
    requireValue(bytes <= limit, 'BODY_TOO_LARGE')
    chunks.push(chunk)
  }
  try { return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks))) }
  catch { throw new PublicError('INVALID_REQUEST') }
}

export function send(response, result) {
  response.setHeader('Cache-Control', 'no-store')
  if (result.status !== 204) {
    response.setHeader('Content-Type', result.problem ? 'application/problem+json' : 'application/json')
  }
  response.writeHead(result.status, result.headers ?? {})
  response.end(result.status === 204 ? undefined : JSON.stringify(result.body))
}
