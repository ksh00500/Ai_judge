CREATE TABLE debate_message (
  case_id uuid NOT NULL REFERENCES debate_case(id) ON DELETE CASCADE,
  seq integer NOT NULL,
  event_id integer NOT NULL,
  author_side text NOT NULL CHECK (author_side IN ('A','B')),
  client_message_id uuid NOT NULL,
  text text NOT NULL,
  accepted_at timestamptz NOT NULL,
  PRIMARY KEY (case_id,seq),
  UNIQUE (case_id,author_side,client_message_id)
);
CREATE TABLE case_event (
  case_id uuid NOT NULL REFERENCES debate_case(id) ON DELETE CASCADE,
  event_id integer NOT NULL,
  name text NOT NULL,
  data jsonb NOT NULL,
  occurred_at timestamptz NOT NULL,
  PRIMARY KEY (case_id,event_id)
);
