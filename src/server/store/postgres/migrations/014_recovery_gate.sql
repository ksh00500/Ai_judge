CREATE TABLE database_recovery (
  singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
  journal_sha256 text CHECK (journal_sha256 IS NULL OR journal_sha256 ~ '^[a-f0-9]{64}$')
);
