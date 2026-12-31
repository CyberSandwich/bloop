// Whether a member may be told what was decided about their account or file (seam: moderation; Terms 7.5).
import type { Db } from "../auth/db.ts";
import { stands } from "../public/review.ts";

/**
 * True while a child abuse report, or one filed with the National Crime Agency, that nobody dismissed or reversed names
 * a file of theirs, a copy held of one, their page or a session of theirs: then no mail tells them anything.
 */
export async function isWithheld(db: Db, userId: string): Promise<boolean> {
  const row = await db
    .prepare(
      `SELECT 1 FROM report r WHERE (r.category = 'child_safety' OR r.nca_ref IS NOT NULL)
         AND (r.nca_ref IS NOT NULL OR coalesce(r.resolution, '') NOT IN ('dismissed', 'kept')) AND ${stands("r.id")}
         AND (r.public_user_id = ?1
           OR EXISTS (SELECT 1 FROM library_file f WHERE f.id = r.file_id AND f.user_id = ?1)
           OR EXISTS (SELECT 1 FROM hold h WHERE h.report_id = r.id AND h.owner_user_id = ?1)
           OR EXISTS (SELECT 1 FROM session s WHERE s.id = r.session_id AND s.user_id = ?1))
       LIMIT 1`,
    )
    .bind(userId)
    .first();
  return row !== null;
}
