-- What the sweep needs to restart or report a guest file's conversion, which no other table holds: the screen it belongs
-- to, the IP hash its per-day take counts, and the signed-in owner's account that the take counts instead. Null on a
-- library row, on a guest's own file (no account) and on a row written before this. Additive only (ADR 0012).
ALTER TABLE derived ADD COLUMN guest_screen TEXT;
ALTER TABLE derived ADD COLUMN guest_scope TEXT;
ALTER TABLE derived ADD COLUMN guest_user TEXT;
