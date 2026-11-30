-- The client's fingerprint of a saved file (name, size and sampled bytes, the upload's resume key), written when the
-- upload settles, so a create can tell the owner already holds the same file. A file saved before this has none and
-- never matches. Expand only.
ALTER TABLE library_file ADD COLUMN fingerprint TEXT;
CREATE INDEX IF NOT EXISTS idx_lib_fingerprint ON library_file(user_id, fingerprint) WHERE fingerprint IS NOT NULL;
