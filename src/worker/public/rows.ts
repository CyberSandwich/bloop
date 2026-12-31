// The rows of what a member confirmed for their public page, as one moment had them, and what can be read off one of them.
// They are written by items.ts, confirm.ts and undo.ts; the draft they are compared with is draft.ts.
import { FORMATS, isFormat } from "../../../public/js/shared/formats.js";
import { COLORS, type PublicKind } from "../../shared/public/manifest.ts";
import type { BatchDb } from "../auth/db.ts";
import { fromBase64url } from "../ids.ts";
import { isFinal, SERVABLE_WHERE } from "../library/store.ts";
import { SAID } from "./gate.ts";
import {
  allowed,
  checked,
  EXTRAS_LACK,
  ITEM_FROM,
  isArriving,
  isPublic,
  isUnseen,
  mayShow,
  type Open,
  PDF_OUT,
  PDF_REFUSED,
  WORDS_OUT,
  WORDS_REFUSED,
} from "./rule.ts";

export type Visibility = "me" | "link" | "page";

export interface PageRow {
  id: string;
  title: string;
  about: string;
  /** Null: as confirmed. '' in the picture is none, else the id of its file. */
  draft_title: string | null;
  draft_about: string | null;
  draft_picture: string | null;
  draft_rev: number;
  downloads: number;
  on_at: number | null;
  searchable: number;
  publishing: "on" | "paused" | "off";
  reviewed_at: number | null;
  rev: number;
  projected_rev: number;
  created_at: number;
  /** Visitors may have the page itself. */
  open: number;
  /** `firstLook`. */
  looks: number;
}

export interface NameRow {
  name: string;
  /** 1: the page is there. 0: a name that was left, which forwards until `until`. */
  current: number;
  until: number | null;
  created_at: number;
}

/** A folder of the page as it was confirmed. `folder_id` is the library's. */
interface SectionRow {
  id: string;
  title: string;
  parent_id: string | null;
  folder_id: string | null;
}

export interface ItemRow {
  id: string;
  slug: string;
  role: "item" | "picture";
  file_id: string | null;
  link_id: string | null;
  section_id: string | null;
  visibility: Visibility;
  visibility_was: Visibility | null;
  calm_at: number | null;
  title: string;
  about: string | null;
  text_state: "made" | "none" | "failed" | null;
  text_hash: string | null;
  /** `clear` is rule.ts `checked`, whatever the row says; a clear answer about something else reads as `waiting`. */
  check_state: "waiting" | "clear" | "review" | "refused";
  copy_key: string | null;
  copy_text: string | null;
  copy_pdf: number | null;
  live_at: number | null;
  hidden_at: number | null;
  hidden_why: string | null;
  created_at: number;
  /** rule.ts `mayShow`, or `isArriving`; and `isPublic`. */
  may: number;
  open: number;
  /** rule.ts `WORDS_OUT`, `WORDS_REFUSED`, `PDF_OUT`, `PDF_REFUSED` and `EXTRAS_LACK`. */
  words_out: number;
  words_refused: number;
  pdf_out: number;
  pdf_refused: number;
  extras_lack: number;
  url: string | null;
  ext: string | null;
  r2_key: string | null;
  /** In the trash, or off the page. */
  away: number;
  /** When what lies in the trash is deleted for good; null for what does not. */
  purge_after: number | null;
  /** Another file took its place on the page, and visitors keep it until the next Confirm. */
  replaced: number;
  /** The file is still in the check of its upload. */
  arriving: number;
  status: string | null;
  stage: string | null;
  error: string | null;
  attempts: number | null;
  outputs: string | null;
}

export interface Rows {
  page: PageRow;
  names: NameRow[];
  sections: SectionRow[];
  items: ItemRow[];
  /** Dead addresses the bucket may still hold. */
  gone: string[];
  /** What the switches said in that moment (gate.ts `saidIn`). */
  said: string;
}

/**
 * The account may publish: SERVABLE_WHERE over a file that nothing is wrong with, and an admin's word on the page. That
 * file has an alias of its own, since the plan of a statement with a real `f` beside it could not tell the two apart.
 */
const mayPublish = (open: Open): string => `(${allowed(open, "p.user_id")} AND p.publishing = 'on' AND EXISTS (
  SELECT 1 FROM app_user u, (SELECT 'ready' AS status, NULL AS trashed_at, NULL AS disabled_at) fine
  WHERE u.id = p.user_id AND ${SERVABLE_WHERE.replaceAll("f.", "fine.")}))`;
/** The page's own half of the rule. */
export const pageOpen = (open: Open): string =>
  `(p.on_at IS NOT NULL AND p.reviewed_at IS NOT NULL AND ${mayPublish(open)})`;

/** Nothing on the page can be shown to visitors, checked or not. Over `p`, as those below. */
const noItems = (open: Open): string =>
  `NOT EXISTS (SELECT 1 FROM public_item i WHERE i.user_id = p.user_id AND ${mayShow(open)})`;
/**
 * A page with a name and nothing to show but its words, and one with only files on it of kinds visitors cannot have: they
 * get the address and the words, and nothing of such a file. A page with neither has nothing to look at.
 */
const wordsOnly = (open: Open): string => `(${noItems(open)}
  AND EXISTS (SELECT 1 FROM public_name n WHERE n.user_id = p.user_id AND n.current = 1)
  AND (p.title != '' OR p.about != '' OR EXISTS (SELECT 1 FROM library_file k WHERE k.user_id = p.user_id
    AND k.space = 'page' AND k.status = 'ready' AND k.trashed_at IS NULL AND ${isUnseen(open, "k.ext")})))`;
const unseenPage = (open: Open): string => `(p.on_at IS NOT NULL AND p.reviewed_at IS NULL AND ${mayPublish(open)})`;
/** The first look at a page with no item to look at: what the admin's list has beside the items that wait. */
export const wordsWait = (open: Open): string => `(${unseenPage(open)} AND ${wordsOnly(open)})`;
/**
 * A look has the page's words to show, whatever its items are ready for: an Approve publishes them, also while no item has
 * a clear check.
 */
export const hasWords = (open: Open): string => `(${wordsOnly(open)} OR NOT ${noItems(open)})`;
/** The page is on, and closed until a person has looked: the admin's list has it. */
const firstLook = (open: Open): string => `(${unseenPage(open)} AND ${hasWords(open)})`;

/** All of one member's rows as one moment had them; null for a member who has no page. */
export async function readRows(db: BatchDb, userId: string, open: Open): Promise<Rows | null> {
  const read = (sql: string) => db.prepare(sql).bind(userId);
  const [page, names, sections, items, gone, switches] = await db.batch([
    read(`SELECT p.*, ${pageOpen(open)} AS open, ${firstLook(open)} AS looks FROM public_page p WHERE p.user_id = ?1`),
    read("SELECT name, current, until, created_at FROM public_name WHERE user_id = ?1"),
    read("SELECT id, title, parent_id, folder_id FROM public_section WHERE user_id = ?1 ORDER BY position, id"),
    read(`SELECT i.id, i.slug, i.role, i.file_id, i.link_id, i.section_id, i.visibility, i.visibility_was, i.title,
        i.about, i.calm_at, i.text_state, i.text_hash, i.created_at,
        CASE WHEN ${checked(open)} THEN 'clear' WHEN i.check_state = 'clear' THEN 'waiting' ELSE i.check_state END AS check_state,
        i.copy_key, i.copy_text, i.copy_pdf, i.live_at, i.hidden_at, i.hidden_why,
        (${mayShow(open)} OR ${isArriving(open)}) AS may, ${isPublic(open)} AS open,
        ${WORDS_OUT} AS words_out, ${WORDS_REFUSED} AS words_refused, ${PDF_OUT} AS pdf_out, ${PDF_REFUSED} AS pdf_refused,
        ${EXTRAS_LACK} AS extras_lack,
        l.url, lf.ext, lf.r2_key,
        COALESCE(lf.trashed_at, l.trashed_at) IS NOT NULL OR COALESCE(lf.space, l.space) IS NULL AS away,
        COALESCE(lf.purge_after, l.purge_after) AS purge_after,
        COALESCE(lf.space, l.space) IS 'replaced' AS replaced, lf.status IS 'checking' AS arriving,
        d.status, d.stage, d.error, d.attempts, d.outputs
      FROM ${ITEM_FROM}
      LEFT JOIN library_link l ON l.id = i.link_id AND l.user_id = i.user_id
      LEFT JOIN library_file lf ON lf.id = i.file_id AND lf.user_id = i.user_id
      LEFT JOIN derived d ON d.file_id = lf.id AND d.version = lf.version AND d.owner_kind = 'library'
      WHERE i.user_id = ?1 ORDER BY i.position, i.created_at, i.id`),
    read("SELECT slug FROM public_gone WHERE user_id = ?1 AND removed_at IS NULL"),
    db.prepare(SAID),
  ]);
  const row = page?.results?.[0] as PageRow | undefined;
  if (!row) return null;
  return {
    page: row,
    names: (names?.results ?? []) as NameRow[],
    sections: (sections?.results ?? []) as SectionRow[],
    items: (items?.results ?? []) as ItemRow[],
    gone: ((gone?.results ?? []) as { slug: string }[]).map((g) => g.slug),
    said: (switches?.results?.[0] as { said: string } | undefined)?.said ?? "",
  };
}

/** What visitors read it as: a csv is converted as text, and is a spreadsheet to everybody. */
export function kindOf(item: Pick<ItemRow, "link_id" | "ext">): PublicKind {
  if (item.link_id !== null) return "link";
  if (!isFormat(item.ext ?? "")) return "text";
  const format = FORMATS[item.ext as "pdf"];
  return (format.glyph as string) === "sheet" ? "sheet" : (format.kind as PublicKind);
}
/** Its words and its PDF can go out beside its pictures. */
export const hasPages = (kind: PublicKind): boolean => kind !== "link" && kind !== "image";

export const sourceOf = (i: Pick<ItemRow, "file_id" | "link_id">): string => (i.file_id ?? i.link_id) as string;
export const currentName = (rows: Rows): NameRow | null => rows.names.find((n) => n.current === 1) ?? null;
export const pictureIn = (rows: Rows): ItemRow | null => rows.items.find((i) => i.role === "picture") ?? null;
/** An item of the page by its id; the page's picture is none. */
export const itemIn = (rows: Rows | null, id: string): ItemRow | null =>
  rows?.items.find((i) => i.id === id && i.role === "item") ?? null;

/** What stands for the owner while there is no picture. */
export function markOf(page: Pick<PageRow, "id" | "title">, name: string): { initials: string; color: number } {
  const words = (page.title || name).match(/[\p{L}\p{N}]+/gu) ?? [];
  const letters = [words[0], words.length > 1 ? words.at(-1) : undefined].map((w) => [...(w ?? "")][0] ?? "");
  return { initials: letters.join("").toUpperCase().slice(0, 8), color: (fromBase64url(page.id)[0] ?? 0) % COLORS };
}

/** Whether a file's conversion is over and can be copied. */
export const isReady = (i: ItemRow): boolean => i.outputs !== null && isFinal(i.status ?? "", i.stage);
