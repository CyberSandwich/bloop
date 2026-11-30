-- The Idempotency-Key hash an admin's create last used for the invite, so a replay of that key finds the row even after a
-- resend moved its token, and answers it without reissuing. Additive only (ADR 0012).
ALTER TABLE invite ADD COLUMN idem_key_hash TEXT;
CREATE INDEX IF NOT EXISTS idx_invite_idem ON invite(created_by, idem_key_hash) WHERE idem_key_hash IS NOT NULL;
