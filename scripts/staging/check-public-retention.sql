BEGIN READ ONLY;
SET LOCAL statement_timeout = '10s';
SELECT to_regclass('publication_withdrawal_key') IS NOT NULL AS has_withdrawal_keys \gset
\if :has_withdrawal_keys
WITH due AS (
  SELECT c.id FROM debate_case c JOIN publication_state p ON p.case_id=c.id
  WHERE c.phase='closed' AND c.deadline_at <= now() - interval '720 hours' AND p.status='published'
    AND c.private_purged_at IS NULL
)
SELECT json_build_object(
  'staging_retention_read_only',true,
  'expired_public_with_private_data',count(*),
  'awaiting_saved_codes',count(*) FILTER (WHERE (SELECT count(*) FROM publication_withdrawal_key k
    WHERE k.case_id=due.id AND k.confirmed_hash IS NOT NULL)<2),
  'without_active_participant_session',count(*) FILTER (WHERE NOT EXISTS (
    SELECT 1 FROM participant s JOIN browser_session b ON b.id=s.session_id
    WHERE s.case_id=due.id AND b.expires_at>now()))
) FROM due;
\else
WITH due AS (
  SELECT c.id FROM debate_case c JOIN publication_state p ON p.case_id=c.id
  WHERE c.phase='closed' AND c.deadline_at <= now() - interval '720 hours' AND p.status='published'
)
SELECT json_build_object(
  'staging_retention_read_only',true,
  'expired_public_with_private_data',count(*),
  'awaiting_saved_codes',count(*),
  'without_active_participant_session',count(*) FILTER (WHERE NOT EXISTS (
    SELECT 1 FROM participant s JOIN browser_session b ON b.id=s.session_id
    WHERE s.case_id=due.id AND b.expires_at>now()))
) FROM due;
\endif
ROLLBACK;
