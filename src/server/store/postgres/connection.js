import { checkServerIdentity } from 'node:tls'
import { Pool } from 'pg'
import { parseIntoClientConfig } from 'pg-connection-string'

export function openDatabase(connectionString, { schema = 'public', clock, onError = () => {}, statementTimeout, lockTimeout } = {}) {
  if (!connectionString || !/^[a-z][a-z0-9_]{0,62}$/.test(schema)) {
    throw new Error('PostgreSQL 연결과 유효한 스키마 이름이 필요합니다.')
  }
  const target = new URL(connectionString)
  if (!['postgres:', 'postgresql:'].includes(target.protocol) ||
      target.searchParams.getAll('sslmode').length > 1 || target.searchParams.has('connectionString')) {
    throw new Error('유효한 PostgreSQL 연결 설정을 지정해 주세요.')
  }
  const config = parseIntoClientConfig(connectionString)
  const host = config.host || process.env.PGHOST || 'localhost'
  const loopback = ['localhost', '127.0.0.1', '::1'].includes(host.toLowerCase())
  const verifyFull = config.sslmode === 'verify-full'
  if (!loopback && !verifyFull) {
    throw new Error('원격 PostgreSQL 연결에는 sslmode=verify-full 설정이 필요합니다.')
  }
  if (verifyFull) {
    // A literal IP is verified against the certificate even when the driver omits SNI.
    config.ssl = { ...config.ssl, rejectUnauthorized: true,
      checkServerIdentity: (_name, certificate) => checkServerIdentity(host, certificate) }
  }
  // Pass the parsed settings so the driver cannot replace the explicit TLS options.
  const options = [`-c search_path=${schema}`]
  for (const [name, timeout] of [['statement_timeout', statementTimeout], ['lock_timeout', lockTimeout]]) {
    if (timeout === undefined) continue
    if (!Number.isSafeInteger(timeout) || timeout < 1) throw new Error('유효한 PostgreSQL 대기 시간을 지정해 주세요.')
    options.push(`-c ${name}=${timeout}`)
  }
  const pool = new Pool({ ...config, host, options: options.join(' '),
    max: 12, connectionTimeoutMillis: 5000 })
  pool.on('error', () => onError({ event: 'database_connection_lost' }))
  return {
    schema,
    query: (sql, params) => pool.query(sql, params),
    async transaction(work) {
      const client = await pool.connect()
      try {
        await client.query('BEGIN')
        const result = await work(client)
        await client.query('COMMIT')
        return result
      } catch (error) {
        await client.query('ROLLBACK').catch(() => {})
        throw error
      } finally {
        client.release()
      }
    },
    async now(client = pool) {
      if (clock) return clock()
      const result = await client.query('SELECT clock_timestamp() AS now')
      return result.rows[0].now.getTime()
    },
    close: () => pool.end()
  }
}
