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
  "(SELECT id, user_id, trashed_at, space, 'ready' AS status, NULL AS disabled_at FROM library_link) f",
);

/**
 * The source lies where its item puts it: on the page, or beside it while another file waits to take its place; the
 * page's own picture in the picture's space. So a file in the library is not public whatever its item says.
 */
const IN_PLACE = "(CASE i.role WHEN 'picture' THEN f.space = 'picture' ELSE f.space IN ('page', 'replaced') END)";

/** What a check of the item as it is now is about: a link's address never changes, a file's version may. */
export const KEY = `CASE WHEN i.link_id IS NOT NULL THEN i.link_id
  ELSE (SELECT f.id || '.' || f.version FROM library_file f WHERE f.id = i.file_id) END`;

/** The accounts that may have a page, by user id; null: every account. */
export type Only = readonly string[] | null;
/** What is open, and to whom: a setup says both. A bare list of kinds is open to every account. */
export type Open = readonly PublicKind[] | { kinds: readonly PublicKind[]; only: Only };
export const kindsIn = (open: Open): readonly PublicKind[] => ("only" in open ? open.kinds : open);
const onlyIn = (open: Open): Only => ("only" in open ? open.only : null);

/**
 * Whether the account in `column` may have a page, in SQL. An id is ours, and one of another shape is left out. The `+`
 * keeps it a condition alone: as a way into the tables it has SQLite read every file for the one account.
 */
export function allowed(open: Open, column: string): string {
  const only = onlyIn(open);
  if (only === null) return "true";
  const ids = only.filter((id) => /^[\w-]+$/.test(id));
  return ids.length === 0 ? "false" : `+${column} IN (${ids.map((id) => `'${id}'`).join(", ")})`;
}

/** The services said so: a clear answer counts only for what it was given about. `refused` closes whatever it was about. */
export const CHECKED = `(i.check_state = 'clear' AND i.check_key IS ${KEY})`;
/**
 * The one place that says an item is checked. While pages are for named accounts alone, a file of theirs needs no answer
 * of the picture lists: one that waits for it counts as checked. It is read so and never stored, so it ends with that
 * setting. A link needs its answer, a match still closes, and a person has to look all the same (`LOOKED`).
 */
export const checked = (open: Open): string =>
  onlyIn(open) === null
    ? CHECKED
    : `(${CHECKED} OR (i.file_id IS NOT NULL AND i.check_state = 'waiting' AND ${allowed(open, "i.user_id")}))`;

/** The formats of these kinds, the table's own constants and never input, as an SQL list. */
const extsOf = (kinds: readonly PublicKind[]): string =>
  EXTS.filter((ext) => (kinds as readonly string[]).includes(FORMATS[ext].kind))
    .map((ext) => `'${ext}'`)
    .join(", ");
/** The file whose ending stands in `column` is of a kind visitors cannot have, in SQL. */
export const isUnseen = (open: Open, column: string): string => `${column} NOT IN (${extsOf(kindsIn(open))})`;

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
 * The owner shows it and nothing stands against it: what may be converted, checked, copied and looked at. A kind or an
 * account that is not `open` (the setting) is not public whatever its row says.
 */
export const mayShow = (open: Open): string => shows(open, SERVABLE_WHERE);

function shows(open: Open, servable: string): string {
  const kinds = kindsIn(open);
  // With links alone open there is no format to name, and an empty `IN ()` would have SQLite read every file.
  const exts = extsOf(kinds);
  const file = exts
    ? `EXISTS (SELECT 1 FROM ${SERVABLE_FROM} WHERE f.id = i.file_id AND f.user_id = i.user_id
      AND f.ext IN (${exts}) AND ${IN_PLACE} AND ${servable})`
    : "false";
  return `(
  ${allowed(open, "i.user_id")} AND i.visibility IN ('link', 'page') AND (i.visibility = 'link' OR p.on_at IS NOT NULL)
  AND p.publishing = 'on' AND i.hidden_at IS NULL AND i.check_state != 'refused'
  AND (i.kept_at IS NOT NULL OR NOT ${HELD})
  AND (${file}
    OR (${kinds.includes("link") ? "true" : "false"} AND EXISTS (SELECT 1 FROM ${LINK_FROM}
      WHERE f.id = i.link_id AND f.user_id = i.user_id AND ${IN_PLACE} AND ${servable}))))`;
}

const ARRIVING_WHERE = SERVABLE_WHERE.replace("f.status = 'ready'", "f.status = 'checking'");
/**
 * Visitors have it, and the file that took its place is still in the check of an upload, with nothing else against it:
 * they read Being Updated meanwhile, not that it is gone. Nothing of the file is served or copied by this.
 */
export const isArriving = (open: Open): string =>
  `(i.live_at IS NOT NULL AND i.copy_key IS NULL AND ${shows(open, ARRIVING_WHERE)})`;

/** In `setting`: when a restore last left takedowns unknown (restored.ts). */
export const RESTORED_AT = "public_restored";

/** A report of one of these hides at once: waiting for a person would be worse than a mistake. */
export const AT_ONCE = ["child_safety", "intimate_image"] as const;

/**
 * `reviewed_at` of a page that was let through with no item in the look, only its words: the page is open, and the first
 * item it shows still has its look before it. The time of that look takes its place (decide.ts).
 */
export const WORDS_ALONE = 0;

/**
 * A link needs no look: a person has looked at what the page shows before, the account's last takedown is 12 months ago,
 * and no report that hides at once is open, `but` apart.
 */
export const linkNeedsNone = (but = ""): string => `(i.link_id IS NOT NULL AND p.reviewed_at IS NOT ${WORDS_ALONE}
  AND (p.taken_at IS NULL OR p.taken_at <= unixepoch() * 1000 - ${365 * DAY_MS})
  AND NOT EXISTS (SELECT 1 FROM report urgent WHERE urgent.public_user_id = i.user_id AND urgent.status = 'open'
    AND urgent.category IN (${AT_ONCE.map((c) => `'${c}'`).join(", ")}) ${but}))`;

/**
 * A person has let through this very file, always: the children's assessment stands on it, so ending that is a new
 * assessment and a change here, never a setting. A link needs it on a page let through for its words alone, for 12 months
 * after a takedown, and while a report that hides at once is open. What was up before either stays, by the file or link itself: one that replaces it is another
 * one, whatever any other column says.
 * @public the admin routes read it too
 */
export const LOOKED = `(i.passed_id IS coalesce(i.file_id, i.link_id) OR ${linkNeedsNone()})`;

// ---- The words and the PDF, which wait for a look alone while the pictures stay -----------------------------------------
/** `passed_text` where a person left out the words that `hash` (in SQL) is of. */
const LEFT_OUT = (hash: string) => `'no:' || ${hash}`;
/**
 * The owner lets out the words and the PDF of a file with pages: the page's Downloads, for every item alike and read at
 * each question. No item has an answer of its own, so none can differ from the switch.
 */
export const DOWNLOADS = `EXISTS (SELECT 1 FROM public_page dp JOIN library_file df ON df.id = i.file_id
  WHERE dp.user_id = i.user_id AND dp.downloads = 1 AND df.ext NOT IN (${extsOf(["image"])}))`;
const WORDS_LET = `(i.text_state IS 'made' AND ${DOWNLOADS})`;
/** A person left out these very words. The PDF has them in it, so it stays in too. */
export const WORDS_REFUSED = `(i.text_state IS 'made' AND i.passed_text IS ${LEFT_OUT("i.text_hash")})`;
export const PDF_REFUSED = `((i.passed_pdf IS 0 OR ${WORDS_REFUSED}) AND ${DOWNLOADS})`;
/** Visitors may have the words, beside pictures they may have: let out by the owner, and these very ones seen in a look. */
export const WORDS_OUT = `(i.passed_text IS i.text_hash AND ${WORDS_LET})`;
/** The same of the PDF. Its words can hold what its pages hide, so it waits until they are made, and seen where there are any. */
export const PDF_OUT = `(i.passed_pdf IS 1
  AND (i.text_state IN ('none', 'failed') OR (i.text_state IS 'made' AND i.passed_text IS i.text_hash)) AND ${DOWNLOADS})`;
export const WORDS_WAIT = `(${WORDS_LET} AND NOT ${WORDS_OUT} AND NOT ${WORDS_REFUSED})`;
export const PDF_WAIT = `(i.text_state IS NOT NULL AND ${DOWNLOADS} AND NOT ${PDF_OUT} AND NOT ${PDF_REFUSED})`;
/** There is something to look at beside the pictures: let out by the owner, made, and neither let through nor left out. */
export const EXTRAS_WAIT = `(${WORDS_WAIT} OR ${PDF_WAIT})`;
/** They may go out, and the copy does not have them yet. */
export const EXTRAS_LACK = `(i.copy_key IS NOT NULL
  AND ((${WORDS_OUT} AND i.copy_text IS NOT i.text_hash) OR (${PDF_OUT} AND i.copy_pdf IS NOT 1)))`;

/** Visitors may have it now: that, and checked, copied, and looked at where a person has to. */
export const isPublic = (open: Open): string => `(${mayShow(open)}
  AND ${checked(open)} AND (i.link_id IS NOT NULL OR i.copy_key IS NOT NULL) AND p.reviewed_at IS NOT NULL
  AND ${LOOKED})`;
