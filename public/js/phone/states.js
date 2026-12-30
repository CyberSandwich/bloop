// The phone's view mapping: the server's view plus what only this phone knows become one state key, and what a view that
// is over or a refusal leaves. Pure. Its own file: the room screen loads core/states.js and none of this.
/** @import {ErrorCode, PhoneStateKey, PhoneView} from "../../../src/shared/protocol.ts" */
/** @import {PhoneCtx} from "../types.js" */
import { refusal } from "../core/channel.js";
import { liveViewable, pdfKey } from "../core/states.js";
import { IN_SESSION, LIVE_CLAIM, PAIRING_OVER } from "../shared/session.js";

/** @type {PhoneStateKey[]} */
const RESULTS = ["ended", "canceled"];

/**
 * The pid first: a view that is over drops the pid it was read with. `left` keeps what the room PC was handed, since
 * the ended view carries no session. `left.shared` says an approved session was seen: false means only "not seen by this
 * page" (the phone may have slept through a tap on the screen), never "nothing was shared". An end leaves nothing to
 * try again: a failed End is over with it.
 * @param {{pid: string | null, view: PhoneView | null, skew: number, retry?: (() => void) | null, left: {ppt: boolean, download: boolean, shared: boolean}}} c
 * @param {PhoneView} view
 * @param {(pid: string | null) => void} drop
 */
export function adopt(c, view, drop, pid = c.pid) {
  c.pid = pid;
  c.view = view;
  if (view.openMode === "protocol" || view.launched) c.left.ppt = true;
  if (view.openMode === "download" || view.downloaded) c.left.download = true;
  if (IN_SESSION.includes(view.state)) c.left.shared = true;
  c.skew = view.now - Date.now();
  if (PAIRING_OVER.includes(view.state)) {
    c.retry = null;
    drop(pid);
  }
}

/** A result is on the page: no later refusal or failure replaces it. */
export const isOver = (/** @type {PhoneCtx} */ c) => RESULTS.includes(phoneKey(c));

/**
 * A pushed refusal: after a result it only ends the pairing; before one it shows, unless this phone canceled.
 * @param {PhoneCtx & {canceling: boolean}} c
 * @param {ErrorCode} code
 * @param {{drop: () => void, stop: () => void, fail: (code: ErrorCode) => void}} act
 */
export function onRefusal(c, code, act) {
  const over = isOver(c);
  if (over || refusal(code) === "dead") act.drop();
  if (over) act.stop();
  else if (!c.canceling) act.fail(code);
}

/** A claim this phone holds, not yet approved. */
export const liveClaim = (/** @type {LeaveCtx} */ c) =>
  !!c.pid && !c.canceled && (!c.view || LIVE_CLAIM.includes(c.view.state));

/**
 * Back and Done (design.md, frame): a live session keeps its pid, so End can come back.
 * @typedef {{pid: string | null, canceled: boolean, view: PhoneView | null, leaving: boolean}} LeaveCtx
 * @param {LeaveCtx} c
 * @param {{post: (path: string, body: unknown, auth: string | null) => Promise<{ok: boolean}>, drop: (pid: string | null) => void, assign: (to: string) => void}} io
 */
export async function leave(c, io, /** @type {string} */ to, forget = false) {
  if (c.leaving) return;
  c.leaving = true;
  // A refused cancel (the approve landed first) leaves a session that still needs this pid.
  const canceled = liveClaim(c) && (await io.post("/api/cancel", {}, c.pid)).ok;
  if (canceled || forget) io.drop(c.pid);
  io.assign(to);
}

/**
 * Try Again: what to rerun. Once the session is up, nothing: the call may have landed.
 * @param {{error: unknown, retry: (() => void) | null, view: PhoneView | null}} c
 */
export function retryStep(c) {
  const run = c.retry;
  c.error = null;
  c.retry = null;
  return c.view && IN_SESSION.includes(c.view.state) ? null : run;
}

/**
 * Where the phone's remote shows: a demo's items, or what the viewer holds of an owner's live files (PAIR-13).
 * @param {PhoneView | null} v
 */
export const remoteable = (v) => v?.mode === "demo" || (v?.kind === "owner" && liveViewable(v));

/**
 * A session that holds a link: the phone shows its rows, and a tap on a link's asks the screen (core/link-ask.js).
 * @param {PhoneView | null} v
 */
export const linked = (v) => !!v && IN_SESSION.includes(v.state) && v.items.some((i) => i.kind === "link");

/**
 * @param {PhoneCtx} c
 * @returns {PhoneStateKey}
 */
export function phoneKey(c) {
  const v = c.view;
  // A result is final: a refusal pushed after it (the pairing is gone by then) never replaces it.
  if (c.canceled || (v?.state === "ended" && v.endReason === "canceled")) return "canceled";
  if (v?.state === "ended") return "ended";
  // A dead pid over a session this phone saw running: it ended, and the screen moved on while the phone slept.
  if (c.error === "expired" && v && IN_SESSION.includes(v.state)) return "ended";
  // A repeat that lost the race (a guest's re-sent file, another set approved) reads as taken; this pairing's own
  // session view, once pushed, wins.
  if (c.error && !(c.error === "taken" && v && IN_SESSION.includes(v.state))) return c.error;
  if (!c.info) return "checking";
  if (v) {
    if (v.state === "waiting" || v.state === "closed") return "expired";
    if (v.state === "approved" || v.state === "opening") return "opening";
    if (v.state === "open") {
      // A screen that shows the file itself (a demo, or a live deck, photo or video): its Download is an extra, never
      // a fallback.
      if (v.mode === "demo" || liveViewable(v)) return "open";
      if (v.openMode === "download") return "open_fallback";
      if (v.openMode === "pdf") return pdfKey(v);
      return "open";
    }
  }
  if ((v?.kind ?? c.info.kind) === "guest") return "guest_add";
  if (!c.files) return "match";
  // Added files join the list, so an owner with none listed still has a list once one is staged.
  if (c.files.length === 0 && !v?.staged.length) return "empty";
  if (c.approving) return "approving";
  if (c.selected.length === 0) return "choose";
  if (c.info.mode === "demo") return "approve_demo";
  return c.info.registered ? "approve" : "unregistered";
}
