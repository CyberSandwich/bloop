// What the owner and an admin see of a page's rows: the page view, where each item stands, and the opens.
import { DAY_MS } from "../../../public/js/shared/units.js";
import {
  type ITEM_REASONS,
  type ItemState,
  OPENS_DAYS,
  type opensView,
  type PageView,
  type VisitorState,
} from "../../shared/contract/page.ts";
import type { Control, PublicKind } from "../../shared/public/manifest.ts";
import type { Db } from "../auth/db.ts";
import { MAX_ATTEMPTS, RETRYABLE } from "../convert/codes.ts";
import { dayOf } from "../metrics.ts";
import { UNCHECKABLE } from "./checks.ts";
import { compareDraft, type Draft, waitsIn } from "./draft.ts";
import { COUNTED } from "./opens.ts";
import { currentName, type ItemRow, kindOf, markOf, type PageRow, pictureIn, type Rows, sourceOf } from "./rows.ts";
import { shownAgain } from "./undo.ts";

/** A change is on its way for a moment after every write; past this it is late, and the owner is told. */
const LATE_MS = 5_000;

/** How the bucket stands to the rows: `failed` is a projection that has just not worked. */
export interface Seen {
  now: number;
  failed: boolean;
}

/**
 * `live_at` says that visitors may still have the item, so one that should be closed is never called closed before it
 * is NULL. An item that stays open may lag for a moment without a word.
 */
function stateOf(i: ItemRow, page: PageRow, seen: Seen): ItemState {
  const behind = page.rev > page.projected_rev;
  if (i.may === 0) {
    if (i.live_at !== null) return "trying";
    if (i.check_state === "refused") return "refused";
    if (i.hidden_at !== null) return "hidden";
    if (i.visibility === "me" || i.away === 1 || page.publishing !== "on") return "private";
    if (i.visibility === "page" && page.on_at === null) return "private";
    // Its upload is still being checked, which is part of the same wait to its owner.
    return i.arriving === 1 ? "checking" : "hidden";
  }
  if (i.open === 1) {
    if (i.live_at === null) return "trying";
    return behind && (seen.failed || seen.now - page.rev > LATE_MS) ? "trying" : "live";
  }
  if (i.live_at !== null) return behind ? "trying" : "updating";
  const ready = i.check_state === "clear" && (i.link_id !== null || i.copy_key !== null);
  return ready || i.check_state === "review" ? "looking" : "checking";
}

/** What the public Worker is told before it answers anything (control.ts `toldNow`); null: it could not be read. */
export type Told = { state: Control["state"]; files: boolean } | null;

/**
 * The same to the owner, who is told what visitors get: while the public Worker shuts it, they get nothing of it. Where
 * that could not be read, nothing is called closed that may be open, nor open that may be closed.
 */
function seenState(i: ItemRow, page: PageRow, seen: Seen, told: Told): ItemState {
  const state = stateOf(i, page, seen);
  if (told === null) return state === "live" ? "trying" : state;
  const gets = told.state === "on" && (i.link_id !== null || told.files);
  return !gets && (state === "live" || state === "updating" || state === "trying") ? "private" : state;
}

/**
 * What visitors get at the page's address, from the rows that decide it (rows.ts `pageOpen`, `firstLook`). No column says
 * that the page itself is there, so a page that is behind counts as it was before, but for one that an item has out: a run
 * writes the page first, and what still copies raises `rev` without a word to the page.
 */
function visitorsOf(rows: Rows, seen: Seen, told: Told): VisitorState {
  const { page, items } = rows;
  const named = currentName(rows) !== null;
  if (told !== null && told.state !== "on") return page.on_at !== null && named ? "shut" : "private";
  // Before the first look nothing of it was ever out.
  if (page.rev > page.projected_rev && page.reviewed_at !== null && named) {
    const out = items.some((i) => i.visibility === "page" && i.live_at !== null);
    const late = seen.failed || seen.now - page.rev > LATE_MS;
    if (page.open === 0 || !out || late) return "trying";
  }
  if (page.on_at === null || !named) return "private";
  // Open by its rows, and nobody knows whether pages open at all: the owner's page asks again.
  if (page.open === 1) return told === null ? "trying" : "open";
  if (page.publishing !== "on" || page.reviewed_at !== null) return "stopped";
  return page.looks === 1 ? "looking" : "empty";
}

/** Why a file is not ready, where waiting alone will not do; null while it may still become so by itself. */
function unready(i: ItemRow): "unprepared" | "held" | "uncheckable" | null {
  if (i.check_state === "waiting" && UNCHECKABLE.includes(i.hidden_why)) return "uncheckable";
  if (i.status === "skipped") return "held";
  const again = (RETRYABLE as readonly string[]).includes(i.error ?? "") && (i.attempts ?? 0) < MAX_ATTEMPTS;
  return i.status === "failed" && !again ? "unprepared" : null;
}

function reasonOf(i: ItemRow, state: ItemState): (typeof ITEM_REASONS)[number] | null {
  if (state === "refused" || state === "hidden") return "neutral";
  return (state === "checking" || state === "updating") && i.file_id !== null ? unready(i) : null;
}

/** An item as the admin's side asks for it (review.ts `Publisher`); the page's picture is one too. */
export interface AdminItem {
  id: string;
  title: string;
  kind: PublicKind;
  visibility: ItemRow["visibility"];
  state: ItemState;
  address: string | null;
}
export const adminItems = (rows: Rows | null, origin: string, seen: Seen): AdminItem[] =>
  (rows?.items ?? []).map((i) => ({
    ...{ id: i.id, title: i.title, kind: kindOf(i), visibility: i.visibility },
    state: stateOf(i, (rows as Rows).page, seen),
    address: i.visibility === "me" ? null : `${origin}/i/${i.slug}`,
  }));

/** The file of the draft's picture; null for none. */
export const draftPictureOf = (rows: Rows): string | null =>
  rows.page.draft_picture === null ? (pictureIn(rows)?.file_id ?? null) : rows.page.draft_picture || null;

/** The page to its owner. `rows` null: a member who has none yet. `thumb` is of the draft's picture. */
export function viewOf(
  rows: Rows | null,
  draft: Draft,
  site: { origin: string; kinds: readonly PublicKind[] },
  seen: Seen,
  told: Told,
  thumb: string | null,
): PageView {
  const kinds = [...site.kinds];
  if (!rows) {
    const words = { name: null, address: null, title: "", about: "", initials: "", color: 0, picture: null };
    const flags = { on: false, reviewed: false, publishing: "on" as const, searchable: false, downloads: false };
    return { kinds, ...words, ...flags, visitors: "private", waits: false, undoShows: 0, seen: "0", items: [] };
  }
  const { page } = rows;
  const name = currentName(rows);
  const title = page.draft_title ?? page.title;
  const confirmed = pictureIn(rows);
  const picture = draftPictureOf(rows);
  return {
    kinds,
    name: name?.name ?? null,
    address: name ? `${site.origin}/${name.name}` : null,
    title,
    about: page.draft_about ?? page.about,
    ...markOf({ id: page.id, title }, name?.name ?? ""),
    picture:
      picture === null
        ? null
        : { thumb, state: confirmed?.file_id === picture ? seenState(confirmed, page, seen, told) : "private" },
    on: page.on_at !== null,
    visitors: visitorsOf(rows, seen, told),
    reviewed: page.reviewed_at !== null,
    publishing: page.publishing,
    searchable: page.searchable === 1,
    downloads: page.downloads === 1,
    waits: waitsIn(compareDraft(rows, draft, site.kinds)),
    undoShows: shownAgain(rows, seen.now),
    seen: String(page.draft_rev),
    items: rows.items
      .filter((i) => i.role === "item" && i.replaced === 0)
      .map((i) => {
        const state = seenState(i, page, seen, told);
        return { source: sourceOf(i), state, reason: reasonOf(i, state) };
      }),
  };
}

/** The last OPENS_DAYS full days, from the page's first one on. A replaced file's opens are read at what took its place. */
export async function opensOf(db: Db, userId: string, now: number): Promise<ReturnType<typeof opensView.parse>> {
  const page = await db
    .prepare("SELECT id, created_at FROM public_page WHERE user_id = ?1")
    .bind(userId)
    .first<{ id: string; created_at: number }>();
  if (!page) return { days: [], page: [], items: [] };
  const by = (table: string, id: string) =>
    `(SELECT s.replaced_by FROM ${table} s WHERE s.id = i.${id} AND s.space = 'replaced')`;
  const { results: items } = await db
    .prepare(
      `SELECT i.id, coalesce(${by("library_file", "file_id")}, ${by("library_link", "link_id")}, i.file_id, i.link_id) AS source
       FROM public_item i WHERE i.user_id = ?1 AND i.role = 'item' ORDER BY i.position, i.created_at, i.id`,
    )
    .bind(userId)
    .all<{ id: string; source: string }>();
  const { results } = await db
    .prepare(
      `SELECT of_id, day, opens FROM public_open WHERE day >= ?1 AND day < ?2
         AND of_id IN (SELECT value FROM json_each(?3))`,
    )
    .bind(dayOf(now - OPENS_DAYS * DAY_MS), dayOf(now), JSON.stringify([COUNTED, page.id, ...items.map((i) => i.id)]))
    .all<{ of_id: string; day: string; opens: number }>();
  const count = new Map(results.map((r) => [`${r.of_id} ${r.day}`, r.opens]));
  const days = Array.from({ length: OPENS_DAYS }, (_, i) => dayOf(now - (OPENS_DAYS - i) * DAY_MS)).filter(
    (day) => day >= dayOf(page.created_at),
  );
  const line = (id: string) =>
    days.map((day) => (count.has(`${COUNTED} ${day}`) ? (count.get(`${id} ${day}`) ?? 0) : null));
  return { days, page: line(page.id), items: items.map(({ id, source }) => ({ source, opens: line(id) })) };
}
