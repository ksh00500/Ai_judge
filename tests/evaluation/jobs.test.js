import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, rmdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fixture } from '../bootstrap/https-fixture.js'
import { evaluateFixture } from '../../src/server/fixtures/refund.js'

test('TC-012, TC-015 and TC-016: failure, one retry, same input and participant sources', async t => {
  const observed = []
  const f = await fixture({ provider: (snapshot, { mode }) => {
    if (mode === 'final') {
      observed.push(snapshot)
      if (observed.length === 1) throw new Error('fixture failure')
    }
    return evaluateFixture(snapshot)
  } })
  t.after(f.app.close)
  const r = await f.room()
  const live = await r.ready()
  await r.send(r.a, 'A의 시험 문장')
  await r.send(r.b, 'B의 시험 문장')
  f.at(Date.parse(live.deadline_at))
  f.app.worker.tick()
  await f.app.worker.settle()
  const failed = (await r.a(r.path + '/verdict')).body
  assert.equal(failed.evaluation.status, 'failed')
  assert.equal(failed.verdict, null)
  const retry = { close_id: failed.evaluation.close_id, failed_attempt: 1 }
  const requests = await Promise.all([r.a, r.b].map(as => as(r.path + '/verdict/retry', 'POST', retry)))
  assert.deepEqual(requests.map(result => result.status).sort(), [200, 202])
  f.app.worker.tick()
  await f.app.worker.settle()
  const completed = (await r.a(r.path + '/verdict')).body
  assert.equal(completed.evaluation.status, 'completed')
  assert.equal(completed.evaluation.close_id, failed.evaluation.close_id)
  assert.equal(completed.evaluation.attempt, 2)
  assert.deepEqual(observed[0], observed[1])
  assert.deepEqual(completed.verdict.ratio, { a: 60, b: 40 })
  const source = await r.b(r.path + '/verdict/sources/m-1')
  assert.equal(source.body.text, 'A의 시험 문장')
  const outside = await f.participant()
  assert.equal((await outside(r.path + '/verdict/sources/m-1')).status, 404)
  assert(!JSON.stringify(f.logs).includes('시험 문장'))
})

test('TC-009: stored closing has one judgment after reclaiming an interrupted worker lease', async () => {
  const folder = mkdtempSync(join(tmpdir(), 'aj-lease-'))
  const path = join(folder, 'local.sqlite')
  let release
  let waiting
  let original
  let successor
  try {
    original = await fixture({ databasePath: path, provider: snapshot => new Promise(resolve => {
      waiting = snapshot
      release = () => resolve(evaluateFixture(snapshot))
    }) })
    const room = await original.room()
    const live = await room.ready()
    await room.send(room.a, '가상 A')
    await room.send(room.b, '가상 B')
    const deadline = Date.parse(live.deadline_at)
    original.at(deadline)
    original.app.worker.tick()
    const interrupted = (await room.a(room.path + '/verdict')).body
    assert.equal(interrupted.evaluation.status, 'running')
    assert.equal(waiting.evidence.length, 2)
    await original.app.close()
    release()
    await original.app.worker.settle()
    successor = await fixture({ databasePath: path })
    successor.at(deadline + 16_001)
    successor.app.worker.tick()
    await successor.app.worker.settle()
    const result = (await successor.call(room.path + '/verdict', { cookie: room.a.cookie })).body
    assert.equal(result.evaluation.status, 'completed')
    assert.equal(result.evaluation.close_id, interrupted.evaluation.close_id)
    assert.equal(result.evaluation.attempt, 1)
    assert.equal(result.verdict.judgment_id, interrupted.evaluation.close_id)
  } finally {
    await original?.app.close()
    release?.()
    await original?.app.worker.settle()
    await successor?.app.close()
    for (const file of [path, path + '-shm', path + '-wal']) rmSync(file, { force: true })
    rmdirSync(folder)
  }
})

test('TC-013: late provisional result cannot alter a closed round', async t => {
  let completePreview
  const f = await fixture({ provider: (snapshot, { mode }) => mode === 'final'
    ? evaluateFixture(snapshot)
    : new Promise(resolve => { completePreview = () => resolve(evaluateFixture(snapshot)) }) })
  t.after(f.app.close)
  const r = await f.room()
  const live = await r.ready()
  const start = Date.parse(live.started_at)
  await r.send(r.a, '가상 A')
  f.at(start + 6000)
  f.app.worker.tick()
  assert.equal((await r.send(r.b, '가상 B')).status, 201)
  f.at(start + 30000)
  f.app.worker.tick()
  completePreview()
  await f.app.worker.settle()
  const closed = await r.view()
  assert.equal(closed.phase, 'closed')
  assert.equal(closed.last_message_seq, 2)
  assert.equal(closed.provisional, null)
  assert.equal(closed.evaluation.status, 'completed')
})

test('a case-scoped evaluation tick leaves other saved cases untouched', async t => {
  const evaluated = []
  const f = await fixture({ manualEvaluation: true, provider: (snapshot, context) => {
    evaluated.push(context.caseId)
    return evaluateFixture(snapshot)
  } })
  t.after(f.app.close)
  const target = await f.room()
  const other = await f.room()
  const live = await target.ready()
  await other.ready()
  for (const room of [target, other]) {
    await room.send(room.a, '첫 번째 가상 근거')
    await room.send(room.b, '두 번째 가상 근거')
  }
  f.at(Date.parse(live.deadline_at))
  f.app.worker.tick()
  assert.equal((await target.view()).phase, 'live')
  f.app.worker.tick('not-a-case')
  f.app.worker.tick(target.id)
  await f.app.worker.settle()
  assert.deepEqual(evaluated, [target.id])
  assert.equal((await target.view()).evaluation.status, 'completed')
  assert.equal((await other.view()).phase, 'live')
})
