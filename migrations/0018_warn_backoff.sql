-- An address that takes no warning mail backs off instead of taking one of the daily 50 slots every run: warn_next_at is
-- the earliest retry, warn_attempts counts the failed sends. Expand only (ADR 0012).
ALTER TABLE app_user ADD COLUMN warn_attempts INTEGER NOT NULL DEFAULT 0;
ALTER TABLE app_user ADD COLUMN warn_next_at INTEGER NOT NULL DEFAULT 0;
