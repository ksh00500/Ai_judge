export const ROUND_MS = 30_000
export const PUBLIC_ROUND_CHOICES = Object.freeze([60, 120, 180, 240, 300])
export const DEFAULT_PUBLIC_ROUND_SECONDS = 180
export const LEGACY_PUBLIC_ROUND_SECONDS = 60
export const PROFILE = 'fixture-v1'
export const STYLES = ['standard', 'gamer', 'detective']
export const iso = time => new Date(time).toISOString()
export const uuid = value => typeof value === 'string' &&
  /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(value)
export const textLength = value => [...value].length
export const validText = (value, max) =>
  typeof value === 'string' && Boolean(value.trim()) && textLength(value) <= max
export const positiveInteger = value => Number.isSafeInteger(value) && value > 0

const errors = {
  INVALID_REQUEST: [400, '입력 내용을 확인해 주세요.'],
  SESSION_REQUIRED: [401, '페이지를 새로 열어 주세요.'],
  ACTION_FORBIDDEN: [403, '이 작업을 할 수 없어요.'],
  NOT_FOUND: [404, '이 사건에 접근할 수 없어요.'],
  REVISION_CONFLICT: [409, '내용이 바뀌었어요. 최신 상태를 확인해 주세요.'],
  STATE_CONFLICT: [409, '현재 상태에서는 이 작업을 할 수 없어요.'],
  DEBATE_CLOSED: [409, '공방이 끝났어요. 이 문장은 전송되지 않았어요.'],
  MESSAGE_ID_CONFLICT: [409, '기존 전송과 다른 문장이에요.'],
  BODY_TOO_LARGE: [413, '요청의 크기가 너무 커요.'],
  UNSUPPORTED_CONTENT_TYPE: [415, '지원하지 않는 요청 형식이에요.'],
  RATE_LIMITED: [429, '이번 공방의 전송 한도에 도달했어요.'],
  REQUEST_RATE_LIMITED: [429, '요청이 많아요. 잠시 뒤 다시 시도해 주세요.'],
  TEMPORARY_UNAVAILABLE: [503, '잠시 뒤 다시 시도해 주세요.']
}
export class RequestError extends Error {
  constructor(code) {
    super(errors[code][1])
    this.code = code
    this.status = errors[code][0]
  }
}
export function expect(condition, code = 'INVALID_REQUEST') {
  if (!condition) throw new RequestError(code)
}
export function fields(body, required, optional = []) {
  expect(body && typeof body === 'object' && !Array.isArray(body))
  expect(required.every(key => Object.hasOwn(body, key)))
  expect(Object.keys(body).every(key => required.includes(key) || optional.includes(key)))
}
export function countParam(params, name, fallback) {
  const reading = params.get(name)
  if (reading === null && fallback !== undefined) return fallback
  expect(reading !== null && /^\d+$/.test(reading) && Number.isSafeInteger(Number(reading)))
  return Number(reading)
}
