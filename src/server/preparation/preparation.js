import { expect, fields, positiveInteger, STYLES, validText } from '../../shared/contracts/protocol.js'

export const participants = value => ({ A: value, B: value })

export function updatePreparation(room, side, body) {
  const keys = ['judge_style', 'third_party', 'common_text']
  fields(body, ['expected_revision'], keys)
  expect(positiveInteger(body.expected_revision) && Object.keys(body).length > 1)
  expect(room.phase === 'preparing', 'STATE_CONFLICT')
  const current = room.preparation
  expect(current.revision === body.expected_revision, 'REVISION_CONFLICT')
  const next = { ...current }
  if (Object.hasOwn(body, 'judge_style')) {
    expect(side === 'A', 'ACTION_FORBIDDEN')
    expect(STYLES.includes(body.judge_style))
    next.judge_style = body.judge_style
  }
  if (Object.hasOwn(body, 'third_party')) {
    if (body.third_party !== null) {
      fields(body.third_party, ['text', 'author_relationship'])
      expect(validText(body.third_party.text, 4000) && validText(body.third_party.author_relationship, 100))
    }
    next.third_party = body.third_party && { text: body.third_party.text,
      author_relationship: body.third_party.author_relationship, submitted_by: side }
  }
  if (Object.hasOwn(body, 'common_text')) {
    expect(body.common_text === null || validText(body.common_text, 4000))
    next.common_text = body.common_text
    if (next.common_text !== current.common_text) {
      room.commonVersion += 1
      next.common_revision = next.common_text === null ? null : room.commonVersion
      next.confirmed = participants(false)
    }
  }
  if (JSON.stringify(next) === JSON.stringify(current)) return false
  next.revision += 1
  next.ready = participants(false)
  room.preparation = next
  return true
}

export function confirmCommon(room, side, body) {
  fields(body, ['common_revision', 'confirmed'])
  expect(positiveInteger(body.common_revision) && typeof body.confirmed === 'boolean')
  expect(room.phase === 'preparing', 'STATE_CONFLICT')
  const current = room.preparation
  expect(current.common_revision === body.common_revision, 'REVISION_CONFLICT')
  if (current.confirmed[side] === body.confirmed) return false
  current.confirmed[side] = body.confirmed
  return true
}

export function preparationEvent(room) {
  return { preparation: room.preparation, b_joined: Boolean(room.b) }
}
