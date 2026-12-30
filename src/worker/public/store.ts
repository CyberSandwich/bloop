// The rows of a member's public page: every read and every write the owner makes, and what the owner sees of them.
//
// A write raises `rev` in its own batch (`bump`); project.ts then brings the public bucket in step. Each statement names
// the owner, so an id of somebody else's changes nothing. An address the owner gave up goes to `public_gone` in the batch
// that ends it: from then on that slug is never shown again, and nothing is ever copied under it.
import { FORMATS, isFormat } from "../../../public/js/shared/formats.js";
import { DAY_MS } from "../../../public/js/shared/units.js";
import {
  type ItemView,
  type itemBody,
  type NAME_ANSWERS,
  OPENS_DAYS,
  type opensView,
  type orderBody,
  type PageView,
  type pageBody,
  type showBody,
} from "../../shared/contract/public.ts";
import { COLORS, ITEMS_MAX, type PublicKind, SECTIONS_MAX, TITLE_MAX } from "../../shared/public/manifest.ts";
import { NAMES_MAX, nameOf, nameRefusal, skeleton } from "../../shared/public/names.ts";
import { type BatchDb, type Db, isConstraintError, type Statement } from "../auth/db.ts";
import { MAX_ATTEMPTS, RETRYABLE } from "../convert/codes.ts";
import { fromBase64url, hmacHex, newRef } from "../ids.ts";
import { isFinal, SERVABLE_WHERE } from "../library/store.ts";
import { dayOf } from "../metrics.ts";
import { UNCHECKABLE } from "./checks.ts";
import { COUNTED } from "./opens.ts";
import {
  CHECKED,
  EXTRAS_LACK,
  ITEM_FROM,
  isArriving,
  isPublic,
  mayShow,
  PDF_OUT,
  PDF_REFUSED,
  WORDS_OUT,
  WORDS_REFUSED,
} from "./rule.ts";

type Visibility = ItemView["visibility"];
type NameAnswer = (typeof NAME_ANSWERS)[number];

export interface PageRow {
  id: string;
  title: string;
  about: string;
  on_at: number | null;
  searchable: number;
  publishing: "on" | "paused" | "off";
  reviewed_at: number | null;
  rev: number;
  projected_rev: number;
  created_at: number;
  /** Visitors may have the page itself. */
  open: number;
}

export interface NameRow {
  name: string;
  /** 1: the page is there. 2: it waits for a look, and until then is as 0: a name that was left, or never was one. */
  current: number;
  until: number | null;
  created_at: number;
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
  pdf: number | null;
  about: string | null;
  text: number | null;
  text_state: "made" | "none" | "failed" | null;
  text_hash: string | null;
  text_agreed: string | null;
  /** A clear answer about something else reads as `waiting` (rule.ts `CHECKED`). */
  check_state: "waiting" | "clear" | "review" | "refused";
  copy_key: string | null;
  copy_text: string | null;
  copy_pdf: number | null;
  live_at: number | null;
  hidden_at: number | null;
  hidden_why: string | null;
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
  trashed: number;
  status: string | null;
  stage: string | null;
  error: string | null;
  attempts: number | null;
  outputs: string | null;
}

export interface Rows {
  page: PageRow;
  names: NameRow[];
  sections: { id: string; title: string }[];
  items: ItemRow[];
  /** Dead addresses the bucket may still hold. */
  gone: string[];
}

/** The account may publish: SERVABLE_WHERE over a file that nothing is wrong with, and an admin's word on the page. */
export const MAY_PUBLISH = `(p.publishing = 'on' AND EXISTS (
  SELECT 1 FROM app_user u, (SELECT 'ready' AS status, NULL AS trashed_at, NULL AS disabled_at) f
  WHERE u.id = p.user_id AND ${SERVABLE_WHERE}))`;
/** The page's own half of the rule. */
export const PAGE_OPEN = `(p.on_at IS NOT NULL AND p.reviewed_at IS NOT NULL AND ${MAY_PUBLISH})`;

/** All of one member's rows as one moment had them; null for a member who has no page. */
export async function readRows(db: BatchDb, userId: string, kinds: readonly PublicKind[]): Promise<Rows | null> {
  const read = (sql: string) => db.prepare(sql).bind(userId);
  const [page, names, sections, items, gone] = await db.batch([
    read(`SELECT p.*, ${PAGE_OPEN} AS open FROM public_page p WHERE p.user_id = ?1`),
    read("SELECT name, current, until, created_at FROM public_name WHERE user_id = ?1"),
    read("SELECT id, title FROM public_section WHERE user_id = ?1 ORDER BY position, id"),
    read(`SELECT i.id, i.slug, i.role, i.file_id, i.link_id, i.section_id, i.visibility, i.visibility_was, i.title, i.pdf,
        i.about, i.calm_at, i.text, i.text_state, i.text_hash, i.text_agreed,
        CASE WHEN i.check_state = 'clear' AND NOT ${CHECKED} THEN 'waiting' ELSE i.check_state END AS check_state, i.copy_key, i.copy_text, i.copy_pdf, i.live_at, i.hidden_at, i.hidden_why,
        (${mayShow(kinds)} OR ${isArriving(kinds)}) AS may, ${isPublic(kinds)} AS open,
        ${WORDS_OUT} AS words_out, ${WORDS_REFUSED} AS words_refused, ${PDF_OUT} AS pdf_out, ${PDF_REFUSED} AS pdf_refused,
        ${EXTRAS_LACK} AS extras_lack,
        l.url, lf.ext, lf.r2_key, COALESCE(lf.trashed_at, l.trashed_at) IS NOT NULL AS trashed,
        d.status, d.stage, d.error, d.attempts, d.outputs
      FROM ${ITEM_FROM}
      LEFT JOIN library_link l ON l.id = i.link_id AND l.user_id = i.user_id
      LEFT JOIN library_file lf ON lf.id = i.file_id AND lf.user_id = i.user_id
      LEFT JOIN derived d ON d.file_id = lf.id AND d.version = lf.version AND d.owner_kind = 'library'
      WHERE i.user_id = ?1 ORDER BY i.position, i.created_at, i.id`),
    read("SELECT slug FROM public_gone WHERE user_id = ?1 AND removed_at IS NULL"),
  ]);
  const row = page?.results?.[0] as PageRow | undefined;
  if (!row) return null;
  return {
    page: row,
    names: (names?.results ?? []) as NameRow[],
    sections: (sections?.results ?? []) as Rows["sections"],
    items: (items?.results ?? []) as ItemRow[],
    gone: ((gone?.results ?? []) as { slug: string }[]).map((g) => g.slug),
  };
}

/** What visitors read it as: a csv is converted as text, and is a spreadsheet to everybody. */
export function kindOf(item: Pick<ItemRow, "link_id" | "ext">): PublicKind {
  if (item.link_id !== null) return "link";
  if (!isFormat(item.ext ?? "")) return "text";
  const format = FORMATS[item.ext as "pdf"];
  return (format.glyph as string) === "sheet" ? "sheet" : (format.kind as PublicKind);
}

export const currentName = (rows: Rows): NameRow | null => rows.names.find((n) => n.current === 1) ?? null;

/** What stands for the owner while there is no picture. */
export function markOf(page: PageRow, name: string): { initials: string; color: number } {
  const words = (page.title || name).match(/[\p{L}\p{N}]+/gu) ?? [];
  const letters = [words[0], words.length > 1 ? words.at(-1) : undefined].map((w) => [...(w ?? "")][0] ?? "");
  return { initials: letters.join("").toUpperCase().slice(0, 8), color: (fromBase64url(page.id)[0] ?? 0) % COLORS };
}

// ---- What the owner sees ----------------------------------------------------------------------------------------------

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
function stateOf(i: ItemRow, page: PageRow, seen: Seen): ItemView["state"] {
  const behind = page.rev > page.projected_rev;
  if (i.may === 0) {
    if (i.live_at !== null) return "trying";
    if (i.check_state === "refused") return "refused";
    const own = i.visibility === "me" || i.trashed === 1 || page.publishing !== "on";
    return i.hidden_at === null && (own || (i.visibility === "page" && page.on_at === null)) ? "private" : "hidden";
  }
  if (i.open === 1) {
    if (i.live_at === null) return "trying";
    return behind && (seen.failed || seen.now - page.rev > LATE_MS) ? "trying" : "live";
  }
  if (i.live_at !== null) return behind ? "trying" : "updating";
  const ready = i.check_state === "clear" && (i.link_id !== null || i.copy_key !== null);
  return ready || i.check_state === "review" ? "looking" : "checking";
}

/** Why a file is not ready, where waiting alone will not do; null while it may still become so by itself. */
function unready(i: ItemRow): "unprepared" | "held" | "uncheckable" | null {
  if (i.check_state === "waiting" && UNCHECKABLE.includes(i.hidden_why)) return "uncheckable";
  if (i.status === "skipped") return "held";
  const again = (RETRYABLE as readonly string[]).includes(i.error ?? "") && (i.attempts ?? 0) < MAX_ATTEMPTS;
  return i.status === "failed" && !again ? "unprepared" : null;
}

/** After Yes the owner has nothing to read first: the PDF has the words. Words left out are not offered again. */
export function textStateOf(i: ItemRow): ItemView["textState"] {
  if (i.text !== 1) return null;
  if (i.text_state !== "made") return i.text_state ?? "making";
  if (i.words_refused === 1) return "refused";
  if (i.pdf !== 1 && i.text_agreed !== i.text_hash) return "read";
  return i.words_out === 1 ? "on" : "waiting";
}

const pdfStateOf = (i: ItemRow): ItemView["pdfState"] =>
  i.pdf !== 1 || i.pdf_out === 1 ? null : i.pdf_refused === 1 ? "refused" : "waiting";

function itemOf(i: ItemRow, page: PageRow, origin: string, seen: Seen): ItemView {
  const state = stateOf(i, page, seen);
  const waits = state === "checking" || state === "updating";
  const again = i.visibility === "me" && i.visibility_was !== "me" ? i.visibility_was : null;
  return {
    id: i.id,
    source: (i.file_id ?? i.link_id) as string,
    kind: kindOf(i),
    title: i.title,
    visibility: i.visibility,
    state,
    meanwhile: state !== "trying" ? null : i.may === 0 ? "open" : i.live_at === null ? "nothing" : "before",
    reason: state === "refused" || state === "hidden" ? "neutral" : waits && i.file_id !== null ? unready(i) : null,
    address: i.visibility === "me" ? null : `${origin}/i/${i.slug}`,
    pdf: i.pdf === null ? null : i.pdf === 1,
    pdfState: pdfStateOf(i),
    text: i.text === null ? null : i.text === 1,
    textState: textStateOf(i),
    about: i.about,
    again,
    replaced: again !== null && i.file_id !== null && i.calm_at === null,
  };
}

/** The editor's whole page. `rows` null: a member who has none yet. */
export function viewOf(
  rows: Rows | null,
  site: { origin: string; kinds: readonly PublicKind[] },
  seen: Seen,
): PageView {
  const kinds = [...site.kinds];
  if (!rows) {
    const none = {
      name: null,
      address: null,
      newName: null,
      renameAt: null,
      title: "",
      about: "",
      on: false,
      openByLink: 0,
    };
    const rest = { searchable: false, publishing: "on" as const, initials: "", color: 0, picture: null };
    return { kinds, ...none, ...rest, sections: [{ id: null, title: null, items: [] }], room: ITEMS_MAX };
  }
  const { page } = rows;
  const name = currentName(rows);
  const items = rows.items.filter((i) => i.role === "item");
  const picture = rows.items.find((i) => i.role === "picture");
  const view = (i: ItemRow) => itemOf(i, page, site.origin, seen);
  return {
    kinds,
    name: name?.name ?? null,
    address: name ? `${site.origin}/${name.name}` : null,
    newName: rows.names.find((n) => n.current === 2)?.name ?? null,
    renameAt: renameAt(page, name, seen.now),
    title: page.title,
    about: page.about,
    on: page.on_at !== null,
    openByLink: items.filter((i) => i.visibility === "link" && i.open === 1).length,
    searchable: page.searchable === 1,
    publishing: page.publishing,
    ...markOf(page, name?.name ?? ""),
    picture: picture ? view(picture) : null,
    sections: [{ id: null, title: null }, ...rows.sections].map((s) => ({
      ...s,
      items: items.filter((i) => i.section_id === s.id).map(view),
    })),
    room: Math.max(0, ITEMS_MAX - items.length),
  };
}

/** The last OPENS_DAYS full days, from the page's first one on. */
export async function opensOf(db: Db, userId: string, now: number): Promise<ReturnType<typeof opensView.parse>> {
  const page = await db
    .prepare("SELECT id, created_at FROM public_page WHERE user_id = ?1")
    .bind(userId)
    .first<{ id: string; created_at: number }>();
  if (!page) return { days: [], page: [], items: [] };
  const { results: items } = await db
    .prepare("SELECT id FROM public_item WHERE user_id = ?1 AND role = 'item' ORDER BY position, created_at, id")
    .bind(userId)
    .all<{ id: string }>();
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
  return { days, page: line(page.id), items: items.map(({ id }) => ({ id, opens: line(id) })) };
}

// ---- Writes -----------------------------------------------------------------------------------------------------------

/** Goes in every batch that changes what a page shows. It also passes a higher number a restore took back. */
export const bump = (db: Db, userId: string, now: number): Statement =>
  db.prepare("UPDATE public_page SET rev = max(rev + 1, ?2) WHERE user_id = ?1").bind(userId, now);

/** The addresses of the member's items that `where` picks (?1 the member, ?3 its value) are dead from here on. */
const endAddress = (db: Db, userId: string, now: number, where: string, value: string): Statement =>
  db
    .prepare(
      `INSERT OR IGNORE INTO public_gone (slug, user_id, at, item_id, source_id)
       SELECT slug, user_id, ?2, id, coalesce(file_id, link_id) FROM public_item WHERE user_id = ?1 AND ${where}`,
    )
    .bind(userId, now, value);

const RENAME_FREE_MS = 7 * DAY_MS;
const RENAME_EVERY_MS = 30 * DAY_MS;
const FORWARD_MS = 365 * DAY_MS;

function renameAt(page: PageRow, name: NameRow | null, now: number): number | null {
  if (!name || now < page.created_at + RENAME_FREE_MS) return null;
  const at = name.created_at + RENAME_EVERY_MS;
  return at > now ? at : null;
}

/**
 * What stays of a name once its account is erased: the key under which nobody gets it again, and no name. It is made
 * with CODE_PEPPER, as a blocked address is (moderation/blocks.ts).
 */
export const erasedName = async (pepper: string, key: string): Promise<string> =>
  `v1:${await hmacHex(pepper, `name:${key}`)}`;

/**
 * Whether the member can have what they typed. Without the pepper no erased name can be told, so none is free. Another
 * spelling of a name of their own is `taken`: the table keeps one row for all look-alikes, so the old spelling could neither forward nor be closed.
 */
export async function answerName(
  db: Db,
  userId: string,
  typed: string,
  now: number,
  pepper: string | null,
): Promise<NameAnswer> {
  const name = nameOf(typed);
  const refused = nameRefusal(name);
  if (refused) return refused;
  if (!pepper) return "taken";
  const holder = await db
    .prepare("SELECT name, user_id, current FROM public_name WHERE skeleton IN (?1, ?2)")
    .bind(skeleton(name), await erasedName(pepper, skeleton(name)))
    .first<{ name: string | null; user_id: string | null; current: number }>();
  if (holder && (holder.user_id !== userId || holder.name !== name)) return "taken";
  if (holder?.current === 1) return "yours";
  if (holder?.current === 2) return "looking";
  const page = await db.prepare("SELECT * FROM public_page WHERE user_id = ?1").bind(userId).first<PageRow>();
  const mine = await db
    .prepare("SELECT name, current, until, created_at FROM public_name WHERE user_id = ?1 AND current = 1")
    .bind(userId)
    .first<NameRow>();
  if (page && renameAt(page, mine, now) !== null) return "wait";
  if (holder) return "free";
  const room = await db.prepare(`SELECT ${HAS_ROOM} AS room`).bind(userId).first<{ room: number }>();
  return room?.room === 1 ? "free" : "full";
}

/** One more name fits. The one that waits and never was a name does not count: the next one takes its place. */
const HAS_ROOM = `((SELECT count(*) FROM public_name c
  WHERE c.user_id = ?1 AND NOT (c.current = 2 AND c.until IS NULL)) < ${NAMES_MAX})`;

/** The name that waits for a look waits no more: one that was left goes on forwarding, another is free again. */
const withdraw = (db: Db, userId: string, when: string, ...more: unknown[]): Statement[] =>
  [
    `DELETE FROM public_name WHERE user_id = ?1 AND current = 2 AND until IS NULL AND ${when}`,
    `UPDATE public_name SET current = 0 WHERE user_id = ?1 AND current = 2 AND ${when}`,
  ].map((sql) => db.prepare(sql).bind(userId, ...more));

/** The name that waits is the page's from here on, and the one before it forwards. For the batch of a look. */
export const letName = (
  db: Db,
  userId: string,
  now: number,
  when = "1",
  binds: readonly unknown[] = [],
): Statement[] => [
  db
    .prepare(
      `UPDATE public_name SET current = 0, until = ? WHERE user_id = ? AND current = 1
         AND user_id IN (SELECT user_id FROM public_name WHERE current = 2) AND ${when}`,
    )
    .bind(now + FORWARD_MS, userId, ...binds),
  db
    .prepare(
      `UPDATE public_name SET current = 1, until = NULL, created_at = ? WHERE user_id = ? AND current = 2 AND ${when}`,
    )
    .bind(now, userId, ...binds),
];

/**
 * Claims or changes the name; the answer is what it now is to the member. Once a person has looked at the page, another
 * name waits for a look too, and the page stays where it is.
 */
export async function claimName(
  db: BatchDb,
  userId: string,
  typed: string,
  now: number,
  pepper: string | null,
): Promise<NameAnswer> {
  const answer = await answerName(db, userId, typed, now, pepper);
  const waits = "SELECT 1 FROM public_name WHERE user_id = ?1 AND current = 2";
  if (answer === "yours" && (await db.prepare(waits).bind(userId).first()))
    await db.batch([...withdraw(db, userId, "1"), bump(db, userId, now)]);
  if (answer !== "free" || !pepper) return answer;
  const name = nameOf(typed);
  const key = skeleton(name);
  const erased = await erasedName(pepper, key);
  // Two at once: the batches run one after the other, and the second finds the row there. Its old name then stays.
  const free = `(NOT EXISTS (SELECT 1 FROM public_name o WHERE o.skeleton IN (?2, ?3) AND o.user_id IS NOT ?1)
    AND (${HAS_ROOM} OR EXISTS (SELECT 1 FROM public_name o WHERE o.skeleton = ?2)))`;
  const looked = "EXISTS (SELECT 1 FROM public_page WHERE user_id = ?1 AND reviewed_at IS NOT NULL)";
  await db.batch([
    db
      .prepare("INSERT OR IGNORE INTO public_page (user_id, id, created_at) VALUES (?1, ?2, ?3)")
      .bind(userId, newRef(), now),
    ...withdraw(db, userId, free, key, erased),
    db
      .prepare(
        `UPDATE public_name SET current = 0, until = ?4 WHERE user_id = ?1 AND current = 1 AND ${free} AND NOT ${looked}`,
      )
      .bind(userId, key, erased, now + FORWARD_MS),
    db
      .prepare(
        `INSERT INTO public_name (skeleton, name, user_id, current, created_at)
         SELECT ?2, ?4, ?1, CASE WHEN ${looked} THEN 2 ELSE 1 END, ?5 WHERE ${free}
         ON CONFLICT (skeleton) DO UPDATE SET current = excluded.current, created_at = excluded.created_at,
           until = CASE excluded.current WHEN 2 THEN until END`,
      )
      .bind(userId, key, erased, name, now),
    bump(db, userId, now),
  ]);
  return answerName(db, userId, name, now, pepper);
}

export async function changePage(
  db: BatchDb,
  userId: string,
  to: ReturnType<typeof pageBody.parse>,
  now: number,
): Promise<void> {
  const flag = (value: boolean | undefined) => (value === undefined ? null : Number(value));
  await db.batch([
    db
      .prepare(
        `UPDATE public_page SET title = COALESCE(?2, title), about = COALESCE(?3, about),
           searchable = COALESCE(?4, searchable),
           on_at = CASE ?5 WHEN 1 THEN COALESCE(on_at, ?6) WHEN 0 THEN NULL ELSE on_at END WHERE user_id = ?1`,
      )
      .bind(userId, to.title ?? null, to.about ?? null, flag(to.searchable), flag(to.on), now),
    bump(db, userId, now),
  ]);
}

/**
 * Sets who sees one item. `me` ends its address. Shown again it gets a new one, unless the old one never ended: that is
 * an item the trash took off, which comes back where it was. `extra` is more of the item's own row to set.
 */
export function setVisibility(db: Db, userId: string, id: string, to: Visibility, now: number): Statement[] {
  if (to === "me")
    return [
      endAddress(db, userId, now, "id = ?3 AND (visibility != 'me' OR visibility_was IS NOT NULL)", id),
      db
        .prepare("UPDATE public_item SET visibility = 'me', visibility_was = NULL WHERE user_id = ?1 AND id = ?2")
        .bind(userId, id),
    ];
  const dead = "EXISTS (SELECT 1 FROM public_gone g WHERE g.slug = public_item.slug)";
  return [
    db
      .prepare(
        `UPDATE public_item SET visibility = ?3, visibility_was = NULL,
           slug = CASE WHEN ${dead} THEN ?4 ELSE slug END,
           live_at = CASE WHEN ${dead} THEN NULL ELSE live_at END,
           copy_key = CASE WHEN ${dead} THEN NULL ELSE copy_key END
         WHERE user_id = ?1 AND id = ?2`,
      )
      .bind(userId, id, to, newRef()),
  ];
}

/** An answer of a write that can refuse: the ids it changed, or why not. */
export type Written = { ok: true; ids: string[] } | { ok: false; error: WriteError };
type WriteError = "wrong_state" | "file_not_found" | "file_type_refused" | "not_found" | "bad_request";
const refuse = (error: WriteError): Written => ({ ok: false, error });

interface Source {
  id: string;
  title: string;
  kind: PublicKind;
}

/** The member's own files or links among `ids`, out of the trash, in the order asked; null when one is not there. */
async function sourcesOf(db: Db, userId: string, table: "file" | "link", ids: readonly string[]) {
  if (ids.length === 0) return [];
  const { results } = await db
    .prepare(
      `SELECT id, name, ${table === "file" ? "ext" : "NULL AS ext"} FROM library_${table}
       WHERE user_id = ?1 AND trashed_at IS NULL AND id IN (SELECT value FROM json_each(?2))`,
    )
    .bind(userId, JSON.stringify(ids))
    .all<{ id: string; name: string; ext: string | null }>();
  const found = new Map(results.map((r) => [r.id, r]));
  const sources: Source[] = [];
  for (const id of new Set(ids)) {
    const row = found.get(id);
    if (!row) return null;
    const bare = row.ext === null ? row.name : row.name.replace(/\.[^.]+$/, "");
    const link_id = table === "link" ? id : null;
    sources.push({ id, title: (bare || row.name).slice(0, TITLE_MAX), kind: kindOf({ link_id, ext: row.ext }) });
  }
  return sources;
}

const hasPages = (kind: PublicKind): boolean => kind !== "link" && kind !== "image";

/**
 * What the owner says of a file's words; null or undefined leaves an answer as it is, and only undefined does for
 * `about`. Words they no longer want out have to be read again before they go out later. `calm`: when they said that it
 * shows no serious violence.
 */
const setAnswers = (
  db: Db,
  userId: string,
  id: string,
  to: { pdf: number | null; text: number | null; about: string | null | undefined; calm: number | null },
): Statement =>
  db
    .prepare(
      `UPDATE public_item SET pdf = COALESCE(?3, pdf), text = COALESCE(?4, text),
         text_agreed = CASE WHEN ?4 = 0 THEN NULL ELSE text_agreed END,
         about = CASE ?5 WHEN 1 THEN ?6 ELSE about END, calm_at = COALESCE(?7, calm_at) WHERE user_id = ?1 AND id = ?2`,
    )
    .bind(userId, id, to.pdf, to.text, Number(to.about !== undefined), to.about || null, to.calm);

/** Show Text: the owner has read the words `hash` is of. */
export async function agreeText(
  db: BatchDb,
  userId: string,
  item: ItemRow,
  hash: string,
  now: number,
): Promise<Written> {
  const [done] = await db.batch([
    db
      .prepare(
        `UPDATE public_item SET text_agreed = ?3
         WHERE user_id = ?1 AND id = ?2 AND text = 1 AND text_state = 'made' AND text_hash = ?3`,
      )
      .bind(userId, item.id, hash),
    bump(db, userId, now),
  ]);
  return done?.meta.changes ? { ok: true, ids: [item.id] } : refuse("wrong_state");
}

/**
 * For the job that makes a file's words, once it has ended: `hash` is of the object it stored, null when it made none.
 * Other words than a look has shown wait for one (rule.ts). Goes in one batch.
 */
export const textMade = (
  db: Db,
  fileId: string,
  state: "made" | "none" | "failed",
  hash: string | null,
  now: number,
): Statement[] => [
  db.prepare("UPDATE public_item SET text_state = ?2, text_hash = ?3 WHERE file_id = ?1").bind(fileId, state, hash),
  db
    .prepare(
      `UPDATE public_page SET rev = max(rev + 1, ?2)
       WHERE user_id IN (SELECT user_id FROM public_item WHERE file_id = ?1)`,
    )
    .bind(fileId, now),
];

/** First in the batch of a change to an item: fails all of it unless the item still shows what the change was asked for. */
const stillShows = (db: Db, userId: string, id: string, source: string | null): Statement =>
  db
    .prepare(
      `UPDATE public_item SET section_id = 'another source'
       WHERE user_id = ?1 AND id = ?2 AND COALESCE(file_id, link_id) IS NOT ?3`,
    )
    .bind(userId, id, source);

/** Writes all of it, or nothing: the same call twice at once, a section deleted since, or an item that shows another file. */
async function writeItems(db: BatchDb, ids: string[], batch: Statement[]): Promise<Written> {
  try {
    await db.batch(batch);
  } catch (error) {
    if (isConstraintError(error)) return refuse("wrong_state");
    throw error;
  }
  return { ok: true, ids };
}

/** Shows files and links. One with an item already changes to what is asked. */
export async function showItems(
  db: BatchDb,
  userId: string,
  rows: Rows,
  ask: ReturnType<typeof showBody.parse>,
  kinds: readonly PublicKind[],
  now: number,
): Promise<Written> {
  const files = await sourcesOf(db, userId, "file", ask.files ?? []);
  const links = await sourcesOf(db, userId, "link", ask.links ?? []);
  if (!files || !links) return refuse("file_not_found");
  const all = [...files, ...links];
  if (all.some((s) => !kinds.includes(s.kind))) return refuse("file_type_refused");
  // The sheet asks this with neither answer chosen; a call without it must not decide it.
  if (ask.pdf === undefined && files.some((s) => hasPages(s.kind))) return refuse("bad_request");
  if (ask.section !== null && !rows.sections.some((s) => s.id === ask.section)) return refuse("not_found");
  const items = rows.items.filter((i) => i.role === "item");
  const shown = new Map(items.map((i) => [i.file_id ?? i.link_id, i.id]));
  if (items.length + all.filter((s) => !shown.has(s.id)).length > ITEMS_MAX) return refuse("wrong_state");

  const ids: string[] = [];
  const batch: Statement[] = [];
  for (const s of all) {
    const pdf = hasPages(s.kind) ? Number(ask.pdf) : null;
    const text = hasPages(s.kind) ? Number(ask.pdf || ask.text === true) : null;
    const about = s.kind === "link" ? undefined : ask.about;
    const calm = s.kind !== "link" && ask.violence === false ? now : null;
    const known = shown.get(s.id);
    const id = known ?? newRef();
    ids.push(id);
    if (known !== undefined) {
      batch.push(
        stillShows(db, userId, id, s.id),
        ...setVisibility(db, userId, id, ask.visibility, now),
        db
          .prepare("UPDATE public_item SET section_id = ?3 WHERE user_id = ?1 AND id = ?2")
          .bind(userId, id, ask.section),
        setAnswers(db, userId, id, { pdf, text, about, calm }),
      );
      continue;
    }
    const table = s.kind === "link" ? "link" : "file";
    batch.push(
      db
        .prepare(
          `INSERT INTO public_item (id, user_id, slug, ${table}_id, section_id, position, visibility, title, pdf, text, about, calm_at, created_at)
           SELECT ?2, ?1, ?3, s.id, ?5, (SELECT COALESCE(max(position), -1) + 1 FROM public_item WHERE user_id = ?1), ?6, ?7, ?8, ?9, ?10, ?11, ?12
           FROM library_${table} s WHERE s.id = ?4 AND s.user_id = ?1 AND s.trashed_at IS NULL
             AND (SELECT count(*) FROM public_item WHERE user_id = ?1 AND role = 'item') < ${ITEMS_MAX}`,
        )
        .bind(userId, id, newRef(), s.id, ask.section, ask.visibility, s.title, pdf, text, about || null, calm, now),
    );
  }
  return writeItems(db, ids, [...batch, bump(db, userId, now)]);
}

/** An item of the page by its id; the page's picture has its own route. */
export const itemIn = (rows: Rows | null, id: string): ItemRow | null =>
  rows?.items.find((i) => i.id === id && i.role === "item") ?? null;

export async function changeItem(
  db: BatchDb,
  userId: string,
  item: ItemRow,
  to: Partial<ReturnType<typeof itemBody.parse>>,
  now: number,
): Promise<Written> {
  const kind = kindOf(item);
  const pages = hasPages(kind);
  // `text: false` alone cannot be meant while the PDF is out: it has the words in it.
  if (pages && to.text === false && (to.pdf ?? item.pdf === 1)) return refuse("bad_request");
  const opens = item.visibility === "me" && (to.visibility ?? "me") !== "me";
  if (opens && kind !== "link" && to.violence !== false) return refuse("bad_request");
  const pdf = to.pdf === undefined || !pages ? null : Number(to.pdf);
  // A bare answer about the PDF is one about the words too: Yes or No.
  const text = to.text ?? to.pdf;
  return writeItems(
    db,
    [item.id],
    [
      stillShows(db, userId, item.id, item.file_id ?? item.link_id),
      ...(to.visibility === undefined ? [] : setVisibility(db, userId, item.id, to.visibility, now)),
      db
        .prepare("UPDATE public_item SET title = COALESCE(?3, title) WHERE user_id = ?1 AND id = ?2")
        .bind(userId, item.id, to.title ?? null),
      setAnswers(db, userId, item.id, {
        pdf,
        text: text === undefined || !pages ? null : Number(text),
        about: kind === "link" ? undefined : to.about,
        calm: kind !== "link" && to.violence === false ? now : null,
      }),
      bump(db, userId, now),
    ],
  );
}

/**
 * For the writer that replaces a file or link by another one: its item stays
 * where it is with nothing decided about the new content, neither by a check nor by a person. Another file is Only Me
 * until its owner has answered for it, and keeps its address for Show Again, as in the trash. New
 * content is checked anew. One that was taken down stays so, and one that a check refused keeps that answer: what
 * follows from a takedown is read from there. Goes in that batch.
 */
export const changeSource = (
  db: Db,
  userId: string,
  from: string,
  to: string,
  now: number,
  when = "true",
): Statement[] => [
  db
    .prepare(
      `UPDATE public_item SET file_id = CASE WHEN file_id IS NULL THEN NULL ELSE ?3 END,
         link_id = CASE WHEN link_id IS NULL THEN NULL ELSE ?3 END, copy_key = NULL, kept_at = NULL,
         text_state = NULL, text_hash = NULL, text_agreed = NULL, passed_text = NULL, passed_pdf = NULL,
         calm_at = NULL,
         visibility_was = CASE WHEN file_id IS NOT NULL AND visibility != 'me' THEN visibility ELSE visibility_was END,
         visibility = CASE WHEN file_id IS NOT NULL THEN 'me' ELSE visibility END,
         check_state = CASE WHEN hidden_at IS NULL OR check_state != 'refused' THEN 'waiting' ELSE check_state END,
         check_key = CASE WHEN hidden_at IS NOT NULL THEN check_key END,
         checked_at = CASE WHEN hidden_at IS NOT NULL THEN checked_at END,
         hidden_why = CASE WHEN hidden_at IS NOT NULL THEN hidden_why END,
         passed_id = CASE WHEN link_id IS NULL THEN passed_id END
       WHERE user_id = ?1 AND (file_id = ?2 OR link_id = ?2) AND ${when}`,
    )
    .bind(userId, from, to),
  bump(db, userId, now),
];

const inLibrary = (id: string, trashed: "NULL" | "NOT NULL") =>
  `EXISTS (SELECT 1 FROM library_file WHERE id = ${id} AND trashed_at IS ${trashed}
     UNION ALL SELECT 1 FROM library_link WHERE id = ${id} AND trashed_at IS ${trashed})`;
/**
 * `changeSource` right behind the statement that trashes `from` for `to`, and only if that one held. A `to` that is
 * shown already keeps its own item, and the item of `from` goes with it (follow.ts).
 */
export const replaceSource = (db: Db, userId: string, from: string, to: string, now: number): Statement[] =>
  changeSource(
    db,
    userId,
    from,
    to,
    now,
    `${inLibrary("?2", "NOT NULL")} AND ${inLibrary("?3", "NULL")} AND NOT EXISTS (
       SELECT 1 FROM public_item o WHERE (o.file_id = ?3 OR o.link_id = ?3) AND o.role = public_item.role)`,
  );

export async function newAddress(db: BatchDb, userId: string, item: ItemRow, now: number): Promise<Written> {
  if (item.visibility === "me") return refuse("wrong_state");
  await db.batch([
    endAddress(db, userId, now, "id = ?3", item.id),
    db
      .prepare("UPDATE public_item SET slug = ?3, live_at = NULL, copy_key = NULL WHERE user_id = ?1 AND id = ?2")
      .bind(userId, item.id, newRef()),
    bump(db, userId, now),
  ]);
  return { ok: true, ids: [item.id] };
}

const dropItem = (db: Db, userId: string, now: number, where: string, value: string): Statement[] => [
  endAddress(db, userId, now, where, value),
  // ?2 stays bound to the same value as in `endAddress`, so one `where` serves all three.
  db
    .prepare(
      `DELETE FROM public_open WHERE ?2 IS NOT NULL
         AND of_id IN (SELECT id FROM public_item WHERE user_id = ?1 AND ${where})`,
    )
    .bind(userId, now, value),
  db.prepare(`DELETE FROM public_item WHERE user_id = ?1 AND ?2 IS NOT NULL AND ${where}`).bind(userId, now, value),
];

export async function removeItem(db: BatchDb, userId: string, id: string, now: number): Promise<void> {
  await db.batch([...dropItem(db, userId, now, "id = ?3", id), bump(db, userId, now)]);
}

/**
 * The page's own picture, of which the owner has said that it shows no serious violence (pictureBody). Another one is
 * another item, with an address and a check of its own.
 */
export async function setPicture(
  db: BatchDb,
  userId: string,
  rows: Rows,
  file: string | null,
  kinds: readonly PublicKind[],
  now: number,
): Promise<Written> {
  if (file !== null) {
    const [source] = (await sourcesOf(db, userId, "file", [file])) ?? [];
    if (!source) return refuse("file_not_found");
    if (source.kind !== "image" || !kinds.includes("image")) return refuse("file_type_refused");
  }
  const before = rows.items.find((i) => i.role === "picture");
  if (before && before.file_id === file && before.visibility === "page") return { ok: true, ids: [] };
  await db.batch([
    ...dropItem(db, userId, now, "role = ?3", "picture"),
    // No title: the file's name is not for visitors, and nobody was asked for one.
    ...(file === null
      ? []
      : [
          db
            .prepare(
              `INSERT INTO public_item (id, user_id, slug, role, file_id, visibility, title, calm_at, created_at)
               VALUES (?1, ?2, ?3, 'picture', ?4, 'page', '', ?5, ?5)`,
            )
            .bind(newRef(), userId, newRef(), file, now),
        ]),
    bump(db, userId, now),
  ]);
  return { ok: true, ids: [] };
}

export async function addSection(
  db: BatchDb,
  userId: string,
  rows: Rows,
  title: string,
  now: number,
): Promise<Written> {
  if (rows.sections.length >= SECTIONS_MAX) return refuse("wrong_state");
  const id = newRef();
  const [done] = await db.batch([
    db
      .prepare(
        `INSERT INTO public_section (id, user_id, title, position)
         SELECT ?1, ?2, ?3, (SELECT COALESCE(max(position), -1) + 1 FROM public_section WHERE user_id = ?2)
         WHERE (SELECT count(*) FROM public_section WHERE user_id = ?2) < ${SECTIONS_MAX}`,
      )
      .bind(id, userId, title),
    bump(db, userId, now),
  ]);
  return done?.meta.changes ? { ok: true, ids: [id] } : refuse("wrong_state");
}

/** Renames a heading, or removes it with a null title: its items stay, under none. */
export async function changeSection(
  db: BatchDb,
  userId: string,
  id: string,
  title: string | null,
  now: number,
): Promise<Written> {
  const change =
    title === null
      ? db.prepare("DELETE FROM public_section WHERE user_id = ?1 AND id = ?2").bind(userId, id)
      : db.prepare("UPDATE public_section SET title = ?3 WHERE user_id = ?1 AND id = ?2").bind(userId, id, title);
  const [done] = await db.batch([change, bump(db, userId, now)]);
  // More than one for a heading with items: D1 counts the rows its foreign key sets to NULL.
  return done?.meta.changes ? { ok: true, ids: [id] } : refuse("not_found");
}

/** The whole order. What it leaves out moves behind what it names. */
export async function setOrder(
  db: BatchDb,
  userId: string,
  order: ReturnType<typeof orderBody.parse>["sections"],
  now: number,
): Promise<void> {
  const headings = order.flatMap((s) => (s.id === null ? [] : [s.id]));
  const items = order.flatMap((s) => s.items.map((id) => ({ id, s: s.id }))).map((i, p) => ({ ...i, p }));
  const behind = (table: string, count: number) =>
    db.prepare(`UPDATE public_${table} SET position = position + ?2 WHERE user_id = ?1`).bind(userId, count);
  await db.batch([
    behind("section", headings.length),
    db
      .prepare(
        `UPDATE public_section SET position = x.key FROM json_each(?2) x
         WHERE public_section.user_id = ?1 AND public_section.id = x.value`,
      )
      .bind(userId, JSON.stringify(headings)),
    behind("item", items.length),
    db
      .prepare(
        `UPDATE public_item SET position = x.value ->> 'p',
           section_id = (SELECT id FROM public_section WHERE id = x.value ->> 's' AND user_id = ?1)
         FROM json_each(?2) x WHERE public_item.user_id = ?1 AND public_item.id = x.value ->> 'id'`,
      )
      .bind(userId, JSON.stringify(items)),
    bump(db, userId, now),
  ]);
}

/** Whether a file's conversion is over and can be copied. */
export const isReady = (i: ItemRow): boolean => i.outputs !== null && isFinal(i.status ?? "", i.stage);
