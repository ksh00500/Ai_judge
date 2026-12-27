export function grantRetentionAccess(client) {
  return client.query(`
    GRANT EXECUTE ON FUNCTION purge_member_records() TO ajstage_retention;
    GRANT SELECT (id, phase, created_at, deadline_at, private_purged_at), DELETE ON debate_case TO ajstage_retention;
    GRANT UPDATE (private_purged_at, create_title, owner_id, create_id, last_seq, last_event, provisional)
      ON debate_case TO ajstage_retention;
    GRANT SELECT (case_id, status, revision_id) ON publication_state TO ajstage_retention;
    GRANT SELECT (case_id, revision_id) ON report TO ajstage_retention;
    GRANT SELECT (case_id, status), DELETE ON evaluation_job TO ajstage_retention;
    GRANT SELECT (case_id), DELETE ON close_snapshot, debate_message, case_event, preparation_revision,
      participant_invite, participant, provisional_slot, recovery_code, recovery_grant TO ajstage_retention;
    GRANT SELECT (case_id, confirmed_hash), UPDATE (pending_hash, pending_until)
      ON publication_withdrawal_key TO ajstage_retention;
    GRANT SELECT (id, case_id, preview), DELETE, UPDATE (preview) ON publication_revision TO ajstage_retention;
    GRANT SELECT (revision_id), DELETE ON publication_consent TO ajstage_retention;
    GRANT SELECT (case_id), INSERT ON case_retention_event TO ajstage_retention;
    GRANT SELECT (journal_sha256) ON database_recovery TO ajstage_retention;
  `)
}
