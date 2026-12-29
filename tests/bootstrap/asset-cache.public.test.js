import assert from 'node:assert/strict'
import { get } from 'node:https'
import test from 'node:test'
import { members } from './member-fixture.js'
import { testDatabase } from './public-fixture.js'

test('Only public versioned files are immutable and signed-in responses stay out of cache',
  { skip: !testDatabase && 'requires isolated PostgreSQL' }, async t => {
    const f = await members()
    t.after(() => f.close())
    const user = await f.login('cache-member')
    const request = path => new Promise((resolve, reject) => {
      get(f.origin + path, { ca: f.ca }, async res => {
        const data = []
        for await (const chunk of res) data.push(chunk)
        resolve({ status: res.statusCode, cache: res.headers['cache-control'], data: Buffer.concat(data) })
      }).on('error', reject)
    })
    const first = await request('/')
    const prefix = first.data.toString().match(/src="(\/static\/[0-9a-f]{20}\/)preparation\/public-app.js"/)[1]
    assert.match(first.cache, /no-store/)
    for (const path of ['/rooms', '/public', '/admin', '/privacy.html']) {
      const page = await request(path)
      assert.equal(page.status, 200)
      assert.match(page.cache, /no-store/)
    }
    for (const path of ['/rooms', '/account']) {
      assert.match((await user.send(path)).headers['cache-control'], /no-store/)
    }
    for (const path of ['members/member.js','design/members.css','intro/media/justice.webp','preparation/public-picker.js',
      'preparation/public-sound.js','design/sound.css','design/effects.css','design/share.css',
      'debate/public-effects.js','verdict/public-share.js','assets/faces/gamer-focus.webp',
      'assets/faces/detective-decision.webp','assets/sound/lobby.mp3','assets/sound/highlight.wav']) {
      const file = await request(prefix + path)
      assert.equal(file.status, 200)
      assert.ok(file.data.length > 0)
      assert.equal(file.cache, 'private, max-age=31536000, immutable')
    }
    for (const path of ['index.html','api/v2/account','../design/members.css']) {
      const file = await request(prefix + path)
      assert.equal(file.status, 404)
      assert.match(file.cache, /no-store/)
    }
  })
