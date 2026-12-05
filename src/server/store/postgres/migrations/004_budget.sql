CREATE TABLE ai_project_budget (
  project text PRIMARY KEY,
  halted boolean NOT NULL DEFAULT false
);
CREATE TABLE ai_call_ledger (
  id uuid PRIMARY KEY,
  project text NOT NULL REFERENCES ai_project_budget(project),
  case_id uuid NOT NULL REFERENCES debate_case(id) ON DELETE CASCADE,
  mode text NOT NULL CHECK (mode IN ('provisional','final')),
  model text NOT NULL,
  profile text NOT NULL,
  reserved bigint NOT NULL CHECK (reserved >= 0),
  actual bigint CHECK (actual >= 0),
  status text NOT NULL DEFAULT 'reserved' CHECK (status IN ('reserved','sent','uncertain','settled','released')),
  reserved_at timestamptz NOT NULL,
  request_id text,
  input_tokens integer,
  output_tokens integer
);
CREATE INDEX ai_ledger_by_project ON ai_call_ledger (project,reserved_at);
CREATE INDEX ai_ledger_by_case ON ai_call_ledger (case_id);
