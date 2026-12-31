-- A module file's module id (modules/rules.js), written by the check on upload so that the library can name it without
-- reading the file. NULL: not a module. Additive only (ADR 0012).
ALTER TABLE library_file ADD COLUMN module TEXT;
