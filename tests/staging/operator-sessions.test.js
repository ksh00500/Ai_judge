import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { openOperatorSessions, operatorTicketHeader } from '../../scripts/staging/ingress/operator-sessions.mjs'

test('operator revocation closes dormant sessions, preserves another operator and survives restart', async t => {
  const fixture = await mkdtemp(join(tmpdir(), 'judge-operator-'))
  t.after(() => rm(fixture, { recursive: true, force: true }))
  let time = 20_000
  const file = join(fixture, 'sessions.sqlite3')
  let gate = openOperatorSessions(file, () => time)
  const admin = openOperatorSessions(file, () => time)
  try {
    const firstA = gate.issue('fixture-a', time)
    const secondA = gate.issue('fixture-a', time)
    const firstB = gate.issue('fixture-b', time)
    assert.ok(firstA && secondA && firstB)
    assert.equal(gate.accepts('fixture-a', firstA), true)
    assert.equal(gate.accepts('fixture-b', firstA), false)
    assert.equal((await readFile(file)).includes(firstA), false)
    assert.match(operatorTicketHeader(firstA), /^__Host-judge-operator=.+; Max-Age=7200; Path=\/; Secure; HttpOnly; SameSite=Strict$/)

    const alreadyInFlight = ++time
    time++
    assert.deepEqual(admin.change('disable', 'fixture-a'), { action: 'disable', scope: 'operator', sessions_ended: 2, disabled: true })
    time++
    assert.equal(gate.issue('fixture-a', time), null)
    assert.equal(gate.accepts('fixture-b', firstB), true)
    time++
    admin.change('enable', 'fixture-a')
    time++
    gate.close()
    gate = openOperatorSessions(file, () => time)
    assert.equal(gate.accepts('fixture-a', firstA), false)
    assert.equal(gate.accepts('fixture-a', secondA), false)
    assert.equal(gate.issue('fixture-a', alreadyInFlight), null)
    assert.equal(gate.accepts('fixture-b', firstB), true)
    const freshA = gate.issue('fixture-a', time)
    assert.equal(gate.accepts('fixture-a', freshA), true)

    time++
    assert.deepEqual(admin.change('revoke', 'fixture-a'), { action: 'revoke', scope: 'operator', sessions_ended: 1, disabled: false })
    assert.equal(gate.accepts('fixture-a', freshA), false)
    assert.equal(gate.accepts('fixture-b', firstB), true)
    time++
    const currentA = gate.issue('fixture-a', time)
    time++
    assert.deepEqual(admin.change('revoke'), { action: 'revoke', scope: 'all_operators', sessions_ended: 2, disabled: false })
    assert.equal(gate.accepts('fixture-b', firstB), false)
    assert.equal(gate.accepts('fixture-a', currentA), false)
    assert.equal(gate.issue('fixture-b', time), null)
    time++
    const newB = gate.issue('fixture-b', time)
    assert.equal(gate.accepts('fixture-b', newB), true)
    time += 2 * 60 * 60 * 1000
    assert.equal(gate.accepts('fixture-b', newB), false)
  } finally {
    gate.close()
    admin.close()
  }
})
