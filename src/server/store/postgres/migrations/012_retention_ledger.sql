-- Accounting records remain available for monthly limits and provider reconciliation.
ALTER TABLE ai_call_ledger ALTER COLUMN case_id DROP NOT NULL;
ALTER TABLE ai_call_ledger DROP CONSTRAINT ai_call_ledger_case_id_fkey;
ALTER TABLE ai_call_ledger ADD CONSTRAINT ai_call_ledger_case_id_fkey
  FOREIGN KEY (case_id) REFERENCES debate_case(id) ON DELETE SET NULL;

CREATE TABLE case_retention_event (
  case_id uuid PRIMARY KEY,
  deleted_at timestamptz NOT NULL
);

CREATE INDEX debate_preparing_retention ON debate_case (created_at, id) WHERE phase='preparing';
CREATE INDEX debate_closed_retention ON debate_case (deadline_at, id) WHERE phase='closed';
