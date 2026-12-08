// A converted library version's stored bundle, read the one way (LIB-14): the serving predicate first, then the
// version's finished conversion, then only names its stored set holds. The file origin's /b/ and /p/ and the phone's
// page image all read through here, so no second serving rule exists.
import { dbOf } from "../auth/db.ts";
import { bundleAllowlist, outputKey, prefixOf } from "../convert/keys.ts";
import { type Outputs, outputsSchema, readRun } from "../convert/results.ts";
import type { Asset } from "../seams/open-path/bundle.ts";
import { bucketOf } from "./bucket.ts";
import { libDbOf, type Pinned, type Servable, servable } from "./store.ts";

/** The bindings a read needs: the routes pass their Env, the library source its own. */
type Stores = { DB: unknown; LIBRARY: unknown; GUEST_FILES?: unknown };

/** A version that may be served now: the bucket and prefix its outputs sit under, and what its conversion stored. */
export interface Stored {
  bucket: "LIBRARY" | "GUEST_FILES";
  prefix: string;
  outputs: Outputs;
  /** The conversion found motion (`derived.has_motion`). */
  motion: boolean;
}

/** A library version: the servable row too, for what the animated predicate reads (type, size, owner's original). */
export interface LibraryStored extends Stored {
  row: Servable;
}

/** The owner is the caller's (a link's pairing, a token's row), never a request's: the predicate scopes to it. */
export async function storedBundle(
  env: Stores,
  userId: string,
  fileId: string,
  version: number,
  pinned: Pinned,
): Promise<LibraryStored | null> {
  const row = (await servable(libDbOf(env.DB), userId, [{ id: fileId, version }], pinned)).get(fileId);
  if (!row) return null;
  const run = await readRun(dbOf(env.DB), fileId, version, "library");
  // `ready720` is a video whose 720p and thumbnail are stored: playable, and final when no full encode follows.
  if (!run || (run.status !== "done" && run.status !== "ready720") || run.outputs === null) return null;
  const outputs = outputsSchema.safeParse(JSON.parse(run.outputs));
  return outputs.success
    ? { bucket: "LIBRARY", prefix: prefixOf(row.r2Key), outputs: outputs.data, row, motion: run.has_motion === 1 }
    : null;
}

/**
 * A guest's converted deck, by the item's stored key (the pairing's ref, held only by the screen's own session): a
 * deleted item reads as none. Version 1 is the only one a guest item has.
 */
export async function guestBundle(env: Stores, ref: string): Promise<Stored | null> {
  const db = dbOf(env.DB);
  const item = await db
    .prepare("SELECT id FROM guest_item WHERE r2_key = ? AND deleted_at IS NULL")
    .bind(ref)
    .first<{ id: string }>();
  const run = item ? await readRun(db, item.id, 1, "guest") : null;
  if (run?.status !== "done" || run.outputs === null) return null;
  const outputs = outputsSchema.safeParse(JSON.parse(run.outputs));
  return outputs.success
    ? { bucket: "GUEST_FILES", prefix: prefixOf(ref), outputs: outputs.data, motion: run.has_motion === 1 }
    : null;
}

/** The asset `rel` of a stored bundle, or null when the item has no such asset: the allowlist is the stored set minus the notes and the deck. */
export function assetOf(env: Stores, stored: Stored, rel: string): Asset | null {
  return bundleAllowlist(stored.outputs).includes(rel) ? storedAsset(env, stored, rel) : null;
}

/** A stored name the item holds, allowlisted or not: for the one reader that applies its own rule (animated.ts). */
export function storedAsset(env: Stores, stored: Stored, rel: string): Asset | null {
  const size = stored.outputs.files.find((f) => f.path === rel)?.size;
  if (size === undefined) return null;
  const [bucket, key] = [bucketOf(env[stored.bucket]), outputKey(stored.prefix, rel)];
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
