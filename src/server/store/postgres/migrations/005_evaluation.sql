CREATE TABLE close_snapshot (
  id uuid PRIMARY KEY,
  case_id uuid NOT NULL UNIQUE REFERENCES debate_case(id) ON DELETE CASCADE,
  revision integer NOT NULL,
  last_seq integer NOT NULL,
  deadline_at timestamptz NOT NULL,
  closed_at timestamptz NOT NULL,
  data jsonb NOT NULL
);
CREATE TABLE evaluation_job (
  case_id uuid PRIMARY KEY REFERENCES debate_case(id) ON DELETE CASCADE,
  close_id uuid NOT NULL UNIQUE REFERENCES close_snapshot(id),
  attempt integer NOT NULL DEFAULT 1 CHECK (attempt BETWEEN 1 AND 2),
  slots integer NOT NULL DEFAULT 0 CHECK (slots BETWEEN 0 AND 2),
  status text NOT NULL DEFAULT 'queued' CHECK (status IN ('queued','running','completed','failed','budget_limited')),
  reason_code text,
  can_retry boolean NOT NULL DEFAULT false,
  processing_until timestamptz,
  lease_token uuid,
  lease_until timestamptz,
  verdict jsonb
);
CREATE INDEX evaluation_claim ON evaluation_job (status,lease_until);
CREATE TABLE provisional_slot (
  case_id uuid NOT NULL REFERENCES debate_case(id) ON DELETE CASCADE,
  position integer NOT NULL CHECK (position BETWEEN 1 AND 3),
  through_seq integer NOT NULL,
  lease_until timestamptz NOT NULL,
  PRIMARY KEY (case_id,position)
);
