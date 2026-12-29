import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import test from 'node:test'
import { createEmailDelivery } from '../../src/server/public-api/email-delivery.js'

test('Email delivery requires a separate stable secret, emits a single recipient and hides private SMTP errors', async () => {
  const env = { AI_JUDGE_EMAIL_AUTH: '1', AI_JUDGE_EMAIL_FROM: 'judge@example.org',
    AI_JUDGE_EMAIL_APP_PASSWORD: randomBytes(16).toString('hex'), AI_JUDGE_EMAIL_SECRET: randomBytes(32).toString('hex') }
  assert.equal(createEmailDelivery({}), null)
  assert.throws(() => createEmailDelivery({ ...env, AI_JUDGE_EMAIL_SECRET: '' }))
  const outbox = []
  const email = 'guest@example.org'
  const adapter = createEmailDelivery(env, config => {
    assert.equal(config.secure, true)
    assert.equal(config.tls.rejectUnauthorized, true)
    assert.equal(config.logger, false)
    return { sendMail: async item => {
      outbox.push(item)
      if (outbox.length > 1) throw new Error('SMTP ' + email)
      return { accepted: [email] }
    } }
  })
  const message = { purpose: 'signup', code: '012345', email }
  for (const bad of ['abc', 'a@example.org,b@example.org', 'abc@example.org\r\nBcc:x@y.org']) {
    await assert.rejects(adapter.send({ ...message, email: bad }))
  }
  await adapter.send(message)
  assert.equal(outbox.length, 1)
  assert.deepEqual(outbox[0].envelope.to, [email])
  assert.doesNotMatch(outbox[0].subject, /012345/)
  assert.match(outbox[0].text, /012345/)
  await assert.rejects(adapter.send(message), { message: '인증번호 전송을 완료하지 못했어요.' })
})
