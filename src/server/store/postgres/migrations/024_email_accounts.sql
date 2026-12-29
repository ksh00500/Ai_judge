-- Keep the Google subject unchanged for existing members and optional for new email accounts.
ALTER TABLE member_account ALTER COLUMN google_sub_hash DROP NOT NULL;
ALTER TABLE member_session ADD COLUMN via_email boolean NOT NULL DEFAULT false;

CREATE TABLE member_email (
  account_id text PRIMARY KEY REFERENCES member_account(id) ON DELETE CASCADE,
  email_hash text UNIQUE NOT NULL CHECK (email_hash ~ '^[0-9a-f]{64}$'),
  password_salt text NOT NULL CHECK (password_salt ~ '^[0-9a-f]{32}$'),
  password_hash text NOT NULL CHECK (password_hash ~ '^[0-9a-f]{64}$')
);

CREATE TABLE member_email_challenge (
  email_hash text NOT NULL CHECK (email_hash ~ '^[0-9a-f]{64}$'),
  purpose text NOT NULL CHECK (purpose IN ('signup','login','reset','link')),
  link_session text REFERENCES member_session(id) ON DELETE CASCADE,
  nonce text NOT NULL CHECK (nonce ~ '^[0-9a-f]{32}$'),
  proof text NOT NULL CHECK (proof ~ '^[0-9a-f]{64}$'),
  attempts smallint NOT NULL DEFAULT 0 CHECK (attempts BETWEEN 0 AND 5),
  delivered boolean NOT NULL DEFAULT false,
  expires_at timestamptz NOT NULL,
  PRIMARY KEY(email_hash,purpose),
  CHECK ((purpose='link')=(link_session IS NOT NULL))
);
CREATE INDEX member_email_challenge_expiry ON member_email_challenge(expires_at);
CREATE INDEX member_email_challenge_session ON member_email_challenge(link_session) WHERE link_session IS NOT NULL;

-- Cooldowns and password failures survive a consumed, superseded or failed challenge.
CREATE TABLE member_email_limit (
  bucket text PRIMARY KEY CHECK (bucket ~ '^[0-9a-f]{64}$'),
  hits integer NOT NULL CHECK (hits>0),
  expires_at timestamptz NOT NULL
);
CREATE INDEX member_email_limit_expiry ON member_email_limit(expires_at);

-- The owner-only view never exposes either sign-in identifier to the ticket worker.
-- Keep the original Google fingerprint and give email its own namespace.
CREATE VIEW member_benefit_identity (id, fingerprint_source) AS
  SELECT id,google_sub_hash FROM member_account WHERE google_sub_hash IS NOT NULL
  UNION ALL
  SELECT account_id,'email:' || email_hash FROM member_email;

CREATE OR REPLACE FUNCTION benefit_used(member_id text, purpose text, instant timestamptz)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog
BEGIN ATOMIC
  SELECT EXISTS (
    SELECT 1 FROM member_benefit_identity m JOIN benefit_guard g
      ON g.fingerprint=sha256(convert_to(m.fingerprint_source || ':' || purpose,'UTF8'))
    WHERE m.id=member_id AND g.expires_at>instant
  );
END;
REVOKE ALL ON FUNCTION benefit_used(text,text,timestamptz) FROM PUBLIC;

-- Caller holds the member lock through session recheck, occupancy check and removal.
-- Bind all objects at migration time, never resolve them using a caller's search path.
CREATE OR REPLACE FUNCTION withdraw_member(member_id text, instant timestamptz)
RETURNS void LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog
BEGIN ATOMIC
  INSERT INTO benefit_guard
    SELECT sha256(convert_to(m.fingerprint_source || ':daily','UTF8')),
      (date_trunc('day',instant AT TIME ZONE 'Asia/Seoul') + interval '1 day') AT TIME ZONE 'Asia/Seoul'
    FROM member_benefit_identity m CROSS JOIN LATERAL ticket_balance(m.id,instant) b
    WHERE m.id=member_id AND b.free=0
    ON CONFLICT (fingerprint) DO UPDATE SET expires_at=greatest(benefit_guard.expires_at,excluded.expires_at);
  INSERT INTO benefit_guard
    SELECT sha256(convert_to(m.fingerprint_source || ':' || c.id::text,'UTF8')),c.expires_at
    FROM member_benefit_identity m JOIN ticket_entry t ON t.account_id=m.id
    JOIN coupon_campaign c ON c.id=t.campaign_id
    WHERE m.id=member_id AND c.expires_at>instant AND c.stopped_at IS NULL
    ON CONFLICT DO NOTHING;
  DELETE FROM ticket_entry WHERE account_id=member_id AND kind<>'coupon';
  UPDATE ticket_entry SET account_id=NULL WHERE account_id=member_id;
  UPDATE member_audit SET subject_id=NULL,name='탈퇴 회원',reason='탈퇴로 삭제',request_id=NULL
    WHERE subject_id=member_id;
  UPDATE member_audit SET actor_id=NULL,reason='탈퇴로 삭제',request_id=NULL WHERE actor_id=member_id;
  DELETE FROM publication_consent consent USING publication_state s, participant p
    WHERE s.status='awaiting_consent' AND s.case_id=p.case_id AND p.session_id=member_id
      AND consent.revision_id=s.revision_id AND consent.side=p.side;
  DELETE FROM member_email_challenge c USING member_email e
    WHERE e.account_id=member_id AND c.email_hash=e.email_hash;
  DELETE FROM member_account WHERE id=member_id;
END;
REVOKE ALL ON FUNCTION withdraw_member(text,timestamptz) FROM PUBLIC;

CREATE OR REPLACE FUNCTION purge_member_records()
RETURNS void LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog
BEGIN ATOMIC
  DELETE FROM benefit_guard WHERE expires_at<=now();
  DELETE FROM member_audit WHERE at<=now()-interval '90 days';
  DELETE FROM member_session WHERE expires_at<=now();
  DELETE FROM member_login_attempt WHERE expires_at<=now();
  DELETE FROM member_email_challenge WHERE expires_at<=now();
  DELETE FROM member_email_limit WHERE expires_at<=now();
END;
REVOKE ALL ON FUNCTION purge_member_records() FROM PUBLIC;
