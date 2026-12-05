import { readFileSync } from 'node:fs'
import { createServer, connect } from 'node:net'
import { createPublicApplication } from '../../src/server/public-app.js'
import { constantMatch } from '../../src/server/public-api/common.js'
import { openDatabase } from '../../src/server/store/postgres/connection.js'
import { proxyPeer } from './proxy-peer.mjs'

const db = openDatabase(process.env.AI_JUDGE_WEB_DATABASE_URL)
try {
  const token = process.env.AI_JUDGE_STAGING_OPERATOR_TOKEN
  if (!token || process.env.OPENAI_API_KEY) throw new Error('Invalid staging web environment.')
  const app = await createPublicApplication({
    db,
    evaluationMode: 'openai',
    publicationReady: () => process.env.AI_JUDGE_PUBLIC_RESTORE_PENDING !== '1',
    resolvePeer: proxyPeer(process.env.AI_JUDGE_STAGING_PROXY_PEER_TOKEN),
    auditLogger: event => console.log(JSON.stringify(event)),
    authorizeOperator: request => constantMatch(request.headers.authorization, 'Bearer ' + token)
      ? 'staging-local-operator' : null
  })
  const certificate = readFileSync(process.env.AI_JUDGE_STAGING_WEB_CERT)
  const key = readFileSync(process.env.AI_JUDGE_STAGING_WEB_KEY)
  const inDocker = process.env.AI_JUDGE_STAGING_DOCKER === '1'
  const port = inDocker ? 3445 : 3444
  const address = await app.listen({ cert: certificate, key, minVersion: 'TLSv1.2' }, port)
  let bridge
  if (inDocker) {
    // Keep the application's loopback listener and canonical HTTPS port in the SSH tunnel.
    bridge = createServer(incoming => {
      const upstream = connect(port, '127.0.0.1')
      incoming.on('error', () => upstream.destroy())
      upstream.on('error', () => incoming.destroy())
      incoming.on('close', () => upstream.destroy())
      upstream.on('close', () => incoming.destroy())
      incoming.pipe(upstream).pipe(incoming)
    })
    await new Promise((resolve, reject) => {
      bridge.once('error', reject)
      bridge.listen(8443, '0.0.0.0', resolve)
    }).catch(async error => {
      await app.close()
      throw error
    })
  }
  console.log(address)
  for (const signal of ['SIGINT', 'SIGTERM']) {
    process.once(signal, () => {
      bridge?.close()
      void app.close().then(() => db.close())
    })
  }
} catch (error) {
  await db.close()
  console.error('Staging web preparation failed:', error.code ?? error.name)
  process.exitCode = 1
}
