import test from 'node:test'
import assert from 'node:assert/strict'
import { get } from 'node:https'
import { publicFixture, testDatabase } from './public-fixture.js'

const options = { skip: !testDatabase && 'requires isolated PostgreSQL', timeout: 20_000 }

test('BUG-012: audit logs cover input, authorization, logout and the configured request limit', options, async t => {
  const audit = []
  const f = await publicFixture({ auditLogger: event => audit.push(event) })
  t.after(() => f.close())
  const guest = f.browser()
  assert.equal((await guest.send('/session', { method: 'POST' })).status, 201)
  const cookie = guest.cookie().split('=')[1]
  assert.equal((await guest.send('/session/logout', { method: 'POST', body: { text: '비공개 테스트 원문' } })).status, 400)
  assert.equal((await guest.send('/session/logout', { method: 'POST' })).status, 204)
  assert.equal((await guest.send('/moderation/reports')).status, 403)
  for (let i = 0; i < 119; i++) {
    assert.ok((await guest.send('/session', { method: 'POST' })).status < 300)
  }
  const limited = await guest.send('/session', { method: 'POST' })
  assert.equal(limited.status, 429)
  assert.ok(Number(limited.headers['retry-after']) > 0)
  assert.ok(audit.some(item => item.action === 'session_logout' && item.outcome === 'succeeded'))
  for (const [event, status] of [['input_rejected', 400], ['authorization_rejected', 403], ['request_limit_rejected', 429]]) {
    assert.ok(audit.some(item => item.event === event && item.status === status))
  }
  for (const item of audit) {
    assert.ok(Object.keys(item).every(key => ['event', 'action', 'status', 'outcome', 'occurred_at', 'request_id'].includes(key)))
    assert.match(item.request_id, /^[0-9a-f-]{36}$/)
    assert.equal(new Date(item.occurred_at).toISOString(), item.occurred_at)
  }
  assert.ok(!JSON.stringify(audit).includes(cookie))
  assert.ok(!JSON.stringify(audit).includes('비공개 테스트 원문'))
})

test('BUG-013: v2 HTML, CSS and JavaScript declare UTF-8 and contain valid UTF-8', options, async t => {
  const f = await publicFixture()
  t.after(() => f.close())
  for (const [path, contentType] of [
    ['/', 'text/html'], ['/public', 'text/html'], ['/moderation', 'text/html'],
    ['/design/public.css', 'text/css'], ['/preparation/public-app.js', 'text/javascript']
  ]) {
    const [headers, text] = await new Promise((resolve, reject) => {
      const req = get(f.origin + path, { ca: f.ca }, async response => {
        try {
          assert.equal(response.statusCode, 200)
          const chunks = []
          for await (const chunk of response) chunks.push(chunk)
          resolve([response.headers, new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks))])
        } catch (error) { reject(error) }
      })
      req.on('error', reject)
    })
    assert.equal(headers['content-type'], contentType + '; charset=utf-8')
    assert.ok(text.length > 0)
    if (contentType === 'text/html') assert.ok(text.includes('본문 바로가기'))
    if (contentType === 'text/javascript') assert.ok(text.includes('친구와 하는 AI 판결 놀이'))
  }
})
