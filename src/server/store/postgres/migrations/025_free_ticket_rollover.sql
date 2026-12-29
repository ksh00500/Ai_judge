-- A same-day rejoin after spending the last free ticket starts at zero.
-- Remember only that fact, so expiry of the daily guard cannot grant a second
-- ticket at the next midnight. The flag disappears with the new account.
ALTER TABLE member_account ADD COLUMN deferred_free_start boolean NOT NULL DEFAULT false;
UPDATE member_account m SET deferred_free_start=true
  WHERE benefit_used(m.id,'daily',m.created_at) AND NOT EXISTS (
    SELECT 1 FROM ticket_entry t WHERE t.account_id=m.id AND t.daily
      AND (t.at AT TIME ZONE 'Asia/Seoul')::date=(m.created_at AT TIME ZONE 'Asia/Seoul')::date
  );

CREATE OR REPLACE FUNCTION mark_deferred_free_start()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE
  member_id text;
BEGIN
  IF TG_TABLE_NAME='member_email' THEN
    member_id := NEW.account_id;
  ELSE
    member_id := NEW.id;
  END IF;
  -- Linking an email to an existing Google account is not a new signup.
  -- Resolve both names in the trigger's schema, never on the caller's search path.
  EXECUTE format('UPDATE %1$I.member_account SET deferred_free_start=true
    WHERE id=$1 AND ($2 OR google_sub_hash IS NULL)
      AND %1$I.benefit_used(id,''daily'',created_at)', TG_TABLE_SCHEMA)
    USING member_id, TG_TABLE_NAME='member_account';
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION mark_deferred_free_start() FROM PUBLIC;
CREATE TRIGGER google_free_start AFTER INSERT ON member_account
  FOR EACH ROW WHEN (NEW.google_sub_hash IS NOT NULL) EXECUTE FUNCTION mark_deferred_free_start();
CREATE TRIGGER email_free_start AFTER INSERT ON member_email
  FOR EACH ROW EXECUTE FUNCTION mark_deferred_free_start();

-- Apply the daily cap BEFORE each day's spending. Starting at signup, add
-- one per KST midnight plus all net daily movements. Each day on which a
-- debit occurred also bounds today's result: at most three that morning,
-- plus subsequent midnights and movements from that day onwards. The tightest
-- bound wins. No need to create entries or enumerate idle days.
CREATE OR REPLACE FUNCTION ticket_balance(member_id text, as_of timestamptz)
RETURNS TABLE(free integer, extra integer)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog
BEGIN ATOMIC
  WITH calendar AS (
    SELECT (as_of AT TIME ZONE 'Asia/Seoul')::date AS today,
      (created_at AT TIME ZONE 'Asia/Seoul')::date AS joined,
      CASE WHEN deferred_free_start THEN 0 ELSE 1 END AS initial
    FROM member_account WHERE id=member_id
  ), activity AS (
    SELECT (at AT TIME ZONE 'Asia/Seoul')::date AS played,
      sum(amount) FILTER (WHERE daily) AS net,
      sum(amount) FILTER (WHERE NOT daily) AS extras
    FROM ticket_entry WHERE account_id=member_id GROUP BY 1
  ), movements AS (
    SELECT played,net,extras,sum(net) OVER (ORDER BY played DESC) AS net_since
    FROM activity CROSS JOIN calendar WHERE played<=today
  )
  -- Only a rejoin at account creation can defer the first ticket. Connecting
  -- another login later must never freeze tickets earned on the existing account.
  SELECT greatest(0,least(3,
      initial + greatest(0,today-joined) + coalesce(sum(net),0),
      min(3 + (today-played) + net_since)))::integer,
    coalesce(sum(extras),0)::integer
  FROM calendar LEFT JOIN movements ON true GROUP BY today,joined,initial;
END;
REVOKE ALL ON FUNCTION ticket_balance(text,timestamptz) FROM PUBLIC;
