-- Tally events already applied (WAIT-01): a signed body replayed inside its window must not recreate a waitlist row
-- that was deleted since. Swept 3 days after the event, past the 2-day window the route accepts.
CREATE TABLE IF NOT EXISTS webhook_event (id TEXT PRIMARY KEY, at INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS idx_webhook_event_at ON webhook_event(at);   -- retention
