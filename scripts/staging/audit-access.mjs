export function restrictAuditRole(client) {
  return client.query(`
    REVOKE ALL ON moderation_action, publication_event FROM ajstage_audit;
    REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON moderation_action, publication_event FROM ajstage_worker, ajstage_reconciliation;
    REVOKE UPDATE, DELETE, TRUNCATE ON moderation_action, publication_event FROM ajstage_web;
    REVOKE ALL ON audit_lifecycle_event FROM PUBLIC, ajstage_web, ajstage_worker, ajstage_reconciliation, ajstage_audit;
    GRANT SELECT ON audit_lifecycle_event TO ajstage_audit;
  `)
}

export async function readAuditLifecycle(client) {
  const cursor = await client.query('SELECT item FROM audit_lifecycle_event')
  return cursor.rows.map(({ item }) => item)
}
