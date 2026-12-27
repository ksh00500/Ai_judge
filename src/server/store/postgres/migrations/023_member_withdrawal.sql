-- A benefit marker never contains a previous member ID or the login hash itself.
CREATE TABLE benefit_guard (
  fingerprint bytea PRIMARY KEY,
  expires_at timestamptz NOT NULL
);
CREATE INDEX benefit_expiry ON benefit_guard(expires_at);
CREATE INDEX member_audit_expiry ON member_audit(at);
ALTER TABLE ticket_entry ALTER COLUMN account_id DROP NOT NULL,
  ADD CONSTRAINT detached_coupon_only CHECK (account_id IS NOT NULL OR kind='coupon');
ALTER TABLE member_audit ALTER COLUMN actor_id DROP NOT NULL;

CREATE FUNCTION benefit_used(member_id text, purpose text, instant timestamptz)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog
BEGIN ATOMIC
  SELECT EXISTS (
    SELECT 1 FROM member_account m JOIN benefit_guard g
      ON g.fingerprint=sha256(convert_to(m.google_sub_hash || ':' || purpose,'UTF8'))
    WHERE m.id=member_id AND g.expires_at>instant
  );
END;
REVOKE ALL ON FUNCTION benefit_used(text,text,timestamptz) FROM PUBLIC;

CREATE OR REPLACE FUNCTION ticket_balance(member_id text, as_of timestamptz)
RETURNS TABLE(free integer, extra integer)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog
BEGIN ATOMIC
  SELECT CASE WHEN benefit_used(member_id,'daily',as_of) THEN 0 ELSE
    1 + coalesce(sum(amount) FILTER (WHERE daily AND
      (at AT TIME ZONE 'Asia/Seoul')::date=(as_of AT TIME ZONE 'Asia/Seoul')::date),0)::integer END,
    coalesce(sum(amount) FILTER (WHERE NOT daily),0)::integer
  FROM ticket_entry WHERE account_id=member_id;
END;
REVOKE ALL ON FUNCTION ticket_balance(text,timestamptz) FROM PUBLIC;

-- Caller holds the member lock through session recheck, occupancy check and removal.
-- Bind all objects at migration time, never resolve them using a caller's search path.
CREATE FUNCTION withdraw_member(member_id text, instant timestamptz)
RETURNS void LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog
BEGIN ATOMIC
  INSERT INTO benefit_guard
    SELECT sha256(convert_to(m.google_sub_hash || ':daily','UTF8')),
      (date_trunc('day',instant AT TIME ZONE 'Asia/Seoul') + interval '1 day') AT TIME ZONE 'Asia/Seoul'
    FROM member_account m CROSS JOIN LATERAL ticket_balance(m.id,instant) b
    WHERE m.id=member_id AND b.free=0
    ON CONFLICT (fingerprint) DO UPDATE SET expires_at=greatest(benefit_guard.expires_at,excluded.expires_at);
  INSERT INTO benefit_guard
    SELECT sha256(convert_to(m.google_sub_hash || ':' || c.id::text,'UTF8')),c.expires_at
    FROM member_account m JOIN ticket_entry t ON t.account_id=m.id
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
  DELETE FROM member_account WHERE id=member_id;
END;
REVOKE ALL ON FUNCTION withdraw_member(text,timestamptz) FROM PUBLIC;

CREATE FUNCTION purge_member_records()
RETURNS void LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog
BEGIN ATOMIC
  DELETE FROM benefit_guard WHERE expires_at<=now();
  DELETE FROM member_audit WHERE at<=now()-interval '90 days';
  DELETE FROM member_session WHERE expires_at<=now();
  DELETE FROM member_login_attempt WHERE expires_at<=now();
END;
REVOKE ALL ON FUNCTION purge_member_records() FROM PUBLIC;
