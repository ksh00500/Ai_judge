import { setTimeout as delay } from 'node:timers/promises'
import { pathToFileURL } from 'node:url'
import { openDatabase } from '../../src/server/store/postgres/connection.js'
import { archiveDuePublishedCases } from '../../src/server/store/postgres/publication-retention.js'
import { recoveryReady } from '../../src/server/store/postgres/recovery.js'
import { purgeDuePrivateCases } from '../../src/server/store/postgres/retention.js'

export async function runRetentionSchedule({ db, signal, log, interval = 300_000 }) {
  while (!signal.aborted) {
    try {
      if (await recoveryReady(db)) {
        const privateCases = await purgeDuePrivateCases(db)
        const publishedCases = await archiveDuePublishedCases(db)
        await db.query('SELECT purge_member_records()')
        log({ event: 'retention_completed', private_cases_deleted: privateCases, published_cases_redacted: publishedCases })
      } else {
        log({ event: 'retention_recovery_pending' })
      }
    } catch {
      log({ event: 'retention_failed' })
    }
    if (signal.aborted) break
    await delay(interval, undefined, { signal }).catch(error => {
      if (error.name !== 'AbortError') throw error
    })
  }
}

async function run() {
  let db
  const shutdown = new AbortController()
  for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => shutdown.abort())
  try {
    const target = new URL(process.env.AI_JUDGE_STAGING_RETENTION_DATABASE_URL)
    if (target.host !== 'db:5432' || target.username !== 'ajstage_retention' ||
        target.pathname !== '/ai_judge_staging' || target.searchParams.get('sslmode') !== 'verify-full' ||
        target.searchParams.get('sslrootcert') !== '/run/ai-judge/db.crt' ||
        target.searchParams.get('sslcert') !== '/run/ai-judge/db-clients/ajstage_retention/cert.pem' ||
        target.searchParams.get('sslkey') !== '/run/ai-judge/db-clients/ajstage_retention/key.pem') {
      throw new Error('Invalid staging retention connection')
    }
    db = openDatabase(target.href, { statementTimeout: 15_000, lockTimeout: 3000 })
    await runRetentionSchedule({ db, signal: shutdown.signal, log: event => console.log(JSON.stringify(event)) })
  } catch {
    console.error(JSON.stringify({ event: 'retention_start_failed' }))
    process.exitCode = 1
  } finally {
    await db?.close()
  }
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) await run()
