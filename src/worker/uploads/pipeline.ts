// The upload steps behind /api/uploads: create, name the part URLs, store a part, complete, abort and read
// back. Plain functions over injected deps, so a unit test runs them on node:sqlite and a fake bucket. The
// routes (routes/uploads.ts) own the guard, the auth and the status codes; nothing here knows a Request.
//
// Order of every create: refusals that cost nothing, then the D1 reserve (a quota refusal is never masked by a spend
// one), then the spend takes, then R2; a failure after the reserve releases it and refunds the takes, so a refused
// request leaves no reservation, no take and no R2 upload (W10). A library upload and a guest's (Add a File) differ
// in what reserve and settle do and in the bucket (`mpOf`). Every R2 delete and abort goes through reclaim.ts (the
// ordering rule).

import { typeOfName } from "../../../public/js/shared/names.js";
import { HOUR_MS, MINUTE_MS } from "../../../public/js/shared/units.js";
import { URL_BATCH } from "../../shared/contract/values.ts";
import type { AppError, ErrorCode } from "../../shared/protocol.ts";
import type { BatchDb } from "../auth/db.ts";
import type { Config } from "../config.ts";
import { IDEM_WINDOW_MS } from "../idem.ts";
import { newRef } from "../ids.ts";
import { type Clash, liveFolder } from "../library/folders.ts";
import { originalKey } from "../library/purge.ts";
import type { FormatType } from "../seams/guest-drop/formats.ts";
import type { Spend } from "../spend/client.ts";
import { refusal } from "../spend/client.ts";
import { checkStored } from "./check.ts";
import { readyFile } from "./guest.ts";
import { type Multipart, PartFailed } from "./multipart.ts";
import { claimCheck, markReady, refuseLibrary, releaseLibrary, reserveLibrary, settleLibrary } from "./quota.ts";
import { reclaim } from "./reclaim.ts";
import * as store from "./store.ts";

/** A member's upload past its budget of part sends gets `URL_BATCH` more each time this passes. */
const SEND_REFILL_MS = 5 * MINUTE_MS;
/** The database wall: R2's own limit on parts in one multipart upload. */
export const MAX_PARTS = 10_000;
/** A library upload expires under the bucket lifecycle's one-day abort (R4). */
const LIBRARY_EXPIRY_MS = 20 * HOUR_MS;
/** The check ends this long after complete's claim, before the claim goes stale. */
export const CHECK_WALL_MS = 90_000;

export type Out<T> =
  | { ok: true; value: T }
  | { ok: false; error: ErrorCode | AppError; retryAfter?: number | undefined };
export const no = (error: ErrorCode | AppError, retryAfter?: number): Out<never> => ({
  ok: false,
  error,
  retryAfter,
});
export const yes = <T>(value: T): Out<T> => ({ ok: true, value });

export interface Deps {
  db: BatchDb;
  /** The library bucket's multipart. */
  mp: Multipart;
  /** The guest bucket's: a guest upload's object, parts and check live there (`mpOf`). */
  guestMp: Multipart;
  spend: Pick<Spend, "take" | "charge" | "refund">;
  config: Config;
  now: () => number;
  /** False after a database restore: the sweep then deletes nothing (library/restore-guard.ts). */
  mayDelete: () => Promise<boolean>;
  /** Called once a library file is `ready` (V's conversion start). */
  afterReady?: (file: { id: string; userId: string; version: number; ext: string }) => Promise<void>;
  /** Called once a settle has committed: a file it replaced may be on a public page. */
  afterSettle?: (userId: string) => Promise<unknown>;
}

export interface PartUrl {
  n: number;
  url: string;
}

export interface CreateAnswer {
  uploadId: string;
  fileId: string;
  partBytes: number;
  parts: number;
  done: number[];
  /**
   * Read by no page of this build. A page loaded before direct upload went takes a missing `mode` for direct and sends
   * nothing.
   */
  mode: "proxy";
  expiresAt: number;
  urls: PartUrl[];
}

export interface FileState {
  id: string;
  status: "checking" | "ready" | "refused";
  refusal?: string;
}
export interface CompleteAnswer {
  state: "ready" | "refused" | "checking";
  file: FileState;
}

/** The multipart of the bucket a row's object lives in. */
export const mpOf = (d: Pick<Deps, "mp" | "guestMp">, row: Pick<store.UploadRow, "bucket">): Multipart =>
  row.bucket === "guest" ? d.guestMp : d.mp;

/** The size of part `n`: every part is `partBytes` but the last, which holds the remainder. */
export const partSize = (u: Pick<store.UploadRow, "bytes" | "partBytes" | "parts">, n: number): number =>
  n < u.parts ? u.partBytes : u.bytes - u.partBytes * (u.parts - 1);

const validPart = (u: Pick<store.UploadRow, "parts">, n: number): boolean =>
  Number.isInteger(n) && n >= 1 && n <= u.parts;

/** R2's ETag without its quotes; its case matters (R2 compares it exactly on complete). */
const cleanEtag = (etag: string): string => etag.replaceAll('"', "");

/** A refused spend take or charge as the error the route answers. */
export function spendFailure(result: Parameters<typeof refusal>[0]): Out<never> {
  const r = refusal(result);
  return no(r.code, r.retryAfterSeconds);
}

// ---- create ----

export interface CreateRequest {
  name: string;
  bytes: number;
  fingerprint: string;
  /** SHA-256 of the Idempotency-Key header, when the client sent one. */
  idemKey: string | null;
  /** The folder the file lands in once it settles; null: the root. */
  folderId?: string | null;
}

/** What an Idempotency-Key stands for: two creates are the same request when this is the same. */
export const createKeyBody = (r: Pick<CreateRequest, "name" | "bytes" | "fingerprint" | "folderId">): string =>
  JSON.stringify([r.name, r.bytes, r.fingerprint, r.folderId ?? null]);

/**
 * A create reserves its row, then asks R2 for the upload. A row still without one after this long counts as abandoned.
 * R2 calls have no time limit of their own here; the number leaves a waiting twin time to open its own upload within
 * the 30 s a page gives one call (upload/transport.js `CALL_MS`). Too short does no harm: a late create joins its twin.
 */
const OPENING_MS = 10_000;
const OPENING_POLL_MS = 250;

/**
 * The row `find` reads, once the create that made it is over: a twin waits here instead of answering for an upload
 * that is not open yet. Null: there is none, or that create was refused or abandoned, so the caller's own goes ahead. An
 * abandoned one's row is released first, and only while it still has no upload id: that id decides who wins. Were the
 * first only slow, its `setUploadId` fails and it undoes itself; had it just opened, the twin reads on and joins it.
 */
export async function whenOpened(
  d: Deps,
  find: () => Promise<store.UploadRow | null>,
): Promise<store.UploadRow | null> {
  for (;;) {
    const row = await find();
    if (row?.r2UploadId !== "") return row;
    if (d.now() - row.createdAt >= OPENING_MS && (await releaseUnopened(d, row))) return null;
    await new Promise((resolve) => setTimeout(resolve, OPENING_POLL_MS));
  }
}

const releaseUnopened = (d: Deps, row: store.UploadRow): Promise<boolean> =>
  row.ownerKind === "guest"
    ? store.closeGuest(d.db, row.id, d.now(), -1, store.UNOPENED)
    : releaseLibrary(d.db, { id: row.id, userId: row.userId as string, bytes: row.bytes }, d.now(), -1, store.UNOPENED);

/** The answer for an upload that already exists (a resume, an idempotent replay): no take, no R2 call, no write. */
export async function answerFor(d: Deps, row: store.UploadRow): Promise<Out<CreateAnswer>> {
  const done = (await store.doneParts(d.db, row.id)).map((p) => p.n);
  const pending = Array.from({ length: row.parts }, (_, i) => i + 1).filter((n) => !done.includes(n));
  return yes({
    uploadId: row.id,
    fileId: row.fileId,
    partBytes: row.partBytes,
    parts: row.parts,
    done,
    mode: "proxy",
    expiresAt: row.expiresAt,
    urls: partUrls(row, pending.slice(0, URL_BATCH)),
  });
}

export type Created = Out<{ created: boolean; answer: CreateAnswer; uncount?: () => Promise<void> }>;

/**
 * A create of a file the owner already holds saved (not trashed, not refused; same fingerprint) opens nothing: the route
 * answers 200 `{duplicate: {fileId, name, folder}}`, the saved file's id, name and folder name ("" at the top level). Keep Both sends `allowDuplicate: true`, which
 * skips this look, and settle names the second file " (2)" like any twin (D20). An open upload of the file is resumed
 * instead, so a Keep Both in flight is never asked about twice. Guest staging has no such check.
 */
export async function duplicateOf(
  d: Pick<Deps, "db" | "now">,
  userId: string,
  req: { fingerprint: string; allowDuplicate?: boolean | undefined },
): Promise<{ fileId: string; name: string; folder: string } | null> {
  if (req.allowDuplicate) return null;
  if (await store.findOpen(d.db, { kind: "library", userId }, req.fingerprint, d.now())) return null;
  return store.findSaved(d.db, userId, req.fingerprint);
}

/** Creates a library upload, or resumes the live one of the same file. */
export async function createLibrary(d: Deps, userId: string, req: CreateRequest): Promise<Created> {
  const { library } = d.config;
  const owner: store.Owner = { kind: "library", userId };
  const type: FormatType | null = typeOfName(req.name);
  if (!type) return no("bad_type");
  if (req.bytes > library.maxFileBytes) return no("too_large");
  const parts = Math.ceil(req.bytes / library.partBytes);
  if (parts > MAX_PARTS) return no("too_large");
  if (req.folderId && !(await liveFolder(d.db, userId, req.folderId))) return no("not_found");

  const resumed = await resume(d, owner, req);
  if (resumed) return resumed;

  const limits = { quotaBytes: library.quotaBytes, maxFiles: library.maxFiles };
  // The reserve comes first, so a user over their quota always hears `quota_exceeded` and never a spend refusal that a
  // concurrent request's take caused. The row carries no R2 upload id until R2 answers; every later failure releases it.
  const fileId = newRef();
  const key = originalKey(userId, fileId);
  const now = d.now();
  const row: store.NewUpload = {
    id: newRef(),
    owner,
    fileId,
    r2Key: key,
    r2UploadId: "",
    name: req.name,
    ext: type,
    bytes: req.bytes,
    partBytes: library.partBytes,
    parts,
    fingerprint: req.fingerprint,
    createdAt: now,
    expiresAt: now + LIBRARY_EXPIRY_MS,
    idemKey: req.idemKey,
    folderId: req.folderId ?? null,
  };
  let refused: Awaited<ReturnType<typeof reserveLibrary>>;
  try {
    refused = await reserveLibrary(d.db, row, limits);
  } catch {
    const lost = await afterThrownReserve(d, userId, row, req);
    if (lost) return lost;
    refused = null;
  }
  // Null: the twin this one waited for was refused, so this one is judged on its own.
  if (refused === "twin") return (await resume(d, owner, req)) ?? createLibrary(d, userId, req);
  if (refused) return no(refused);
  const release = () => releaseLibrary(d.db, { id: row.id, userId, bytes: req.bytes }, d.now());

  const bytesTake = await d.spend.take("upload_user_bytes", req.bytes, userId);
  if (!bytesTake.ok) {
    await release();
    return spendFailure(bytesTake);
  }
  const countTake = await d.spend.take("upload_user", 1, userId);
  if (!countTake.ok) {
    await d.spend.refund(bytesTake.ticket);
    await release();
    return spendFailure(countTake);
  }
  const undo = async () => {
    await d.spend.refund(bytesTake.ticket);
    await d.spend.refund(countTake.ticket);
    await release();
  };

  const classA = await d.spend.charge("A", 1);
  if (!classA.ok) {
    await undo();
    return spendFailure(classA);
  }
  let r2UploadId: string;
  try {
    r2UploadId = await d.mp.create(key);
  } catch {
    await undo();
    return no("internal");
  }
  if (!(await store.setUploadId(d.db, row.id, r2UploadId))) {
    // No row names this multipart (it was released meanwhile), so the ordering rule has nothing to guard. A twin that
    // waited too long released it: its upload is the answer, or a retry's once the twin has reserved.
    await d.mp.abort(key, r2UploadId);
    await undo();
    return (await resume(d, owner, req)) ?? no("service_busy");
  }
  const created = await store.get(d.db, row.id);
  if (!created) return no("internal");
  const answer = await answerFor(d, created);
  return answer.ok ? yes({ created: true, answer: answer.value }) : answer;
}

/**
 * A reserve that threw. Null: it committed and only its answer was lost, so create goes on. Otherwise the answer: the
 * Idempotency-Key's unique index refused it because another request with the key won (that request's upload when the
 * body is the same, `idempotency_key_reused` when not), or `internal`.
 */
async function afterThrownReserve(
  d: Deps,
  userId: string,
  row: store.NewUpload,
  req: CreateRequest,
): Promise<Created | null> {
  try {
    if (await store.get(d.db, row.id)) return null;
    const key = req.idemKey;
    const first = key ? await whenOpened(d, () => store.findByIdem(d.db, userId, key, d.now() - IDEM_WINDOW_MS)) : null;
    if (first && createKeyBody(first) !== createKeyBody(req)) return no("idempotency_key_reused");
    if (first) return await replayOf(d, first);
  } catch {
    // The re-read failed too: nothing is known, so nothing goes on.
  }
  return no("internal");
}

/** The answer to a repeated key: its first request's upload as it stands now, or that it is over. */
export async function replayOf(d: Deps, row: store.UploadRow): Promise<Created> {
  if (!store.isOpen(row)) return no("upload_gone");
  const answer = await answerFor(d, row);
  return answer.ok ? yes({ created: false, answer: answer.value }) : answer;
}

/**
 * The live upload of the same file, answered as it stands; null when there is none. The fingerprint is the file's
 * key, so one of another name or size is the client's mistake: `bad_request`, before any reserve or take.
 */
export async function resume(d: Deps, owner: store.Owner, req: CreateRequest): Promise<Created | null> {
  const found = await whenOpened(d, () => store.findOpen(d.db, owner, req.fingerprint, d.now()));
  if (!found) return null;
  if (found.bytes !== req.bytes || found.name !== req.name) return no("bad_request");
  return replayOf(d, found);
}

// ---- parts ----

/** The Worker's own path for each part. */
function partUrls(row: store.UploadRow, parts: number[]): PartUrl[] {
  const base = row.bucket === "guest" ? "/api/stage" : "/api/uploads";
  return parts.map((n) => ({ n, url: `${base}/${row.id}/parts/${n}` }));
}

/** Counts one part send against the upload's budget (`chargeSend`). The refusal, or null to go on. */
async function overBudget(d: Deps, row: store.UploadRow, refill: number): Promise<Out<never> | null> {
  const now = d.now();
  if (await store.chargeSend(d.db, row.id, now, { refillMs: SEND_REFILL_MS, refill })) return null;
  return no("rate_limited", Math.ceil((SEND_REFILL_MS - ((now - row.createdAt) % SEND_REFILL_MS)) / 1000));
}

/** The parts a client asks URLs for, minus those already stored. */
export async function urlsFor(d: Deps, row: store.UploadRow, wanted: number[]): Promise<Out<PartUrl[]>> {
  if (!store.isOpen(row)) return no("upload_gone");
  if (wanted.some((n) => !validPart(row, n))) return no("bad_request");
  const done = new Set((await store.doneParts(d.db, row.id)).map((p) => p.n));
  return yes(
    partUrls(
      row,
      wanted.filter((n) => !done.has(n)),
    ),
  );
}

const PART_ERRORS: Record<PartFailed["why"], ErrorCode | AppError> = {
  body: "bad_request",
  gone: "upload_aborted",
  fault: "service_busy",
};

/** One part through the Worker: the body is exactly the part's size, stored in R2, recorded with R2's ETag. */
export async function putPart(
  d: Deps,
  row: store.UploadRow,
  n: number,
  body: ReadableStream<Uint8Array>,
  length: number,
): Promise<Out<{ n: number; etag: string }>> {
  if (!store.isOpen(row)) return no("upload_gone");
  if (!validPart(row, n) || length !== partSize(row, n)) return no("bad_request");
  const guest = row.bucket === "guest";
  const over = await overBudget(d, row, guest ? 0 : URL_BATCH);
  if (over) {
    if (!guest) return over;
    // A guest's budget never refills: the upload closes, so adding the file again starts one instead of resuming this.
    await reclaim(d.guestMp, row, () => store.closeGuest(d.db, row.id, d.now()));
    return no("upload_gone");
  }
  const classA = await d.spend.charge("A", 1);
  if (!classA.ok) return spendFailure(classA);
  let etag: string;
  try {
    etag = cleanEtag(await mpOf(d, row).part(row.r2Key, row.r2UploadId, n, body, length));
  } catch (error) {
    return no(PART_ERRORS[error instanceof PartFailed ? error.why : "fault"]);
  }
  if (!(await store.recordPart(d.db, row.id, n, etag, length, d.now()))) return no("upload_gone");
  return yes({ n, etag });
}

// ---- complete ----

/** The library file a check reads and settles. */
export interface CheckTarget {
  id: string;
  userId: string;
  r2Key: string;
  bytes: number;
  /** The declared type; the check stores the validated one. */
  ext: string;
}

const targetOf = (row: store.UploadRow): CheckTarget => ({
  id: row.fileId,
  userId: row.userId as string,
  r2Key: row.r2Key,
  bytes: row.bytes,
  ext: row.ext,
});

async function fileState(d: Pick<Deps, "db">, id: string, userId: string): Promise<FileState | null> {
  const file = await d.db
    .prepare("SELECT id, status, refusal FROM library_file WHERE id = ? AND user_id = ?")
    .bind(id, userId)
    .first<{ id: string; status: FileState["status"]; refusal: string | null }>();
  return file ? { id: file.id, status: file.status, ...(file.refusal ? { refusal: file.refusal } : {}) } : null;
}

const answerOf = (file: FileState): CompleteAnswer => ({ state: file.status, file });

/** The file as it stands, read again: the answer of a caller that lost a guarded move to another. */
async function fileAnswer(d: Deps, f: Pick<CheckTarget, "id" | "userId">): Promise<Out<CompleteAnswer>> {
  const state = await fileState(d, f.id, f.userId);
  return state ? yes(answerOf(state)) : no("upload_gone");
}

/** The upload as it stands, read again after a release lost: the settled file, `upload_busy` while open, else gone. */
async function outcomeOf(d: Deps, row: store.UploadRow): Promise<Out<CompleteAnswer>> {
  const now = await store.get(d.db, row.id);
  if (now?.completedAt != null) return fileAnswer(d, targetOf(now));
  return no(now && store.isOpen(now) ? "upload_busy" : "upload_gone");
}

/**
 * Joins the parts and settles the quota under the claim, then checks the stored file. The part list always comes from
 * D1, never from the caller (UP-08).
 */
export async function completeLibrary(d: Deps, row: store.UploadRow, onClash?: Clash): Promise<Out<CompleteAnswer>> {
  const now = d.now();
  if (!(await store.claim(d.db, row.id, now))) {
    const current = await store.get(d.db, row.id);
    if (current?.completedAt != null) return settledAnswer(d, current);
    return no(current && store.isOpen(current) ? "upload_busy" : "upload_gone");
  }
  const owned = { id: row.id, userId: row.userId as string, bytes: row.bytes };
  const give = async (error: ErrorCode | AppError) =>
    (await reclaim(d.mp, row, () => releaseLibrary(d.db, owned, d.now(), now))) ? no(error) : outcomeOf(d, row);

  const done = await store.doneParts(d.db, row.id);
  const whole = done.length === row.parts && done.every((p, i) => p.n === i + 1 && p.bytes === partSize(row, p.n));
  if (!whole) {
    // Not a failure of the upload: the client re-reads its state and sends the gaps. Give the claim back.
    await store.unclaim(d.db, row.id, now);
    return no("bad_request");
  }
  const classA = await d.spend.charge("A", 1);
  if (!classA.ok) {
    await store.unclaim(d.db, row.id, now);
    return spendFailure(classA);
  }
  try {
    await d.mp.complete(
      row.r2Key,
      row.r2UploadId,
      done.map((p) => ({ n: p.n, etag: p.etag })),
    );
  } catch {
    return give("size_mismatch");
  }
  const head = await d.mp.head(row.r2Key);
  if (!head || head.size !== row.bytes) return give("size_mismatch");
  return settleAndCheck(d, row, now, onClash);
}

/**
 * After R2's complete: the settle batch under the claim, then the check. Also the sweep's way to finish a crash. A
 * settle that changed nothing (the owner is no longer active, or another claimant settled) releases under the same
 * claim; a release that loses too means another claimant owns the row, whose outcome is the answer.
 */
export async function settleAndCheck(
  d: Deps,
  row: store.UploadRow,
  claimToken: number,
  onClash?: Clash,
): Promise<Out<CompleteAnswer>> {
  const owned = { id: row.id, userId: row.userId as string, fileId: row.fileId, bytes: row.bytes };
  const replaceDays = onClash === "replace" ? d.config.library.trashDays : undefined;
  if (await settleLibrary(d.db, owned, claimToken, d.now(), replaceDays)) {
    // Before the check, which can take a minute and a half: the replaced file is down by then.
    await d.afterSettle?.(owned.userId);
    return checkFile(d, targetOf(row));
  }
  return (await reclaim(d.mp, row, () => releaseLibrary(d.db, owned, d.now(), claimToken)))
    ? no("upload_gone")
    : outcomeOf(d, row);
}

/** The check of a `checking` library file: ready, refused, or still checking when it could not be decided now. */
export async function checkFile(d: Deps, f: CheckTarget): Promise<Out<CompleteAnswer>> {
  const checked = await checkStored(d.mp, f.r2Key, f.bytes, f.ext as FormatType, {
    deadline: d.now() + CHECK_WALL_MS,
    now: d.now,
    charge: async (n) => (await d.spend.charge("B", n)).ok,
  });
  if (checked.ok === "later") return yes({ state: "checking", file: { id: f.id, status: "checking" } });
  if (!checked.ok) {
    const refused = await reclaim(d.mp, { r2Key: f.r2Key }, () => refuseLibrary(d.db, f, checked.error, d.now()));
    if (!refused) return fileAnswer(d, f);
    return yes({ state: "refused", file: { id: f.id, status: "refused", refusal: checked.error } });
  }
  const digests = { sha256: checked.sha256, crc32: checked.crc32, ext: checked.type };
  if (!(await markReady(d.db, f, digests, d.now()))) return fileAnswer(d, f);
  // A file the settle made is version 1: a new version is a replace, which writes its own row.
  await d.afterReady?.({ id: f.id, userId: f.userId, version: 1, ext: checked.type });
  return yes({ state: "ready", file: { id: f.id, status: "ready" } });
}

/** The outcome of a complete that already settled; a check a crash left `checking` is run again after the claim window. */
async function settledAnswer(d: Deps, row: store.UploadRow): Promise<Out<CompleteAnswer>> {
  const f = targetOf(row);
  const state = await fileState(d, f.id, f.userId);
  if (!state) return no("upload_gone");
  if (state.status === "checking" && (await claimCheck(d.db, f, d.now()))) return checkFile(d, f);
  return yes(answerOf(state));
}

// ---- abort and read back ----

/**
 * Cancels an upload: the reservation returns, then R2's multipart is aborted and any object it was joined into is
 * deleted (a client may vanish after R2's complete and before the settle). Idempotent; a fresh complete claim refuses it.
 */
export async function abortLibrary(d: Deps, row: store.UploadRow): Promise<Out<null>> {
  if (!store.isOpen(row)) return yes(null);
  const owned = { id: row.id, userId: row.userId as string, bytes: row.bytes };
  if (await reclaim(d.mp, row, () => releaseLibrary(d.db, owned, d.now()))) return yes(null);
  const now = await store.get(d.db, row.id);
  return now && store.isOpen(now) ? no("upload_busy") : yes(null);
}

/** Open uploads one purge run aborts; the rest (or one a complete claimed) is left to the next run. */
const ABORTS_PER_RUN = 50;

/**
 * Account purge: aborts every open upload of `userId`, expired or not. True while one is still open (a complete holds a
 * claim younger than `CLAIM_MS`, or more than a run's share are left), so the caller stops and the next run continues.
 */
export async function abortAllFor(d: Deps, userId: string): Promise<boolean> {
  for (const row of await store.openOf(d.db, userId, ABORTS_PER_RUN)) await abortLibrary(d, row);
  return (await store.openOf(d.db, userId, 1)).length > 0;
}

export interface UploadState {
  id: string;
  name: string;
  bytes: number;
  partBytes: number;
  parts: number;
  done: number[];
  state: "open" | "completing" | "completed" | "aborted";
  file?: FileState;
}

/** The upload as D1 holds it. A pure read: it never reruns a check (complete's replay and the sweep do). */
export async function stateOf(d: Pick<Deps, "db" | "now">, row: store.UploadRow): Promise<UploadState> {
  const done = (await store.doneParts(d.db, row.id)).map((p) => p.n);
  const state =
    row.abortedAt !== null
      ? "aborted"
      : row.completedAt !== null
        ? "completed"
        : row.completingAt !== null && d.now() - row.completingAt < store.CLAIM_MS
          ? "completing"
          : "open";
  const file =
    state !== "completed"
      ? null
      : row.bucket === "guest"
        ? (await readyFile(d.db, row.fileId))
          ? { id: row.fileId, status: "ready" as const }
          : null
        : await fileState(d, row.fileId, row.userId as string);
  return {
    id: row.id,
    name: row.name,
    bytes: row.bytes,
    partBytes: row.partBytes,
    parts: row.parts,
    done,
    state,
    ...(file ? { file } : {}),
  };
}
