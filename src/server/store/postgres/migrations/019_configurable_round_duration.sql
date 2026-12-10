ALTER TABLE debate_case
  DROP CONSTRAINT debate_case_round_duration_check,
  ADD CONSTRAINT debate_case_round_duration_check
    CHECK ((phase = 'preparing' AND started_at IS NULL AND deadline_at IS NULL)
      OR (phase <> 'preparing' AND started_at IS NOT NULL AND deadline_at IS NOT NULL
        AND deadline_at - started_at IN (interval '30 seconds', interval '60 seconds',
          interval '120 seconds', interval '180 seconds', interval '240 seconds', interval '300 seconds')));
