import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import { request } from 'node:https'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { localCertificate } from '../../scripts/local/dev.js'
import { createPublicApplication } from '../../src/server/public-app.js'

const video = '/intro/media/intro.mp4'
const intro = fileURLToPath(new URL('../../public/intro/', import.meta.url))
const page = Buffer.from('<title>판결 놀이</title><video src="media/intro.mp4"></video>')
const clip = Buffer.from([0, 255, 2, 3, 4, 5, 6, 7, 8, 9])

test('Public intro routes and byte ranges work without a database or production media', async t => {
  const directory = await fs.mkdtemp(join(tmpdir(), 'judgefight-intro-'))
  const fixture = join(directory, 'sample.mp4')
  await fs.writeFile(fixture, clip)
  t.after(async () => {
    await fs.unlink(fixture)
    await fs.rmdir(directory)
  })
  const { readFile, open } = fs
  t.mock.method(fs, 'readFile', async path => path === join(intro, 'index.html') ? page : readFile(path))
  t.mock.method(fs, 'open', (path, flags) => {
    assert.equal(path, join(intro, 'media', 'intro.mp4'))
    return open(fixture, flags)
  })
  const tls = localCertificate()
  const app = await createPublicApplication({ membership: null })
  t.after(() => app.close())
  const origin = await app.listen(tls)
  function send(path, method = 'GET', headers = {}) {
    return new Promise((resolve, reject) => {
      const req = request(origin + path, { method, headers, ca: tls.ca }, async res => {
        try {
          const chunks = []
          for await (const chunk of res) chunks.push(chunk)
          resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks) })
        } catch (error) { reject(error) }
      })
      req.on('error', reject)
      req.end()
    })
  }

  await t.test('Canonical directory preserves query, serves intro HTML and leaves the lobby intact', async () => {
    const redirect = await send('/intro?from=tv')
    assert.equal(redirect.status, 308)
    assert.equal(redirect.headers.location, '/intro/?from=tv')
    const index = await send('/intro/')
    assert.equal(index.status, 200)
    assert.equal(index.headers['content-type'], 'text/html; charset=utf-8')
    assert.deepEqual(index.body, page)
    assert.equal((await send('/intro/', 'HEAD')).body.length, 0)
    assert.match((await send('/')).body.toString(), /data-api-version="v2"/)
    assert.equal((await send('/intro', 'POST')).status, 404)
  })

  await t.test('Only the named clip streams and HEAD returns its full length without a body', async () => {
    for (const method of ['GET', 'HEAD']) {
      const result = await send(video, method)
      assert.equal(result.status, 200)
      assert.equal(result.headers['content-type'], 'video/mp4')
      assert.equal(result.headers['accept-ranges'], 'bytes')
      assert.equal(result.headers['content-range'], undefined)
      assert.equal(Number(result.headers['content-length']), clip.length)
      assert.deepEqual(result.body, method === 'GET' ? clip : Buffer.alloc(0))
    }
    assert.equal((await send(video, 'POST')).status, 404)
    for (const path of ['/intro.mp4', '/intro/media/other.mp4', '/intro/media//intro.mp4']) {
      assert.equal((await send(path)).status, 404)
    }
  })

  await t.test('Closed, open and suffix byte ranges preserve binary data and clamp at EOF', async () => {
    for (const [range, start, end] of [
      ['bytes=0-0', 0, 0], ['bytes=1-3', 1, 3], ['bytes=6-', 6, 9],
      ['bytes=-2', 8, 9], ['bytes=-25', 0, 9], ['bytes=9-100', 9, 9]
    ]) {
      const result = await send(video, 'GET', { range })
      assert.equal(result.status, 206)
      assert.equal(result.headers['content-range'], 'bytes ' + start + '-' + end + '/10')
      assert.equal(Number(result.headers['content-length']), end - start + 1)
      assert.deepEqual(result.body, clip.subarray(start, end + 1))
    }
    for (const range of ['bytes=10-', 'bytes=7-3', 'bytes=-0', 'bytes=-', 'bytes=0-2,5-7']) {
      const result = await send(video, 'GET', { range })
      assert.equal(result.status, 416)
      assert.equal(result.headers['content-range'], 'bytes */10')
      assert.equal(result.body.length, 0)
    }
  })
})
