// The R2 layout of a version's outputs and the one place a derived key is built (seam: convert). A prefix comes
// from D1, never from a caller; a relative name must match the stored grammar, so no input shapes a key.
import type { Db } from "../auth/db.ts";
import { SERVABLE_FROM, SERVABLE_WHERE } from "../library/store.ts";
import { STORED } from "./outputs.ts";

export type OwnerKind = "library" | "guest";

/** What a job needs of its file, read live from D1. */
export interface Located {
  bucket: "LIBRARY" | "GUEST_FILES";
  /** The stored original. */
  originalKey: string;
  /** Everything derived lives under it: `<prefix>/d/…` for the bundle, `<prefix>/n/notes.json` for the phone. */
  prefix: string;
  ext: string;
  bytes: number;
  sha256: string | null;
  /** The library file's owner, read from the row so a caller's claim of who owns it is never used; null for a guest. */
  userId: string | null;
}

/**
 * SQL true when a live guest file has the id `col` holds: an added file's `guest_item.id` (Add a File), or the session
 * id of a single-file drop's `guest_file` row. Both are read until `guest_file` is contracted away.
 */
export const guestServable = (col: string): string =>
  `(EXISTS (SELECT 1 FROM guest_item i WHERE i.id = ${col} AND i.deleted_at IS NULL)
    OR EXISTS (SELECT 1 FROM guest_file g WHERE g.session_id = ${col} AND g.deleted_at IS NULL))`;

/** The original's key without its `/orig` leaf; a guest object has no leaf and is its own prefix. */
export const prefixOf = (originalKey: string): string =>
  originalKey.endsWith("/orig") ? originalKey.slice(0, -"/orig".length) : originalKey;

const extOf = (name: string): string => (name.includes(".") ? (name.split(".").pop() ?? "") : "").toLowerCase();

/** The live, servable file this version names, or null (gone, trashed, disabled, purging, deleted). */
export async function locate(db: Db, ownerKind: OwnerKind, fileId: string, version: number): Promise<Located | null> {
  if (ownerKind === "library") {
    const row = await db
      .prepare(
        `SELECT f.r2_key, f.ext, f.bytes, f.sha256, f.user_id FROM ${SERVABLE_FROM} WHERE f.id = ? AND f.version = ? AND ${SERVABLE_WHERE}`,
      )
      .bind(fileId, version)
      .first<{ r2_key: string; ext: string; bytes: number; sha256: string | null; user_id: string }>();
    return row
      ? {
          bucket: "LIBRARY",
          originalKey: row.r2_key,
          prefix: prefixOf(row.r2_key),
          ext: row.ext.toLowerCase(),
          bytes: row.bytes,
          sha256: row.sha256,
          userId: row.user_id,
        }
      : null;
  }
  const row = await db
    .prepare(
      `SELECT r2_key, name, bytes, sha256 FROM guest_item WHERE id = ?1 AND deleted_at IS NULL
       UNION ALL SELECT r2_key, name, bytes, sha256 FROM guest_file WHERE session_id = ?1 AND deleted_at IS NULL LIMIT 1`,
    )
    .bind(fileId)
    .first<{ r2_key: string; name: string; bytes: number; sha256: string }>();
  return row
    ? {
        bucket: "GUEST_FILES",
        originalKey: row.r2_key,
        prefix: prefixOf(row.r2_key),
        ext: extOf(row.name),
        bytes: row.bytes,
        sha256: row.sha256,
        userId: null,
      }
    : null;
}

/** The R2 key of a stored name. Notes are the only phone-only output and live outside the bundle's `d/`. */
export function outputKey(prefix: string, rel: string): string {
  if (!STORED.test(rel)) throw new RangeError(`not a stored name: ${rel}`);
  return rel === "notes.json" ? notesKey(prefix) : `${prefix}/d/${rel}`;
}

const notesKey = (prefix: string): string => `${prefix}/n/notes.json`;

/** Every key the bundle may serve for a published version: its stored names, minus the phone-only notes and the animated deck, which only the predicate in animated.ts serves. */
export const bundleAllowlist = (outputs: { files: readonly { path: string }[] }): string[] =>
  outputs.files.map((f) => f.path).filter((p) => p !== "notes.json" && p !== "deck.pptx");
