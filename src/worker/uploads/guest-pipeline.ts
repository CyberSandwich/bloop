// The guest steps of the upload pipeline (Add a File): create, complete and abort for the guest owner. Parts, part URLs
// and the read back are pipeline.ts's, shared with the library's (`mpOf` picks the bucket). A guest upload moves no
// quota: its `guest_item` row holds the bytes (guest.ts), and a file that fails its check is deleted, not kept.
import { HOUR_MS } from "../../../public/js/shared/units.js";
import type { AppError, ErrorCode, FileType } from "../../shared/protocol.ts";
import { newRef } from "../ids.ts";
import { kindOf } from "../items.ts";
import type { FormatType } from "../seams/guest-drop/formats.ts";
import type { TakeTicket } from "../spend/client.ts";
import { checkStored } from "./check.ts";
import { type GuestCaps, guestFull, readyFile, reserveGuest, settleGuest } from "./guest.ts";
import {
  CHECK_WALL_MS,
  type Created,
  type CreateRequest,
  type Deps,
  type FileState,
  joinParts,
  MAX_PARTS,
  no,
  type Out,
  openUpload,
  resume,
  spendFailure,
  wholeParts,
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
  /** The network hash a guest's new file and its bytes count against; null where guests' use must not stop the caller. */
  network: string | null;
  /** Refuse a deck whose conversion the day of `network` has no room for, before a byte of it is sent. */
  decks?: boolean;
}

/**
 * Whether the day's conversions, or the seconds they run on, are spent for this network or for all guests: a take of
 * one handed straight back, since the guard has no other read. A day that only running work fills (`held`), and the
 * month's share, are not the day spent.
 */
async function decksSpent(spend: Deps["spend"], network: string): Promise<boolean> {
  for (const meter of ["convert_guest", "guest_container_seconds"] as const) {
    const probe = await spend.take(meter, 1, network);
    if (probe.ok) await spend.refund(probe.ticket);
    else if (probe.reason === "cap_hit" && probe.meter === meter && !probe.held) return true;
  }
  return false;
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
  const full = await guestFull(d.db, owner.sessionId, req.bytes, limits);
  if (full) return no(full);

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
  // The network's day is asked before any row is written. A create a spent limit refuses stays counted as one file (its
  // bytes only when storage's own day is spent, which takes no file until it ends too), so the count bounds what such
  // creates write; any other failure gives both back.
  const [count, size] = takesOf(row);
  const counted = async ({ id, meter, n }: TakeTicket) =>
    limits.network === null ? null : d.spend.take(meter, n, limits.network, false, id);
  const first = await counted(count);
  if (first && !first.ok) return spendFailure(first);
  if (limits.decks && limits.network !== null && kindOf(req.ext) === "deck") {
    if (await decksSpent(d.spend, limits.network)) return no("decks_spent");
  }
  const second = await counted(size);
  if (second && !second.ok) return spendFailure(second);
  const giveBack = async () => {
    if (limits.network !== null) await uncount(d, row);
  };

  let refused: Awaited<ReturnType<typeof reserveGuest>>;
  try {
    refused = await reserveGuest(d.db, row, limits);
  } catch {
    await giveBack();
    return no("internal");
  }
  if (refused) await giveBack();
  if (refused === "twin") return (await resume(d, owner, req)) ?? no("service_busy");
  if (refused) return no(refused);
  return openUpload(d, row, req, async (spent) => {
    if (!spent) await giveBack();
    await store.closeGuest(d.db, row.id, d.now());
  });
}

/** What a new file counts on its network, under ids made of the upload's own, so that its abort can give them back. */
const takesOf = (row: { id: string; bytes: number }): [TakeTicket, TakeTicket] => [
  { id: `${row.id}:n`, meter: "guest_drop", n: 1 },
  { id: `${row.id}:b`, meter: "guest_drop_bytes", n: row.bytes },
];

/** Gives both back; the guard does nothing for one it never took, or gave back before. */
async function uncount(d: Deps, row: { id: string; bytes: number }): Promise<void> {
  for (const ticket of takesOf(row)) await d.spend.refund(ticket);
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
  if (store.isOpen(row) && !(await wholeParts(d, row))) return no("bad_request");
  const claimToken = d.now();
  if (!(await store.claim(d.db, row.id, claimToken))) {
    const current = await store.get(d.db, row.id);
    if (current?.completedAt != null) return settledGuest(d, current);
    return no(current && store.isOpen(current) ? "upload_busy" : "upload_gone");
  }
  const close = () => reclaim(d.guestMp, row, () => store.closeGuest(d.db, row.id, d.now(), claimToken));
  const give = async (error: ErrorCode | AppError) => ((await close()) ? no(error) : no("upload_gone"));

  // Whole already: an earlier complete joined it and could not finish the check.
  if ((await d.guestMp.head(row.r2Key))?.size !== row.bytes) {
    const refused = await joinParts(d, row, claimToken);
    if (refused) return refused === "size_mismatch" ? give(refused) : refused;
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

/**
 * Cancels an open upload: the row closes and its reserved bytes return, then R2's multipart and object go. One with no
 * part stored also counts no more on its network's day. Idempotent.
 */
export async function abortGuest(d: Deps, row: store.UploadRow): Promise<Out<null>> {
  if (!store.isOpen(row)) return yes(null);
  if (await reclaim(d.guestMp, row, () => store.closeGuest(d.db, row.id, d.now()))) {
    // Read once it is closed, when no part can be added.
    if ((await store.doneParts(d.db, row.id)).length === 0) await uncount(d, row);
    return yes(null);
  }
  const now = await store.get(d.db, row.id);
  return now && store.isOpen(now) ? no("upload_busy") : yes(null);
}
