CREATE TABLE browser_session (
  id text PRIMARY KEY,
  expires_at timestamptz NOT NULL
);
CREATE TABLE debate_case (
  id uuid PRIMARY KEY,
  owner_id text NOT NULL,
  create_id uuid NOT NULL,
  create_title text NOT NULL,
  phase text NOT NULL DEFAULT 'preparing' CHECK (phase IN ('preparing','live','closed')),
  created_at timestamptz NOT NULL,
  started_at timestamptz,
  deadline_at timestamptz,
  revision integer NOT NULL DEFAULT 1,
  last_seq integer NOT NULL DEFAULT 0,
  last_event integer NOT NULL DEFAULT 0,
  provisional jsonb,
  UNIQUE (owner_id, create_id),
  CHECK ((phase = 'preparing' AND started_at IS NULL AND deadline_at IS NULL)
    OR (phase <> 'preparing' AND deadline_at = started_at + interval '30 seconds'))
);
CREATE INDEX debate_live_due ON debate_case (deadline_at) WHERE phase = 'live';
