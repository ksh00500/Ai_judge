CREATE TABLE participant (
  case_id uuid NOT NULL REFERENCES debate_case(id) ON DELETE CASCADE,
  side text NOT NULL CHECK (side IN ('A','B')),
  session_id text NOT NULL,
  PRIMARY KEY (case_id, side),
  UNIQUE (case_id, session_id)
);
CREATE TABLE participant_invite (
  case_id uuid PRIMARY KEY REFERENCES debate_case(id) ON DELETE CASCADE,
  token_hash text NOT NULL UNIQUE,
  expires_at timestamptz NOT NULL,
  consumed_at timestamptz
);
CREATE TABLE preparation_revision (
  case_id uuid NOT NULL REFERENCES debate_case(id) ON DELETE CASCADE,
  revision integer NOT NULL,
  data jsonb NOT NULL,
  PRIMARY KEY (case_id, revision)
);
