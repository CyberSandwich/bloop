// Every write to the `derived` table (one row per version, the truth every page reads). Each write is one statement
// guarded by (file_id, version, run_id) and the prior status, so a stale writer changes nothing and is told so.
import { z } from "zod";
import { MINUTE_MS } from "../../../public/js/shared/units.js";
import type { DerivedFlags, PhoneItemExtra } from "../../shared/protocol.ts";
import type { Db } from "../auth/db.ts";
import { validExtra } from "../items.ts";
import { isFinal, marks, SERVABLE_FROM, SERVABLE_WHERE } from "../library/store.ts";
import { int, outputFile, sha } from "../shapes.ts";
import { DAY_HELD, isRetryable, MAX_ATTEMPTS, RETRYABLE, START_RETRY, UNSUPPORTED } from "./codes.ts";
import type { Info } from "./contract.ts";
import { guestServable, type OwnerKind } from "./keys.ts";

/** `ready720`: a video's 720p mp4 is stored and playable; the full encode is still running (the row has a stage) or has
 * ended without one (no stage), in which case the 720p is the final output. */
const DERIVED_STATUS = ["queued", "running", "ready720", "done", "failed", "skipped", "cancelled"] as const;

/** A row whose run is still going: queued, running, or a ready720 whose full encode has not ended (it keeps a stage). */
export const liveWhere = (col = ""): string =>
  `(${col}status IN ('queued', 'running') OR (${col}status = 'ready720' AND ${col}stage IS NOT NULL))`;

/** A run whose outputs may be served: `done`, or a video's `ready720` (720p and thumbnail stored; final when no full encode follows). */
export const playable = (status: string): boolean => status === "done" || status === "ready720";

export interface RunKey {
  fileId: string;
  version: number;
  runId: string;
}

/** `derived.outputs`: what was stored and which groups passed. `files` holds the stored relative names. */
export const outputsSchema = z.strictObject({
  v: z.literal(1),
  groups: z.strictObject({
    slides: z.boolean(),
    pdf: z.boolean(),
    notes: z.boolean(),
    media: z.boolean(),
    image: z.boolean(),
  }),
  total: int,
  rendered: int,
  files: z.array(outputFile).max(20),
  packs: z.record(z.string(), z.strictObject({ size: int })),
  originalSha256: sha.optional(),
});
export type Outputs = z.infer<typeof outputsSchema>;

const derivedRowSchema = z.object({
  file_id: z.string(),
  version: int,
  owner_kind: z.string(),
  status: z.enum(DERIVED_STATUS),
  stage: z.string().nullable(),
  pages: int.nullable(),
  has_notes: int.nullable(),
  has_motion: int.nullable(),
  fonts_missing: z.string().nullable(),
  outputs: z.string().nullable(),
  bytes: int.nullable(),
  error: z.string().nullable(),
  attempts: int,
  run_id: z.string().nullable(),
  created_at: int,
  updated_at: int,
  /** `GuestCtx`: what the take counted, and the account it counted on instead. */
  guest_scope: z.string().nullable(),
  guest_user: z.string().nullable(),
});
export type DerivedRow = z.infer<typeof derivedRowSchema>;

/**
 * A phone's file whose run was taken on and ended `busy`: its turn never came, so it has paid for the one it still waits
 * for. A start refused at once as `busy` paid nothing, and is written with one time for both.
 */
export const turnMissed = (r: DerivedRow): boolean =>
  r.owner_kind === "guest" && r.status === "skipped" && r.error === "busy" && r.updated_at > r.created_at;

/** Whether a claim could take this row, so far as the row says: the condition of `claimRun`, which decides. */
export const mayStart = (r: DerivedRow): boolean =>
  r.status === "skipped" ||
  r.status === "cancelled" ||
  (r.status === "failed" && (r.error === UNSUPPORTED || (isRetryable(r.error ?? "") && r.attempts < MAX_ATTEMPTS))) ||
  (r.status === "queued" && r.run_id === null);

const turnMissedWhere = (t: string): string =>
  `(${t}.owner_kind = 'guest' AND ${t}.status = 'skipped' AND ${t}.error IS 'busy' AND ${t}.updated_at > ${t}.created_at)`;

/** The flags and phone extras of a final conversion, or null for a row that is not final (`isFinal`) or not readable. */
export function convertedOf(row: DerivedRow): { derived: DerivedFlags; extra: PhoneItemExtra } | null {
  if (!isFinal(row.status, row.stage) || row.outputs === null) return null;
  try {
    const outputs = outputsSchema.parse(JSON.parse(row.outputs));
    const fonts: unknown = row.fonts_missing === null ? [] : JSON.parse(row.fonts_missing);
    const extra = { notes: row.has_notes === 1, fontsMissing: fonts };
    return {
      derived: {
        slides: outputs.groups.slides,
        pdf: outputs.groups.pdf,
        pages: row.pages,
        motion: row.has_motion === 1,
      },
      extra: validExtra(extra) ? extra : { notes: extra.notes, fontsMissing: [] },
    };
  } catch {
    return null;
  }
}

/**
 * Queued plus running rows: overall, for guest and demo files of people with no account, for one network of those
 * (one `?`: its hash), and for one user's (one `?`: the user id). A row with no run id is held by no Converter, so it
 * takes no slot.
 */
const COUNT = {
  all: `(SELECT count(*) FROM derived WHERE ${liveWhere()} AND run_id IS NOT NULL)`,
  guest: `(SELECT count(*) FROM derived WHERE ${liveWhere()} AND run_id IS NOT NULL AND owner_kind = 'guest' AND guest_user IS NULL)`,
  network: `(SELECT count(*) FROM derived WHERE ${liveWhere()} AND run_id IS NOT NULL AND owner_kind = 'guest' AND guest_user IS NULL AND replace(guest_scope, 'demo:', '') = ?)`,
  user: `(SELECT count(*) FROM derived d JOIN library_file f ON f.id = d.file_id WHERE ${liveWhere("d.")} AND d.run_id IS NOT NULL AND d.owner_kind = 'library' AND f.user_id = ?)`,
};

/** What a guest file's restart needs: the screen, what the per-day take counts, and the account that take is on instead. */
export interface GuestCtx {
  screenRef: string;
  /** The IP hash. */
  scope: string;
  accountId: string | null;
}

/**
 * The caps on queued plus running rows: overall, and for this owner (the user's, or the guest and demo files'). A
 * guest file of a signed-in owner names no `network` and answers to the total alone.
 */
export interface Room {
  userId: string | null;
  all: number;
  mine: number;
  network?: { hash: string; max: number };
}

/** The cap check as SQL and its binds, in text order; no room means no cap. */
function roomOf(ownerKind: OwnerKind, room?: Room): [string, (string | number)[]] {
  if (!room) return ["true", []];
  if (ownerKind === "library")
    return [`${COUNT.all} < ? AND ${COUNT.user} < ?`, [room.all, room.userId ?? "", room.mine]];
  const net = room.network;
  if (!net) return [`${COUNT.all} < ?`, [room.all]];
  return [`${COUNT.all} < ? AND ${COUNT.guest} < ? AND ${COUNT.network} < ?`, [room.all, room.mine, net.hash, net.max]];
}

/** Whether the queue has a slot now: what a failed capped claim asks, to tell a full queue from a version that cannot run. */
export async function hasRoom(db: Db, ownerKind: OwnerKind, room: Room): Promise<boolean> {
  const [sql, binds] = roomOf(ownerKind, room);
  const row = await db
    .prepare(`SELECT (${sql}) AS ok`)
    .bind(...binds)
    .first<{ ok: number }>();
  return row?.ok === 1;
}

/**
 * Whether the converted copies stored for an account's files, of every version and in the trash too, have reached
 * `times` its storage limit. They count on no limit the member sees (Terms 4.1).
 */
export async function copiesFull(db: Db, userId: string, quotaBytes: number, times: number): Promise<boolean> {
  const row = await db
    .prepare(
      `SELECT (SELECT coalesce(sum(d.bytes), 0) FROM library_file f JOIN derived d ON d.file_id = f.id
         WHERE f.user_id = ?1 AND d.owner_kind = 'library') >= ?3 * coalesce(u.quota_bytes, ?2) AS full
       FROM app_user u WHERE u.id = ?1`,
    )
    .bind(userId, quotaBytes, times)
    .first<{ full: number }>();
  return row?.full === 1;
}

const placeholders = (n: number) => Array.from({ length: n }, () => "?").join(", ");

/**
 * The one claim: a new run id on a version that is skipped, cancelled, failed retryably with starts to spare (or, on a
 * user's `fresh` try, with none: its count and its clock start over), failed
 * `unsupported` (its kind may be supported now), or queued with no run (a row written before a run id was claimed
 * first, which no Converter holds). `created_at` is the row's place in line and the clock of its failing starts: a real
 * start (one with `room`, not a refusal being recorded) sets it anew, unless the row's last run failed to start or
 * never had its turn (`turnMissed`). One statement, so concurrent callers have one winner. With `room` the queue caps
 * are checked in the same statement, so of any number of racing starts exactly the ones that fit claim; false means a
 * run is live, done, out of attempts, or the queue has no room.
 */
export async function claimRun(
  db: Db,
  a: {
    fileId: string;
    version: number;
    ownerKind: OwnerKind;
    runId: string;
    now: number;
    room?: Room | undefined;
    /** A guest file's restart context, stored with the row (null on a library file). */
    guest?: GuestCtx | undefined;
    fresh?: boolean | undefined;
  },
): Promise<boolean> {
  const [roomSql, roomBinds] = roomOf(a.ownerKind, a.room);
  const r = await db
    .prepare(
      `INSERT INTO derived (file_id, version, owner_kind, status, stage, attempts, run_id, created_at, updated_at, guest_screen, guest_scope, guest_user)
       SELECT ?, ?, ?, 'queued', NULL, 0, ?, ?, ?, ?, ?, ? WHERE ${roomSql}
       ON CONFLICT (file_id, version) DO UPDATE SET status = 'queued', stage = NULL, error = NULL, run_id = excluded.run_id, updated_at = excluded.updated_at,
         attempts = CASE WHEN ? THEN 0 ELSE derived.attempts END,
         created_at = CASE WHEN ? OR (? AND NOT (derived.status = 'failed' AND derived.error IS 'start_failed') AND NOT ${turnMissedWhere("derived")}) THEN excluded.created_at ELSE derived.created_at END,
         guest_screen = excluded.guest_screen, guest_scope = excluded.guest_scope, guest_user = excluded.guest_user
       WHERE derived.status IN ('skipped', 'cancelled')
          OR (derived.status = 'failed' AND derived.error IN (${placeholders(RETRYABLE.length)}) AND (? OR derived.attempts < ?))
          OR (derived.status = 'failed' AND derived.error = ?)
          OR (derived.status = 'queued' AND derived.run_id IS NULL)`,
    )
    .bind(
      a.fileId,
      a.version,
      a.ownerKind,
      a.runId,
      a.now,
      a.now,
      a.guest?.screenRef ?? null,
      a.guest?.scope ?? null,
      a.guest?.accountId ?? null,
      ...roomBinds,
      a.fresh ? 1 : 0,
      a.fresh ? 1 : 0,
      a.room ? 1 : 0,
      ...RETRYABLE,
      a.fresh ? 1 : 0,
      MAX_ATTEMPTS,
      UNSUPPORTED,
    )
    .run();
  return r.meta.changes === 1;
}

const GUARD = `file_id = ? AND version = ? AND run_id = ?`;

/** `waiting` keeps the row queued (no container yet); every other stage is running. Counts as a heartbeat. */
export async function setStage(db: Db, k: RunKey, stage: string, now: number): Promise<boolean> {
  const status = stage === "waiting" ? "queued" : "running";
  const r = await db
    .prepare(
      // A ready720 row stays playable while its full encode reports stages.
      `UPDATE derived SET status = CASE WHEN status = 'ready720' THEN status ELSE ? END, stage = ?, updated_at = ? WHERE ${GUARD} AND ${liveWhere()}`,
    )
    .bind(status, stage, now, k.fileId, k.version, k.runId)
    .run();
  return r.meta.changes === 1;
}

/**
 * One per container start, at most MAX_ATTEMPTS across runs. The count goes back only for a start the converter never
 * took (`giveBackAttempt`) and starts over only on a user's Try Again (`claimRun` `fresh`).
 */
export async function startAttempt(db: Db, k: RunKey, now: number): Promise<boolean> {
  const r = await db
    .prepare(
      `UPDATE derived SET attempts = attempts + 1, status = 'running', stage = 'starting', updated_at = ? WHERE ${GUARD} AND ${liveWhere()} AND attempts < ?`,
    )
    .bind(now, k.fileId, k.version, k.runId, MAX_ATTEMPTS)
    .run();
  return r.meta.changes === 1;
}

/**
 * The attempt just counted never reached the converter (none to be had, no answer, a server error at its start): the
 * file keeps it.
 */
export async function giveBackAttempt(db: Db, k: RunKey): Promise<void> {
  await db
    .prepare(`UPDATE derived SET attempts = attempts - 1 WHERE ${GUARD} AND ${liveWhere()} AND attempts > 0`)
    .bind(k.fileId, k.version, k.runId)
    .run();
}

const RETRYABLE_SQL = RETRYABLE.map((c) => `'${c}'`).join(", ");

/**
 * A row with a start to spare after a failure that may run again (a converter that did not start, or a run cut off after
 * one did not) whose wait is over (`START_RETRY`, at most `capMs`); `now` is the bind that holds the time.
 */
const startDue = (now: string, capMs: number): string =>
  `(d.status = 'failed' AND d.error IN (${RETRYABLE_SQL}) AND d.attempts < ${MAX_ATTEMPTS}
    AND ${now} - d.updated_at > min(${capMs}, ${START_RETRY.factor} * (d.updated_at - d.created_at)))`;

/** A guest's file waits no longer than this: its session is over long before a library's cap. */
const GUEST_RETRY_CAP_MS = 5 * MINUTE_MS;

/** Ends the sweep's tries for a row that failed for too long: it reads as failed for good, until a Try Again. */
export async function giveUpStarts(db: Db, now: number): Promise<void> {
  await db
    .prepare(
      `UPDATE derived SET attempts = ? WHERE status = 'failed' AND error IN (${RETRYABLE_SQL}) AND attempts < ? AND created_at <= ?`,
    )
    .bind(MAX_ATTEMPTS, MAX_ATTEMPTS, now - START_RETRY.giveUpMs)
    .run();
}

export async function heartbeat(db: Db, k: RunKey, now: number): Promise<boolean> {
  const r = await db
    .prepare(`UPDATE derived SET updated_at = ? WHERE ${GUARD} AND ${liveWhere()}`)
    .bind(now, k.fileId, k.version, k.runId)
    .run();
  return r.meta.changes === 1;
}

export interface DonePayload {
  pages: number | null;
  hasNotes: boolean;
  hasMotion: boolean;
  fontsMissing: readonly string[];
  /** Already checked against `infoSchema`; null when the file has none. */
  info: Info | null;
  outputs: Outputs;
  bytes: number;
}

/**
 * Publishes the outputs, only while the run is live and the file is still servable (the same fragments as `locate`).
 * `done` is the end. `ready720` with a stage is the early 720p publish while the full encode runs; `ready720` with no
 * stage is the 720p as the final output.
 */
export async function publishDone(
  db: Db,
  k: RunKey,
  p: DonePayload,
  now: number,
  as: { status: "done" | "ready720"; stage: string | null } = { status: "done", stage: null },
): Promise<boolean> {
  const r = await db
    .prepare(
      `UPDATE derived SET status = ?, stage = ?, error = NULL, pages = ?, has_notes = ?, has_motion = ?, fonts_missing = ?, meta = ?, outputs = ?, bytes = ?, updated_at = ?
       WHERE ${GUARD} AND (status = 'running' OR (status = 'ready720' AND stage IS NOT NULL)) AND (
         (owner_kind = 'library' AND EXISTS (SELECT 1 FROM ${SERVABLE_FROM} WHERE f.id = derived.file_id AND f.version = derived.version AND ${SERVABLE_WHERE}))
         OR (owner_kind = 'guest' AND ${guestServable("derived.file_id")}))`,
    )
    .bind(
      as.status,
      as.stage,
      p.pages,
      p.hasNotes ? 1 : 0,
      p.hasMotion ? 1 : 0,
      JSON.stringify(p.fontsMissing),
      p.info && JSON.stringify(p.info),
      JSON.stringify(p.outputs),
      p.bytes,
      now,
      k.fileId,
      k.version,
      k.runId,
    )
    .run();
  return r.meta.changes === 1;
}

/** The full encode ended without output: the 720p already published is the final one. Only a live ready720 row moves. */
export async function settlePreview(db: Db, k: RunKey, now: number): Promise<boolean> {
  const r = await db
    .prepare(
      `UPDATE derived SET stage = NULL, updated_at = ? WHERE ${GUARD} AND status = 'ready720' AND stage IS NOT NULL`,
    )
    .bind(now, k.fileId, k.version, k.runId)
    .run();
  return r.meta.changes === 1;
}

export async function markFailed(db: Db, k: RunKey, code: string, now: number): Promise<boolean> {
  const r = await db
    .prepare(
      `UPDATE derived SET status = 'failed', stage = NULL, error = ?, updated_at = ? WHERE ${GUARD} AND ${liveWhere()}`,
    )
    .bind(code, now, k.fileId, k.version, k.runId)
    .run();
  return r.meta.changes === 1;
}

/** No container ran. */
export async function markSkipped(db: Db, k: RunKey, code: string, now: number): Promise<boolean> {
  const r = await db
    .prepare(
      `UPDATE derived SET status = 'skipped', stage = NULL, error = ?, updated_at = ? WHERE ${GUARD} AND ${liveWhere()}`,
    )
    .bind(code, now, k.fileId, k.version, k.runId)
    .run();
  return r.meta.changes === 1;
}

/**
 * Ends the run that is live on this version and returns its id (null when none is), for `converter.cancel`. With
 * `onlyRun` it ends that run alone: a stale Converter must not cancel the run that replaced it.
 */
export async function markCancelled(
  db: Db,
  fileId: string,
  version: number,
  now: number,
  onlyRun: string | null = null,
): Promise<string | null> {
  const row = await db
    .prepare(
      `UPDATE derived SET status = 'cancelled', stage = NULL, updated_at = ? WHERE file_id = ? AND version = ? AND ${liveWhere()} AND (? IS NULL OR run_id = ?) RETURNING run_id`,
    )
    .bind(now, fileId, version, onlyRun, onlyRun)
    .first<{ run_id: string | null }>();
  return row?.run_id ?? null;
}

export async function readRun(
  db: Db,
  fileId: string,
  version: number,
  ownerKind: OwnerKind,
): Promise<DerivedRow | null> {
  const row = await db
    .prepare("SELECT * FROM derived WHERE file_id = ? AND version = ? AND owner_kind = ?")
    .bind(fileId, version, ownerKind)
    .first();
  return row ? derivedRowSchema.parse(row) : null;
}

/** Live rows nobody has touched since `before`: the sweep asks each one's Converter what is going on. */
export async function staleRuns(
  db: Db,
  before: number,
  limit = 50,
): Promise<{ fileId: string; version: number; runId: string; guestScreen: string | null; updatedAt: number }[]> {
  const { results } = await db
    .prepare(
      `SELECT file_id, version, run_id, guest_screen, updated_at FROM derived WHERE ${liveWhere()} AND ? > updated_at AND run_id IS NOT NULL ORDER BY updated_at LIMIT ?`,
    )
    .bind(before, limit)
    .all<{ file_id: string; version: number; run_id: string; guest_screen: string | null; updated_at: number }>();
  return results.map((r) => ({
    fileId: r.file_id,
    version: r.version,
    runId: r.run_id,
    guestScreen: r.guest_screen,
    updatedAt: r.updated_at,
  }));
}

export interface Retry {
  fileId: string;
  version: number;
  userId: string;
  /** Its converter never started: the retry takes no day's unit (`StartRequest.paid`). */
  paid?: boolean;
}

const PAID = `(d.status = 'failed' AND d.error IS 'start_failed') AS paid`;

/** Whether some conversion finished after the newest start that failed: the converter is back. */
export async function converterBack(db: Db): Promise<boolean> {
  const row = await db
    .prepare(
      `SELECT EXISTS (SELECT 1 FROM derived WHERE status = 'done' AND updated_at >
         (SELECT MAX(updated_at) FROM derived WHERE status = 'failed' AND error = 'start_failed')) AS back`,
    )
    .first<{ back: number }>();
  return !!row?.back;
}

/**
 * Servable library versions whose conversion is stopped but can run now, oldest first by when the row was first made (a refused restart re-stamps `updated_at`, so that never loses a file its place): skipped (a full queue, a switch:
 * gone by themselves), cancelled (a trash that was restored), failed `unsupported` where `exts` now has the type, and
 * queued with no run (no Converter holds it). Rows touched after `before` are left to the caller that wrote them. A
 * skip that follows a day's take (`daily_*`, `busy`) waits for the next UTC day (`dayStart`): each retry would spend
 * the user's allowance again for no work. At most `perUser` rows of one user, so one user cannot fill the sweep, and
 * at most `starts` rows of a failed converter start (the oldest). The CROSS JOIN and the list of statuses make SQLite
 * start from the few stopped rows, not from every ready file.
 */
export async function retryable(
  db: Db,
  a: {
    now: number;
    before: number;
    dayStart: number;
    exts: readonly string[];
    limit: number;
    perUser: number;
    starts: number;
  },
): Promise<Retry[]> {
  const { results } = await db
    .prepare(
      `SELECT id, version, user_id, paid FROM (
         SELECT id, version, user_id, created_at, paid, ROW_NUMBER() OVER (PARTITION BY user_id ORDER BY created_at) AS n
         FROM (
           SELECT f.id, f.version, f.user_id, d.created_at, ${PAID},
             ROW_NUMBER() OVER (PARTITION BY d.status = 'failed' AND d.error IS 'start_failed' ORDER BY d.created_at) AS s
           FROM derived d CROSS JOIN ${SERVABLE_FROM}
           WHERE d.file_id = f.id AND d.version = f.version AND d.status IN ('skipped', 'failed', 'cancelled', 'queued')
             AND ${SERVABLE_WHERE} AND d.owner_kind = 'library' AND d.updated_at < ?1 AND lower(f.ext) IN (${marks(6, a.exts.length)})
             AND (d.status = 'cancelled' OR (d.status = 'failed' AND d.error = '${UNSUPPORTED}') OR (d.status = 'queued' AND d.run_id IS NULL)
               OR ${startDue(`?${6 + a.exts.length}`, START_RETRY.capMs)}
               OR (d.status = 'skipped' AND (d.updated_at < ?4 OR d.error NOT IN (${DAY_HELD.map((c) => `'${c}'`).join(", ")})))))
         WHERE NOT paid OR s <= ?5)
       WHERE n <= ?3 ORDER BY created_at LIMIT ?2`,
    )
    .bind(a.before, a.limit, a.perUser, a.dayStart, a.starts, ...a.exts, a.now)
    .all<{ id: string; version: number; user_id: string; paid: number }>();
  return results.map((r) => ({ fileId: r.id, version: r.version, userId: r.user_id, paid: !!r.paid }));
}

export interface GuestRetry extends GuestCtx {
  fileId: string;
  version: number;
  paid: boolean;
  /** A full queue stopped it. */
  full: boolean;
}

/**
 * Guest files whose start was refused `busy` or `queue_full` (no slot) or whose converter did not start, oldest first by
 * when the row was first made, as `retryable` orders library rows. Only those and only a file still in its session: a day's cap or a switch is final for a session
 * that ends within hours. Rows touched after `before` are left to the caller that wrote them. At most `perScope` rows
 * of one scope, so one IP's backlog cannot fill the sweep; `starts` caps the failed converter starts, as in `retryable`.
 */
export async function retryableGuests(
  db: Db,
  a: { now: number; before: number; limit: number; perScope: number; starts: number },
): Promise<GuestRetry[]> {
  const { results } = await db
    .prepare(
      `SELECT file_id, version, guest_screen, guest_scope, guest_user, paid OR missed AS paid, error IS 'queue_full' AS full FROM (
         SELECT *, ROW_NUMBER() OVER (PARTITION BY guest_scope ORDER BY created_at) AS n
         FROM (
           SELECT d.file_id, d.version, d.guest_screen, d.guest_scope, d.guest_user, d.created_at, d.error, ${PAID}, ${turnMissedWhere("d")} AS missed,
             ROW_NUMBER() OVER (PARTITION BY d.status = 'failed' AND d.error IS 'start_failed' ORDER BY d.created_at) AS s
           FROM derived d
           WHERE d.owner_kind = 'guest' AND ((d.status = 'skipped' AND d.error IN ('busy', 'queue_full')) OR ${startDue("?4", GUEST_RETRY_CAP_MS)}) AND d.updated_at < ?1
             AND d.guest_screen IS NOT NULL AND d.guest_scope IS NOT NULL AND ${guestServable("d.file_id")})
         WHERE NOT paid OR s <= ?5)
       WHERE n <= ?3 ORDER BY created_at LIMIT ?2`,
    )
    .bind(a.before, a.limit, a.perScope, a.now, a.starts)
    .all<{
      file_id: string;
      version: number;
      guest_screen: string;
      guest_scope: string;
      guest_user: string | null;
      paid: number;
      full: number;
    }>();
  return results.map((r) => ({
    fileId: r.file_id,
    version: r.version,
    screenRef: r.guest_screen,
    scope: r.guest_scope,
    accountId: r.guest_user,
    paid: !!r.paid,
    full: !!r.full,
  }));
}

/** The user's oldest servable library version that a full queue stopped: what the next free slot starts. */
export async function nextQueueFull(db: Db, userId: string): Promise<Retry | null> {
  const row = await db
    .prepare(
      `SELECT f.id, f.version FROM ${SERVABLE_FROM} JOIN derived d ON d.file_id = f.id AND d.version = f.version
       WHERE f.user_id = ? AND ${SERVABLE_WHERE} AND d.owner_kind = 'library' AND d.status = 'skipped' AND d.error = 'queue_full'
       ORDER BY d.created_at, f.id LIMIT 1`,
    )
    .bind(userId)
    .first<{ id: string; version: number }>();
  return row ? { fileId: row.id, version: row.version, userId } : null;
}

/** The versions of a library file whose run is live: what trash and purge stop. */
export async function liveVersions(db: Db, fileId: string): Promise<number[]> {
  const { results } = await db
    .prepare(`SELECT version FROM derived d WHERE d.file_id = ? AND d.owner_kind = 'library' AND ${liveWhere("d.")}`)
    .bind(fileId)
    .all<{ version: number }>();
  return results.map((r) => r.version);
}

/** A user's live runs on files now in the trash: what a trash request stops, however many files or folders it took. */
export async function liveTrashed(db: Db, userId: string): Promise<{ fileId: string; version: number }[]> {
  const { results } = await db
    .prepare(
      `SELECT d.file_id, d.version FROM derived d JOIN library_file f ON f.id = d.file_id
       WHERE f.user_id = ? AND f.trashed_at IS NOT NULL AND d.owner_kind = 'library' AND ${liveWhere("d.")}`,
    )
    .bind(userId)
    .all<{ file_id: string; version: number }>();
  return results.map((r) => ({ fileId: r.file_id, version: r.version }));
}
