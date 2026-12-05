import { request } from 'node:https'
import { randomUUID } from 'node:crypto'
import { createApplication } from '../../src/server/app.js'
import { localCertificate } from '../../scripts/local/dev.js'

let certificate
export const base = '/api/v1/cases'
export async function fixture(options = {}) {
  certificate ??= localCertificate()
  const logs = []
  let time = Date.UTC(2025, 10, 25, 23, 59, 44)
  const app = createApplication({ automatic: false, clock: () => time, logger: item => logs.push(item), ...options })
  let url
  try { url = await app.listen(certificate) } catch (error) { await app.close(); throw error }

  function call(path, { method = 'GET', cookie, data, headers = {} } = {}) {
    return new Promise((resolve, reject) => {
      const client = request(url + path, {
        ca: certificate.ca, method, headers: {
          origin: url, ...(cookie && { cookie }), ...(data !== undefined && { 'content-type': 'application/json' }), ...headers
        }
      }, response => {
        const chunks = []
        response.on('data', chunk => chunks.push(chunk))
        response.on('end', () => {
          const raw = Buffer.concat(chunks).toString()
          resolve({ status: response.statusCode, body: response.headers['content-type']?.includes('application/json')
            ? JSON.parse(raw) : raw, headers: response.headers })
        })
      })
      client.on('error', reject)
      client.end(data === undefined ? undefined : JSON.stringify(data))
    })
  }

  async function participant() {
    const entry = await call('/')
    const cookie = entry.headers['set-cookie'][0].split(';')[0]
    return Object.assign((path, method = 'GET', data) => call(path, { method, data, cookie }), { cookie })
  }

  async function room() {
    const a = await participant()
    const b = await participant()
    const created = await a(base, 'POST', { title: '가상 예약금 환불', create_id: randomUUID() })
    const id = created.body.case_id
    const path = base + '/' + id
    const invited = await a(path + '/invite', 'POST', {})
    const joined = await b(path + '/join', 'POST', { invite_code: invited.body.invite_code })
    return { a, b, id, path, created, invited, joined,
      view: async () => (await a(path)).body,
      ready: async () => {
        const { revision } = (await a(path)).body.preparation
        await Promise.all([a, b].map(as => as(path + '/readiness/me', 'PUT', { preparation_revision: revision, ready: true })))
        return (await a(path)).body
      },
      send: (as, text, client_message_id = randomUUID()) => as(path + '/messages', 'POST', { text, client_message_id })
    }
  }

  return { app, call, participant, room, logs, url, ca: certificate.ca,
    time: () => time, at: value => { time = value } }
}
