// What is public, written once: SQL over `public_item i` and its `public_page p`. Every reader and every writer of the
// public bucket asks here. A file or link is only ever public while the library itself would serve it: that half is
// SERVABLE_WHERE, by import, so a new reason there to stop serving a file takes it off the public address too.
import { EXTS, FORMATS } from "../../../public/js/shared/formats.js";
import { DAY_MS } from "../../../public/js/shared/units.js";
import type { PublicKind } from "../../shared/public/manifest.ts";
import { SERVABLE_FROM, SERVABLE_WHERE } from "../library/store.ts";

export const ITEM_FROM = "public_item i JOIN public_page p ON p.user_id = i.user_id";

/** A link as the serving rule reads a file: it has no conversion and no disable of its own. */
const LINK_FROM = SERVABLE_FROM.replace(
  "library_file f",
  "(SELECT id, user_id, trashed_at, 'ready' AS status, NULL AS disabled_at FROM library_link) f",
);

/** What a check of the item as it is now is about: a link's address never changes, a file's version may. */
export const KEY = `CASE WHEN i.link_id IS NOT NULL THEN i.link_id
  ELSE (SELECT f.id || '.' || f.version FROM library_file f WHERE f.id = i.file_id) END`;
/**
 * The one place that says an item is checked: a clear answer counts only for what it was given about. `refused` closes
 * whatever it was about.
 */
export const CHECKED = `(i.check_state = 'clear' AND i.check_key IS ${KEY})`;

/** The formats of these kinds, the table's own constants and never input, as an SQL list. */
const extsOf = (kinds: readonly PublicKind[]): string =>
  EXTS.filter((ext) => (kinds as readonly string[]).includes(FORMATS[ext].kind))
    .map((ext) => `'${ext}'`)
    .join(", ");

/**
 * A child abuse report closes the file, whether it came from the page or a room: while it is open by itself, also with no
 * room for a copy, and then by the copy it holds. It counts until a person has looked and
 * left the item up, or dismissed the report with nothing filed; what an admin decides after that is `hidden_at`.
 */
const HELD = `((i.file_id IS NOT NULL AND i.file_id IN (SELECT r.file_id FROM report r
    WHERE r.status = 'open' AND r.category = 'child_safety' AND r.file_id IS NOT NULL))
  OR EXISTS (SELECT 1 FROM hold h JOIN report r ON r.id = h.report_id
  WHERE h.file_id = i.file_id AND r.category = 'child_safety'
    AND (r.resolution IS NOT 'dismissed' OR r.nca_ref IS NOT NULL)))`;

/**
 * The owner shows it and nothing stands against it: what may be converted, checked, copied and looked at. `kinds` are the
 * kinds that are open (the setting), so one that is closed is not public whatever its row says.
 */
export const mayShow = (kinds: readonly PublicKind[]): string => shows(kinds, SERVABLE_WHERE);

function shows(kinds: readonly PublicKind[], servable: string): string {
  // With links alone open there is no format to name, and an empty `IN ()` would have SQLite read every file.
  const exts = extsOf(kinds);
  const file = exts
    ? `EXISTS (SELECT 1 FROM ${SERVABLE_FROM} WHERE f.id = i.file_id AND f.user_id = i.user_id
      AND f.ext IN (${exts}) AND ${servable})`
    : "false";
  return `(
  i.visibility IN ('link', 'page') AND (i.visibility = 'link' OR p.on_at IS NOT NULL)
  AND p.publishing = 'on' AND i.hidden_at IS NULL AND i.check_state != 'refused'
  AND (i.kept_at IS NOT NULL OR NOT ${HELD})
  AND (${file}
    OR (${kinds.includes("link") ? "true" : "false"} AND EXISTS (SELECT 1 FROM ${LINK_FROM}
      WHERE f.id = i.link_id AND f.user_id = i.user_id AND ${servable}))))`;
}

const ARRIVING_WHERE = SERVABLE_WHERE.replace("f.status = 'ready'", "f.status = 'checking'");
/**
 * Visitors have it, and the file that took its place is still in the check of an upload, with nothing else against it:
 * they read Being Updated meanwhile, not that it is gone. Nothing of the file is served or copied by this.
 */
export const isArriving = (kinds: readonly PublicKind[]): string =>
  `(i.live_at IS NOT NULL AND i.copy_key IS NULL AND ${shows(kinds, ARRIVING_WHERE)})`;

/** In `setting`: when a restore last left takedowns unknown (restored.ts). */
export const RESTORED_AT = "public_restored";

/** A report of one of these hides at once: waiting for a person would be worse than a mistake. */
export const AT_ONCE = ["child_safety", "intimate_image"] as const;

/** A link needs no look: the account's last takedown is 12 months ago, and no report that hides at once is open, `but` apart. */
export const linkNeedsNone = (but = ""): string => `(i.link_id IS NOT NULL
  AND (p.taken_at IS NULL OR p.taken_at <= unixepoch() * 1000 - ${365 * DAY_MS})
  AND NOT EXISTS (SELECT 1 FROM report urgent WHERE urgent.public_user_id = i.user_id AND urgent.status = 'open'
    AND urgent.category IN (${AT_ONCE.map((c) => `'${c}'`).join(", ")}) ${but}))`;

/**
 * A person has let through this very file, always: the children's assessment stands on it, so ending that is a new
 * assessment and a change here, never a setting. A link needs it for 12 months after a takedown, and while a report that
 * hides at once is open. What was up before either stays, by the file or link itself: one that replaces it is another
 * one, whatever any other column says.
 * @public the admin routes read it too
 */
export const LOOKED = `(i.passed_id IS coalesce(i.file_id, i.link_id) OR ${linkNeedsNone()})`;

// ---- The words and the PDF, which wait for a look alone while the pictures stay -----------------------------------------
/** `passed_text` where a person left out the words that `hash` (in SQL) is of. */
const LEFT_OUT = (hash: string) => `'no:' || ${hash}`;
/** The owner lets the words out: they read them, or said Yes to the PDF, which has them in it. */
const WORDS_LET = "(i.text IS 1 AND i.text_state IS 'made' AND (i.pdf IS 1 OR i.text_agreed IS i.text_hash))";
/** A person left out these very words. The PDF has them in it, so it stays in too. */
export const WORDS_REFUSED = `(i.text_state IS 'made' AND i.passed_text IS ${LEFT_OUT("i.text_hash")})`;
export const PDF_REFUSED = `(i.pdf IS 1 AND (i.passed_pdf IS 0 OR ${WORDS_REFUSED}))`;
/** Visitors may have the words, beside pictures they may have: let out by the owner, and these very ones seen in a look. */
export const WORDS_OUT = `(${WORDS_LET} AND i.passed_text IS i.text_hash)`;
/** The same of the PDF. Its words can hold what its pages hide, so it waits until they are made, and seen where there are any. */
export const PDF_OUT = `(i.pdf IS 1 AND i.passed_pdf IS 1
  AND (i.text_state IN ('none', 'failed') OR (i.text_state IS 'made' AND i.passed_text IS i.text_hash)))`;
export const WORDS_WAIT = `(${WORDS_LET} AND NOT ${WORDS_OUT} AND NOT ${WORDS_REFUSED})`;
export const PDF_WAIT = `(i.pdf IS 1 AND i.text_state IS NOT NULL AND NOT ${PDF_OUT} AND NOT ${PDF_REFUSED})`;
/** There is something to look at beside the pictures: let out by the owner, made, and neither let through nor left out. */
export const EXTRAS_WAIT = `(${WORDS_WAIT} OR ${PDF_WAIT})`;
/** They may go out, and the copy does not have them yet. */
export const EXTRAS_LACK = `(i.copy_key IS NOT NULL
  AND ((${WORDS_OUT} AND i.copy_text IS NOT i.text_hash) OR (${PDF_OUT} AND i.copy_pdf IS NOT 1)))`;

/** Visitors may have it now: that, and checked, copied, and looked at where a person has to. */
export const isPublic = (kinds: readonly PublicKind[]): string => `(${mayShow(kinds)}
  AND ${CHECKED} AND (i.link_id IS NOT NULL OR i.copy_key IS NOT NULL) AND p.reviewed_at IS NOT NULL
  AND ${LOOKED})`;
