ALTER TABLE debate_case ADD COLUMN listed_publicly boolean NOT NULL DEFAULT false;

CREATE INDEX debate_public_waiting ON debate_case (created_at DESC, id DESC)
  WHERE listed_publicly AND phase='preparing';
