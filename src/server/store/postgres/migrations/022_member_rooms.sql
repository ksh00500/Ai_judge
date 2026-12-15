CREATE TABLE member_room_code (
  case_id uuid PRIMARY KEY REFERENCES participant_invite(case_id) ON DELETE CASCADE,
  code_hash text NOT NULL UNIQUE
);
-- Use a pre-bound SQL body. The web role cannot delete live or closed cases.
CREATE FUNCTION leave_waiting_seat(room_id uuid, member_id text)
RETURNS void LANGUAGE sql SECURITY DEFINER SET search_path = pg_catalog
BEGIN ATOMIC
  DELETE FROM participant p USING debate_case c
    WHERE c.id=room_id AND c.phase='preparing' AND p.case_id=c.id
      AND p.side='B' AND p.session_id=member_id;
  DELETE FROM debate_case WHERE id=room_id AND phase='preparing' AND owner_id=member_id;
END;
REVOKE ALL ON FUNCTION leave_waiting_seat(uuid,text) FROM PUBLIC;
CREATE INDEX member_active_seat ON participant (session_id,case_id);
CREATE TABLE room_settings (
  singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
  paused boolean NOT NULL DEFAULT false
);
INSERT INTO room_settings DEFAULT VALUES;

-- Admission holds cover remaining calls. Actual/reserved calls are counted separately.
CREATE TABLE room_budget_hold (
  case_id uuid PRIMARY KEY REFERENCES debate_case(id) ON DELETE CASCADE,
  project text NOT NULL REFERENCES ai_project_budget(project),
  amount bigint NOT NULL CHECK (amount > 0)
);
CREATE INDEX room_budget_project ON room_budget_hold(project);
