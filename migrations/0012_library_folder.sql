-- Library folders: an adjacency list per user (parent_id NULL is the root). A trashed folder stamps its whole subtree
-- with the same trashed_at and purge_after; every row but the top one names that top folder in trashed_via, so the trash
-- lists one row for it and a restore brings the subtree back by that id. Additive only (ADR 0012): every existing file
-- keeps folder_id NULL, the root.
CREATE TABLE IF NOT EXISTS library_folder (
  id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES app_user(id) ON DELETE CASCADE,
  parent_id TEXT REFERENCES library_folder(id),
  name TEXT NOT NULL, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL,
  trashed_at INTEGER, trashed_via TEXT, purge_after INTEGER);
CREATE INDEX IF NOT EXISTS idx_folder_parent ON library_folder(user_id, parent_id, trashed_at);
CREATE INDEX IF NOT EXISTS idx_folder_purge ON library_folder(purge_after) WHERE purge_after IS NOT NULL;
ALTER TABLE library_file ADD COLUMN folder_id TEXT REFERENCES library_folder(id);
ALTER TABLE library_file ADD COLUMN trashed_via TEXT;
CREATE INDEX IF NOT EXISTS idx_lib_folder ON library_file(user_id, folder_id, trashed_at);
-- The folder a new upload settles into (NULL: the root); the settle checks it is still the owner's and not trashed.
ALTER TABLE upload ADD COLUMN folder_id TEXT;
