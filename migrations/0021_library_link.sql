-- Library links: an address kept beside the files. A link sits in a folder like a file (folder_id NULL is the root) and
-- follows the trash the same way: a trashed folder stamps its links with its own trashed_at and purge_after, and
-- trashed_via names the top folder. icon_key and pic_key name the fetched icon and picture in the library bucket
-- (u/<user>/l/<link>/...), served only from the file origin behind a token; the purge deletes that prefix before the
-- row. Links count toward LIBRARY_MAX_FILES, their assets toward no quota. Additive only (ADR 0012).
CREATE TABLE IF NOT EXISTS library_link (
  id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES app_user(id) ON DELETE CASCADE,
  folder_id TEXT REFERENCES library_folder(id),
  url TEXT NOT NULL, name TEXT NOT NULL, title TEXT, site TEXT, icon_key TEXT, pic_key TEXT,
  created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL,
  trashed_at INTEGER, trashed_via TEXT, purge_after INTEGER);
CREATE INDEX IF NOT EXISTS idx_link_folder ON library_link(user_id, folder_id, trashed_at);
CREATE INDEX IF NOT EXISTS idx_link_purge ON library_link(purge_after) WHERE purge_after IS NOT NULL;
-- The FK from a folder: a folder row goes only while no link names it.
CREATE INDEX IF NOT EXISTS idx_link_folder_fk ON library_link(folder_id) WHERE folder_id IS NOT NULL;
