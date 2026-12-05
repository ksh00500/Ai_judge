import { one } from '../../public-api/common.js'

const retentionAge = 30 * 86_400_000
const readyForArchiving = `
  c.private_purged_at IS NULL AND c.phase='closed' AND c.deadline_at<=$1 AND p.status='published'
  AND (SELECT count(*) FROM publication_withdrawal_key k WHERE k.case_id=c.id AND k.confirmed_hash IS NOT NULL)=2
  AND NOT EXISTS (SELECT 1 FROM evaluation_job j WHERE j.case_id=c.id AND j.status IN ('queued','running'))
`

export async function redactPublishedCase(client, caseId, now) {
  const room = await one(client, 'SELECT private_purged_at FROM debate_case WHERE id=$1 FOR UPDATE', [caseId])
  if (!room || room.private_purged_at) return true
  const current = await one(client, `
    UPDATE debate_case c SET private_purged_at=$2, create_title='보관 기간이 지난 사건',
      owner_id='archived:' || c.id::text, create_id=c.id, last_seq=0, last_event=0, provisional=NULL
    FROM publication_state p WHERE p.case_id=c.id AND c.id=$3 AND ${readyForArchiving}
    RETURNING p.revision_id
  `, [new Date(now - retentionAge), new Date(now), caseId])
  if (!current) return false

  for (const table of ['evaluation_job', 'close_snapshot', 'debate_message', 'case_event', 'preparation_revision',
    'participant_invite', 'participant', 'provisional_slot', 'recovery_code', 'recovery_grant']) {
    await client.query('DELETE FROM ' + table + ' WHERE case_id=$1', [caseId])
  }
  await client.query('UPDATE publication_withdrawal_key SET pending_hash=NULL,pending_until=NULL WHERE case_id=$1', [caseId])
  await client.query(`
    DELETE FROM publication_revision r WHERE r.case_id=$1 AND r.id<>$2
      AND NOT EXISTS (SELECT 1 FROM report WHERE revision_id=r.id)
  `, [caseId, current.revision_id])
  await client.query(`
    DELETE FROM publication_consent WHERE revision_id IN (SELECT id FROM publication_revision WHERE case_id=$1 AND id<>$2)
  `, [caseId, current.revision_id])
  await client.query("UPDATE publication_revision SET preview='{}' WHERE case_id=$1 AND id<>$2", [caseId, current.revision_id])
  await client.query(`
    UPDATE publication_revision r SET preview=jsonb_set(r.preview,'{excerpts}',COALESCE((
      SELECT jsonb_agg(entry - 'source_ref_id' ORDER BY ordinal)
      FROM jsonb_array_elements(r.preview->'excerpts') WITH ORDINALITY AS lines(entry,ordinal)
    ),'[]')) WHERE id=$1
  `, [current.revision_id])
  return true
}

export async function archiveDuePublishedCases(db) {
  return db.transaction(async client => {
    const now = await db.now(client)
    const { rows } = await client.query(`
      SELECT c.id FROM debate_case c JOIN publication_state p ON p.case_id=c.id
      WHERE ${readyForArchiving} ORDER BY c.deadline_at,c.id LIMIT 50 FOR UPDATE OF c SKIP LOCKED
    `, [new Date(now - retentionAge)])
    let archived = 0
    for (const { id } of rows) {
      if (await redactPublishedCase(client, id, now)) archived++
    }
    return archived
  })
}
