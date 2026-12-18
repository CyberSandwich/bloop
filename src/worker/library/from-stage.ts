// A signed-in owner's phone adds a file (/api/stage): the file is also saved to that user's Library, so it outlives the
// session. The bytes are copied from the guest object, never shared: the session's purge and the bucket's one-day rule
// delete the guest object, and a library row over it would lose its bytes with it (copy.ts). Saved like any server-made
// file (add.ts), so the quota and the file count guard it.
import type { Env } from "../env.ts";
import { newRef } from "../ids.ts";
import type { TakeTicket } from "../spend/client.ts";
import { tellChanged } from "../stubs.ts";
import type { Deps } from "../uploads/pipeline.ts";
import { findSaved, type UploadRow } from "../uploads/store.ts";
import { addFile } from "./add.ts";
import { freeName } from "./store.ts";

/**
 * What the phone is told: `saved` (now, or by an earlier try of the same complete), `already` (the same file is in the
 * Library: nothing copied), `refused` (the quota, the file count, the spend guard, or a failed copy: the file stays in
 * the session only).
 */
export type Kept = "saved" | "already" | "refused";

/**
 * Saves the checked guest file `up` for `userId`. The library file has its own id, never the guest file's: a file's
 * conversion (`derived`) is keyed by its id alone, so a shared id would let the session's purge cancel the library
 * copy's conversion. The id is kept on the guest row before the copy starts, so a retried complete finds it: a `ready`
 * library file under it is the saved one. Never throws: a refusal must not fail the stage's complete.
 */
export async function keepStaged(env: Env, d: Deps, userId: string, up: UploadRow): Promise<Kept> {
  const { db } = d;
  // What an earlier try of this complete made. `ready` is saved. `checking` is a copy in flight (the retry of a complete
  // that timed out mid-copy) or one whose last step failed: answered `already`, which shows nothing, never a "Saved" that
  // the copy's failed put could still take back; the copy's own complete carries the toast.
  const earlier = async (id: string | null): Promise<Kept | null> => {
    if (id === null) return null;
    const row = await db
      .prepare("SELECT status FROM library_file WHERE id = ?1 AND user_id = ?2")
      .bind(id, userId)
      .first<{ status: string }>();
    return row?.status === "ready" ? "saved" : row?.status === "checking" ? "already" : null;
  };
  let mine: string | null = null;
  try {
    const item = await db
      .prepare(
        `SELECT name, type, bytes, sha256, crc32, library_file_id AS libraryFileId FROM guest_item
         WHERE id = ?1 AND deleted_at IS NULL AND sha256 != ''`,
      )
      .bind(up.fileId)
      .first<{
        name: string;
        type: string;
        bytes: number;
        sha256: string;
        crc32: number | null;
        libraryFileId: string | null;
      }>();
    // A file settled before the crc32 was kept is not saved (no fallback: that is a retry spanning a deploy); "refused"
    // shows no toast, so the phone stays silent.
    if (!item || item.crc32 === null) return "refused";
    mine = item.libraryFileId;
    const before = await earlier(mine);
    if (before) return before;
    if (await findSaved(db, userId, up.fingerprint)) return "already";
    if (mine === null) {
      // The first writer's id stands; a concurrent try reads it back and makes the same file.
      await db
        .prepare("UPDATE guest_item SET library_file_id = ?1 WHERE id = ?2 AND library_file_id IS NULL")
        .bind(newRef(), up.fileId)
        .run();
      const kept = await db
        .prepare("SELECT library_file_id AS id FROM guest_item WHERE id = ?1")
        .bind(up.fileId)
        .first<{ id: string | null }>();
      mine = kept?.id ?? null;
      if (mine === null) return "refused";
    }
    const file = {
      id: mine,
      name: await freeName(db, userId, item.name, null, null),
      ext: item.type,
      bytes: item.bytes,
      sha256: item.sha256,
      crc32: item.crc32,
      folderId: null,
      fingerprint: up.fingerprint,
    };
    // Read after addFile's guarded insert, so a file the quota refuses spends nothing. It counts as one of the account's
    // uploads a day (COST-11), given back when the copy does not start. The copy is one read (class B) of the guest
    // bucket and one write (class A) of the library's; a charge cannot be refunded, so it is made last.
    const bytes = async () => {
      const taken: TakeTicket[] = [];
      try {
        for (const [meter, n] of [
          ["upload_user_bytes", item.bytes],
          ["upload_user", 1],
        ] as const) {
          const take = await d.spend.take(meter, n, userId);
          if (!take.ok) throw new SpendRefused();
          taken.push(take.ticket);
        }
        for (const cls of ["B", "A"] as const) if (!(await d.spend.charge(cls, 1)).ok) throw new SpendRefused();
        const original = await d.guestMp.get(up.r2Key);
        if (!original) throw new Error("the guest file's bytes are missing");
        return original.body;
      } catch (e) {
        for (const ticket of taken) await d.spend.refund(ticket);
        throw e;
      }
    };
    const added = await addFile(env, userId, file, bytes, d.config.library, d.now());
    if (!added.ok) return "refused";
    await d.afterReady?.({ id: file.id, userId, version: 1, ext: file.ext });
    // afterReady tells the page only when a run queued with no request to wait on; this route has one, so the new file
    // is told here.
    await tellChanged(env, userId);
    return "saved";
  } catch (e) {
    console.error(
      JSON.stringify({ evt: e instanceof SpendRefused ? "stage_keep_spend_refused" : "stage_keep_failed" }),
    );
    // A concurrent try that won the insert leaves its file; a failed put took its own row back (add.ts).
    return (await earlier(mine).catch(() => null)) ?? "refused";
  }
}

/** The spend guard refused the day's upload or the copy's R2 operations: an ordinary refusal, logged apart from a failure. */
class SpendRefused extends Error {}
