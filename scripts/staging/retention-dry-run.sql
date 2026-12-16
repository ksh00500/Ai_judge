BEGIN READ ONLY;
SET LOCAL statement_timeout = '10s';

SELECT to_regclass('case_retention_event') IS NOT NULL AS has_retention_events \gset
\if :has_retention_events
SELECT count(*) AS recorded_private_deletions FROM case_retention_event \gset
\else
\set recorded_private_deletions NULL
\endif

WITH cutoff AS (
  SELECT :'as_of'::timestamptz AS as_of,
         make_interval(hours => :'unstarted_hours'::integer) AS unstarted,
         make_interval(days => :'private_days'::integer) AS private_case,
         make_interval(days => :'audit_days'::integer) AS audit_age
)
SELECT json_build_object(
  'staging_private_retention_read_only', true,
  'private_deletion_events_recorded', :recorded_private_deletions,
  'unstarted_rooms_due',
    (SELECT count(*) FROM debate_case, cutoff
     WHERE phase = 'preparing' AND created_at <= as_of - unstarted),
  'closed_private_cases_due',
    (SELECT count(*) FROM debate_case, cutoff
     WHERE phase = 'closed' AND deadline_at <= as_of - private_case),
  'due_private_cases_with_published_copy_to_preserve',
    (SELECT count(*) FROM debate_case AS c
     JOIN publication_state AS p ON p.case_id = c.id CROSS JOIN cutoff
     WHERE c.phase = 'closed' AND c.deadline_at <= as_of - private_case
       AND p.status = 'published'),
  'due_private_cases_with_report_history',
    (SELECT count(*) FROM debate_case AS c, cutoff
     WHERE c.phase = 'closed' AND c.deadline_at <= as_of - private_case
       AND EXISTS (SELECT 1 FROM report r WHERE r.case_id=c.id)),
  'due_private_cases_with_pending_evaluation',
    (SELECT count(*) FROM debate_case AS c, cutoff
     WHERE c.phase = 'closed' AND c.deadline_at <= as_of - private_case
       AND EXISTS (SELECT 1 FROM evaluation_job j WHERE j.case_id=c.id AND j.status IN ('queued','running'))),
  'eligible_case_deletions',
    (SELECT count(*) FROM debate_case AS c, cutoff
     WHERE ((c.phase='preparing' AND c.created_at <= as_of-unstarted)
         OR (c.phase='closed' AND c.deadline_at <= as_of-private_case))
       AND NOT EXISTS (SELECT 1 FROM publication_state p WHERE p.case_id=c.id AND p.status='published')
       AND NOT EXISTS (SELECT 1 FROM report r WHERE r.case_id=c.id)
       AND NOT EXISTS (SELECT 1 FROM evaluation_job j WHERE j.case_id=c.id AND j.status IN ('queued','running'))),
  'publication_events_due',
    (SELECT count(*) FROM publication_event, cutoff WHERE happened_at <= as_of - audit_age),
  'moderation_audits_due',
    (SELECT count(*) FROM moderation_action, cutoff WHERE resolved_at <= as_of - audit_age)
);

ROLLBACK;
