import { createHash } from 'node:crypto'
import { isUuid, one } from '../../public-api/common.js'
import { redactPublishedCase } from './publication-retention.js'

const businessDay = 86_400_000
const revocations = new Set(['withdrawn', 'superseded', 'hidden', 'moderation_hidden'])
const retentionActions = new Set(['private_case_deleted', 'published_private_deleted'])
const replayOrder = { published_private_deleted: 0, private_case_deleted: 2 }

export async function recoveryReady(client) {
  const { ready } = await one(client, 'SELECT NOT EXISTS (SELECT 1 FROM database_recovery WHERE journal_sha256 IS NULL) AS ready')
  return ready
}

export async function holdRestoredDatabase(db) {
  await db.query('INSERT INTO database_recovery (singleton) VALUES (true) ' +
    'ON CONFLICT (singleton) DO UPDATE SET journal_sha256=NULL')
}

function utc(value) {
  const date = typeof value === 'string' && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?(?:Z|\+00:00)$/.test(value)
    ? new Date(value) : new Date(NaN)
  if (!Number.isFinite(date.getTime()) || date.toISOString().slice(0, 10) !== value.slice(0, 10)) {
    throw new Error('Invalid UTC time in the recovery journal.')
  }
  return date
}

function verifyJournal(bytes, expectedHash, expectedWindow) {
  const digest = createHash('sha256').update(bytes).digest('hex')
  if (digest !== expectedHash) throw new Error('The recovery journal digest does not match.')
  let manifest
  try {
    manifest = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes))
  } catch {
    throw new Error('The recovery journal is not valid UTF-8 JSON.')
  }
  const floor = utc(manifest.backup_floor)
  const cutoff = utc(manifest.writes_stopped_at)
  const checkpoint = utc(manifest.archive_checkpoint)
  if (manifest.version !== 1 || floor.getTime() !== utc(expectedWindow.backupFloor).getTime() ||
      cutoff.getTime() !== utc(expectedWindow.writesStoppedAt).getTime() || cutoff < floor || checkpoint < cutoff ||
      checkpoint - floor > 90 * businessDay || !Array.isArray(manifest.events)) {
    throw new Error('The audit archive does not cover the required recovery window.')
  }
  const events = manifest.events.map(item => {
    const time = utc(item.occurred_at)
    const validEvent = item.event === 'publication' && isUuid(item.revision_id) && revocations.has(item.action) ||
      item.event === 'retention' && retentionActions.has(item.action)
    if (!validEvent || !isUuid(item.case_id) || time < floor || time > cutoff) {
      throw new Error('A recovery journal event is out of scope.')
    }
    return { ...item, time }
  })
  // In the same millisecond archive the private content, withdraw its public copy, then remove the case.
  events.sort((a, b) => a.time - b.time || (replayOrder[a.action] ?? 1) - (replayOrder[b.action] ?? 1))
  return { digest, events }
}

async function revokePublication(client, event) {
  const hidden = event.action === 'hidden' || event.action === 'moderation_hidden'
  await client.query(`
    WITH revoked AS (
      UPDATE publication_state SET status=$3,version=version+1,published_at=NULL
      WHERE case_id=$1 AND revision_id=$2 AND status IN ('awaiting_consent','published')
      RETURNING case_id,revision_id
    )
    INSERT INTO publication_event (case_id,revision_id,action,happened_at)
    SELECT case_id,revision_id,$4,$5 FROM revoked
  `, [event.case_id, event.revision_id, hidden ? 'moderation_hidden' : 'withdrawn', event.action, event.time])
}

async function restorePrivateDeletion(client, event) {
  const room = await one(client, 'SELECT id,phase,created_at,deadline_at FROM debate_case WHERE id=$1 FOR UPDATE', [event.case_id])
  if (room) {
    const due = room.phase === 'preparing' && event.time - room.created_at >= businessDay ||
      room.phase === 'closed' && event.time - room.deadline_at >= 30 * businessDay
    const { protectedCase } = await one(client, `
      SELECT (EXISTS (SELECT 1 FROM publication_state WHERE case_id=$1 AND status='published')
       OR EXISTS (SELECT 1 FROM report WHERE case_id=$1)) AS "protectedCase"
    `, [event.case_id])
    if (!due || protectedCase) throw new Error('A recorded deletion conflicts with the restored case.')
    await client.query('DELETE FROM debate_case WHERE id=$1', [event.case_id])
  }
  await client.query('INSERT INTO case_retention_event (case_id,deleted_at) VALUES ($1,$2) ' +
    'ON CONFLICT (case_id) DO NOTHING', [event.case_id, event.time])
}

export async function replayRecoveryJournal(db, bytes, expectedHash, expectedWindow) {
  const { digest, events } = verifyJournal(bytes, expectedHash, expectedWindow)
  return db.transaction(async client => {
    const current = await one(client, 'SELECT journal_sha256 FROM database_recovery WHERE singleton FOR UPDATE')
    if (!current || current.journal_sha256 && current.journal_sha256 !== digest) {
      throw new Error('Place the isolated database in recovery before replay.')
    }
    if (current.journal_sha256 === digest) return { replayed: 0, alreadyVerified: true }
    for (const event of events) {
      if (event.event === 'publication') await revokePublication(client, event)
      else if (event.action === 'private_case_deleted') await restorePrivateDeletion(client, event)
      else if (!await redactPublishedCase(client, event.case_id, event.time.getTime())) {
        throw new Error('A published redaction conflicts with the restored case or its withdrawal rights.')
      }
    }
    await client.query('UPDATE database_recovery SET journal_sha256=$1 WHERE singleton', [digest])
    return { replayed: events.length, alreadyVerified: false }
  })
}
