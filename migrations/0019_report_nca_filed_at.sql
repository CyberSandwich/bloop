-- The retention clocks of a report sent to the National Crime Agency run from the filing, not from the report's
-- creation: nca_filed_at is stamped when nca_ref is first written (nothing in the app writes nca_ref; an operator
-- does, by SQL), and rows filed before this column fall back to created_at. Expand only (ADR 0012).
ALTER TABLE report ADD COLUMN nca_filed_at INTEGER;
CREATE TRIGGER IF NOT EXISTS trg_report_nca_filed AFTER UPDATE OF nca_ref ON report
WHEN NEW.nca_ref IS NOT NULL AND OLD.nca_ref IS NULL AND NEW.nca_filed_at IS NULL
BEGIN
  UPDATE report SET nca_filed_at = CAST(strftime('%s', 'now') AS INTEGER) * 1000 WHERE id = NEW.id;
END;
