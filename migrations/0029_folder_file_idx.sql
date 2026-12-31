-- A folder's files by the folder alone: what the foreign key check reads when a folder row is written or deleted.
-- Additive only (ADR 0012).
CREATE INDEX IF NOT EXISTS idx_lib_folder_fk ON library_file(folder_id) WHERE folder_id IS NOT NULL;
PRAGMA optimize;
