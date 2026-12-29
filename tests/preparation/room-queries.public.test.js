import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import test from 'node:test'
import { listPublicRooms } from '../../src/server/public-api/preparation.js'
import { members } from '../bootstrap/member-fixture.js'
import { testDatabase } from '../bootstrap/public-fixture.js'

const options = { skip: !testDatabase && 'requires isolated PostgreSQL', timeout: 25_000 }

async function createRoom(f, title, round_seconds, judge_style, listed_publicly = true) {
  f.setTime(f.now() + 3000)
  const host = await f.login(randomUUID())
  const room = await host.send('/cases', { method: 'POST', body: {
    create_id: randomUUID(), title, listed_publicly, judge_style, round_seconds
  } })
  assert.equal(room.status, 201)
  return { host, row: { case_id: room.data.case_id, title, judge_style, round_seconds } }
}

test('Member room filters and sort orders apply to the full set before limiting the response', options, async t => {
  const f = await members()
  t.after(() => f.close())
  const visitor = f.browser()
  async function list(query = '') {
    const response = await visitor.send('/rooms' + query)
    assert.equal(response.status, 200)
    return response.data
  }

  const short = await createRoom(f, '점심  메뉴 100%_A', 60, 'detective')
  const long = await createRoom(f, '점심 메뉴 100XA', 300, 'gamer')
  const recent = []
  for (let n = 0; n < 30; n++) {
    recent.unshift((await createRoom(f, '저녁 메뉴 ' + n, 180, 'standard')).row)
  }
  assert.deepEqual(await list(), { rooms: recent, has_more: true })
  assert.deepEqual(await list('?sort=newest'), await list())
  assert.deepEqual((await list('?sort=oldest')).rooms.slice(0, 2), [short.row, long.row])
  assert.deepEqual((await list('?sort=shortest')).rooms, [short.row, ...recent.slice(0, 29)])
  assert.deepEqual((await list('?sort=longest')).rooms, [long.row, ...recent.slice(0, 29)])
  assert.deepEqual(await list('?judge=standard'), { rooms: recent })
  assert.deepEqual(await list('?judge=detective&seconds=300'), { rooms: [] })
  assert.deepEqual(await list('?judge=detective&seconds=60'), { rooms: [short.row] })
  assert.deepEqual(await list('?q=' + encodeURIComponent('  점심\t메뉴  ')), { rooms: [long.row, short.row] })
  assert.deepEqual(await list('?q=100%25_a'), { rooms: [short.row] })
  assert.deepEqual(await list('?q=_'), { rooms: [short.row] })
  assert.deepEqual(await list('?q=+%20'), await list())
  assert.deepEqual(await list('?q=' + encodeURIComponent('가'.repeat(80))), { rooms: [] })
  assert.deepEqual((await short.host.send('/rooms?seconds=60')).data, { rooms: [] })
})

test('Member search returns the current public title only while the room can be joined', options, async t => {
  const f = await members()
  t.after(() => f.close())
  const guest = f.browser()
  await createRoom(f, '비공개 제목', 120, 'standard', false)
  const { host, row } = await createRoom(f, '원래 제목', 120, 'gamer')
  const base = '/c/' + row.case_id
  const changed = await host.send(base + '/preparation', { method: 'PATCH', body: {
    expected_revision: 1, title: '바뀐 제목', judge_style: 'detective', round_seconds: 240,
    common_text: '비공개 합의'
  } })
  assert.equal(changed.status, 200)
  const find = async q => (await guest.send('/rooms?sort=oldest&q=' + encodeURIComponent(q))).data.rooms
  assert.deepEqual(await find('비공개'), [])
  assert.deepEqual(await find('원래'), [])
  assert.deepEqual(await find('제목'), [{ ...row, title: '바뀐 제목', judge_style: 'detective', round_seconds: 240 }])
  const opponent = await f.login('opponent')
  assert.equal((await opponent.send(base + '/join-public', { method: 'POST' })).status, 200)
  assert.deepEqual(await find('제목'), [])
})

test('Member room queries reject duplicates, unsupported values and invalid text before querying rooms', async () => {
  const ctx = {
    membership: {}, request: { headers: {} }, now: () => Date.now(),
    client: { query: () => assert.fail('unexpected room query') }
  }
  for (const query of [
    'judge=gamer&judge=standard', 'seconds=60&seconds=60', 'sort=oldest&sort=newest', 'q=x&q=y',
    'judge=unknown', 'seconds=30', 'seconds=060', 'seconds=60.0', 'sort=constructor', 'sort=',
    'order=asc', 'q=%00', 'q=' + encodeURIComponent('가'.repeat(81))
  ]) {
    await assert.rejects(listPublicRooms({ ...ctx, params: new URLSearchParams(query) }),
      { code: 'INVALID_REQUEST', status: 400 }, query)
  }
})
