// Brings the public bucket in step with a member's rows: manifests and copies (seam: public pages).
//
// The rows decide, the bucket follows, and any number of runs for one page may overlap. What keeps an older run from
// showing what a newer one took down:
// 1. The ETag of what is stored is read BEFORE the rows, and each put holds only for that ETag. Every write has bytes of
//    its own (manifest.ts `w`), so an ETag never comes back.
// 2. `live_at` is set before an item is first put, and only while `rev` is still the one that was read. So a run that
//    closes an item knows from the row that an address may be open, and always writes, even over nothing.
// 3. `projected_rev` is set only while `rev` is still the one that was read; else the run starts again.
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
  type PageLine,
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
import { CHECKED, ITEM_FROM, mayShow, PDF_OUT, WORDS_OUT } from "./rule.ts";
import { bump, currentName, type ItemRow, isReady, kindOf, markOf, type Rows, readRows } from "./store.ts";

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
}

export function setupOf(
  env: { DB: unknown; LIBRARY: unknown; PUBLIC_PAGES?: unknown },
  site: Pick<PublicSetup, "kinds" | "origin">,
): PublicSetup | null {
  if (!env.PUBLIC_PAGES) return null;
  return { env, db: dbOf(env.DB), pages: env.PUBLIC_PAGES as PublicBucket, kinds: site.kinds, origin: site.origin };
}

// ---- What the bucket should hold ----------------------------------------------------------------------------------------

type Bare<T> = T extends unknown ? Omit<T, "v" | "w"> : never;
type WantPage = Bare<AtPage>;
type WantItem = Bare<AtItem>;
const GONE = { is: "gone" } as const;

/** Visitors saw it here and its owner still shows it, but the new pages are not ready. */
const updating = (i: ItemRow): boolean => i.may === 1 && i.open === 0 && i.live_at !== null;

function wantPage(rows: Rows, name: string, now: number): WantPage {
  const { page } = rows;
  const row = rows.names.find((n) => n.name === name);
  const current = currentName(rows);
  if (page.open === 0 || !row || !current) return GONE;
  if (row.current !== 1) return (row.until ?? 0) > now ? { is: "moved", to: current.name } : GONE;
  const line = (i: ItemRow): PageLine[] => {
    if (updating(i)) return [{ kind: "updating", slug: i.slug, title: i.title }];
    if (i.open === 0) return [];
    const kind = kindOf(i);
    if (kind === "link") return [{ kind, slug: i.slug, title: i.title, url: i.url as string }];
    return [{ kind, slug: i.slug, title: i.title, copy: i.copy_key as string }];
  };
  const shown = rows.items.filter((i) => i.role === "item" && i.visibility === "page");
  const picture = rows.items.find((i) => i.role === "picture" && i.open === 1);
  return {
    is: "page",
    id: page.id,
    name,
    title: page.title,
    about: page.about,
    search: page.searchable === 1,
    ...markOf(page, name),
    picture: picture ? { slug: picture.slug, copy: picture.copy_key as string } : null,
    sections: [{ id: null, title: null }, ...rows.sections]
      .map((s) => ({ title: s.title, lines: shown.filter((i) => i.section_id === s.id).flatMap(line) }))
      .filter((s) => s.lines.length > 0),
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
 * still has to look. Null for a member without a page or a name.
 */
export async function asApproved(
  s: PublicSetup,
  userId: string,
  now = Date.now(),
): Promise<{ page: PageManifest; items: ItemManifest[] } | null> {
  const read = await readRows(s.db, userId, s.kinds);
  const name = read && currentName(read)?.name;
  if (!read || !name) return null;
  const items = read.items.map((i) => ({
    ...i,
    open: Number(i.may === 1 && i.check_state === "clear" && (i.link_id !== null || i.copy_key !== null)),
  }));
  const rows: Rows = { ...read, page: { ...read.page, open: 1 }, items };
  const page = decode(atPage, encode(atPage, wantPage(rows, name, now))) as PageManifest;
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
  const lines = new Map(want.sections.flatMap((x) => x.lines).map((l) => [l.slug, l]));
  const less = (l: PageLine): PageLine[] => {
    const now = lines.get(l.slug);
    if (!now) return [];
    const kept = now.kind === l.kind && (!("copy" in l) || ("copy" in now && now.copy === l.copy));
    return [kept ? l : { kind: "updating", slug: l.slug, title: l.title }];
  };
  return {
    ...rest,
    search: rest.search && want.search,
    picture: rest.picture?.copy === want.picture?.copy ? rest.picture : null,
    sections: rest.sections.map((x) => ({ ...x, lines: x.lines.flatMap(less) })).filter((x) => x.lines.length > 0),
  };
}

// ---- One run ------------------------------------------------------------------------------------------------------------

interface Stored<T> {
  etag: string | null;
  is: T | null;
}

/** The rows or the bucket moved since they were read. */
class Moved extends Error {}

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
  const first = await readRows(s.db, userId, s.kinds);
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
  const rows = await readRows(s.db, userId, s.kinds);
  if (!rows) return true;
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
export const project = (s: PublicSetup, userId: string, now = Date.now()): Promise<boolean> =>
  trying((last) => run(s, userId, now, last));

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
             AND id IN (SELECT i.id FROM ${ITEM_FROM} WHERE i.id = ?1 AND ${CHECKED} AND ${mayShow(s.kinds)})`,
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
    `id = ?1 AND copy_key = ?2 AND id IN (SELECT i.id FROM ${ITEM_FROM} WHERE i.id = ?1 AND ${rule} AND ${mayShow(s.kinds)})`;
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
    for (const i of (await readRows(s.db, userId, s.kinds))?.items ?? []) {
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
