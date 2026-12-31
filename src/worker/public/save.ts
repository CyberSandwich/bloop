// Save to Library: copies of what somebody's page shows, for a member who looks at it. It takes from the public bucket
// what a visitor could take at that moment, and asks the rows as well: what either of the two has closed is not saved.
// Nothing of the owner's own library is read, and no row says who saved what.
import { isPageName } from "../../../public/js/shared/page-name.js";
import {
  atItem,
  atPage,
  copyKey,
  decode,
  itemKey,
  type PageFolder,
  type PageItem,
  type PageManifest,
  pageKey,
} from "../../shared/public/manifest.ts";
import { nameOf } from "../../shared/public/names.ts";
import { sha256Hasher } from "../convert/outputs.ts";
import { crc32 } from "../crc32.ts";
import { errorName } from "../cron.ts";
import { newRef } from "../ids.ts";
import { addFile } from "../library/add.ts";
import { bucketOf } from "../library/bucket.ts";
import { type BatchCode, insertFolder } from "../library/folders.ts";
import { insertLink } from "../library/link-add.ts";
import { folderName, renamed } from "../library/names.ts";
import { freeName } from "../library/store.ts";
import { controlOf } from "./control.ts";
import type { PublicSetup } from "./project.ts";
import { pageOpen } from "./rows.ts";
import { ITEM_FROM, isPublic, PDF_OUT } from "./rule.ts";

export type SaveCode = BatchCode | "wrong_state";
export interface Saved {
  done: string[];
  refused: { id: string; code: SaveCode }[];
  /** Every id the call made inside a saved folder, as a copy answers it (library/copy.ts `within`, LIB-12). */
  within: string[];
}

export interface SaveDeps {
  setup: PublicSetup;
  /** Who saves. */
  userId: string;
  now: number;
  limits: { quotaBytes: number; maxFiles: number; folderDepth: number; maxFolders: number };
  /** Spends the R2 operations of one file: the refusal when the allowance is gone, else null. */
  spend(): Promise<BatchCode | null>;
  /** A copy became ready: start its conversion. */
  ready(file: { id: string; ext: string }): Promise<void>;
}

/** What a refusal says of every item after it too: none of them is tried, so a full library costs one try. */
const ENDS: ReadonlySet<SaveCode> = new Set(["library_full", "quota_exceeded", "rate_limited", "service_busy"]);

/** The page as visitors have it now, and whose it is; or why there is none to save from. */
async function pageNow(
  s: PublicSetup,
  name: string,
): Promise<{ page: PageManifest; owner: string } | "not_found" | "service_busy"> {
  const told = (await controlOf(s.pages)?.read())?.told;
  if (told?.state === "busy") return "service_busy";
  if (told?.state !== "on" || !isPageName(name)) return "not_found";
  const page = decode(atPage, await (await s.pages.get(pageKey(name)))?.text());
  if (page?.is !== "page" || page.name !== name) return "not_found";
  const row = await s.db
    .prepare(
      `SELECT p.user_id AS owner FROM public_name n JOIN public_page p ON p.user_id = n.user_id
       WHERE n.name = ?1 AND n.current = 1 AND p.id = ?2 AND ${pageOpen(s)}`,
    )
    .bind(name, page.id)
    .first<{ owner: string }>();
  // The public Worker leaves a page's files out by this field, before the page itself is written anew.
  const items = told.files === true ? page.items : page.items.filter((item) => item.kind === "link");
  return row ? { page: { ...page, items }, owner: row.owner } : "not_found";
}

type Source = { url: string } | { key: string; ext: "pdf" | "jpg" };

/** What there is to take of one item now: a link's address, or what Download gives. Both the bucket and the rows say it. */
async function sourceNow(s: PublicSetup, owner: string, page: string, slug: string): Promise<Source | SaveCode> {
  const stored = decode(atItem, await (await s.pages.get(itemKey(slug)))?.text());
  if (!stored || stored.is === "gone" || stored.page !== page) return "not_found";
  const [items, pages] = await s.db.batch([
    s.db
      .prepare(
        `SELECT i.copy_key AS copy, l.url, ${PDF_OUT} AND i.copy_pdf IS 1 AS pdf, ${isPublic(s)} AS open
         FROM ${ITEM_FROM} LEFT JOIN library_link l ON l.id = i.link_id AND l.user_id = i.user_id
         WHERE i.slug = ?1 AND i.user_id = ?2 AND i.role = 'item' AND i.visibility = 'page'`,
      )
      .bind(slug, owner),
    s.db.prepare(`SELECT ${pageOpen(s)} AS open FROM public_page p WHERE p.user_id = ?1`).bind(owner),
  ]);
  type Row = { copy: string | null; url: string | null; pdf: number; open: number };
  const row = items?.results?.[0] as Row | undefined;
  if ((pages?.results?.[0] as { open: number } | undefined)?.open !== 1) return "not_found";
  // No rule says it is public while its new pages are made, and there is nothing to take of it.
  if (stored.is === "updating") return "wrong_state";
  if (row?.open !== 1) return "not_found";
  if (stored.is === "link") return row.url === stored.url ? { url: stored.url } : "not_found";
  if (row.copy !== stored.copy) return "not_found";
  const width = Math.max(0, ...stored.image);
  if (width > 0) return { key: copyKey(slug, stored.copy, `i/${width}.jpg`), ext: "jpg" };
  return stored.pdf && row.pdf === 1 ? { key: copyKey(slug, stored.copy, "doc.pdf"), ext: "pdf" } : "wrong_state";
}

/** It was taken down between the two reads of its bytes. */
class Gone extends Error {}

async function saveFile(
  d: SaveDeps,
  id: string,
  { key, ext }: { key: string; ext: string },
  title: string,
  folderId: string | null,
): Promise<SaveCode | null> {
  const refused = await d.spend();
  if (refused) return refused;
  const read = async () => {
    const object = await bucketOf(d.setup.pages).get(key);
    if (!object) throw new Gone();
    return object;
  };
  try {
    // The row comes before the bytes (add.ts) and holds their hashes, so they are read twice, never held.
    const object = await read();
    const hash = sha256Hasher();
    let crc = 0;
    for await (const chunk of object.body as unknown as AsyncIterable<Uint8Array>) {
      crc = crc32(chunk, crc);
      await hash.write(chunk);
    }
    const name = renamed(title, ext) ?? `file.${ext}`;
    const file = {
      id,
      name: await freeName(d.setup.db, d.userId, name, null, folderId, null),
      ...{ ext, bytes: object.size, sha256: await hash.hex(), crc32: crc, folderId },
    };
    const added = await addFile(d.setup.env, d.userId, file, async () => (await read()).body, d.limits, d.now);
    if (!added.ok) return added.error;
    await d.ready(file);
    return null;
  } catch (error) {
    if (error instanceof Gone) return "not_found";
    console.error(JSON.stringify({ evt: "save_failed", error: errorName(error) }));
    return "service_busy";
  }
}

/**
 * The named items and folders of the page `asked` at the top of the member's library, each judged alone at its turn. A
 * folder comes with all it holds, and a folder or item inside another that was asked for comes once, in its place. An item
 * a folder brought is told of only when it was refused. `wrong_state`: it is the member's own page, or there is nothing
 * to download.
 */
export async function savePublished(
  d: SaveDeps,
  asked: { page: string; items: readonly string[]; folders: readonly string[] },
): Promise<Saved | SaveCode> {
  const s = d.setup;
  const name = nameOf(asked.page);
  const found = await pageNow(s, name);
  if (typeof found === "string") return found;
  if (found.owner === d.userId) return "wrong_state";
  const { page, owner } = found;

  const [wanted, folders] = [new Set(asked.items), new Set(asked.folders)];
  const out: Saved = { done: [], refused: [], within: [] };
  let ended: SaveCode | null = null;
  const refuse = (id: string, code: SaveCode) => {
    out.refused.push({ id, code });
    if (ENDS.has(code)) ended = code;
  };
  const saveItem = async (item: PageItem, folderId: string | null) => {
    const from = ended ?? (await sourceNow(s, owner, name, item.slug));
    if (typeof from === "string") return refuse(item.slug, from);
    const id = newRef();
    const link = "url" in from && {
      ...{ id, url: from.url, name: folderName(item.title) ?? new URL(from.url).hostname },
      ...{ folderId, space: null },
    };
    const refused = link
      ? await insertLink(s.db, d.userId, link, d.now, d.limits.maxFiles)
      : await saveFile(d, id, from as { key: string; ext: string }, item.title, folderId);
    if (refused) return refuse(item.slug, refused);
    if (folderId !== null) out.within.push(id);
    if (wanted.has(item.slug)) out.done.push(item.slug);
  };
  const saveFolder = async (folder: PageFolder, parentId: string | null) => {
    if (ended) return refuse(folder.id, ended);
    const caps = { depth: d.limits.folderDepth, max: d.limits.maxFolders };
    const wish = { name: folderName(folder.title) ?? "Folder", parentId, space: null };
    const made = await insertFolder(s.db, d.userId, wish, d.now, caps);
    // Too deep, or more folders than an account may have.
    if (made.change !== "ok" || !made.id)
      return refuse(folder.id, made.change === "not_found" ? "not_found" : "library_full");
    if (folders.has(folder.id)) out.done.push(folder.id);
    if (parentId !== null) out.within.push(made.id);
    for (const item of page.items) if (item.folder === folder.id) await saveItem(item, made.id);
    for (const inner of page.folders) if (inner.parent === folder.id) await saveFolder(inner, made.id);
  };

  const parents = new Map(page.folders.map((folder) => [folder.id, folder.parent]));
  /** Whether a folder at `at` or above it was asked for: it then brings what lies here. */
  const brought = (at: string | null): boolean => {
    const seen = new Set<string>();
    for (let up = at; up && !seen.has(up); up = parents.get(up) ?? null) {
      if (folders.has(up)) return true;
      seen.add(up);
    }
    return false;
  };
  const slugs = new Set(page.items.map((item) => item.slug));
  for (const id of folders) if (!parents.has(id)) refuse(id, "not_found");
  for (const slug of wanted) if (!slugs.has(slug)) refuse(slug, "not_found");
  for (const folder of page.folders)
    if (folders.has(folder.id) && !brought(folder.parent)) await saveFolder(folder, null);
  for (const item of page.items) if (wanted.has(item.slug) && !brought(item.folder)) await saveItem(item, null);
  return out;
}
