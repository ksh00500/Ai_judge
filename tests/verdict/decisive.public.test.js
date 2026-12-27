import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { publicFixture, testDatabase } from '../bootstrap/public-fixture.js'
import { friendlyFixture } from '../../src/server/fixtures/friendly.js'

test('a decisive reply outside the issue list stays with the two players after review',
  { skip: !testDatabase && 'requires isolated PostgreSQL', timeout: 20_000 }, async t => {
    const line = '지난번엔 네가 두 조각 먹었으니 하나씩 번갈아 먹자는 규칙대로라면 이번엔 내 차례야.'
    const reason = '두 사람이 정한 순서와 지난번 몫을 연결해 반박했어요.'
    const f = await publicFixture({ allowPublication: () => true, provider: () => snapshot => {
      const result = friendlyFixture(snapshot)
      const score = (value, ref) => ({ value, ref_ids: [ref], reason: '해당 의견을 비교했어요.' })
      result.scores.a = [score(1, 'm-1'), score(3, 'm-1'), score(0, 'm-1')]
      result.scores.b = [score(2, 'm-2'), score(3, 'm-2'), { value: 4, ref_ids: ['m-3', 'm-1'], reason }]
      result.issues[0].ref_ids = ['m-1']
      return result
    } })
    t.after(() => f.close())
    const room = await f.room()
    const start = await room.ready(1, ['내가 먼저 골랐어.', '번갈아 먹기로 했잖아.'])
    await room.send(room.b, line)
    const path = room.base + '/verdict'
    const source = path + '/sources/m-3'
    f.setTime(start + 60_000)
    await f.worker.tick({ wait: true })
    f.setTime(start + 74_999)
    assert.equal((await room.a.send(path)).data.verdict, null)
    assert.equal((await room.b.send(source)).status, 404)
    f.setTime(start + 75_000)
    for (const player of [room.a, room.b]) {
      const { verdict } = (await player.send(path)).data
      assert.deepEqual(verdict.ratio, { a: 24, b: 76 })
      assert.deepEqual(verdict.decisive, { side: 'B', criterion: 'rebuttal', ref_id: 'm-3', reason })
      assert.ok(!JSON.stringify(verdict).includes(line))
      assert.equal((await player.send(source)).data.text, line)
      assert.equal((await player.send(path + '/sources/m-2')).status, 404)
    }
    const visitor = f.browser()
    assert.equal((await visitor.send(source)).status, 401)
    await visitor.send('/session', { method: 'POST' })
    assert.equal((await visitor.send(source)).status, 404)

    const publication = room.base + '/publication'
    const draft = excerpts => room.a.send(publication + '/revisions', { method: 'POST', body: {
      request_id: randomUUID(), expected_revision_id: null, title: '마지막 한 조각',
      aliases: { a: 'A', b: 'B' }, summary: '두 사람이 나눠 먹는 방법을 정했어요.', excerpts
    } })
    assert.equal((await draft([{ source_ref_id: 'm-3', text: line }])).status, 400)
    const revision = await draft([])
    assert.equal(revision.status, 201)
    for (const player of [room.a, room.b]) {
      assert.equal((await player.send(publication + '/consent/me', { method: 'PUT', body: {
        request_id: randomUUID(), revision_id: revision.data.revision_id
      } })).status, 200)
    }
    const entry = await visitor.send('/p/' + (await room.a.send(publication)).data.public_id)
    assert.deepEqual(entry.data.ratio, { a: 24, b: 76 })
    for (const value of ['decisive', 'm-3', line, reason]) assert.ok(!JSON.stringify(entry.data).includes(value))
  })
