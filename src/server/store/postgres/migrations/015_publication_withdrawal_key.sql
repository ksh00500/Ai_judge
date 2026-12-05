ALTER TABLE debate_case ADD COLUMN private_purged_at timestamptz;

CREATE TABLE publication_withdrawal_key (
  case_id uuid NOT NULL REFERENCES debate_case(id) ON DELETE CASCADE,
  side text NOT NULL CHECK (side IN ('A','B')),
  confirmed_hash text UNIQUE,
  pending_hash text UNIQUE,
  pending_until timestamptz,
  PRIMARY KEY (case_id,side),
  CHECK ((pending_hash IS NULL) = (pending_until IS NULL))
);
