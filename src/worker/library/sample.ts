// The Sample Deck: the demo's deck copied into a member's library as an ordinary file, saved the way an upload is: the
// row first (`checking`, with the same owner, quota and file-count guards in the one statement that inserts it), then the
// bytes, then `ready`. The caller starts its conversion like any upload's. A put that fails takes the row back.
import { crc32 } from "../crc32.ts";
import { sha256Hex } from "../ids.ts";
import { markReady, slotGuard } from "../uploads/quota.ts";
import { bucketOf } from "./bucket.ts";
import { originalKey } from "./purge.ts";
import { countedFile, freeName, libDbOf } from "./store.ts";

const SAMPLE_NAME = "Deck.pptx";

export type SampleOutcome = { ok: true; id: string } | { ok: false; error: "quota_exceeded" | "library_full" };

export async function addSample(
  env: { DB: unknown; LIBRARY: unknown },
  userId: string,
  deck: Uint8Array<ArrayBuffer>,
  limits: { quotaBytes: number; maxFiles: number },
  id: string,
  now: number,
): Promise<SampleOutcome> {
  const db = libDbOf(env.DB);
  const bucket = bucketOf(env.LIBRARY);
  const key = originalKey(userId, id);
  const sha256 = await sha256Hex(deck);
  const checksum = crc32(deck);
  // A second Sample is numbered like any twin, never a second "Deck.pptx".
  const name = await freeName(db, userId, SAMPLE_NAME, null, null);
  const [inserted] = await db.batch([
    db
      .prepare(
        `INSERT INTO library_file (id, user_id, name, ext, bytes, sha256, version, r2_key, status, created_at, updated_at, crc32)
         SELECT ?2, ?1, ?3, 'pptx', ?4, ?5, 1, ?6, 'checking', ?7, ?7, ?8 FROM app_user
         WHERE ${slotGuard({ user: 1, bytes: 4, now: 7, quota: 9, max: 10 })}`,
      )
      .bind(userId, id, name, deck.length, sha256, key, now, checksum, limits.quotaBytes, limits.maxFiles),
    db
      .prepare(
        "UPDATE app_user SET used_bytes = used_bytes + ?2 WHERE id = ?1 AND EXISTS (SELECT 1 FROM library_file WHERE id = ?3 AND user_id = ?1 AND status = 'checking')",
      )
      .bind(userId, deck.length, id),
  ]);
  if (!inserted || inserted.meta.changes === 0) {
    const count = await db
      .prepare(`SELECT count(*) AS n FROM library_file WHERE user_id = ?1 AND ${countedFile()}`)
      .bind(userId)
      .first<{ n: number }>();
    return { ok: false, error: (count?.n ?? 0) >= limits.maxFiles ? "library_full" : "quota_exceeded" };
  }
  try {
    await bucket.put(key, deck);
  } catch (e) {
    await db.batch([
      db
        .prepare(
          "UPDATE app_user SET used_bytes = used_bytes - ?2 WHERE id = ?1 AND EXISTS (SELECT 1 FROM library_file WHERE id = ?3 AND user_id = ?1 AND status = 'checking')",
        )
        .bind(userId, deck.length, id),
      db.prepare("DELETE FROM library_file WHERE id = ?1 AND user_id = ?2 AND status = 'checking'").bind(id, userId),
    ]);
    throw e;
  }
  await markReady(db, { id, userId }, { sha256, crc32: checksum, ext: "pptx" }, now);
  return { ok: true, id };
}
