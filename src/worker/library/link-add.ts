// A new library link row (seam: library). Apart from link-store.ts because it imports the upload quota's guards, and the
// quota imports folders.ts, which imports link-store.ts.
import type { BatchDb } from "../auth/db.ts";
import { touchDraft } from "../public/follow.ts";
import { countGuard } from "../uploads/quota.ts";
import { heldNames } from "./link-store.ts";
import { numbered } from "./names.ts";
import { type Space, spaceAt } from "./place.ts";
import { PARENT_LIVE } from "./store.ts";

export type AddRefusal = "not_found" | "library_full";

/**
 * A new link in `folderId`, named as `numbered` makes it free. The insert carries the owner's guards (an active,
 * unsuspended account, and the file cap, which links share with files and open uploads), so no race passes the cap.
 */
export async function insertLink(
  db: BatchDb,
  userId: string,
  link: { id: string; url: string; name: string; folderId: string | null; space: Space },
  now: number,
  maxFiles: number,
): Promise<AddRefusal | null> {
  const name = numbered(link.name, await heldNames(db, userId, link.folderId, link.space, ""));
  const [done] = await db.batch([
    db
      .prepare(
        `INSERT INTO library_link (id, user_id, folder_id, url, name, created_at, updated_at, space)
         SELECT ?2, id, ?3, ?4, ?5, ?6, ?6, ${spaceAt(3, 8)} FROM app_user
         WHERE id = ?1 AND status = 'active' AND suspended_at IS NULL AND ${countGuard({ user: 1, now: 6, max: 7 })}
           AND ${PARENT_LIVE}`,
      )
      .bind(userId, link.id, link.folderId, link.url, name, now, maxFiles, link.space),
    touchDraft(db, userId, now, [link.id]),
  ]);
  if (done?.meta.changes === 1) return null;
  const folderLive =
    link.folderId === null ||
    (await db
      .prepare("SELECT 1 AS n FROM library_folder WHERE user_id = ?1 AND id = ?2 AND trashed_at IS NULL")
      .bind(userId, link.folderId)
      .first());
  return folderLive ? "library_full" : "not_found";
}
