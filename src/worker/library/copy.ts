// Copies (G8): new rows with their own bytes, saved like an upload (add.ts), so the quota and the file count guard each
// one. The bytes are copied, never shared: a purge empties a file's whole R2 prefix, so a second row over the same key
// would lose its bytes the day the first is deleted. A copy converts on its own, from its own original.
import type { BatchDb } from "../auth/db.ts";
import { newRef } from "../ids.ts";
import { addFile } from "./add.ts";
import { bucketOf } from "./bucket.ts";
import { type Batch, type BatchCode, insertFolder, liveFolder, pathOf } from "./folders.ts";
import { insertLink } from "./link-add.ts";
import { describedLink, heldNames, linkPrefix, linkRow } from "./link-store.ts";
import { copied, numbered } from "./names.ts";
import { atPlace, listed, type Space, subtreeOf } from "./place.ts";
import { NAME_HELD } from "./store.ts";

/** Files, links and folders one call copies at most, those inside a copied folder counted. */
const COPY_MAX = 50;

export interface CopyDeps {
  env: { DB: unknown; LIBRARY: unknown };
  db: BatchDb;
  userId: string;
  now: number;
  limits: { quotaBytes: number; maxFiles: number; folderDepth: number; maxFolders: number };
  /** Spends the R2 operations of one file's copy: the refusal when the allowance is gone, else null. */
  spend(): Promise<BatchCode | null>;
  /** A copy became ready: start its conversion. */
  ready(file: { id: string; ext: string }): Promise<void>;
}

/** A source id answered with the id of its copy. */
export type CopyAnswer = Batch & {
  copies: { id: string; copy: string }[];
  /** Every id the call made inside a copied folder (LIB-12: what the Undo's trash may find there). */
  within: string[];
};

interface Source {
  name: string;
  ext: string;
  bytes: number;
  status: string;
  disabled_at: number | null;
  sha256: string | null;
  crc32: number | null;
  r2_key: string;
  module: string | null;
  face: string | null;
}

type Outcome = { id: string } | { code: BatchCode };
/** Where a copy lands: a folder, or the top of a space. */
interface Place {
  to: string | null;
  space: Space;
}

/** One file into `at`, named as `copied` makes it free among `names` (lower-cased, which gains the new name). */
async function copyFile(d: CopyDeps, id: string, at: Place, names: Set<string>): Promise<Outcome> {
  const src = await d.db
    .prepare(
      `SELECT name, ext, bytes, status, disabled_at, sha256, crc32, r2_key, module, face FROM library_file
       WHERE user_id = ?1 AND id = ?2 AND trashed_at IS NULL AND status != 'purged' AND ${listed()}`,
    )
    .bind(d.userId, id)
    .first<Source>();
  if (!src) return { code: "not_found" };
  if (src.status !== "ready" || src.disabled_at !== null || src.sha256 === null || src.crc32 === null) {
    return { code: "bad_request" };
  }
  const refused = await d.spend();
  if (refused) return { code: refused };
  const copy = newRef();
  const name = copied(src.name, names);
  const file = {
    id: copy,
    name,
    ext: src.ext,
    bytes: src.bytes,
    sha256: src.sha256,
    crc32: src.crc32,
    folderId: at.to,
    space: at.space,
    module: src.module,
    face: src.face,
  };
  try {
    const bytes = async () => {
      const original = await bucketOf(d.env.LIBRARY).get(src.r2_key);
      if (!original) throw new Error("the original's bytes are missing");
      return original.body;
    };
    const added = await addFile(d.env, d.userId, file, bytes, d.limits, d.now);
    if (!added.ok) return { code: added.error };
  } catch {
    return { code: "internal" };
  }
  names.add(name.toLowerCase());
  await d.ready({ id: copy, ext: src.ext });
  return { id: copy };
}

/**
 * One link into `at`: its address, title and site, and its stored icon and picture copied under the new link's own
 * prefix (a purge empties a link's prefix, so they are never shared). An asset the spend guard refuses is left out, as
 * Add Link leaves it. `names` holds the folder's live link names, lower-cased.
 */
async function copyLink(d: CopyDeps, id: string, at: Place, names: Set<string>): Promise<Outcome> {
  const src = await linkRow(d.db, d.userId, id);
  if (!src || src.trashedAt !== null) return { code: "not_found" };
  const copy = newRef();
  const name = numbered(src.name, names);
  const refused = await insertLink(
    d.db,
    d.userId,
    { id: copy, url: src.url, name, folderId: at.to, space: at.space },
    d.now,
    d.limits.maxFiles,
  );
  if (refused) return { code: refused };
  names.add(name.toLowerCase());
  const bucket = bucketOf(d.env.LIBRARY);
  const keep = async (key: string | null): Promise<string | null> => {
    if (key === null || (await d.spend())) return null;
    const kept = `${linkPrefix(d.userId, copy)}${key.slice(key.lastIndexOf("/") + 1)}`;
    try {
      const original = await bucket.get(key);
      if (!original) return null;
      await bucket.put(kept, original.body);
      return kept;
    } catch {
      // An asset is a nicety: the link is copied without it, as when the spend guard refuses it.
      return null;
    }
  };
  const [iconKey, picKey] = [await keep(src.iconKey), await keep(src.picKey)];
  // A purge that ran meanwhile has emptied the prefix: what landed after it goes too.
  if (!(await linkRow(d.db, d.userId, copy))) {
    await bucket.delete([iconKey, picKey].filter((k): k is string => k !== null));
    return { id: copy };
  }
  await describedLink(
    d.db,
    d.userId,
    copy,
    name,
    { name: null, title: src.title, site: src.site, iconKey, picKey },
    d.now,
  );
  return { id: copy };
}

/**
 * A folder's live files, links and folders, copied into a new folder of its own at `at`. It stops at the first refusal:
 * what was copied by then stays, an ordinary folder, and the refusal is the answer for the source folder.
 */
async function copyFolder(d: CopyDeps, id: string, at: Place, names: Set<string>, within: string[]): Promise<Outcome> {
  const src = await liveFolder(d.db, d.userId, id);
  if (!src) return { code: "not_found" };
  const name = copied(src.name, names, true);
  const made = await insertFolder(d.db, d.userId, { name, parentId: at.to, space: at.space }, d.now, {
    depth: d.limits.folderDepth,
    max: d.limits.maxFolders,
  });
  if (made.change !== "ok" || made.id === undefined) return { code: made.change === "ok" ? "internal" : made.change };
  names.add(name.toLowerCase());
  const inside: Place = { to: made.id, space: at.space };
  const [files, links, folders] = await Promise.all([
    d.db
      .prepare(
        `SELECT id FROM library_file WHERE user_id = ?1 AND folder_id = ?2 AND trashed_at IS NULL AND status = 'ready' AND ${listed()}`,
      )
      .bind(d.userId, id)
      .all<{ id: string }>(),
    d.db
      .prepare(
        `SELECT id FROM library_link WHERE user_id = ?1 AND folder_id = ?2 AND trashed_at IS NULL AND ${listed()} ORDER BY created_at, id`,
      )
      .bind(d.userId, id)
      .all<{ id: string }>(),
    d.db
      .prepare("SELECT id FROM library_folder WHERE user_id = ?1 AND parent_id = ?2 AND trashed_at IS NULL")
      .bind(d.userId, id)
      .all<{ id: string }>(),
  ]);
  const fileNames = new Set<string>();
  for (const f of files.results) {
    const out = await copyFile(d, f.id, inside, fileNames);
    if ("code" in out) return out;
    within.push(out.id);
  }
  const linkNames = new Set<string>();
  for (const l of links.results) {
    const out = await copyLink(d, l.id, inside, linkNames);
    if ("code" in out) return out;
    within.push(out.id);
  }
  const folderNames = new Set<string>();
  for (const f of folders.results) {
    const out = await copyFolder(d, f.id, inside, folderNames, within);
    if ("code" in out) return out;
    within.push(out.id);
  }
  return { id: made.id };
}

/**
 * The named files, links and folders copied into `to` (null: the top of `space`, which is the folder's), one after another, each judged alone: a foreign or
 * trashed id is `not_found`, a file that is not ready `bad_request`, and when the quota or the file count gives out
 * the ones before it stay copied and the rest answer `quota_exceeded` or `library_full`. A name the destination holds
 * is copied as "name copy". A folder cannot be copied into itself.
 */
export async function copyItems(
  d: CopyDeps,
  items: Place & { files: readonly string[]; folders: readonly string[]; links: readonly string[] },
): Promise<CopyAnswer> {
  const files = [...new Set(items.files)];
  const folders = [...new Set(items.folders)];
  const links = [...new Set(items.links)];
  const { to, space } = items;
  const answer: CopyAnswer = { done: [], refused: [], copies: [], within: [] };
  const target = to === null ? [] : await pathOf(d.db, d.userId, to);
  if (to !== null && target.length === 0) {
    answer.refused = [...files, ...folders, ...links].map((id) => ({ id, code: "not_found" }));
    return answer;
  }
  // One request is one Worker invocation: a call that would copy more than it can finish is refused whole, and the
  // client sends it in parts.
  let weight = files.length + links.length;
  for (const id of folders) {
    const row = await d.db
      .prepare(
        `${subtreeOf("SELECT ?2, 1")} SELECT (SELECT count(*) FROM sub) + (SELECT count(*) FROM library_file
           WHERE user_id = ?1 AND folder_id IN (SELECT id FROM sub) AND trashed_at IS NULL AND status = 'ready')
           + (SELECT count(*) FROM library_link
           WHERE user_id = ?1 AND folder_id IN (SELECT id FROM sub) AND trashed_at IS NULL) AS n`,
      )
      .bind(d.userId, id)
      .first<{ n: number }>();
    weight += row?.n ?? 1;
  }
  if (weight > COPY_MAX) {
    answer.refused = [...files, ...folders, ...links].map((id) => ({ id, code: "bad_request" }));
    return answer;
  }
  const held = async (table: "library_file" | "library_folder", col: "folder_id" | "parent_id") => {
    const { results } = await d.db
      .prepare(
        `SELECT name FROM ${table} WHERE user_id = ?1 AND ${atPlace(col, 2, 3)} AND trashed_at IS NULL${table === "library_file" ? ` AND ${NAME_HELD}` : ""}`,
      )
      .bind(d.userId, to, space)
      .all<{ name: string }>();
    return new Set(results.map((r) => r.name.toLowerCase()));
  };
  const fileNames = await held("library_file", "folder_id");
  const folderNames = await held("library_folder", "parent_id");
  const path = new Set(target.map((p) => p.id));
  const record = (id: string, out: Outcome) => {
    if ("code" in out) answer.refused.push({ id, code: out.code });
    else {
      answer.done.push(id);
      answer.copies.push({ id, copy: out.id });
    }
  };
  for (const id of files) record(id, await copyFile(d, id, { to, space }, fileNames));
  const linkNames = links.length ? await heldNames(d.db, d.userId, to, space, "") : new Set<string>();
  for (const id of links) record(id, await copyLink(d, id, { to, space }, linkNames));
  // A folder copied into itself or below would copy its own copy.
  for (const id of folders) {
    const inItself = path.has(id);
    record(id, inItself ? { code: "bad_request" } : await copyFolder(d, id, { to, space }, folderNames, answer.within));
  }
  return answer;
}
