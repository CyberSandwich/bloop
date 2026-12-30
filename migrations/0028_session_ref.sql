-- A room's sessions by its reference, in time order: what tools/timeline.mjs and a report (routes/reports.ts) look up.
-- Additive only (ADR 0012).
CREATE INDEX IF NOT EXISTS idx_session_screen ON session(screen_ref, claimed_at);
PRAGMA optimize;
