CREATE OR REPLACE VIEW audit_lifecycle_event WITH (security_barrier = true) AS
SELECT happened_at AS occurred_at,
       json_build_object('event','publication', 'occurred_at',happened_at,
         'case_id',case_id, 'revision_id',revision_id, 'action',action) AS item
  FROM publication_event
 WHERE happened_at >= now() - interval '90 days'
   AND action IN ('published','withdrawn','hidden','moderation_hidden','superseded')
UNION ALL
SELECT resolved_at AS occurred_at,
       json_build_object('event','moderation', 'occurred_at',resolved_at,
         'report_id',report_id, 'request_id',request_id, 'action',action) AS item
  FROM moderation_action
 WHERE resolved_at >= now() - interval '90 days'
UNION ALL
SELECT deleted_at AS occurred_at,
       json_build_object('event','retention', 'occurred_at',deleted_at,
         'case_id',case_id, 'action','private_case_deleted') AS item
  FROM case_retention_event
 WHERE deleted_at >= now() - interval '90 days'
UNION ALL
SELECT private_purged_at AS occurred_at,
       json_build_object('event','retention', 'occurred_at',private_purged_at,
         'case_id',id, 'action','published_private_deleted') AS item
  FROM debate_case
 WHERE private_purged_at >= now() - interval '90 days';
