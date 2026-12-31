// Every statement on `upload` and `upload_part` (migration 0005). Pure SQL over `Db`, no R2, no policy.
// Claim rule: complete's claim (`completing_at`) holds for `CLAIM_MS`; abort and the sweeps skip a younger one.
import { UPLOAD_RETRY_MS } from "../../../public/js/shared/units.js";
import type { BatchDb, Db } from "../auth/db.ts";
import type { Space } from "../library/place.ts";
import { countedFile } from "../library/store.ts";

export const CLAIM_MS = 120_000;
/**
 * Sends through the Worker one upload may make, per part: three rounds of the page's own tries of a request, so that
 * a bad network and a resume fit inside it. A send that breaks off counts.
 */
export const SENDS_PER_PART = 3 * (UPLOAD_RETRY_MS.length + 1);

export type Owner = { kind: "library"; userId: string } | { kind: "guest"; sessionId: string; screenRef: string };
/** The id that scopes an Idempotency-Key and ties an upload to who may touch it. */
const ownerId = (o: Owner): string => (o.kind === "library" ? o.userId : o.sessionId);

/**
 * Where the file lands (library/place.ts), the page's own picture among them. Two uploads of one file into two spaces are
 * two files: neither is the other's resume, nor "already saved".
 */
export type UploadSpace = Space | "picture";

export interface UploadRow {
  id: string;
  ownerKind: "library" | "guest";
  userId: string | null;
  screenRef: string | null;
  sessionId: string | null;
  fileId: string;
  bucket: "library" | "guest";
  r2Key: string;
  r2UploadId: string;
  name: string;
  ext: string;
  bytes: number;
  partBytes: number;
  parts: number;
  fingerprint: string;
  folderId: string | null;
  space: UploadSpace;
  createdAt: number;
  expiresAt: number;
  idemKey: string | null;
  completingAt: number | null;
  completedAt: number | null;
  abortedAt: number | null;
}

const COLUMNS = `id, owner_kind AS ownerKind, user_id AS userId, screen_ref AS screenRef, session_id AS sessionId,
  file_id AS fileId, bucket, r2_key AS r2Key, r2_upload_id AS r2UploadId, name, ext, bytes, part_bytes AS partBytes, parts,
  fingerprint, folder_id AS folderId, space, created_at AS createdAt, expires_at AS expiresAt, idem_key AS idemKey,
  completing_at AS completingAt, completed_at AS completedAt, aborted_at AS abortedAt`;

/** Not completed and not aborted: what release, settle and the claim guard. */
export const OPEN = "completed_at IS NULL AND aborted_at IS NULL";
/** Reserved, and storage has not answered yet: what a takeover may release, and nothing else. */
export const UNOPENED = "r2_upload_id = ''";
/**
 * Open and unexpired: the one meaning of an upload that is still the client's, shared by resume, the listing and every
 * reserve guard (twin and file count). Takes the number of the bound parameter that holds now.
 */
export const live = (nowParam: number): string => `${OPEN} AND expires_at > ?${nowParam}`;

/** What create writes; the counters and the close times start empty. */
export interface NewUpload
  extends Omit<
    UploadRow,
    | "ownerKind"
    | "userId"
    | "screenRef"
    | "sessionId"
    | "bucket"
    | "folderId"
    | "space"
    | "completingAt"
    | "completedAt"
    | "abortedAt"
  > {
  owner: Owner;
  /** A library upload's folder (null: the root), written with the row; the settle re-checks it. A guest has none. */
  folderId?: string | null;
  /** Its folder's when it has one; the settle reads that again too. */
  space?: UploadSpace;
}

export const INSERT_COLUMNS = `id, owner_kind, user_id, screen_ref, session_id, file_id, bucket, r2_key, r2_upload_id, name, ext,
  bytes, part_bytes, parts, fingerprint, created_at, expires_at, idem_key`;
export const INSERT_PLACEHOLDERS = (first = 1): string =>
  Array.from({ length: 18 }, (_, i) => `?${first + i}`).join(", ");

/** The values for `INSERT_COLUMNS`, in order. */
export function insertValues(n: NewUpload): unknown[] {
  const lib = n.owner.kind === "library";
  return [
    n.id,
    n.owner.kind,
    n.owner.kind === "library" ? n.owner.userId : null,
    n.owner.kind === "guest" ? n.owner.screenRef : null,
    n.owner.kind === "guest" ? n.owner.sessionId : null,
    n.fileId,
    lib ? "library" : "guest",
    n.r2Key,
    n.r2UploadId,
    n.name,
    n.ext,
    n.bytes,
    n.partBytes,
    n.parts,
    n.fingerprint,
    n.createdAt,
    n.expiresAt,
    n.idemKey,
  ];
}

export const isOpen = (u: Pick<UploadRow, "completedAt" | "abortedAt">): boolean =>
  u.completedAt === null && u.abortedAt === null;

export const get = (db: Db, id: string): Promise<UploadRow | null> =>
  db.prepare(`SELECT ${COLUMNS} FROM upload WHERE id = ?`).bind(id).first<UploadRow>();

/** The upload that made this file id: a staged row's id, as the view carries it. */
export const byFileId = (db: Db, fileId: string): Promise<UploadRow | null> =>
  db.prepare(`SELECT ${COLUMNS} FROM upload WHERE file_id = ?`).bind(fileId).first<UploadRow>();

/** The owner's open, unexpired upload of this file into this space (the resume key), or null. */
export const findOpen = (
  db: Db,
  owner: Owner,
  fingerprint: string,
  now: number,
  space: UploadSpace = null,
): Promise<UploadRow | null> =>
  db
    .prepare(
      `SELECT ${COLUMNS} FROM upload WHERE ${owner.kind === "library" ? "user_id" : "session_id"} = ?1 AND fingerprint = ?2
       AND ${live(3)} AND space IS ?4 ORDER BY created_at DESC LIMIT 1`,
    )
    .bind(ownerId(owner), fingerprint, now, space)
    .first<UploadRow>();

/**
 * The owner's saved file of this fingerprint in this space, oldest first: not in the trash, and checking or ready (a refused file was
 * never saved). Files saved before the fingerprint was kept have none and never match.
 */
export const findSaved = (
  db: Db,
  userId: string,
  fingerprint: string,
  space: UploadSpace,
): Promise<{ fileId: string; name: string; folder: string } | null> =>
  db
    .prepare(
      `SELECT f.id AS fileId, f.name, COALESCE(g.name, '') AS folder FROM library_file f
       LEFT JOIN library_folder g ON g.id = f.folder_id
       WHERE f.user_id = ?1 AND f.fingerprint = ?2 AND f.trashed_at IS NULL AND g.trashed_at IS NULL
       AND f.space IS ?3 AND ${countedFile("f.status")} ORDER BY f.created_at LIMIT 1`,
    )
    .bind(userId, fingerprint, space)
    .first<{ fileId: string; name: string; folder: string }>();

/** The row an Idempotency-Key created for this owner, within the window, or null. */
export const findByIdem = (db: Db, id: string, keyHash: string, since: number): Promise<UploadRow | null> =>
  db
    .prepare(
      `SELECT ${COLUMNS} FROM upload WHERE COALESCE(user_id, session_id) = ? AND idem_key = ? AND created_at >= ?`,
    )
    .bind(id, keyHash, since)
    .first<UploadRow>();

export interface OpenListing {
  id: string;
  fileId: string;
  name: string;
  bytes: number;
  parts: number;
  done: number;
  createdAt: number;
}

/**
 * A user's open, unexpired library uploads, newest first, at most `limit`: the one listing the library page and the
 * engine read. `folderId`: only those added to that folder.
 */
export async function listOpen(
  db: Db,
  userId: string,
  now: number,
  { limit = 20, folderId }: { limit?: number; folderId?: string | undefined } = {},
): Promise<OpenListing[]> {
  const { results } = await db
    .prepare(
      `SELECT id, file_id AS fileId, name, bytes, parts, created_at AS createdAt,
         (SELECT count(*) FROM upload_part p WHERE p.upload_id = upload.id) AS done
       FROM upload WHERE user_id = ?1 AND ${live(2)} AND (?4 IS NULL OR folder_id = ?4)
       ORDER BY created_at DESC LIMIT ?3`,
    )
    .bind(userId, now, limit, folderId ?? null)
    .all<OpenListing>();
  return results;
}

/** A user's open library uploads, expired or not (an expired one still holds its reservation), oldest first. */
export async function openOf(db: Db, userId: string, limit: number): Promise<UploadRow[]> {
  const { results } = await db
    .prepare(
      `SELECT ${COLUMNS} FROM upload WHERE user_id = ?1 AND owner_kind = 'library' AND ${OPEN} ORDER BY created_at LIMIT ?2`,
    )
    .bind(userId, limit)
    .all<UploadRow>();
  return results;
}

export interface DonePart {
  n: number;
  etag: string;
  bytes: number;
}

export async function doneParts(db: Db, id: string): Promise<DonePart[]> {
  const { results } = await db
    .prepare("SELECT n, etag, bytes FROM upload_part WHERE upload_id = ? ORDER BY n")
    .bind(id)
    .all<DonePart>();
  return results;
}

/**
 * Records one part of an open upload; a repeat of the same part replaces it (R2 does the same). Zero changes: the
 * upload is closed or unknown.
 */
export async function recordPart(
  db: Db,
  id: string,
  n: number,
  etag: string,
  bytes: number,
  now: number,
): Promise<boolean> {
  const res = await db
    .prepare(
      `INSERT INTO upload_part (upload_id, n, etag, bytes, at)
       SELECT ?1, ?2, ?3, ?4, ?5 WHERE EXISTS (SELECT 1 FROM upload WHERE id = ?1 AND ${OPEN})
       ON CONFLICT (upload_id, n) DO UPDATE SET etag = excluded.etag, bytes = excluded.bytes, at = excluded.at`,
    )
    .bind(id, n, etag, bytes, now)
    .run();
  return res.meta.changes > 0;
}

/**
 * Adds one part send to an open upload's count (the `mints` column) if that keeps it within its budget:
 * `SENDS_PER_PART` a part, plus `refill` more for each `refillMs` since create. With no refill the budget is all the
 * upload ever has. False: over budget now.
 */
export async function chargeSend(
  db: Db,
  id: string,
  now: number,
  budget: { refillMs: number; refill: number },
): Promise<boolean> {
  const res = await db
    .prepare(
      `UPDATE upload SET mints = mints + 1 WHERE id = ?1 AND ${OPEN}
         AND mints < parts * ${SENDS_PER_PART} + ?4 * CAST((?2 - created_at) / ?3 AS INTEGER)`,
    )
    .bind(id, now, budget.refillMs, budget.refill)
    .run();
  return res.meta.changes > 0;
}

/** Complete's claim, held for `CLAIM_MS`. True: this caller owns the row; its `now` is the claim token. */
export async function claim(db: Db, id: string, now: number): Promise<boolean> {
  const res = await db
    .prepare(
      `UPDATE upload SET completing_at = ?2 WHERE id = ?1 AND ${OPEN} AND (completing_at IS NULL OR completing_at < ?2 - ${CLAIM_MS})`,
    )
    .bind(id, now)
    .run();
  return res.meta.changes > 0;
}

/** Records R2's upload id on a row create reserved before it called R2. False: the row was released meanwhile. */
export async function setUploadId(db: Db, id: string, r2UploadId: string): Promise<boolean> {
  const res = await db
    .prepare(`UPDATE upload SET r2_upload_id = ?2 WHERE id = ?1 AND ${UNOPENED} AND ${OPEN}`)
    .bind(id, r2UploadId)
    .run();
  return res.meta.changes > 0;
}

/** Gives the claim back when complete found it could not go on yet (parts missing, a cap refused its R2 call). */
export async function unclaim(db: Db, id: string, claimToken: number): Promise<void> {
  await db
    .prepare("UPDATE upload SET completing_at = NULL WHERE id = ? AND completing_at = ?")
    .bind(id, claimToken)
    .run();
}

/** Open uploads whose complete began and never finished: the claim has gone stale. */
export async function staleCompletes(db: Db, now: number, limit: number): Promise<UploadRow[]> {
  const { results } = await db
    .prepare(
      `SELECT ${COLUMNS} FROM upload WHERE completing_at IS NOT NULL AND completing_at < ? - ${CLAIM_MS} AND ${OPEN} LIMIT ?`,
    )
    .bind(now, limit)
    .all<UploadRow>();
  return results;
}

/**
 * Open uploads nobody can finish, with no claim on them: past their expiry, or a library upload whose owner is no longer
 * active (suspended, deleting or purging), whose routes answer 401.
 */
export async function expiredOpen(db: Db, now: number, limit: number): Promise<UploadRow[]> {
  const { results } = await db
    .prepare(
      `SELECT ${COLUMNS} FROM upload WHERE ${OPEN} AND completing_at IS NULL AND (expires_at < ?1
         OR (owner_kind = 'library' AND NOT EXISTS (SELECT 1 FROM app_user a WHERE a.id = upload.user_id
           AND a.status = 'active' AND a.suspended_at IS NULL))) LIMIT ?2`,
    )
    .bind(now, limit)
    .all<UploadRow>();
  return results;
}

/** Deletes closed uploads that closed before `before`, with their parts; returns how many. */
export async function deleteClosed(db: Db, before: number, limit: number): Promise<number> {
  const res = await db
    .prepare(
      `DELETE FROM upload WHERE id IN (SELECT id FROM upload
         WHERE (completed_at IS NOT NULL OR aborted_at IS NOT NULL) AND COALESCE(completed_at, aborted_at) < ? LIMIT ?)`,
    )
    .bind(before, limit)
    .run();
  return res.meta.changes;
}

/** SQL true of a row nobody holds: no claim, the caller's own, or one gone stale. Takes the numbers of two bound parameters. */
export const claimFree = (claimParam: number, staleParam: number): string =>
  `(completing_at IS NULL OR completing_at = ?${claimParam} OR completing_at < ?${staleParam})`;

/**
 * A guest upload has no quota to settle: its `guest_item` row (the reserved bytes) closes with it, as aborted by abort,
 * a refusal or the sweep. Both statements are guarded by the same open, unclaimed upload; `only` narrows it (`UNOPENED`).
 */
export async function closeGuest(
  db: BatchDb,
  id: string,
  now: number,
  claimToken = -1,
  only: string = OPEN,
): Promise<boolean> {
  const held = `owner_kind = 'guest' AND ${OPEN} AND ${claimFree(3, 4)} AND ${only}`;
  const [, closed] = await db.batch([
    db
      .prepare(
        `UPDATE guest_item SET deleted_at = ?1 WHERE deleted_at IS NULL
           AND id = (SELECT file_id FROM upload WHERE id = ?2 AND ${held})`,
      )
      .bind(now, id, claimToken, now - CLAIM_MS),
    db.prepare(`UPDATE upload SET aborted_at = ?1 WHERE id = ?2 AND ${held}`).bind(now, id, claimToken, now - CLAIM_MS),
  ]);
  return (closed?.meta.changes ?? 0) > 0;
}
