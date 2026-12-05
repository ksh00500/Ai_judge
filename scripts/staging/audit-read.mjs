import { openDatabase } from '../../src/server/store/postgres/connection.js'
import { readAuditLifecycle } from './audit-access.mjs'

try {
  const target = new URL(process.env.AI_JUDGE_STAGING_AUDIT_DATABASE_URL)
  if (target.host !== 'db:5432' || target.username !== 'ajstage_audit' ||
      target.pathname !== '/ai_judge_staging' || target.searchParams.get('sslmode') !== 'verify-full') {
    throw new Error('Expected the staging audit role with verified TLS.')
  }
  const db = openDatabase(target.href)
  try {
    const events = await readAuditLifecycle(db)
    for (const item of events) process.stdout.write(JSON.stringify(item) + '\n')
  } finally {
    await db.close()
  }
} catch (error) {
  console.error('Staging lifecycle audit read failed:', error.code ?? error.name)
  process.exitCode = 1
}
