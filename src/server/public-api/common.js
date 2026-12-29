import { createHash, randomBytes, timingSafeEqual } from 'node:crypto'

const codes = {
  LOGIN_REQUIRED: [401, '로그인 후 참여해 주세요.'],
  EMAIL_CODE_INVALID: [400, '번호가 맞지 않거나 만료됐어요. 인증번호를 다시 확인해 주세요.'],
  EMAIL_LOGIN_FAILED: [401, '이메일 또는 비밀번호를 확인해 주세요.'],
  EMAIL_ALREADY_LINKED: [409, '이미 등록된 이메일이에요. 기존 로그인 방식을 사용해 주세요.'],
  EMAIL_NOT_REGISTERED: [409, '이 이메일로 가입된 계정이 없어요. 먼저 회원가입을 해 주세요.'],
  NO_TICKETS: [409, '참여권이 부족해요. 쿠폰을 등록하거나 자정에 다시 만나요.'],
  ACCOUNT_BUSY: [409, '참여 중인 공방으로 돌아가거나 대기방을 먼저 나와 주세요.'],
  ALREADY_PLAYING: [409, '이미 시작한 공방이 있어요.'],
  BUDGET_LIMIT: [503, 'AI 검토 한도에 도달했어요. 참여권은 사용되지 않았어요.'],
  ROOMS_PAUSED: [503, '잠시 새 공방을 쉬어 가요. 참여권은 그대로예요.'],
  COUPON_USED: [409, '이미 등록한 쿠폰이에요.'],
  COUPON_EXPIRED: [409, '등록 기간이 지난 쿠폰이에요.'],
  COUPON_EXHAUSTED: [409, '쿠폰 수량이 모두 소진됐어요.'],
  COUPON_INVALID: [400, '사용할 수 없는 쿠폰이에요. 코드를 확인해 주세요.'],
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
