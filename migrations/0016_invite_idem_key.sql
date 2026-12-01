-- Every Idempotency-Key an admin's invite create has used, kept after a resend or a later create moves the invite on, so a
-- replay of an older key answers its stored result instead of looking like a new key and reissuing. `sends` is the send
-- count the key's token was derived with. Expand only (ADR 0012); invite.idem_key_hash is no longer written.
CREATE TABLE IF NOT EXISTS invite_idem (
  created_by TEXT NOT NULL,
  key_hash TEXT NOT NULL,
  invite_id TEXT NOT NULL,
  sends INTEGER NOT NULL,
  body_hash TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (created_by, key_hash)
) WITHOUT ROWID;
