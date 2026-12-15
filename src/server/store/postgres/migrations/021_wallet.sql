-- The issued strings never enter the database. A shared code still has one
-- campaign-wide redemption per member, as does a batch of single-use codes.
CREATE TABLE coupon_campaign (
  id uuid PRIMARY KEY,
  name text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 60),
  kind text NOT NULL CHECK (kind IN ('shared','individual')),
  tickets integer NOT NULL CHECK (tickets BETWEEN 1 AND 100),
  capacity integer NOT NULL CHECK (capacity BETWEEN 1 AND 1000),
  starts_at timestamptz NOT NULL,
  expires_at timestamptz NOT NULL CHECK (expires_at>starts_at),
  created_at timestamptz NOT NULL,
  stopped_at timestamptz
);

CREATE TABLE coupon_code (
  code_hash text PRIMARY KEY CHECK (code_hash ~ '^[0-9a-f]{64}$'),
  campaign_id uuid NOT NULL REFERENCES coupon_campaign(id),
  UNIQUE (campaign_id,code_hash)
);

-- Keep amounts after room retention. Never persist room titles or opinions here.
CREATE TABLE ticket_entry (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id text NOT NULL REFERENCES member_account(id),
  kind text NOT NULL CHECK (kind IN ('free','extra','refund','coupon','adjust')),
  amount integer NOT NULL CHECK (amount BETWEEN -100 AND 100 AND amount<>0),
  daily boolean NOT NULL DEFAULT false,
  at timestamptz NOT NULL,
  case_id uuid,
  campaign_id uuid,
  code_hash text,
  single_use boolean NOT NULL DEFAULT false,
  CHECK ((kind='coupon')=(campaign_id IS NOT NULL) AND (kind='coupon')=(code_hash IS NOT NULL)),
  CHECK ((kind IN ('free','extra','refund'))=(case_id IS NOT NULL)),
  CHECK ((kind='free' AND daily AND amount=-1) OR (kind='extra' AND NOT daily AND amount=-1)
    OR (kind='refund' AND amount=1) OR (kind='coupon' AND NOT daily AND amount>0)
    OR (kind='adjust' AND NOT daily)),
  FOREIGN KEY (campaign_id,code_hash) REFERENCES coupon_code(campaign_id,code_hash)
);
CREATE INDEX ticket_history ON ticket_entry(account_id,at DESC);
CREATE UNIQUE INDEX ticket_debit ON ticket_entry(case_id,account_id) WHERE kind IN ('free','extra');
CREATE UNIQUE INDEX ticket_refund ON ticket_entry(case_id,account_id) WHERE kind='refund';
CREATE UNIQUE INDEX campaign_once ON ticket_entry(campaign_id,account_id) WHERE kind='coupon';
CREATE UNIQUE INDEX coupon_once ON ticket_entry(code_hash) WHERE single_use;

-- The one free play is derived, not deposited by a midnight cron. A refund
-- tomorrow is an extra ticket, not a second free allocation for tomorrow.
CREATE FUNCTION ticket_balance(member_id text, as_of timestamptz)
RETURNS TABLE(free integer, extra integer)
LANGUAGE sql STABLE AS $$
  SELECT 1 + coalesce(sum(amount) FILTER (WHERE daily AND
      (at AT TIME ZONE 'Asia/Seoul')::date=(as_of AT TIME ZONE 'Asia/Seoul')::date),0)::integer,
    coalesce(sum(amount) FILTER (WHERE NOT daily),0)::integer
  FROM ticket_entry WHERE account_id=member_id
$$;

CREATE TABLE member_audit (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  actor_id text NOT NULL REFERENCES member_account(id),
  action text NOT NULL,
  name text NOT NULL,
  reason text NOT NULL,
  at timestamptz NOT NULL,
  subject_id text,
  amount integer,
  before_value integer,
  after_value integer,
  request_id uuid,
  UNIQUE (actor_id,request_id)
);
CREATE INDEX member_audit_recent ON member_audit(at DESC);
