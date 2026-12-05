CREATE TABLE ai_participant_meter (
  call_id uuid NOT NULL,
  project text NOT NULL REFERENCES ai_project_budget(project),
  subject_hash text NOT NULL CHECK (subject_hash ~ '^[0-9a-f]{64}$'),
  ledger_id uuid REFERENCES ai_call_ledger(id) ON DELETE CASCADE,
  attempted_at timestamptz NOT NULL,
  input_tokens integer NOT NULL CHECK(input_tokens >= 0),
  output_tokens integer NOT NULL CHECK(output_tokens >= 0),
  PRIMARY KEY (call_id,subject_hash),
  CHECK (ledger_id IS NULL OR ledger_id=call_id)
);

CREATE INDEX ai_meter_by_participant ON ai_participant_meter (project,subject_hash,attempted_at);
CREATE INDEX ai_meter_by_date ON ai_participant_meter (project,attempted_at);

INSERT INTO ai_participant_meter
  (call_id,project,subject_hash,ledger_id,attempted_at,input_tokens,output_tokens)
SELECT l.id,l.project,encode(sha256(convert_to('judgefight-ai-v1:' || p.session_id,'UTF8')),'hex'),
       l.id,l.reserved_at,COALESCE(l.input_tokens,96000),
       COALESCE(l.output_tokens,CASE WHEN l.mode='provisional' THEN 512 ELSE 2000 END)
FROM ai_call_ledger l JOIN participant p ON p.case_id=l.case_id
WHERE l.status<>'released'
  AND (l.reserved_at >= now() - interval '30 days' OR l.status IN ('reserved','sent','uncertain'));
