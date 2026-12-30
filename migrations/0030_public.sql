-- Public pages: one page a member, its names, sections and items. What is public is decided by src/worker/public/rule.ts
-- over these rows; the public bucket holds only a copy of it (src/shared/public/manifest.ts), which can be made again.
-- An address must be closed in the bucket before its row goes, so nothing here cascades: an account with a page, a name
-- or an item left cannot be deleted. Times are epoch ms, ids and slugs 128-bit random base64url. Additive only (ADR 0012).

-- on_at: the owner's own switch, NULL while the page is off. publishing: on | paused | off, set by an admin only.
-- reviewed_at: a person has looked at the account's first publication. rev rises in every batch that changes what the
-- page shows, as max(rev + 1, now), so it also passes a number a restore took back; projected_rev is the last one the
-- bucket holds in full. taken_at: the last takedown that stands; for 12 months after it a person looks at whatever the
-- account makes public anew.
CREATE TABLE IF NOT EXISTS public_page (
  user_id TEXT PRIMARY KEY REFERENCES app_user(id), id TEXT NOT NULL UNIQUE,
  title TEXT NOT NULL DEFAULT '', about TEXT NOT NULL DEFAULT '',
  on_at INTEGER, searchable INTEGER NOT NULL DEFAULT 0,
  publishing TEXT NOT NULL DEFAULT 'on', reviewed_at INTEGER, taken_at INTEGER,
  rev INTEGER NOT NULL DEFAULT 0, projected_rev INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS idx_public_page_behind ON public_page(rev) WHERE rev > projected_rev;

-- A name is never given to a second account: its row stays when the account leaves it. skeleton (names.ts) makes
-- look-alikes one name. An erased account leaves only a keyed hash in skeleton, with name and user_id NULL; a name an
-- admin took has user_id NULL and keeps its name. until: how long a name that is no longer current forwards.
CREATE TABLE IF NOT EXISTS public_name (
  skeleton TEXT PRIMARY KEY, name TEXT, user_id TEXT REFERENCES app_user(id),
  current INTEGER NOT NULL DEFAULT 1, until INTEGER, created_at INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS idx_public_name_user ON public_name(user_id) WHERE user_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS idx_public_name_current ON public_name(user_id) WHERE current = 1;

CREATE TABLE IF NOT EXISTS public_section (
  id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES app_user(id),
  title TEXT NOT NULL, position INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS idx_public_section_user ON public_section(user_id, position);

-- One library file or link as visitors see it. No reference to either table: a purge must not wait for this row, and a
-- row whose file is gone is not public. about: what the owner says is in it. text: whether visitors get the pages' words,
-- NULL until answered. calm_at: when the owner last answered that this very file shows no serious violence, NULL for a
-- link and once another file has taken its place. text_state: made | none | failed, NULL until the job that makes them has ended; text_hash is of
-- what it made, text_agreed the one the owner has read and let out. role: item | picture (the page's own). visibility: me | link | page, and
-- visibility_was what it was before the trash made it `me`, for Show Again. pdf: NULL until the owner has answered.
-- check_state: waiting | clear | review (a person decides) | refused; check_key is what was checked, so a new file is
-- never clear by an old answer. copy_key: the copy the public address names, new for each copy, NULL while there is none.
-- live_at: visitors have seen it at this address, which tells Being Updated from a first check. hidden_at: taken down, by
-- a check or an admin. kept_at: a person looked and left it up, so a report alone does not hide it again. passed_id: the
-- file or link a person has let through, or a link that was up at the last takedown, so another one is not it.
-- passed_text, passed_pdf: what a look showed beside the pictures. The first is the text_hash of the words let through, or
-- 'no:' and that hash where they were left out; the second is 1 or 0. NULL, or another hash: nobody has looked, and the
-- words or the PDF wait alone while the pictures stay. copy_text, copy_pdf: what of these is in the copy.
CREATE TABLE IF NOT EXISTS public_item (
  id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES public_page(user_id), slug TEXT NOT NULL UNIQUE,
  role TEXT NOT NULL DEFAULT 'item', file_id TEXT, link_id TEXT,
  section_id TEXT REFERENCES public_section(id) ON DELETE SET NULL, position INTEGER NOT NULL DEFAULT 0,
  visibility TEXT NOT NULL DEFAULT 'me', visibility_was TEXT,
  title TEXT NOT NULL, pdf INTEGER, about TEXT, calm_at INTEGER,
  text INTEGER, text_state TEXT, text_hash TEXT, text_agreed TEXT,
  check_state TEXT NOT NULL DEFAULT 'waiting', check_key TEXT, checked_at INTEGER,
  copy_key TEXT, copy_text TEXT, copy_pdf INTEGER, live_at INTEGER,
  hidden_at INTEGER, hidden_why TEXT, kept_at INTEGER, passed_id TEXT, passed_text TEXT, passed_pdf INTEGER,
  created_at INTEGER NOT NULL,
  CHECK ((file_id IS NULL) != (link_id IS NULL)));
CREATE INDEX IF NOT EXISTS idx_public_item_user ON public_item(user_id, position);
CREATE INDEX IF NOT EXISTS idx_public_item_section ON public_item(section_id) WHERE section_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS idx_public_item_file ON public_item(file_id, role) WHERE file_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS idx_public_item_link ON public_item(link_id) WHERE link_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS idx_public_item_picture ON public_item(user_id) WHERE role = 'picture';

-- A slug that died with its row or was replaced by a new one. removed_at: its manifest says gone and its copies are
-- deleted; the row is kept 90 days after. No reference to the account, which may be erased before then. item_id and
-- source_id: the item it led to, and its file or link, for a report of the old address.
CREATE TABLE IF NOT EXISTS public_gone (
  slug TEXT PRIMARY KEY, user_id TEXT NOT NULL, at INTEGER NOT NULL, removed_at INTEGER, item_id TEXT, source_id TEXT);
CREATE INDEX IF NOT EXISTS idx_public_gone_open ON public_gone(at) WHERE removed_at IS NULL;

-- Opens a day and nothing of who opened: of_id is a public_item.id or public_page.id, day is UTC, YYYY-MM-DD, kept 90
-- days. Only what was opened has a row. A counted day also has one row for all pages, at 0, whose of_id is 'counted' (no
-- real id: those have 22 characters), so a day without it was not counted and reads as a gap. By item and not by slug,
-- so a new address keeps the count.
CREATE TABLE IF NOT EXISTS public_open (
  of_id TEXT NOT NULL, day TEXT NOT NULL, opens INTEGER NOT NULL, PRIMARY KEY (of_id, day)) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS idx_public_open_day ON public_open(day);   -- retention

-- What a report from a public page names. No references, as with file_id: a report outlives both.
ALTER TABLE report ADD COLUMN public_item_id TEXT;
ALTER TABLE report ADD COLUMN public_user_id TEXT;
CREATE INDEX IF NOT EXISTS idx_report_public ON report(public_user_id) WHERE public_user_id IS NOT NULL;
