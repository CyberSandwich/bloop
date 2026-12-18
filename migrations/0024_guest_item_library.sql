-- What a signed-in owner's added file needs to be saved to their Library (library/from-stage.ts) on a retried complete,
-- long after the check ran: the CRC-32 the check computed beside the SHA-256, and the id of the library file the save
-- makes (its own, never the guest file's: a conversion is keyed by file id alone). Null on a row written before this.
-- Additive only (ADR 0012).
ALTER TABLE guest_item ADD COLUMN crc32 INTEGER;
ALTER TABLE guest_item ADD COLUMN library_file_id TEXT;
