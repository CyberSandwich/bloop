// Brings the public bucket in step with a member's rows: manifests and copies (seam: public pages).
//
// The rows decide, the bucket follows, and any number of runs for one page may overlap. What keeps an older run from
// showing what a newer one took down:
// 1. The ETag of what is stored is read BEFORE the rows, and each put holds only for that ETag. Every write has bytes of
//    its own (manifest.ts `w`), so an ETag never comes back.
// 2. `live_at` is set before an item is first put, and only while `rev` is still the one that was read. So a run that
//    closes an item knows from the row that an address may be open, and always writes, even over nothing.
// 3. `projected_rev` is set only while `rev` is still the one that was read; else the run starts again.
// 4. What is open, and to whom, is read with the rows: a run whose setup was made from another word of the switches writes
//    nothing, and starts again with one made from the word that stands.
// Closing comes before opening: the "gone" manifests, then the page, then what is new, and copies only after all that.
// A part that cannot be written keeps no other from being closed. One whose manifest cannot be made is closed itself, and
// the run then never says that it is done.

import { z } from "zod";
import { MIB } from "../../../public/js/shared/units.js";
import {
  type AtItem,
  type AtPage,
  atItem,
  atPage,
  copiesPrefix,
  copyKey,
  decode,
  encode,
  type FileManifest,
  type ItemManifest,
  itemKey,
  type PageFolder,
  type PageItem,
  type PageManifest,
  type PublicKind,
  pageKey,
  slideText,
} from "../../shared/public/manifest.ts";
import { type BatchDb, dbOf, type Statement } from "../auth/db.ts";
import { outputKey, prefixOf } from "../convert/keys.ts";
import { type Outputs, outputsSchema } from "../convert/results.ts";
import { errorName } from "../cron.ts";
import { newRef, sha256Hex } from "../ids.ts";
import { bucketOf } from "../library/bucket.ts";
import { mayDelete } from "../library/restore-guard.ts";
import { dayOf } from "../metrics.ts";
import { bump } from "./items.ts";
import { currentName, type ItemRow, isReady, kindOf, markOf, pictureIn, type Rows, readRows } from "./rows.ts";
import { checked, ITEM_FROM, mayShow, type Only, PDF_OUT, WORDS_OUT } from "./rule.ts";

/** The slice of the public bucket used here. `put` answers null when `onlyIf` did not hold. */
export interface PublicBucket {
  get(key: string): Promise<{ etag: string; uploaded: Date; text(): Promise<string> } | null>;
  head(key: string): Promise<{ size: number } | null>;
  put(
    key: string,
    value: ReadableStream<Uint8Array> | string,
    options?: { onlyIf?: { etagMatches: string } | { etagDoesNotMatch: string } },
  ): Promise<{ etag: string } | null>;
  list(options: { prefix: string; cursor?: string; startAfter?: string }): Promise<{
    objects: { key: string; uploaded: Date }[];
    truncated: boolean;
    cursor?: string;
  }>;
  delete(keys: string[]): Promise<void>;
}

/** What public pages need to run. There is none without the bucket, and then nothing here does. */
export interface PublicSetup {
  env: { DB: unknown; LIBRARY: unknown };
  db: BatchDb;
  pages: PublicBucket;
  /** The kinds that are open, and the public address with no slash at the end. */
  kinds: readonly PublicKind[];
  origin: string;
  /** The accounts that have pages, by id; null for all. */
  only: Only;
  /** What the switches said when this was made from them (gate.ts `saidIn`), and the way to make it from what they say now. */
  asked?: { said: string; again: () => Promise<PublicSetup | null> };
}

export function setupOf(
  env: { DB: unknown; LIBRARY: unknown; PUBLIC_PAGES?: unknown },
  site: Pick<PublicSetup, "kinds" | "origin"> & Partial<Pick<PublicSetup, "only" | "asked">>,
): PublicSetup | null {
  if (!env.PUBLIC_PAGES) return null;
  const { kinds, origin, only = null, asked } = site;
  const pages = env.PUBLIC_PAGES as PublicBucket;
  return { env, db: dbOf(env.DB), pages, kinds, origin, only, ...(asked && { asked }) };
}

// ---- What the bucket should hold ----------------------------------------------------------------------------------------

type Bare<T> = T extends unknown ? Omit<T, "v" | "w"> : never;
type WantPage = Bare<AtPage>;
type WantItem = Bare<AtItem>;
const GONE = { is: "gone" } as const;

/** Visitors saw it here and its owner still shows it, but the new pages are not ready. */
const updating = (i: ItemRow): boolean => i.may === 1 && i.open === 0 && i.live_at !== null;

/** The folders that hold one of `items`, themselves or below: a name with nothing in it says what its owner took away. */
function holding(folders: readonly PageFolder[], items: readonly Pick<PageItem, "folder">[]): PageFolder[] {
  const of = new Map(folders.map((f) => [f.id, f]));
  const used = new Set<string>();
  for (const { folder } of items)
    for (let f = of.get(folder ?? ""); f && !used.has(f.id); f = of.get(f.parent ?? "")) used.add(f.id);
  return folders.filter((f) => used.has(f.id));
}

/** The item in the page's list; none while visitors have nothing of it. */
function lineOf(i: ItemRow): PageItem[] {
  const placed = { slug: i.slug, title: i.title, folder: i.section_id, at: dayOf(i.created_at) };
  if (updating(i)) return [{ ...placed, kind: "updating" }];
  if (i.open === 0) return [];
  const kind = kindOf(i);
  if (kind === "link") return [{ ...placed, kind, url: i.url as string }];
  // A file converted anew has none for a while. Its copy stays open, so its line does too.
  const made = i.outputs === null ? null : outputsOf(i);
  const bytes = made && bytesOf(i, kind, made);
  return [
    {
      ...{ ...placed, kind, copy: i.copy_key as string, pages: made?.groups.slides ? made.rendered : 0 },
      ...(i.ext && { ext: i.ext }),
      ...(bytes && { bytes }),
    },
  ];
}
/** The size of what Download gives: the PDF where visitors have it, or a picture's largest JPEG; 0 for nothing. */
function bytesOf(i: ItemRow, kind: PublicKind, { files }: Outputs): number {
  const size = (path: string) => files.find((f) => f.path === path)?.size ?? 0;
  if (kind === "image") return size("i/3840.jpg") || size("i/1920.jpg");
  return i.pdf_out === 1 && i.copy_pdf === 1 && servesPdf(i) ? size("doc.pdf") : 0;
}

/** `also`: folders that are there for what is not in the list. */
function wantPage(rows: Rows, name: string, now: number, also: readonly Pick<PageItem, "folder">[] = []): WantPage {
  const { page } = rows;
  const row = rows.names.find((n) => n.name === name);
  const current = currentName(rows);
  if (page.open === 0 || !row || !current) return GONE;
  if (row.current !== 1) return (row.until ?? 0) > now ? { is: "moved", to: current.name } : GONE;
  const items = rows.items.filter((i) => i.role === "item" && i.visibility === "page").flatMap(lineOf);
  const picture = pictureIn(rows);
  return {
    is: "page",
    id: page.id,
    name,
    title: page.title,
    about: page.about,
    search: page.searchable === 1,
    ...markOf(page, name),
    picture: picture?.open === 1 ? { slug: picture.slug, copy: picture.copy_key as string } : null,
    folders: holding(
      rows.sections.map((s) => ({ id: s.id, title: s.title, parent: s.parent_id })),
      [...items, ...also],
    ),
    items,
  };
}

/** The item without what only its files tell (`fileParts`). */
function wantItem(rows: Rows, i: ItemRow): WantItem | { is: "file"; base: Pick<FileManifest, "page" | "search"> } {
  // An item shared by its link names nobody.
  const onPage = i.visibility === "page";
  const base = {
    page: onPage ? (currentName(rows)?.name ?? null) : null,
    search: onPage && rows.page.searchable === 1,
  };
  if (updating(i)) return { is: "updating", slug: i.slug, title: i.title, ...base };
  if (i.open === 0) return GONE;
  return i.link_id === null
    ? { is: "file", base }
    : { is: "link", slug: i.slug, title: i.title, ...base, url: i.url ?? "" };
}

const outputsOf = (i: ItemRow): Outputs => outputsSchema.parse(JSON.parse(i.outputs ?? "null"));

/** The files of a conversion a copy holds. A picture's are the JPEGs bloop made of it, never the file itself. */
const copied = (i: ItemRow): string[] =>
  outputsOf(i)
    .files.map((f) => f.path)
    .filter((path) => path === "t.webp" || path.startsWith("i/") || path.endsWith(".pack"));

/** The public Worker serves no larger one. */
const PDF_MAX_BYTES = 100 * MIB;
const servesPdf = (i: ItemRow): boolean =>
  outputsOf(i).files.some((f) => f.path === "doc.pdf" && f.size <= PDF_MAX_BYTES);

const slidesJson = z.object({
  pages: z.array(z.object({ w: z.number(), h: z.number() })),
  offsets: z.record(z.string(), z.array(z.tuple([z.number(), z.number()]))),
});

/** What a file's manifest says of its copy. Taken from the one stored while it names the same copy, which never changes. */
async function fileParts(
  s: PublicSetup,
  i: ItemRow,
  stored: AtItem | null,
): Promise<Pick<FileManifest, "kind" | "copy" | "pages" | "packs" | "image">> {
  const copy = i.copy_key as string;
  if (stored?.is === "file" && stored.copy === copy) {
    const { kind, pages, packs, image } = stored;
    return { kind, copy, pages, packs, image };
  }
  const { groups, files } = outputsOf(i);
  const kind = kindOf(i) as FileManifest["kind"];
  const image = ([1920, 3840] as const).filter((w) => files.some((f) => f.path === `i/${w}.jpg`));
  if (!groups.slides) return { kind, copy, pages: [], packs: {}, image };
  const object = await bucketOf(s.env.LIBRARY).get(outputKey(prefixOf(i.r2_key ?? ""), "slides.json"));
  const slides = slidesJson.parse(JSON.parse((await object?.text()) ?? "null"));
  // Only sizes and offsets: the stored file also has which slides are hidden, and their timing.
  return { kind, copy, pages: slides.pages.map(({ w, h }) => ({ w, h })), packs: slides.offsets, image };
}

const NO_PDF = { pdf: false, pdfBytes: null };

/** A file's whole manifest. `ends`: what its copy holds and visitors may not have any more. */
async function wantFile(
  s: PublicSetup,
  i: ItemRow,
  base: Pick<FileManifest, "page" | "search">,
  stored: AtItem | null,
) {
  const parts = await fileParts(s, i, stored);
  const [pdfKey, textKey] = [copyKey(i.slug, parts.copy, "doc.pdf"), copyKey(i.slug, parts.copy, "text.json")];
  const before = stored?.is === "file" && stored.copy === parts.copy ? stored : null;
  const hasPdf = i.pdf_out === 1 && i.copy_pdf === 1;
  const bytes = hasPdf ? (before?.pdfBytes ?? (await s.pages.head(pdfKey))?.size ?? null) : null;
  const pdf = bytes === null ? NO_PDF : { pdf: true, pdfBytes: bytes };
  // The hash and not only that there are words: other ones may have been made and let through since.
  const hasText = i.words_out === 1 && i.copy_text === i.text_hash;
  const text = hasText && (before?.text || (await s.pages.head(textKey)) !== null);
  const want: Bare<FileManifest> = {
    is: "file",
    slug: i.slug,
    title: i.title,
    ...base,
    ...parts,
    ...pdf,
    text,
    about: pdf.pdf ? null : i.about,
  };
  const ends = [...(before?.pdf && !pdf.pdf ? [pdfKey] : []), ...(before?.text && !text ? [textKey] : [])];
  return { want, ends };
}

/**
 * The page and its items as visitors would have them once a person has said yes: what is checked and copied, whoever
 * still has to look. A link whose check gave no answer is not drawn, but that yes lets it out as well, so the folders it
 * lies in are there with their names. Null for a member without a page or a name.
 */
export async function asApproved(
  s: PublicSetup,
  userId: string,
  now = Date.now(),
): Promise<{ page: PageManifest; items: ItemManifest[] } | null> {
  const read = await readRows(s.db, userId, s);
  const name = read && currentName(read)?.name;
  if (!read || !name) return null;
  const items = read.items.map((i) => ({
    ...i,
    open: Number(i.may === 1 && i.check_state === "clear" && (i.link_id !== null || i.copy_key !== null)),
  }));
  const rows: Rows = { ...read, page: { ...read.page, open: 1 }, items };
  const unanswered = items
    .filter((i) => i.visibility === "page" && i.may === 1 && i.check_state === "review" && i.link_id !== null)
    .map((i) => ({ folder: i.section_id }));
  const page = decode(atPage, encode(atPage, wantPage(rows, name, now, unanswered))) as PageManifest;
  const shown = await Promise.all(
    items
      .filter((i) => i.open === 1)
      .map(async (i) => {
        const plan = wantItem(rows, i);
        const want = "base" in plan ? (await wantFile(s, i, plan.base, null)).want : plan;
        return decode(atItem, encode(atItem, want)) as ItemManifest;
      }),
  );
  return { page, items: shown };
}

// ---- While a restored database is not yet compared: only less -----------------------------------------------------------

/** The stricter of what is stored and what the rows want: nothing opens, nothing new is said. */
function lessItem(stored: AtItem | null, want: WantItem): WantItem {
  if (!stored || stored.is === "gone" || want.is === "gone") return GONE;
  const { v: _v, w: _w, ...rest } = stored;
  const page = want.page === null ? null : rest.page;
  const search = want.search && rest.search;
  if (rest.is === "file" && want.is === "file" && rest.copy === want.copy)
    return {
      ...rest,
      page,
      search,
      ...(want.pdf ? {} : NO_PDF),
      text: rest.text && want.text,
      about: want.about && rest.about,
    };
  if (rest.is === "link" && want.is === "link") return { ...rest, page, search };
  return { is: "updating", slug: rest.slug, title: rest.title, page, search };
}

function lessPage(stored: AtPage | null, want: WantPage): WantPage {
  if (!stored || stored.is === "gone" || want.is === "gone") return GONE;
  const { v: _v, w: _w, ...rest } = stored;
  if (rest.is !== "page" || want.is !== "page") return rest.is === want.is ? rest : GONE;
  const lines = new Map(want.items.map((l) => [l.slug, l]));
  const less = (l: PageItem): PageItem[] => {
    const now = lines.get(l.slug);
    if (!now) return [];
    const kept = now.kind === l.kind && (!("copy" in l) || ("copy" in now && now.copy === l.copy));
    const { slug, title, folder, at } = l;
    if (!kept) return [{ kind: "updating", slug, title, folder, at }];
    // What Download gave may be what the rows no longer let out.
    return "bytes" in l && !("bytes" in now) ? [{ ...l, bytes: undefined }] : [l];
  };
  const items = rest.items.flatMap(less);
  return {
    ...rest,
    search: rest.search && want.search,
    picture: rest.picture?.copy === want.picture?.copy ? rest.picture : null,
    folders: holding(rest.folders, items),
    items,
  };
}

// ---- One run ------------------------------------------------------------------------------------------------------------

interface Stored<T> {
  etag: string | null;
  is: T | null;
}

/** The rows or the bucket moved since they were read. */
class Moved extends Error {}
/** The switches say something else than the run's setup was made from. */
class Switched extends Moved {}

const RUNS = 6;
/** R2 takes one write a second for a key, so a second change within it is refused once. */
const WAIT_MS = 1_100;

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** Holds only while `key` is still what `etag` was read from; null: nothing was there. */
async function replace(s: Pick<PublicSetup, "pages">, key: string, etag: string | null, text: string): Promise<void> {
  const onlyIf = etag === null ? { etagDoesNotMatch: "*" } : { etagMatches: etag };
  if (!(await s.pages.put(key, text, { onlyIf }))) throw new Moved();
}

/** The items whose manifest is this run's to judge: open now, or perhaps still open in the bucket. */
const touched = (i: ItemRow): boolean => i.open === 1 || i.live_at !== null;

/** Whether they say the same, whatever write each came from. */
const same = (a: AtItem | AtPage | null, b: AtItem | AtPage | null): boolean =>
  JSON.stringify({ ...a, w: "" }) === JSON.stringify({ ...b, w: "" });

async function deleteCopy(s: Pick<PublicSetup, "pages">, prefix: string): Promise<void> {
  for (;;) {
    const { objects, truncated } = await s.pages.list({ prefix });
    if (objects.length > 0) await s.pages.delete(objects.map((o) => o.key));
    if (!truncated) return;
  }
}

/** `last`: it is not tried again after an error. */
async function run(s: PublicSetup, userId: string, now: number, last: boolean): Promise<boolean> {
  const first = await readRows(s.db, userId, s);
  if (!first) return true;
  const pages = new Map<string, Stored<AtPage>>();
  const items = new Map<string, Stored<AtItem>>();
  const read = async <S extends typeof atPage | typeof atItem>(schema: S, key: string) => {
    const object = await s.pages.get(key);
    return { etag: object?.etag ?? null, is: decode(schema, await object?.text()) };
  };
  await Promise.all([
    ...first.names.map(async ({ name }) => pages.set(name, await read(atPage, pageKey(name)))),
    ...[...first.items.filter(touched).map((i) => i.slug), ...first.gone].map(async (slug) =>
      items.set(slug, await read(atItem, itemKey(slug))),
    ),
  ]);

  // The rows that count: read after every ETag.
  const rows = await readRows(s.db, userId, s);
  if (!rows) return true;
  if (s.asked && s.asked.said !== rows.said) throw new Switched();
  const { rev } = rows.page;
  const changed = rev > rows.page.projected_rev;
  const more = await mayDelete(s.env);

  const put = (key: string, was: Stored<unknown>, text: string) => replace(s, key, was.etag, text);
  const itemWas = (slug: string): Stored<AtItem> => {
    const was = items.get(slug);
    if (!was) throw new Moved();
    return was;
  };
  /** A write to an item's row that holds only for the rows this run has read. */
  const setItem = async (set: string, i: ItemRow) => {
    const done = await s.db
      .prepare(
        `UPDATE public_item SET ${set} WHERE id = ?1 AND slug = ?2
           AND EXISTS (SELECT 1 FROM public_page p WHERE p.user_id = public_item.user_id AND p.rev = ?3)`,
      )
      .bind(i.id, i.slug, rev)
      .run();
    if (done.meta.changes !== 1) throw new Moved();
  };

  const errors: unknown[] = [];
  /** Goes on after an error, which ends the run once everything had its turn. What has moved is read again at once. */
  const each = async <T>(list: readonly T[], work: (one: T) => Promise<void>) => {
    for (const one of list) {
      try {
        await work(one);
      } catch (error) {
        if (error instanceof Moved) throw error;
        errors.push(error);
      }
    }
  };

  // 1. What nobody may open any more.
  const ended = new Set<string>();
  await each(rows.gone, async (slug) => {
    await put(itemKey(slug), itemWas(slug), encode(atItem, GONE));
    ended.add(slug);
    await deleteCopy(s, copiesPrefix(slug));
    await s.db.prepare("UPDATE public_gone SET removed_at = ?2 WHERE slug = ?1").bind(slug, now).run();
  });
  await each(rows.items, async (i) => {
    if (i.may === 1 || (i.live_at === null && i.copy_key === null)) return;
    if (i.live_at !== null && !ended.has(i.slug)) {
      const was = itemWas(i.slug);
      await put(itemKey(i.slug), was, encode(atItem, GONE));
      if (was.is?.is === "file") await deleteCopy(s, `${copiesPrefix(i.slug)}${was.is.copy}/`);
    }
    if (i.copy_key !== null) await deleteCopy(s, `${copiesPrefix(i.slug)}${i.copy_key}/`);
    await setItem("live_at = NULL, copy_key = NULL", i);
  });

  // 2. The page. After a change it is written even when it reads the same: an older run may hold this ETag.
  await each(rows.names, async ({ name }) => {
    const was = pages.get(name);
    if (!was) throw new Moved();
    const want = wantPage(rows, name, now);
    let text: string;
    try {
      text = encode(atPage, more ? want : lessPage(was.is, want));
    } catch (error) {
      errors.push(error);
      text = encode(atPage, GONE);
    }
    if (changed || !same(was.is, decode(atPage, text))) {
      if (was.is !== null || more) await put(pageKey(name), was, text);
    }
  });

  /** An item's manifest. If it cannot be made, what visitors have by the one before is closed; a failed read is tried again first. */
  const made = async (i: ItemRow, was: Stored<AtItem>) => {
    let read = false;
    try {
      const plan = wantItem(rows, i);
      const { want, ends } = "base" in plan ? await wantFile(s, i, plan.base, was.is) : { want: plan, ends: [] };
      read = true;
      return { text: encode(atItem, more ? want : lessItem(was.is, want)), ends };
    } catch (error) {
      if (!read && !last) throw error;
      if (was.etag !== null && was.is?.is !== "updating") await put(itemKey(i.slug), was, encode(atItem, GONE));
      throw error;
    }
  };

  // 3. What is open, each file from the copy that was checked.
  // Settled, not raced: a put still under way must not outlive this run.
  const opened = await Promise.allSettled(
    rows.items
      .filter((i) => i.open === 1 || updating(i))
      .map(async (i) => {
        const was = itemWas(i.slug);
        if (!more && was.is === null) return;
        const { text, ends } = await made(i, was);
        if (ends.length > 0) {
          // Before the put: if it fails, the manifest still names them and the next run comes here again. The row first,
          // so that what goes out again later is copied again.
          await setItem(ends.map((e) => (e.endsWith(".pdf") ? "copy_pdf = NULL" : "copy_text = NULL")).join(), i);
          await s.pages.delete(ends);
        }
        // A restored row can have forgotten that the bucket shows it: then it is noted, and written once more.
        if (same(was.is, decode(atItem, text)) && (i.live_at !== null || !more)) return;
        if (more && i.live_at === null) await setItem(`live_at = ${Math.trunc(now)}`, i);
        await put(itemKey(i.slug), was, text);
        // The copy it named before, by its name: another copy may be in the making beside it.
        if (was.is?.is === "file" && was.is.copy !== i.copy_key)
          await deleteCopy(s, `${copiesPrefix(i.slug)}${was.is.copy}/`);
      }),
  );
  errors.push(...opened.flatMap((r) => (r.status === "rejected" ? [r.reason] : [])));
  if (errors.length > 0) throw errors.find((e) => e instanceof Moved) ?? errors[0];
  if (!more) return false;
  const kept = await s.db
    .prepare("UPDATE public_page SET projected_rev = ?2 WHERE user_id = ?1 AND rev = ?2")
    .bind(userId, rev)
    .run();
  if (kept.meta.changes !== 1) throw new Moved();
  return true;
}

/** `work` until it holds: again at once when something moved, once more after an error. Never throws. */
async function trying(work: (last: boolean) => Promise<boolean>): Promise<boolean> {
  let failed = 0;
  for (let n = 0; n < RUNS; n++) {
    try {
      return await work(failed > 0);
    } catch (error) {
      if (error instanceof Moved) continue;
      if (++failed > 1) {
        console.error(JSON.stringify({ evt: "public_project_failed", error: errorName(error) }));
        return false;
      }
      await wait(WAIT_MS);
    }
  }
  console.error(JSON.stringify({ evt: "public_project_failed", error: "moved" }));
  return false;
}

/**
 * Makes the bucket say what the member's rows say. True once it does in full; false when it does not yet, and the sweep
 * goes on with it. Never throws: the rows are written by then, and the caller tells the owner "trying again".
 */
export function project(s: PublicSetup, userId: string, now = Date.now()): Promise<boolean> {
  let by = s;
  return trying(async (last) => {
    try {
      return await run(by, userId, now, last);
    } catch (error) {
      if (!(error instanceof Switched)) throw error;
      const next = await by.asked?.again();
      if (!next) return false;
      by = next;
      throw error;
    }
  });
}

/**
 * Closes the page at a name that was taken from its account: `project` goes by the account's rows and finds it no more.
 * True once it is closed; false also for a name an account has. After a failure the nightly comparison closes it.
 */
export const closeName = (s: PublicSetup, name: string): Promise<boolean> =>
  trying(async () => {
    const key = pageKey(name);
    // The order of a run: the ETag, then the row. Written even over nothing, so a paused run's page is refused.
    const etag = (await s.pages.get(key))?.etag ?? null;
    const owned = await s.db
      .prepare("SELECT 1 FROM public_name WHERE name = ?1 AND user_id IS NOT NULL")
      .bind(name)
      .first();
    if (owned) return false;
    await replace(s, key, etag, encode(atPage, GONE));
    return true;
  });

// ---- Copies -------------------------------------------------------------------------------------------------------------

async function copyFile(s: PublicSetup, i: ItemRow, copy: string, path: string): Promise<void> {
  const size = outputsOf(i).files.find((f) => f.path === path)?.size;
  const object = await bucketOf(s.env.LIBRARY).get(outputKey(prefixOf(i.r2_key ?? ""), path));
  // The stored size is the checked one: an object of another size is gone or half written.
  if (!object || object.size !== size) throw new Error("copy source");
  await s.pages.put(copyKey(i.slug, copy, path), object.body);
}

const isText = (text: string): boolean => {
  try {
    return slideText.safeParse(JSON.parse(text)).success;
  } catch {
    return false;
  }
};

/** The words the job made of the file's pages; null when they are not those `text_hash` is of. */
export async function textOf(s: Pick<PublicSetup, "env">, i: ItemRow): Promise<string | null> {
  if (i.text_state !== "made" || i.r2_key === null) return null;
  // Beside the outputs and not among them: no route or bundle serves it.
  const object = await bucketOf(s.env.LIBRARY).get(`${prefixOf(i.r2_key)}/c/text.json`);
  const text = await object?.text();
  return text !== undefined && (await sha256Hex(text)) === i.text_hash && isText(text) ? text : null;
}

/**
 * Copies the pictures of what a clear check has passed, under a name never used before. The row takes it only if nothing
 * changed. The words and the PDF come after (`addExtras`).
 */
async function makeCopy(s: PublicSetup, userId: string, i: ItemRow, now: number): Promise<void> {
  const copy = newRef();
  let taken = false;
  try {
    for (const path of copied(i)) await copyFile(s, i, copy, path);
    const [done] = await s.db.batch([
      s.db
        .prepare(
          `UPDATE public_item SET copy_key = ?3, copy_text = NULL, copy_pdf = NULL
           WHERE id = ?1 AND slug = ?2 AND file_id = ?4 AND copy_key IS NULL
             AND id IN (SELECT i.id FROM ${ITEM_FROM} WHERE i.id = ?1 AND ${checked(s)} AND ${mayShow(s)})`,
        )
        .bind(i.id, i.slug, copy, i.file_id),
      bump(s.db, userId, now),
    ]);
    taken = done?.meta.changes === 1;
  } finally {
    if (!taken) await deleteCopy(s, `${copiesPrefix(i.slug)}${copy}/`);
  }
}

/**
 * Puts the words and the PDF a look has let through into the copy that is there, whose pictures visitors have open: a new
 * copy would end the addresses of the slides they have not reached. The row says what the copy has, and no manifest names
 * what the row does not. What a run leaves that was overtaken goes with the nightly comparison.
 */
async function addExtras(s: PublicSetup, userId: string, i: ItemRow, now: number): Promise<void> {
  const copy = i.copy_key as string;
  const still = (rule: string) =>
    `id = ?1 AND copy_key = ?2 AND id IN (SELECT i.id FROM ${ITEM_FROM} WHERE i.id = ?1 AND ${rule} AND ${mayShow(s)})`;
  const writes: Statement[] = [];
  if (i.pdf_out === 1 && i.copy_pdf !== 1) {
    // Too large for the public Worker: it counts as done, and with no object there the manifest offers none.
    if (servesPdf(i)) await copyFile(s, i, copy, "doc.pdf");
    writes.push(s.db.prepare(`UPDATE public_item SET copy_pdf = 1 WHERE ${still(PDF_OUT)}`).bind(i.id, copy));
  }
  if (i.words_out === 1 && i.copy_text !== i.text_hash) {
    const key = copyKey(i.slug, copy, "text.json");
    const text = await textOf(s, i);
    // As a run writes a manifest: the ETag, then the row, then the put, so words of before never land on later ones.
    const etag = (await s.pages.get(key))?.etag ?? null;
    const sql = `SELECT 1 FROM public_item WHERE ${still(WORDS_OUT)} AND text_hash = ?3`;
    if (!(await s.db.prepare(sql).bind(i.id, copy, i.text_hash).first())) throw new Moved();
    // The file still shows without its words; the manifest then says that there are none.
    if (text === null) {
      console.error(JSON.stringify({ evt: "public_text_unreadable" }));
      await s.pages.delete([key]);
    } else await replace(s, key, etag, text);
    const set = `UPDATE public_item SET copy_text = ?3 WHERE ${still(WORDS_OUT)} AND text_hash = ?3`;
    writes.push(s.db.prepare(set).bind(i.id, copy, i.text_hash));
  }
  await s.db.batch([...writes, bump(s.db, userId, now)]);
}

const mayCopy = (i: ItemRow): boolean => i.may === 1 && i.check_state === "clear" && i.file_id !== null && isReady(i);

/**
 * `project`, then the copies that are missing, then `project` again for what they opened. Copying a long deck takes
 * seconds, so a request leaves this to `waitUntil`. The look at an account's first publication is drawn from the copies,
 * so they are made before anybody has said yes.
 */
export async function settle(s: PublicSetup, userId: string, now = Date.now()): Promise<boolean> {
  const done = await project(s, userId, now);
  if (!(await mayDelete(s.env))) return done;
  let made = false;
  let failed = false;
  const each = async (lacks: (i: ItemRow) => boolean, make: typeof makeCopy) => {
    for (const i of (await readRows(s.db, userId, s))?.items ?? []) {
      try {
        if (!mayCopy(i) || !lacks(i)) continue;
        await make(s, userId, i, now);
        made = true;
      } catch (error) {
        // One file that cannot be copied keeps no other from being shown.
        failed = true;
        console.error(JSON.stringify({ evt: "public_copy_failed", error: errorName(error) }));
      }
    }
  };
  await each((i) => i.copy_key === null, makeCopy);
  await each((i) => i.extras_lack === 1, addExtras);
  return (made ? await project(s, userId, now) : done) && !failed;
}
