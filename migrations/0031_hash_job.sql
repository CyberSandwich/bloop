-- The job that makes a public file's picture hashes and its words (src/worker/convert/hash-job.ts): one row per file
-- version, about its runs only. What it made is what lies in the bucket, `<prefix>/c/check.json` and `text.json`.
-- status: queued | running | waiting (asked again from next_at on) | done | failed (never again by itself) | cancelled.
-- run_id: the run that holds the row, NULL when none does. attempts: runs that failed since the last one that ended done.
-- No reference to library_file, as in derived: both purges delete these rows. Times are epoch ms. Additive only (ADR 0012).
CREATE TABLE IF NOT EXISTS hash_job (
  file_id TEXT NOT NULL, version INTEGER NOT NULL,
  status TEXT NOT NULL, error TEXT, attempts INTEGER NOT NULL DEFAULT 0, run_id TEXT,
  next_at INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL,
  PRIMARY KEY (file_id, version)) WITHOUT ROWID;
