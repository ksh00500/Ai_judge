const day = 86_400_000
const noRetentionHold = `
  NOT EXISTS (SELECT 1 FROM publication_state p WHERE p.case_id=c.id AND p.status='published')
  AND NOT EXISTS (SELECT 1 FROM report r WHERE r.case_id=c.id)
  AND NOT EXISTS (SELECT 1 FROM evaluation_job j WHERE j.case_id=c.id AND j.status IN ('queued','running'))
`

export async function purgeDuePrivateCases(db) {
  return db.transaction(async client => {
    const now = await db.now(client)
    const { rows } = await client.query(`
      SELECT c.id FROM debate_case c
      WHERE ((c.phase='preparing' AND c.created_at <= $1) OR (c.phase='closed' AND c.deadline_at <= $2))
        AND ${noRetentionHold}
      ORDER BY CASE WHEN c.phase='preparing' THEN c.created_at ELSE c.deadline_at END, c.id
      LIMIT 100 FOR UPDATE OF c SKIP LOCKED
    `, [new Date(now - day), new Date(now - 30 * day)])
    // Read protection rows again after acquiring the room locks used by publication and moderation.
    const { rows: [{ count }] } = await client.query(`
      WITH purged AS (
        DELETE FROM debate_case c WHERE c.id=ANY($1::uuid[]) AND ${noRetentionHold} RETURNING c.id
      ), recorded AS (
        INSERT INTO case_retention_event (case_id,deleted_at)
        SELECT id,$2 FROM purged
        ON CONFLICT (case_id) DO NOTHING
      )
      SELECT count(*)::integer FROM purged
    `, [rows.map(({ id }) => id), new Date(now)])
    return count
  })
}
