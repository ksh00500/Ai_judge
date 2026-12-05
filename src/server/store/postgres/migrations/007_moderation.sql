CREATE TABLE report (
  id uuid PRIMARY KEY,
  case_id uuid NOT NULL REFERENCES debate_case(id) ON DELETE CASCADE,
  public_id uuid NOT NULL REFERENCES publication_revision(public_id),
  revision_id uuid NOT NULL REFERENCES publication_revision(id),
  request_id uuid NOT NULL,
  category text NOT NULL CHECK (category IN ('privacy','abuse','other')),
  note text,
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','hidden','dismissed')),
  version integer NOT NULL DEFAULT 1,
  received_at timestamptz NOT NULL,
  UNIQUE (public_id,request_id)
);
CREATE TABLE moderation_action (
  report_id uuid NOT NULL REFERENCES report(id) ON DELETE CASCADE,
  request_id uuid NOT NULL,
  operator_ref text NOT NULL,
  action text NOT NULL CHECK (action IN ('hide','dismiss')),
  reason text NOT NULL,
  resolved_at timestamptz NOT NULL,
  result jsonb NOT NULL,
  PRIMARY KEY (report_id,request_id)
);
CREATE TABLE recovery_code (
  case_id uuid NOT NULL REFERENCES debate_case(id) ON DELETE CASCADE,
  side text NOT NULL CHECK (side IN ('A','B')),
  token_hash text NOT NULL UNIQUE,
  expires_at timestamptz NOT NULL,
  consumed_at timestamptz,
  PRIMARY KEY (case_id,side)
);
CREATE TABLE recovery_grant (
  token_hash text PRIMARY KEY,
  case_id uuid NOT NULL REFERENCES debate_case(id) ON DELETE CASCADE,
  side text NOT NULL CHECK (side IN ('A','B')),
  expires_at timestamptz NOT NULL
);
