// The library quota moves (LIB-02): reserve at create, settle at complete, release at abort or expiry,
// refuse after a failed check, reconcile nightly. Each move is one D1 batch (one transaction), and each statement is
// guarded by the row it moves, so a repeat or a race changes nothing twice. Nothing else may write `reserved_bytes`
// or `used_bytes`.
//
// Invariant: for each user, `reserved_bytes` is the sum of their open library uploads' bytes and `used_bytes` the sum of
// their `checking` and `ready` files', and `used + reserved <= quota` after every committed batch.
import { DAY_MS } from "../../../public/js/shared/units.js";
import type { BatchDb, Db } from "../auth/db.ts";
import { KIND_BY_EXT } from "../convert/contract.ts";
import { liveFolder } from "../library/folders.ts";
import { replaceIn, unreplaceRefused } from "../library/place.ts";
import { countedFile, freeName, holdersOf, marks, SERVABLE_FROM, SERVABLE_WHERE } from "../library/store.ts";
import { followLibrary, touchDraft } from "../public/follow.ts";
import {
  CLAIM_MS,
  claimFree,
  findOpen,
  INSERT_COLUMNS,
  INSERT_PLACEHOLDERS,
  insertValues,
  live,
  type NewUpload,
  OPEN,
  type UploadSpace,
} from "./store.ts";

export interface Limits {
  /** LIBRARY_QUOTA_BYTES: the default for a user with no override. */
  quotaBytes: number;
  maxFiles: number;
}

export type ReserveRefusal = "quota_exceeded" | "library_full" | "upload_gone" | "upload_busy" | "twin";

/**
 * What every new library file passes, as a WHERE over `app_user` (the owner's row): active and not suspended, the bytes
 * fit what remains of the quota, and the file count stays under the cap (a file takes a slot unless refused; a live
 * upload takes one too, since it becomes a file). Each argument is the number of the bound parameter that holds it.
 */
export const slotGuard = (p: { user: number; bytes: number; now: number; quota: number; max: number }): string =>
  `id = ?${p.user} AND status = 'active' AND suspended_at IS NULL
   AND used_bytes + reserved_bytes + ?${p.bytes} <= COALESCE(quota_bytes, ?${p.quota}) AND ${countGuard(p)}`;

/** The cap alone: files, live uploads and links (which take a slot and no bytes) stay under `max`. */
export const countGuard = (p: { user: number; now: number; max: number }): string => `${slotsTaken(p)} < ?${p.max}`;

const slotsTaken = (p: { user: number; now: number }): string =>
  `(SELECT count(*) FROM library_file WHERE user_id = ?${p.user} AND ${countedFile()})
     + (SELECT count(*) FROM upload WHERE user_id = ?${p.user} AND ${live(p.now)})
     + (SELECT count(*) FROM library_link WHERE user_id = ?${p.user})`;

/** A reserve refused for a reason that is gone when read is tried again this many times in all. */
const RESERVE_TRIES = 3;

/**
 * Reserves `n.bytes` and inserts the upload row (with its folder) in one batch. The insert carries every guard
 * (`slotGuard`), and no live upload of the same fingerprint exists (a double tap). `n.createdAt` is the now of the live
 * tests. Zero inserts means a refusal, and nothing changed. Returns the refusal, or null when reserved.
 */
export async function reserveLibrary(db: BatchDb, n: NewUpload, limits: Limits): Promise<ReserveRefusal | null> {
  if (n.owner.kind !== "library") throw new TypeError("a library upload needs a user");
  const { userId } = n.owner;
  for (let tries = 0; tries < RESERVE_TRIES; tries++) {
    const [inserted] = await db.batch([
      db
        .prepare(
          `INSERT INTO upload (${INSERT_COLUMNS}, folder_id, space) SELECT ${INSERT_PLACEHOLDERS()}, ?22, ?23 FROM app_user
           WHERE ${slotGuard({ user: 19, bytes: 12, now: 16, quota: 20, max: 21 })}
             AND NOT EXISTS (SELECT 1 FROM upload WHERE user_id = ?19 AND fingerprint = ?15 AND space IS ?23 AND ${live(16)})`,
        )
        .bind(...insertValues(n), userId, limits.quotaBytes, limits.maxFiles, n.folderId ?? null, n.space ?? null),
      db
        .prepare(
          "UPDATE app_user SET reserved_bytes = reserved_bytes + ?1 WHERE id = ?2 AND EXISTS (SELECT 1 FROM upload WHERE id = ?3)",
        )
        .bind(n.bytes, userId, n.id),
    ]);
    if (inserted && inserted.meta.changes > 0) return null;
    const why = await whyRefused(db, userId, n, limits);
    if (why) return why;
  }
  return "upload_busy";
}

/**
 * The cheap read of `slotGuard`'s guards: the refusal a new file would meet at `now`, or null. It is a courtesy, never the
 * guard: the insert re-checks everything in its own batch.
 */
export async function precheckLibrary(
  db: Db,
  userId: string,
  bytes: number,
  limits: Limits,
  now: number,
): Promise<Exclude<ReserveRefusal, "twin" | "upload_busy"> | null> {
  const user = await db
    .prepare(
      `SELECT status, suspended_at AS suspendedAt, used_bytes + reserved_bytes + ?2 <= COALESCE(quota_bytes, ?3) AS fits,
         ${slotsTaken({ user: 1, now: 4 })} AS files
       FROM app_user WHERE id = ?1`,
    )
    .bind(userId, bytes, limits.quotaBytes, now)
    .first<{ status: string; suspendedAt: number | null; fits: number; files: number }>();
  if (user?.status !== "active" || user.suspendedAt !== null) return "upload_gone";
  if (!user.fits) return "quota_exceeded";
  return user.files >= limits.maxFiles ? "library_full" : null;
}

/** What stopped a reserve, read after the fact: a twin first (the answer is the resume), then the first guard that fails now; null when none does. */
async function whyRefused(db: BatchDb, userId: string, n: NewUpload, limits: Limits): Promise<ReserveRefusal | null> {
  const twin = await findOpen(db, n.owner, n.fingerprint, n.createdAt, n.space);
  return twin ? "twin" : precheckLibrary(db, userId, n.bytes, limits, n.createdAt);
}

/**
 * Complete's settle, under its claim: the library file appears as `checking`, the bytes move from reserved to used,
 * the upload closes. Guarded by the claim, the row still open and the owner active and not suspended, so a stale or
 * concurrent settle, and a purge that took the user meanwhile, change nothing. True: settled.
 */
export async function settleLibrary(
  db: BatchDb,
  u: { id: string; userId: string; fileId: string; bytes: number },
  claimToken: number,
  now: number,
  replaceDays?: number,
): Promise<boolean> {
  const held = `EXISTS (SELECT 1 FROM upload WHERE id = ?1 AND completing_at = ?2 AND ${OPEN})`;
  // D20: a name the owner already has keeps both files, with a suffix. Read before the batch; a race can leave a twin.
  // `replaceDays` (the owner chose Replace): the file takes the name and the holders go to the trash for that many days.
  const upload = await db
    .prepare("SELECT name, folder_id, space FROM upload WHERE id = ?1")
    .bind(u.id)
    .first<{ name: string; folder_id: string | null; space: UploadSpace }>();
  // The file lands in the folder it was added in unless that folder has been trashed or is not the owner's: then at the
  // top of the space it was added to. A folder that went to the other space since takes it along.
  const at = upload?.folder_id ? await liveFolder(db, u.userId, upload.folder_id) : null;
  const folder = at?.id ?? null;
  const space = at ? at.space : (upload?.space ?? null);
  // The page's picture has no name in any list, so nothing there holds one.
  const listedIn = space === "picture" ? null : space;
  const named = upload && space !== "picture";
  const replaced =
    named && replaceDays !== undefined ? await holdersOf(db, u.userId, upload.name, folder, listedIn) : [];
  const name = !upload
    ? null
    : replaced.length || !named
      ? upload.name
      : await freeName(db, u.userId, upload.name, null, folder, listedIn);
  const due = now + (replaceDays ?? 0) * DAY_MS;
  const [, , closed] = await db.batch([
    db
      .prepare(
        `INSERT INTO library_file (id, user_id, name, ext, bytes, version, r2_key, status, created_at, updated_at, folder_id, fingerprint, space)
         SELECT u.file_id, u.user_id, COALESCE(?4, u.name), u.ext, u.bytes, 1, u.r2_key, 'checking', ?3, ?3, g.id,
           u.fingerprint, CASE WHEN g.id IS NULL THEN u.space ELSE g.space END
         FROM upload u JOIN app_user a ON a.id = u.user_id
           LEFT JOIN library_folder g ON g.id = ?5 AND g.user_id = ?6 AND g.trashed_at IS NULL
         WHERE u.id = ?1 AND u.completing_at = ?2 AND u.completed_at IS NULL AND u.aborted_at IS NULL
           AND a.status = 'active' AND a.suspended_at IS NULL`,
      )
      .bind(u.id, claimToken, now, name, folder, u.userId),
    db
      .prepare(
        `UPDATE app_user SET reserved_bytes = reserved_bytes - ?3, used_bytes = used_bytes + ?3
         WHERE id = ?4 AND ${held} AND EXISTS (SELECT 1 FROM library_file WHERE id = ?5 AND status = 'checking')`,
      )
      .bind(u.id, claimToken, u.bytes, u.userId, u.fileId),
    db
      .prepare(
        `UPDATE upload SET completed_at = ?3 WHERE id = ?1 AND completing_at = ?2 AND ${OPEN}
         AND EXISTS (SELECT 1 FROM library_file WHERE id = ?4 AND status = 'checking')`,
      )
      .bind(u.id, claimToken, now, u.fileId),
    // After the insert: a holder goes only if the file that replaces it landed.
    ...replaced.flatMap((id) => replaceIn("library_file", db, u.userId, { id, by: u.fileId, folder, now, due })),
    ...(replaced.length > 0 ? followLibrary(db, u.userId, now) : []),
    touchDraft(db, u.userId, now, [u.fileId]),
  ]);
  return (closed?.meta.changes ?? 0) > 0;
}

/**
 * Abort, expiry and a failed complete: the reservation returns and the row closes, unless a fresh claim holds it.
 * `claimToken` is the caller's own claim, which may release; -1 for a caller with none. True: released. A create that
 * never opened its upload gives its Idempotency-Key back, so its retry is judged afresh (idem.ts). `only` narrows
 * which row may go (`UNOPENED`).
 */
export async function releaseLibrary(
  db: BatchDb,
  u: { id: string; userId: string; bytes: number },
  now: number,
  claimToken = -1,
  only: string = OPEN,
): Promise<boolean> {
  const free = `${claimFree(2, 3)} AND ${only}`;
  const [, closed] = await db.batch([
    db
      .prepare(
        `UPDATE app_user SET reserved_bytes = reserved_bytes - ?4 WHERE id = ?5
         AND EXISTS (SELECT 1 FROM upload WHERE id = ?1 AND ${OPEN} AND ${free})`,
      )
      .bind(u.id, claimToken, now - CLAIM_MS, u.bytes, u.userId),
    db
      .prepare(
        `UPDATE upload SET aborted_at = ?4, idem_key = CASE r2_upload_id WHEN '' THEN NULL ELSE idem_key END
         WHERE id = ?1 AND ${OPEN} AND ${free}`,
      )
      .bind(u.id, claimToken, now - CLAIM_MS, now),
  ]);
  return (closed?.meta.changes ?? 0) > 0;
}

/** The check passed: the file is `ready` with its digests and its validated type. True when it was `checking`. */
export async function markReady(
  db: BatchDb,
  f: { id: string; userId: string },
  r: {
    sha256: string;
    crc32: number;
    ext: string;
    module?: string | null | undefined;
    face?: string | null | undefined;
  },
  now: number,
): Promise<boolean> {
  const res = await db
    .prepare(
      `UPDATE library_file SET status = 'ready', sha256 = ?3, crc32 = ?4, ext = ?5, updated_at = ?6, module = ?7, face = ?8
       WHERE id = ?1 AND user_id = ?2 AND status = 'checking'`,
    )
    .bind(f.id, f.userId, r.sha256, r.crc32, r.ext, now, r.module ?? null, r.face ?? null)
    .run();
  return res.meta.changes > 0;
}

/**
 * The check refused the file: its bytes leave `used_bytes` and it is `refused`, once (guarded by `checking`). One that it
 * took the place of on the page is back there.
 */
export async function refuseLibrary(
  db: BatchDb,
  f: { id: string; userId: string; bytes: number },
  refusal: string,
  now: number,
): Promise<boolean> {
  const checking = "EXISTS (SELECT 1 FROM library_file WHERE id = ?1 AND user_id = ?2 AND status = 'checking')";
  const [, refused] = await db.batch([
    db
      .prepare(`UPDATE app_user SET used_bytes = used_bytes - ?3 WHERE id = ?2 AND ${checking}`)
      .bind(f.id, f.userId, f.bytes),
    db
      .prepare(
        "UPDATE library_file SET status = 'refused', refusal = ?3, updated_at = ?4 WHERE id = ?1 AND user_id = ?2 AND status = 'checking'",
      )
      .bind(f.id, f.userId, refusal, now),
    unreplaceRefused(db, f.userId, f.id),
    ...followLibrary(db, f.userId, now),
    touchDraft(db, f.userId, now, [f.id]),
  ]);
  return (refused?.meta.changes ?? 0) > 0;
}

/** Takes the right to (re)run a `checking` file's check: false while another run touched it within the claim window. */
export async function claimCheck(db: BatchDb, f: { id: string; userId: string }, now: number): Promise<boolean> {
  const res = await db
    .prepare(
      `UPDATE library_file SET updated_at = ?3 WHERE id = ?1 AND user_id = ?2 AND status = 'checking' AND updated_at < ?3 - ${CLAIM_MS}`,
    )
    .bind(f.id, f.userId, now)
    .run();
  return res.meta.changes > 0;
}

/** A library file the check left `checking`: what the sweep needs to check it again or give it up. */
export interface CheckingFile {
  id: string;
  userId: string;
  r2Key: string;
  bytes: number;
  ext: string;
  createdAt: number;
}

/** Files still `checking` that no check touched within the claim window, oldest first. */
export async function staleChecking(db: Db, now: number, limit: number): Promise<CheckingFile[]> {
  const { results } = await db
    .prepare(
      `SELECT id, user_id AS userId, r2_key AS r2Key, bytes, ext, created_at AS createdAt FROM library_file
       WHERE status = 'checking' AND updated_at < ?1 - ${CLAIM_MS} ORDER BY created_at, id LIMIT ?2`,
    )
    .bind(now, limit)
    .all<CheckingFile>();
  return results;
}

export interface ReadyFile {
  id: string;
  userId: string;
  version: number;
  ext: string;
}

const CONVERTED = Object.keys(KIND_BY_EXT);

/**
 * Servable `ready` files whose current version has no conversion row (`derived`): a file made before conversion was on,
 * or one whose start never landed. A start leaves a row, so a file leaves this list once it is tried, except where it
 * is busy. A type that never converts gets no start and no row, so it is never listed. Oldest first.
 */
export async function unconverted(db: Db, limit: number): Promise<ReadyFile[]> {
  const { results } = await db
    .prepare(
      `SELECT f.id, f.user_id AS userId, f.version, f.ext FROM ${SERVABLE_FROM}
       WHERE ${SERVABLE_WHERE} AND lower(f.ext) IN (${marks(2, CONVERTED.length)})
         AND NOT EXISTS (SELECT 1 FROM derived d WHERE d.file_id = f.id AND d.version = f.version)
       ORDER BY f.created_at, f.id LIMIT ?1`,
    )
    .bind(limit, ...CONVERTED)
    .all<ReadyFile>();
  return results;
}

/**
 * Object keys a crash can have stranded since `since`: files refused by a check, and uploads aborted after a complete
 * took its claim (the only uploads that can hold a joined object). A delete of a key already gone is free, so the sweep
 * repeats it until the rows age out.
 */
export async function strandedKeys(db: Db, since: number, limit: number): Promise<StrandedKey[]> {
  const { results } = await db
    .prepare(
      `SELECT r2_key AS key, 'library' AS bucket FROM library_file WHERE status = 'refused' AND updated_at >= ?1
       UNION SELECT r2_key, bucket FROM upload WHERE aborted_at >= ?1 AND completing_at IS NOT NULL LIMIT ?2`,
    )
    .bind(since, limit)
    .all<StrandedKey>();
  return results;
}

/** An object key and the bucket it lives in. */
export interface StrandedKey {
  key: string;
  bucket: "library" | "guest";
}

export interface Drift {
  userId: string;
  before: { used: number; reserved: number };
  after: { used: number; reserved: number };
}

/**
 * Recomputes both counters from the rows where they drifted, and reports it. Never blocks a
 * user. Anything else writing `used_bytes` or `reserved_bytes` is a bug this heals.
 */
export async function reconcileUser(db: BatchDb, userId: string): Promise<Drift | null> {
  const used = `(SELECT COALESCE(SUM(bytes), 0) FROM library_file WHERE user_id = app_user.id AND ${countedFile()})`;
  const reserved = `(SELECT COALESCE(SUM(bytes), 0) FROM upload WHERE user_id = app_user.id AND owner_kind = 'library' AND ${OPEN})`;
  const before = await db
    .prepare(
      `SELECT used_bytes AS used, reserved_bytes AS reserved FROM app_user
       WHERE id = ? AND (used_bytes <> ${used} OR reserved_bytes <> ${reserved})`,
    )
    .bind(userId)
    .first<Drift["before"]>();
  if (!before) return null;
  // Summed again by the write itself: a move since the read is counted too.
  const after = await db
    .prepare(
      `UPDATE app_user SET used_bytes = ${used}, reserved_bytes = ${reserved} WHERE id = ?
       RETURNING used_bytes AS used, reserved_bytes AS reserved`,
    )
    .bind(userId)
    .first<Drift["after"]>();
  return after && { userId, before, after };
}
