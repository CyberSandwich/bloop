-- A pending hold whose copy keeps failing backs off instead of holding the head of the settle queue: next_at is the
-- earliest retry, attempts counts the failed copies. Expand only (ADR 0012).
ALTER TABLE hold ADD COLUMN attempts INTEGER NOT NULL DEFAULT 0;
ALTER TABLE hold ADD COLUMN next_at INTEGER NOT NULL DEFAULT 0;
