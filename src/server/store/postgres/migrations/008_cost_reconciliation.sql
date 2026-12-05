ALTER TABLE ai_call_ledger ADD COLUMN client_request_id uuid;

CREATE TABLE ai_cost_reconciliation (
  call_id uuid PRIMARY KEY REFERENCES ai_call_ledger(id) ON DELETE CASCADE,
  evidence_ref text UNIQUE NOT NULL,
  matched_by text NOT NULL CHECK (matched_by IN ('client_request_id','request_id')),
  request_ref text NOT NULL,
  operator_id text NOT NULL,
  charge_date date NOT NULL,
  charged_nanos bigint NOT NULL CHECK (charged_nanos >= 0),
  reconciled_at timestamptz NOT NULL
);
