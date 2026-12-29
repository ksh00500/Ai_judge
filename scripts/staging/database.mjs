import pg from 'pg'
import { openDatabase } from '../../src/server/store/postgres/connection.js'
import { migrateDatabase } from '../../src/server/store/postgres/migrate.js'
import { restrictAuditRole } from './audit-access.mjs'
import { grantRetentionAccess } from './retention-access.mjs'

const variables = {
  migration: 'AI_JUDGE_MIGRATION_DATABASE_URL',
  web: 'AI_JUDGE_WEB_DATABASE_URL',
  worker: 'AI_JUDGE_WORKER_DATABASE_URL',
  reconciliation: 'AI_JUDGE_RECONCILIATION_DATABASE_URL',
  audit: 'AI_JUDGE_STAGING_AUDIT_DATABASE_URL'
}
if (process.env.AI_JUDGE_STAGING_RETENTION_DATABASE_URL) {
  variables.retention = 'AI_JUDGE_STAGING_RETENTION_DATABASE_URL'
}
const names = Object.keys(variables)
const databaseName = 'ai_judge_staging'
const dbUrl = role => new URL(process.env[variables[role]])
const roleName = role => 'ajstage_' + role

async function withDatabase(url, work) {
  const database = openDatabase(url)
  try {
    return await work(database)
  } finally {
    await database.close()
  }
}

async function provision() {
  const admin = new URL(process.env.AI_JUDGE_STAGING_ADMIN_DATABASE_URL)
  const expectedHost = process.env.AI_JUDGE_STAGING_DOCKER === '1' ? 'db:5432' : 'localhost:55442'
  const serviceClientTls = process.env.AI_JUDGE_STAGING_DB_CLIENT_TLS === '1'
  if (admin.host !== expectedHost || admin.pathname !== '/postgres' || admin.username !== 'ajstage_admin' ||
      admin.searchParams.get('sslmode') !== 'verify-full') {
    throw new Error('Expected the isolated staging administration connection.')
  }
  for (const role of names) {
    const settings = dbUrl(role)
    if (serviceClientTls && role !== 'migration') {
      const path = '/run/ai-judge/db-clients/' + roleName(role)
      for (const [key, file] of [['sslcert', 'cert.pem'], ['sslkey', 'key.pem']]) {
        const values = settings.searchParams.getAll(key)
        if (values.length !== 1 || values[0] !== path + '/' + file) throw new Error('Unexpected service certificate path.')
        settings.searchParams.delete(key)
      }
      // Deleting query keys changes their encoding, so compare the same serialization on both sides.
      if (settings.searchParams.toString() !== admin.searchParams.toString()) throw new Error('Unexpected service TLS configuration.')
    } else if (settings.search !== admin.search) {
      throw new Error('Unexpected staging TLS configuration.')
    }
    if (settings.host !== admin.host || settings.pathname !== '/' + databaseName ||
      settings.username !== roleName(role) ||
        !/^[0-9a-f]{64}$/.test(settings.password)) {
      throw new Error('Unexpected staging connection settings.')
    }
  }

  await withDatabase(admin.href, async database => {
    for (const role of names) {
      const name = roleName(role)
      const { rowCount } = await database.query('SELECT 1 FROM pg_roles WHERE rolname = $1', [name])
      if (rowCount === 0) {
        const password = pg.escapeLiteral(dbUrl(role).password)
        await database.query('CREATE ROLE ' + name + ' LOGIN PASSWORD ' + password)
      }
    }
    const { rowCount } = await database.query('SELECT 1 FROM pg_database WHERE datname = $1', [databaseName])
    if (rowCount === 0) await database.query('CREATE DATABASE ai_judge_staging OWNER ajstage_migration')
  })

  await withDatabase(dbUrl('migration').href, async database => {
    await migrateDatabase(database)
    await database.transaction(async client => {
      await client.query(`
      REVOKE ALL ON DATABASE ai_judge_staging FROM PUBLIC;
      REVOKE ALL ON SCHEMA public FROM PUBLIC;
      GRANT CONNECT ON DATABASE ai_judge_staging TO ajstage_web, ajstage_worker, ajstage_reconciliation, ajstage_audit;
      GRANT USAGE ON SCHEMA public TO ajstage_web, ajstage_worker, ajstage_reconciliation, ajstage_audit;

      GRANT SELECT, INSERT, UPDATE ON debate_case, participant_invite, preparation_revision,
        debate_message, case_event, publication_revision, publication_state, publication_consent,
        report, recovery_code, recovery_grant TO ajstage_web;
      GRANT SELECT, INSERT ON participant, moderation_action, publication_event TO ajstage_web;
      GRANT SELECT, INSERT, UPDATE ON publication_withdrawal_key TO ajstage_web;
      GRANT SELECT, INSERT, DELETE ON browser_session TO ajstage_web;
      GRANT SELECT, INSERT, DELETE ON member_session, member_login_attempt TO ajstage_web;
      GRANT SELECT, INSERT, UPDATE (password_salt,password_hash) ON member_email TO ajstage_web;
      GRANT SELECT, INSERT, UPDATE, DELETE ON member_email_challenge, member_email_limit TO ajstage_web;
      GRANT SELECT, INSERT, UPDATE (nickname,google_sub_hash) ON member_account TO ajstage_web;
      GRANT SELECT (id), UPDATE (nickname) ON member_account TO ajstage_worker;
      GRANT SELECT, INSERT ON ticket_entry TO ajstage_web, ajstage_worker;
      GRANT SELECT, INSERT ON coupon_code, member_audit, room_budget_hold TO ajstage_web;
      GRANT SELECT, INSERT, UPDATE (stopped_at) ON coupon_campaign TO ajstage_web;
      GRANT SELECT, INSERT, UPDATE (code_hash) ON member_room_code TO ajstage_web;
      GRANT SELECT, UPDATE (paused) ON room_settings TO ajstage_web;
      GRANT EXECUTE ON FUNCTION leave_waiting_seat(uuid,text), ticket_balance(text,timestamptz) TO ajstage_web;
      GRANT EXECUTE ON FUNCTION benefit_used(text,text,timestamptz), withdraw_member(text,timestamptz) TO ajstage_web;
      GRANT SELECT, INSERT (project), UPDATE (project) ON ai_project_budget TO ajstage_web;
      GRANT SELECT (id,project,case_id,reserved,actual,reserved_at,status) ON ai_call_ledger TO ajstage_web;
      GRANT SELECT (call_id,charge_date) ON ai_cost_reconciliation TO ajstage_web;
      GRANT SELECT, DELETE ON room_budget_hold TO ajstage_worker;
      GRANT SELECT, INSERT, UPDATE, DELETE ON public_request_limit TO ajstage_web;
      GRANT DELETE ON case_event TO ajstage_web;
      GRANT SELECT ON close_snapshot, provisional_slot TO ajstage_web;
      GRANT SELECT ON database_recovery TO ajstage_web;
      GRANT SELECT, UPDATE ON evaluation_job TO ajstage_web;
      GRANT USAGE ON SEQUENCE publication_event_id_seq TO ajstage_web;

      GRANT SELECT, UPDATE ON debate_case, evaluation_job TO ajstage_worker;
      GRANT INSERT ON evaluation_job TO ajstage_worker;
      GRANT SELECT ON preparation_revision, debate_message, participant TO ajstage_worker;
      GRANT SELECT, INSERT ON close_snapshot, case_event, provisional_slot TO ajstage_worker;
      GRANT DELETE ON case_event TO ajstage_worker;
      GRANT SELECT, INSERT, UPDATE ON ai_project_budget TO ajstage_worker, ajstage_reconciliation;
      GRANT SELECT, INSERT, UPDATE ON ai_call_ledger TO ajstage_worker;
      GRANT SELECT, INSERT, UPDATE, DELETE ON ai_participant_meter TO ajstage_worker;
      GRANT SELECT (call_id, charge_date) ON ai_cost_reconciliation TO ajstage_worker;
      GRANT SELECT ON ai_call_ledger TO ajstage_reconciliation;
      GRANT UPDATE (status, actual) ON ai_call_ledger TO ajstage_reconciliation;
      GRANT SELECT, INSERT ON ai_cost_reconciliation TO ajstage_reconciliation;
      `)
      await restrictAuditRole(client)
      if (variables.retention) {
        await client.query('GRANT CONNECT ON DATABASE ai_judge_staging TO ajstage_retention; ' +
          'GRANT USAGE ON SCHEMA public TO ajstage_retention')
        await grantRetentionAccess(client)
      }
    })
  })

  for (const role of names) {
    await withDatabase(dbUrl(role).href, async database => {
      const { rows: [connection] } = await database.query(`
        SELECT current_user AS role, ssl, version, client_dn IS NOT NULL AS client_certificate
        FROM pg_stat_ssl WHERE pid = pg_backend_pid()
      `)
      if (connection?.role !== roleName(role) || !connection.ssl) throw new Error('Staging TLS role check failed.')
      if (serviceClientTls && role !== 'migration' && !connection.client_certificate) throw new Error('Service certificate check failed.')
      console.log(JSON.stringify(connection))
    })
  }
}

try {
  await provision()
} catch (error) {
  console.error('Staging database preparation failed:', error.code ?? error.name)
  process.exitCode = 1
}
