// The guest half of the upload ledger (Add a File): the reserve that carries every cap, the settle that makes a file
// ready, and the close at a session's end. A guest upload moves no quota; its `guest_item` row holds the bytes against
// the budget from create until the file is deleted. Same claim rule and ordering rule as the library's (store.ts,
// reclaim.ts): the guarded D1 move first, R2 only when it won.
import type { BatchDb, Db } from "../auth/db.ts";
import { MAX_ITEMS } from "../items.ts";
import { LIVE_GUEST_BYTES } from "../seams/guest-drop/r2.ts";
import type { Multipart } from "./multipart.ts";
import { reclaim } from "./reclaim.ts";
import { INSERT_COLUMNS, INSERT_PLACEHOLDERS, insertValues, live, type NewUpload, OPEN } from "./store.ts";

export interface GuestCaps {
  /** GUEST_STORAGE_BUDGET_BYTES: every session's live guest bytes together. */
  budgetBytes: number;
  /** GUEST_SESSION_MAX_BYTES: one session's. */
  sessionBytes: number;
}

export type GuestRefusal = "session_full" | "storage_full" | "twin";

/** One session's live bytes. Takes the number of the bound parameter holding the session id. */
const SESSION_BYTES = (p: number): string =>
  `(SELECT COALESCE(SUM(bytes), 0) FROM guest_item WHERE session_id = ?${p} AND deleted_at IS NULL)`;

/**
 * Reserves the file's bytes and inserts the upload row in one batch. The first insert carries every guard (the global
 * budget, the session's bytes and its file count, no live upload of the same fingerprint); the second follows only if
 * the first inserted. Returns the refusal, or null when reserved.
 */
export async function reserveGuest(db: BatchDb, n: NewUpload, caps: GuestCaps): Promise<GuestRefusal | null> {
  if (n.owner.kind !== "guest") throw new TypeError("a guest upload needs a session");
  const { sessionId } = n.owner;
  const [inserted] = await db.batch([
    db
      .prepare(
        `INSERT INTO guest_item (id, session_id, r2_key, bytes, type, sha256, name, created_at, deleted_at)
         SELECT ?1, ?2, ?3, ?4, ?5, '', ?6, ?7, NULL
         WHERE ${LIVE_GUEST_BYTES} + ?4 <= ?8
           AND ${SESSION_BYTES(2)} + ?4 <= ?9
           AND (SELECT count(*) FROM guest_item WHERE session_id = ?2 AND deleted_at IS NULL) < ?10
           AND NOT EXISTS (SELECT 1 FROM upload WHERE session_id = ?2 AND fingerprint = ?11 AND ${live(7)})`,
      )
      .bind(
        n.fileId,
        sessionId,
        n.r2Key,
        n.bytes,
        n.ext,
        n.name,
        n.createdAt,
        caps.budgetBytes,
        caps.sessionBytes,
        MAX_ITEMS,
        n.fingerprint,
      ),
    db
      .prepare(
        `INSERT INTO upload (${INSERT_COLUMNS}) SELECT ${INSERT_PLACEHOLDERS()}
         WHERE EXISTS (SELECT 1 FROM guest_item WHERE id = ?19 AND deleted_at IS NULL)`,
      )
      .bind(...insertValues(n), n.fileId),
  ]);
  if ((inserted?.meta.changes ?? 0) > 0) return null;
  const twin = await db
    .prepare(`SELECT 1 AS one FROM upload WHERE session_id = ?1 AND fingerprint = ?2 AND ${live(3)}`)
    .bind(sessionId, n.fingerprint, n.createdAt)
    .first();
  if (twin) return "twin";
  return (await guestFull(db, sessionId, n.bytes, caps)) ?? "storage_full";
}

/** The cap a file of `bytes` would pass now, or null. A read, for a refusal before anything is counted; the reserve decides. */
export async function guestFull(
  db: Db,
  sessionId: string,
  bytes: number,
  caps: GuestCaps,
): Promise<"session_full" | "storage_full" | null> {
  const full = await db
    .prepare(
      `SELECT ${SESSION_BYTES(1)} + ?2 > ?3
           OR (SELECT count(*) FROM guest_item WHERE session_id = ?1 AND deleted_at IS NULL) >= ?4 AS session,
         ${LIVE_GUEST_BYTES} + ?2 > ?5 AS storage`,
    )
    .bind(sessionId, bytes, caps.sessionBytes, MAX_ITEMS, caps.budgetBytes)
    .first<{ session: number; storage: number }>();
  if (full?.session) return "session_full";
  return full?.storage ? "storage_full" : null;
}

/**
 * Complete's settle, under its claim: the bytes the check found become the row's digest and type, and the upload
 * closes as completed. Both statements need the claim, the open upload and the live row, so a purge that deleted the
 * file meanwhile, and a stale or concurrent settle, change nothing. True: settled.
 */
export async function settleGuest(
  db: BatchDb,
  u: { id: string; fileId: string },
  claimToken: number,
  ready: { sha256: string; type: string; crc32: number },
  now: number,
): Promise<boolean> {
  const [, closed] = await db.batch([
    db
      .prepare(
        `UPDATE guest_item SET sha256 = ?1, type = ?2, crc32 = ?6 WHERE id = ?3 AND deleted_at IS NULL
           AND EXISTS (SELECT 1 FROM upload WHERE id = ?4 AND completing_at = ?5 AND ${OPEN})`,
      )
      .bind(ready.sha256, ready.type, u.fileId, u.id, claimToken, ready.crc32),
    db
      .prepare(
        `UPDATE upload SET completed_at = ?1 WHERE id = ?2 AND completing_at = ?3 AND ${OPEN}
           AND EXISTS (SELECT 1 FROM guest_item WHERE id = ?4 AND deleted_at IS NULL AND sha256 = ?5)`,
      )
      .bind(now, u.id, claimToken, u.fileId, ready.sha256),
  ]);
  return (closed?.meta.changes ?? 0) > 0;
}

/** The file a completed upload settled: its digest-checked type and size, or null once it was deleted. */
export const readyFile = (db: Db, fileId: string): Promise<{ type: string; bytes: number } | null> =>
  db
    .prepare("SELECT type, bytes FROM guest_item WHERE id = ? AND deleted_at IS NULL AND sha256 != ''")
    .bind(fileId)
    .first<{ type: string; bytes: number }>();

/**
 * A session's open uploads (or those of the `items` named) closed and their R2 multiparts aborted: the purge calls it
 * before it deletes, so no part lands after the delete. No claim is respected: the session is over.
 */
export async function closeSessionUploads(
  db: BatchDb,
  mp: Multipart,
  sessionId: string,
  items: readonly string[] | undefined,
  now: number,
): Promise<void> {
  const { results } = await db
    .prepare(
      `SELECT id, r2_key AS r2Key, r2_upload_id AS r2UploadId FROM upload
       WHERE owner_kind = 'guest' AND session_id = ?1 AND ${OPEN}
         AND (?2 IS NULL OR file_id IN (SELECT value FROM json_each(?2)))`,
    )
    .bind(sessionId, items ? JSON.stringify(items) : null)
    .all<{ id: string; r2Key: string; r2UploadId: string }>();
  for (const row of results) {
    await reclaim(
      mp,
      row,
      async () =>
        (await db.prepare(`UPDATE upload SET aborted_at = ?1 WHERE id = ?2 AND ${OPEN}`).bind(now, row.id).run()).meta
          .changes > 0,
    );
  }
}
