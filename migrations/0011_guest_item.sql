-- One file a phone added to a live session (Add a File). guest_file stays for the single-file drop until it is
-- contracted away; both tables count against the guest budget. The row exists from create (bytes reserved, sha256 empty)
-- until the file is deleted (deleted_at); r2_key is under g/, so the bucket's 1-day lifecycle rule backs every delete.
-- Rows are deleted 30 days after deleted_at. Additive only (ADR 0012).
CREATE TABLE IF NOT EXISTS guest_item (
  id TEXT PRIMARY KEY, session_id TEXT NOT NULL, r2_key TEXT NOT NULL, bytes INTEGER NOT NULL,
  type TEXT NOT NULL, sha256 TEXT NOT NULL, name TEXT NOT NULL, created_at INTEGER NOT NULL, deleted_at INTEGER);
CREATE INDEX IF NOT EXISTS idx_guest_item_session ON guest_item(session_id) WHERE deleted_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_guest_item_live ON guest_item(created_at, bytes) WHERE deleted_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_guest_item_deleted ON guest_item(deleted_at) WHERE deleted_at IS NOT NULL;
