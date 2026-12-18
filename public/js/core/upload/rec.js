// A file's run as the engine keeps it (`Rec`), what the page is told of it (`FileSnap`, `Batch`) and the questions both
// sides ask of a state. No behavior of its own.
/** @import {Xhr} from "../../types.js" */
/** @typedef {"saved" | "already" | "refused"} Kept */
/** @import {Eta} from "./eta.js" */
import { etaLeft } from "./eta.js";

/**
 * @typedef {"queued" | "fingerprinting" | "starting" | "uploading" | "waiting" | "checking" | "unsettled" | "saved"
 *   | "refused" | "paused" | "user-paused" | "canceled" | "duplicate" | "skipped"} State
 * "paused" is a file the page lost (reloaded: choose it again); "user-paused" is one the person stopped, which Resume goes on with.
 * "duplicate" is a file the owner already has saved (its `fileId` is that one): Skip ends it as "skipped", Keep Both stores it as a second file.
 * @typedef {{id: number, name: string, size: number, state: State, loaded: number, fraction: number,
 *   error?: string, fileId?: string, fileStatus?: string, uploadId?: string, retry?: boolean, etaMs?: number, twinFolder?: string,
 *   library?: Kept}} FileSnap
 * `library` is a guest complete's answer on whether a signed-in owner's added file was also kept in their Library.
 * `retry` is set on a refused file that asking again can save; `etaMs` is this file's own time left, once it is known
 * (the batch's is `Batch.etaMs`). `fileId` is the server's staged or library file, from the create's answer on.
 * @typedef {{files: FileSnap[], active: boolean, total: number, loaded: number, fraction: number,
 *   etaMs: number | null}} Batch
 * @typedef {{limit: number, fast: number}} Pace
 * @typedef {{url: string, direct: boolean, expires: number}} PartUrl
 * @typedef {{status: number, body?: any, retryAfter?: number}} Answer
 * @typedef {{status: number, aborted?: boolean, etag?: string | null, ours?: boolean, body?: any,
 *   retryAfter?: number}} Put
 */

/**
 * @typedef {object} Rec one file's run
 * @property {number} id
 * @property {{name: string, size: number, slice: (s: number, e: number) => Blob} | null} file null while paused
 * @property {string} name
 * @property {number} size
 * @property {State} state
 * @property {string} key the Idempotency-Key: one per intent, kept across its retries
 * @property {boolean} [keepBoth] Keep Both was chosen: the create says a duplicate is wanted
 * @property {"replace"} [onClash] Replace was chosen over a file of the same name: complete says so, and the old file goes to the trash
 * @property {string} [fp]
 * @property {string} [folder] the library folder the file is added to; none: the root
 * @property {string} [uploadId]
 * @property {string} [pausedId] the open upload this file was chosen to finish
 * @property {string} [error]
 * @property {string} [fileId]
 * @property {string} [twinFolder] the folder the saved twin of a duplicate sits in ("" is the top level)
 * @property {string} [fileStatus]
 * @property {Kept} [library] what the guest complete said of keeping the file in the Library
 * @property {"direct" | "proxy"} mode
 * @property {[number, number][]} plan
 * @property {Set<number>} done parts the server confirmed
 * @property {{n: number, etag: string, bytes: number} | null} rider the last direct part, confirmed by complete
 * @property {Map<number, PartUrl>} urls
 * @property {Map<number, number>} inflight bytes the XHRs of the parts on the wire have sent
 * @property {Set<number>} sending the parts a task has taken
 * @property {Set<Xhr>} xhrs
 * @property {Pace} pace
 * @property {number} shown bytes shown: never goes back
 * @property {boolean} stopped ended: canceled, refused or disposed
 * @property {boolean} halted the parts loop stops starting parts and drains
 * @property {boolean} userPaused the person paused it: the done parts stay, and nothing moves until Resume
 * @property {number} pauses how many times it was paused, so a loop that drained meanwhile can tell
 * @property {(() => void) | null} unpark ends the wait of a paused file
 * @property {number} outages tasks waiting for the connection
 * @property {Set<() => void>} nudges wake a waiting task
 * @property {Set<() => void>} ends cut a pause short when the file ends
 * @property {State} before the state a wait returns to
 * @property {number} rejected 4xx answers to direct PUTs since one succeeded
 * @property {Promise<void> | null} minting
 * @property {number} lost ms spent waiting for the connection
 * @property {Eta} eta this file's own time left, the same rules as the batch's
 */

/** States of a file that is not going on and is not in the batch: refused, canceled, or a duplicate asked about. */
const OVER = new Set(["refused", "canceled", "duplicate", "skipped"]);

/** Refusals about the file or the account, which the same file meets again; any other is the service's or the network's,
 * and Retry asks again. */
export const NOT_AGAIN = new Set([
  "bad_type",
  "too_large",
  "empty",
  "macro_content",
  "encrypted",
  "bad_structure",
  "quota_exceeded",
  "library_full",
  "auth_required",
]);

/** Ends a file's run: its state is already set. @type {{end: true}} */
export const END = { end: true };

/** @param {Rec} r */
const saved = (r) => r.state === "saved";
/** The file's run is over, one way or another; a paused row waits for a file, a duplicate for Skip or Keep Both. @param {Rec} r */
export const ended = (r) => saved(r) || OVER.has(r.state) || r.state === "paused" || r.state === "unsettled";
/** @param {Rec} r @returns {number} bytes counted toward the batch */
export const loadedOf = (r) => (saved(r) ? r.size : r.shown);
/** The batch is every file but a paused row and the ones that left it. @param {Rec} r */
export const inBatch = (r) => r.state !== "paused" && !OVER.has(r.state);

/** @param {Rec} r @param {number} now @returns {FileSnap} */
export function snap(r, now) {
  const done = saved(r);
  /** @type {FileSnap} */
  const out = {
    id: r.id,
    name: r.name,
    size: r.size,
    state: r.state,
    loaded: loadedOf(r),
    fraction: done ? 1 : r.size ? Math.min(0.99, r.shown / r.size) : 0,
  };
  if (r.error !== undefined) out.error = r.error;
  if (r.fileId !== undefined) out.fileId = r.fileId;
  if (r.twinFolder !== undefined) out.twinFolder = r.twinFolder;
  if (r.fileStatus !== undefined) out.fileStatus = r.fileStatus;
  if (r.library !== undefined) out.library = r.library;
  if (r.uploadId !== undefined) out.uploadId = r.uploadId;
  const left = r.state === "uploading" ? etaLeft(r.eta, now) : null;
  if (left !== null) out.etaMs = left;
  if (r.state === "refused" && r.file && !NOT_AGAIN.has(r.error ?? "")) out.retry = true;
  return out;
}
