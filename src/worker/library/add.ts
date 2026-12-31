// A file the server saves itself (a copy), saved the way an upload is: the row first (`checking`, with the
// same owner, quota and file-count guards in the one statement that inserts it), then the bytes, then `ready`. A put that
// fails takes the row back. The caller starts the conversion, like any upload's.
import { touchDraft } from "../public/follow.ts";
import { markReady, precheckLibrary, slotGuard } from "../uploads/quota.ts";
import { bucketOf } from "./bucket.ts";
import type { Space } from "./place.ts";
import { originalKey } from "./purge.ts";
import { libDbOf } from "./store.ts";

/** The folder ?12, live and the owner's ?1. */
const LIVE = "g.id = ?12 AND g.user_id = ?1 AND g.trashed_at IS NULL";

export interface NewFile {
  id: string;
  name: string;
  ext: string;
  bytes: number;
  sha256: string;
  crc32: number;
  /** The folder it lands in; null, or one that is not the owner's live folder by then: the top of `space`. */
  folderId: string | null;
  space?: Space;
  /** The upload's fingerprint, so a later add of the same file finds it saved (`findSaved`); absent for a server-made copy. */
  fingerprint?: string;
  /** A module file's module id, carried over from the file a copy was made of. */
  module?: string | null;
  face?: string | null;
}

export type AddOutcome = { ok: true } | { ok: false; error: "quota_exceeded" | "library_full" };

/** `bytes` is read after the row is in, so a source that cannot be read leaves nothing behind. */
export async function addFile(
  env: { DB: unknown; LIBRARY: unknown },
  userId: string,
  f: NewFile,
  bytes: () => Promise<Uint8Array | ReadableStream<Uint8Array>>,
  limits: { quotaBytes: number; maxFiles: number },
  now: number,
): Promise<AddOutcome> {
  const db = libDbOf(env.DB);
  const key = originalKey(userId, f.id);
  const [inserted] = await db.batch([
    db
      .prepare(
        `INSERT INTO library_file (id, user_id, name, ext, bytes, sha256, version, r2_key, status, created_at, updated_at, crc32, folder_id, fingerprint, module, face, space)
         SELECT ?2, ?1, ?3, ?11, ?4, ?5, 1, ?6, 'checking', ?7, ?7, ?8, (SELECT g.id FROM library_folder g WHERE ${LIVE}),
           ?13, ?14, ?15, CASE WHEN EXISTS (SELECT 1 FROM library_folder g WHERE ${LIVE})
             THEN (SELECT g.space FROM library_folder g WHERE ${LIVE}) ELSE ?16 END
         FROM app_user WHERE ${slotGuard({ user: 1, bytes: 4, now: 7, quota: 9, max: 10 })}`,
      )
      .bind(
        userId,
        f.id,
        f.name,
        f.bytes,
        f.sha256,
        key,
        now,
        f.crc32,
        limits.quotaBytes,
        limits.maxFiles,
        f.ext,
        f.folderId,
        f.fingerprint ?? null,
        f.module ?? null,
        f.face ?? null,
        f.space ?? null,
      ),
    // Only for the row this call made: two tries of one staged file share its id (from-stage.ts), never its time.
    db
      .prepare(
        "UPDATE app_user SET used_bytes = used_bytes + ?2 WHERE id = ?1 AND EXISTS (SELECT 1 FROM library_file WHERE id = ?3 AND user_id = ?1 AND status = 'checking' AND created_at = ?4)",
      )
      .bind(userId, f.bytes, f.id, now),
    touchDraft(db, userId, now, [f.id]),
  ]);
  if (!inserted || inserted.meta.changes === 0) {
    const why = await precheckLibrary(db, userId, f.bytes, limits, now);
    return { ok: false, error: why === "library_full" ? why : "quota_exceeded" };
  }
  try {
    await bucketOf(env.LIBRARY).put(key, await bytes());
  } catch (e) {
    await db.batch([
      touchDraft(db, userId, now, [f.id]),
      db
        .prepare(
          "UPDATE app_user SET used_bytes = used_bytes - ?2 WHERE id = ?1 AND EXISTS (SELECT 1 FROM library_file WHERE id = ?3 AND user_id = ?1 AND status = 'checking')",
        )
        .bind(userId, f.bytes, f.id),
      db.prepare("DELETE FROM library_file WHERE id = ?1 AND user_id = ?2 AND status = 'checking'").bind(f.id, userId),
    ]);
    throw e;
  }
  await markReady(db, { id: f.id, userId }, f, now);
  return { ok: true };
}
