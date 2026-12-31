// A converted library version's stored bundle, read the one way (LIB-14): the serving predicate first, then the
// version's finished conversion, then only names its stored set holds. The file origin's /b/ and /p/ and the phone's
// page image all read through here, so no second serving rule exists.
import { dbOf } from "../auth/db.ts";
import { bundleAllowlist, outputKey, prefixOf } from "../convert/keys.ts";
import { type Outputs, outputsSchema, playable, readRun } from "../convert/results.ts";
import type { Asset } from "../seams/open-path/bundle.ts";
import { bucketOf } from "./bucket.ts";
import { type ADMIN_LOOK, libDbOf, type Pinned, type Servable, servable } from "./store.ts";

/** The bindings a read needs: the routes pass their Env, the library source its own. */
type Stores = { DB: unknown; LIBRARY: unknown };
type GuestStores = Stores & { GUEST_FILES: unknown };

/** A version that may be served now: the prefix its outputs sit under, and what its conversion stored. */
interface StoredBase {
  prefix: string;
  outputs: Outputs;
  /** The conversion found motion (`derived.has_motion`). */
  motion: boolean;
}

/** A library version: the servable row too, for what the animated predicate reads (type, size, owner's original). */
export interface LibraryStored extends StoredBase {
  bucket: "LIBRARY";
  row: Servable;
}

export interface GuestStored extends StoredBase {
  bucket: "GUEST_FILES";
}

export type Stored = LibraryStored | GuestStored;

/** The bindings reading `S` needs: a guest bundle also needs the guest bucket, so a library-only caller cannot read one. */
type StoresFor<S extends Stored> = [S] extends [LibraryStored] ? Stores : GuestStores;

/**
 * The owner is the caller's (a link's pairing, a token's row), never a request's: the predicate scopes to it. `pinned` is
 * the phone session it is read for, or an admin's look (store.ts).
 */
export async function storedBundle(
  env: Stores,
  userId: string,
  fileId: string,
  version: number,
  pinned: Pinned | typeof ADMIN_LOOK | null,
): Promise<LibraryStored | null> {
  // Read together: the run counts only for a row the serving rule let through.
  const [rows, run] = await Promise.all([
    servable(libDbOf(env.DB), userId, [{ id: fileId, version }], pinned),
    readRun(dbOf(env.DB), fileId, version, "library"),
  ]);
  const row = rows.get(fileId);
  if (!row || !run || !playable(run.status) || run.outputs === null) return null;
  const outputs = outputsSchema.safeParse(JSON.parse(run.outputs));
  return outputs.success
    ? { bucket: "LIBRARY", prefix: prefixOf(row.r2Key), outputs: outputs.data, row, motion: run.has_motion === 1 }
    : null;
}

/** The id of the guest file stored under `ref`, or null once it is deleted. */
export async function guestItem(env: Pick<Stores, "DB">, ref: string): Promise<string | null> {
  const row = await dbOf(env.DB)
    .prepare("SELECT id FROM guest_item WHERE r2_key = ? AND deleted_at IS NULL")
    .bind(ref)
    .first<{ id: string }>();
  return row?.id ?? null;
}

/** The id of the copy in their library of a file its owner's phone added (from-stage.ts), by the item's stored key; null where none was kept. */
export async function keptCopy(env: Pick<Stores, "DB">, ref: string): Promise<string | null> {
  const row = await dbOf(env.DB)
    .prepare("SELECT library_file_id AS id FROM guest_item WHERE r2_key = ? AND deleted_at IS NULL")
    .bind(ref)
    .first<{ id: string | null }>();
  return row?.id ?? null;
}

/**
 * A guest's converted deck, by the item's stored key (the pairing's ref, held only by the screen's own session): a
 * deleted item reads as none. Version 1 is the only one a guest item has.
 */
export async function guestBundle(env: Stores, ref: string): Promise<GuestStored | null> {
  const id = await guestItem(env, ref);
  const run = id ? await readRun(dbOf(env.DB), id, 1, "guest") : null;
  if (!run || !playable(run.status) || run.outputs === null) return null;
  const outputs = outputsSchema.safeParse(JSON.parse(run.outputs));
  return outputs.success
    ? { bucket: "GUEST_FILES", prefix: prefixOf(ref), outputs: outputs.data, motion: run.has_motion === 1 }
    : null;
}

/** The asset `rel` of a stored bundle, or null when the item has no such asset: the allowlist is the stored set minus the notes and the deck. */
export function assetOf<S extends Stored>(env: StoresFor<S>, stored: S, rel: string): Asset | null {
  return bundleAllowlist(stored.outputs).includes(rel) ? storedAsset(env, stored, rel) : null;
}

/** A stored name the item holds, allowlisted or not: for the one reader that applies its own rule (animated.ts). */
export function storedAsset<S extends Stored>(env: StoresFor<S>, stored: S, rel: string): Asset | null {
  const size = stored.outputs.files.find((f) => f.path === rel)?.size;
  if (size === undefined) return null;
  const store = stored.bucket === "LIBRARY" ? env.LIBRARY : (env as GuestStores).GUEST_FILES;
  const [bucket, key] = [bucketOf(store), outputKey(stored.prefix, rel)];
  return {
    rel,
    size,
    async body(range) {
      const object = await bucket.get(key, range ? { range } : undefined);
      // The stored size is the checked one: an object of another size is gone or half written.
      if (!object || object.size !== size) return { ok: false, error: "file_not_found" };
      return { ok: true, stream: object.body, length: range ? range.length : size };
    },
  };
}
