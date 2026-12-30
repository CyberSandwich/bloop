// The guest steps of the upload pipeline (Add a File): create, complete and abort for the guest owner. Parts, part URLs
// and the read back are pipeline.ts's, shared with the library's (`mpOf` picks the bucket). A guest upload moves no
// quota: its `guest_item` row holds the bytes (guest.ts), and a file that fails its check is deleted, not kept.
import { HOUR_MS } from "../../../public/js/shared/units.js";
import type { AppError, ErrorCode, FileType } from "../../shared/protocol.ts";
import { newRef } from "../ids.ts";
import type { FormatType } from "../seams/guest-drop/formats.ts";
import { checkStored } from "./check.ts";
import { type GuestCaps, readyFile, reserveGuest, settleGuest } from "./guest.ts";
import {
  answerFor,
  CHECK_WALL_MS,
  type Created,
  type CreateRequest,
  type Deps,
  type FileState,
  MAX_PARTS,
  no,
  type Out,
  partSize,
  resume,
  spendFailure,
  yes,
} from "./pipeline.ts";
import { reclaim } from "./reclaim.ts";
import * as store from "./store.ts";

/** A guest upload ends with its session, minutes to hours: it expires within the bucket lifecycle's one-day abort. */
const GUEST_EXPIRY_MS = 2 * HOUR_MS;

export type GuestOwner = Extract<store.Owner, { kind: "guest" }>;
export interface GuestLimits extends GuestCaps {
  /** The screen's largest file (GUEST_MAX_BYTES, or the demo cap). */
  maxFileBytes: number;
  /** The network hash a guest's new file counts against; null where guests' use must not stop the caller. */
  network: string | null;
}

/** Creates a guest upload, or resumes the live one of the same file (UP-09). `req.ext` is the type the name declares. */
export async function createGuest(
  d: Deps,
  owner: GuestOwner,
  req: CreateRequest & { ext: FileType },
  limits: GuestLimits,
): Promise<Created> {
  if (req.bytes > limits.maxFileBytes) return no("too_large");
  const { partBytes } = d.config.library;
  const parts = Math.ceil(req.bytes / partBytes);
  if (parts > MAX_PARTS) return no("too_large");
  const resumed = await resume(d, owner, req);
  if (resumed) return resumed;

  const now = d.now();
  const row: store.NewUpload = {
    id: newRef(),
    owner,
    fileId: newRef(),
    r2Key: `g/${newRef()}`,
    r2UploadId: "",
    name: req.name,
    ext: req.ext,
    bytes: req.bytes,
    partBytes,
    parts,
    fingerprint: req.fingerprint,
    createdAt: now,
    expiresAt: now + GUEST_EXPIRY_MS,
    idemKey: null,
  };
  let refused: Awaited<ReturnType<typeof reserveGuest>>;
  try {
    refused = await reserveGuest(d.db, row, limits);
  } catch {
    return no("internal");
  }
  if (refused === "twin") return (await resume(d, owner, req)) ?? no("service_busy");
  if (refused) return no(refused);
  const release = () => store.closeGuest(d.db, row.id, d.now());

  // After the reserve, so a resumed file counts once; a create that R2 or the screen then refuses gives it back.
  const counted = limits.network === null ? null : await d.spend.take("guest_drop", 1, limits.network);
  if (counted && !counted.ok) {
    await release();
    return spendFailure(counted);
  }
  const uncount = async () => {
    if (counted) await d.spend.refund(counted.ticket);
  };
  const undo = async () => {
    await uncount();
    await release();
  };

  const classA = await d.spend.charge("A", 1);
  if (!classA.ok) {
    await undo();
    return spendFailure(classA);
  }
  let r2UploadId: string;
  try {
    r2UploadId = await d.guestMp.create(row.r2Key);
  } catch {
    await undo();
    return no("internal");
  }
  if (!(await store.setUploadId(d.db, row.id, r2UploadId))) {
    // No row names this multipart (it was closed meanwhile), so the ordering rule has nothing to guard. The answer is a
    // twin's upload, as in createLibrary.
    await d.guestMp.abort(row.r2Key, r2UploadId);
    await undo();
    return (await resume(d, owner, req)) ?? no("service_busy");
  }
  const created = await store.get(d.db, row.id);
  if (!created) return no("internal");
  const answer = await answerFor(d, created);
  return answer.ok ? yes({ created: true, answer: answer.value, uncount }) : answer;
}

export type GuestAnswer =
  | { state: "ready"; file: FileState; type: FileType; bytes: number }
  | { state: "refused"; file: FileState };

/** A complete that already settled answers from the row, so a retry after a lost answer is the same answer. */
async function settledGuest(d: Deps, row: store.UploadRow): Promise<Out<GuestAnswer>> {
  const file = await readyFile(d.db, row.fileId);
  if (!file) return no("upload_gone");
  return yes({
    state: "ready",
    file: { id: row.fileId, status: "ready" },
    type: file.type as FileType,
    bytes: file.bytes,
  });
}

/**
 * Joins the parts under the claim, checks the stored file, and settles it ready; a file that fails its check is
 * deleted and answered refused. A check the cap or the clock could not finish gives the claim back: the object is
 * whole, so the client's retry goes straight to the check.
 */
export async function completeGuest(d: Deps, row: store.UploadRow): Promise<Out<GuestAnswer>> {
  const claimToken = d.now();
  if (!(await store.claim(d.db, row.id, claimToken))) {
    const current = await store.get(d.db, row.id);
    if (current?.completedAt != null) return settledGuest(d, current);
    return no(current && store.isOpen(current) ? "upload_busy" : "upload_gone");
  }
  const close = () => reclaim(d.guestMp, row, () => store.closeGuest(d.db, row.id, d.now(), claimToken));
  const give = async (error: ErrorCode | AppError) => ((await close()) ? no(error) : no("upload_gone"));

  let head = await d.guestMp.head(row.r2Key);
  if (!head || head.size !== row.bytes) {
    const done = await store.doneParts(d.db, row.id);
    const whole = done.length === row.parts && done.every((p, i) => p.n === i + 1 && p.bytes === partSize(row, p.n));
    if (!whole) {
      await store.unclaim(d.db, row.id, claimToken);
      return no("bad_request");
    }
    const classA = await d.spend.charge("A", 1);
    if (!classA.ok) {
      await store.unclaim(d.db, row.id, claimToken);
      return spendFailure(classA);
    }
    try {
      await d.guestMp.complete(
        row.r2Key,
        row.r2UploadId,
        done.map((p) => ({ n: p.n, etag: p.etag })),
      );
    } catch {
      return give("size_mismatch");
    }
    head = await d.guestMp.head(row.r2Key);
    if (!head || head.size !== row.bytes) return give("size_mismatch");
  }

  const checked = await checkStored(d.guestMp, row.r2Key, row.bytes, row.ext as FormatType, {
    deadline: d.now() + CHECK_WALL_MS,
    now: d.now,
    charge: async (n) => (await d.spend.charge("B", n)).ok,
  });
  if (checked.ok === "later") {
    await store.unclaim(d.db, row.id, claimToken);
    return no("service_busy", 5);
  }
  if (!checked.ok) {
    if (!(await close())) return no("upload_gone");
    return yes({ state: "refused", file: { id: row.fileId, status: "refused", refusal: checked.error } });
  }
  const ready = { sha256: checked.sha256, type: checked.type, crc32: checked.crc32 };
  if (!(await settleGuest(d.db, row, claimToken, ready, d.now()))) {
    // A purge closed the upload while the object was joining: nothing else can settle it, so the object is ours to delete.
    if ((await store.get(d.db, row.id))?.abortedAt != null) await d.guestMp.delete(row.r2Key).catch(() => {});
    return no("upload_gone");
  }
  return yes({
    state: "ready",
    file: { id: row.fileId, status: "ready" },
    type: checked.type as FileType,
    bytes: row.bytes,
  });
}

/** Cancels an open upload: the row closes and its reserved bytes return, then R2's multipart and object go. Idempotent. */
export async function abortGuest(d: Deps, row: store.UploadRow): Promise<Out<null>> {
  if (!store.isOpen(row)) return yes(null);
  if (await reclaim(d.guestMp, row, () => store.closeGuest(d.db, row.id, d.now()))) return yes(null);
  const now = await store.get(d.db, row.id);
  return now && store.isOpen(now) ? no("upload_busy") : yes(null);
}
