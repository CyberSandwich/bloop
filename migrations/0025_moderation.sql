-- A report on a guest file names it (guest_item.id) apart from file_id, which is always a library file. bytes is set on
-- the copy of a guest file, so the copies reports make can be capped; copy_refused is set where the cap left a report
-- with none, and mailed_at once its admin mail is on its way. A hold is one row for each report and file, and rows of a file share one object (r2_key).
-- Additive only (ADR 0012).
ALTER TABLE report ADD COLUMN guest_file_id TEXT;
ALTER TABLE hold ADD COLUMN bytes INTEGER;
ALTER TABLE report ADD COLUMN copy_refused INTEGER;
ALTER TABLE report ADD COLUMN mailed_at INTEGER;
