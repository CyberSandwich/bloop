-- What a conversion read from the file for the Information rows: a JSON object (the `info` of container/README.md's
-- meta.json: size, length, camera, lens, moment taken), nullable, never a place. It belongs to the file's version and goes
-- with the derived row in a purge and an account purge; a superseded version's row keeps it until then. Additive only
-- (ADR 0012).
ALTER TABLE derived ADD COLUMN meta TEXT;
