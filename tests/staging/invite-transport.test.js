import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { once } from 'node:events'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { get as plainGet } from 'node:http'
import { request } from 'node:https'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { fileURLToPath } from 'node:url'

const keyTool = process.env.AI_JUDGE_TEST_OPENSSL

test('invite ingress keeps its flow over verified TLS and has no plaintext listener', {
  skip: !keyTool && 'requires the configured OpenSSL fixture tool', timeout: 15_000
}, async t => {
  const dir = await mkdtemp(join(tmpdir(), 'ai-judge-invite-tls-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  execFileSync(keyTool, [
    'req', '-x509', '-newkey', 'rsa:2048', '-noenc', '-days', '1', '-subj', '/CN=invite',
    '-addext', 'subjectAltName=DNS:invite,IP:127.0.0.1',
    '-keyout', join(dir, 'key.pem'), '-out', join(dir, 'cert.pem')
  ], { stdio: 'ignore' })
  const code = randomBytes(12).toString('hex')
  await Promise.all([
    writeFile(join(dir, 'access-code'), code),
    writeFile(join(dir, 'signing-key'), randomBytes(32).toString('hex'))
  ])
  const entry = fileURLToPath(new URL('../../scripts/staging/ingress/invite-gate.mjs', import.meta.url))
  const child = spawn(process.execPath, [entry], {
    env: { ...process.env, AI_JUDGE_INVITE_TLS_DIR: dir, AI_JUDGE_INVITE_SECRETS_DIR: dir,
      AI_JUDGE_INVITE_HOST: '127.0.0.1', AI_JUDGE_INVITE_PORT: '0' },
    stdio: ['ignore', 'pipe', 'inherit'], windowsHide: true
  })
  const stopped = once(child, 'exit')
  const lines = createInterface({ input: child.stdout })
  let port
  try {
    port = await Promise.race([
      once(lines, 'line').then(([line]) => JSON.parse(line).listener),
      stopped.then(([code]) => { throw new Error('Test listener exited: ' + code) })
    ])
    const ca = await readFile(join(dir, 'cert.pem'))
    const send = (path, options = {}, body) => new Promise((resolve, reject) => {
      const upstream = request({ hostname: '127.0.0.1', port, path, ca, ...options }, response => {
        response.resume()
        response.once('error', reject)
        response.once('end', () => resolve(response))
      })
      upstream.setTimeout(2000, () => upstream.destroy(new Error('Test HTTPS timed out')))
      upstream.on('error', reject).end(body)
    })
    assert.equal((await send('/validate')).statusCode, 401)
    assert.equal((await send('/enter')).statusCode, 200)
    const entered = await send('/enter', { method: 'POST', headers: {
      Origin: 'https://judgefight.example.invalid', 'Content-Type': 'application/x-www-form-urlencoded'
    } }, new URLSearchParams({ code, next: '/' }).toString())
    assert.equal(entered.statusCode, 303)
    const cookie = entered.headers['set-cookie'][0].split(';')[0]
    assert.equal((await send('/validate', { headers: { Cookie: cookie } })).statusCode, 204)
    await assert.rejects(send('/validate', { servername: 'auth' }), { code: 'ERR_TLS_CERT_ALTNAME_INVALID' })
    await assert.rejects(send('/validate', { ca: undefined }), { code: 'DEPTH_ZERO_SELF_SIGNED_CERT' })
    await assert.rejects(new Promise((resolve, reject) => {
      const plain = plainGet({ hostname: '127.0.0.1', port, path: '/validate' }, resolve)
      plain.on('error', reject)
    }), { code: 'ECONNRESET' })
  } finally {
    lines.close()
    child.kill()
    await stopped
  }
})
