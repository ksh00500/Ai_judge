CREATE TABLE member_account (
  id text PRIMARY KEY CHECK (id ~ '^[0-9a-f]{64}$'),
  nickname text NOT NULL CHECK (char_length(nickname) BETWEEN 1 AND 16),
  google_sub_hash text UNIQUE NOT NULL CHECK (google_sub_hash ~ '^[0-9a-f]{64}$'),
  created_at timestamptz NOT NULL DEFAULT now()
);

-- A seat belongs to the stable account, never to a particular sign-in token.
CREATE TABLE member_session (
  id text PRIMARY KEY,
  account_id text NOT NULL REFERENCES member_account(id) ON DELETE CASCADE,
  expires_at timestamptz NOT NULL
);
CREATE INDEX member_session_expiry ON member_session(expires_at);
CREATE INDEX member_session_owner ON member_session(account_id);

CREATE TABLE member_login_attempt (
  state_hash text PRIMARY KEY,
  verifier_hash text NOT NULL,
  expires_at timestamptz NOT NULL
);
CREATE INDEX member_login_expiry ON member_login_attempt(expires_at);
