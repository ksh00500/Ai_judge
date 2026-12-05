CREATE TABLE publication_revision (
  id uuid PRIMARY KEY,
  case_id uuid NOT NULL REFERENCES debate_case(id) ON DELETE CASCADE,
  public_id uuid NOT NULL UNIQUE,
  request_id uuid NOT NULL,
  preview jsonb NOT NULL,
  created_at timestamptz NOT NULL,
  UNIQUE (case_id,request_id)
);
CREATE TABLE publication_state (
  case_id uuid PRIMARY KEY REFERENCES debate_case(id) ON DELETE CASCADE,
  revision_id uuid NOT NULL REFERENCES publication_revision(id),
  status text NOT NULL CHECK (status IN ('awaiting_consent','published','withdrawn','moderation_hidden')),
  version integer NOT NULL DEFAULT 1,
  published_at timestamptz
);
CREATE INDEX publication_listing ON publication_state (published_at DESC) WHERE status='published';
CREATE TABLE publication_consent (
  revision_id uuid NOT NULL REFERENCES publication_revision(id) ON DELETE CASCADE,
  side text NOT NULL CHECK (side IN ('A','B')),
  request_id uuid NOT NULL,
  confirmed_at timestamptz NOT NULL,
  PRIMARY KEY (revision_id,side)
);
CREATE TABLE publication_event (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  case_id uuid NOT NULL,
  revision_id uuid NOT NULL,
  action text NOT NULL,
  happened_at timestamptz NOT NULL
);
