// State to view mapping: the server's view plus what only the client knows become one state key.
// Pure; the pages render the key through their copy (core/copy-phone.js, core/copy-screen.js).
/** @import {ErrorCode, FileItem, Item, PhoneStateKey, PhoneView, ScreenStateKey, ScreenView} from "../../../src/shared/protocol.ts" */
/** @import {PhoneCtx, ScreenCtx} from "../types.js" */
import { IN_SESSION, LIVE_CLAIM, PAIRING_OVER } from "../shared/session.js";
import { refusal } from "./channel.js";

/** @type {PhoneStateKey[]} */
const RESULTS = ["ended", "canceled"];

/**
 * The pid first: a view that is over drops the pid it was read with. `left` keeps what the room PC was handed, since
 * the ended view carries no session.
 * @param {{pid: string | null, view: PhoneView | null, skew: number, left: {ppt: boolean, download: boolean}}} c
 * @param {PhoneView} view
 * @param {(pid: string | null) => void} drop
 */
export function adopt(c, view, drop, pid = c.pid) {
  c.pid = pid;
  c.view = view;
  if (view.openMode === "protocol") c.left.ppt = true;
  if (view.openMode === "download") c.left.download = true;
  c.skew = view.now - Date.now();
  if (PAIRING_OVER.includes(view.state)) drop(pid);
}

/**
 * A pushed refusal: after a result it only ends the pairing; before one it shows, unless this phone canceled.
 * @param {PhoneCtx & {canceling: boolean}} c
 * @param {ErrorCode} code
 * @param {{drop: () => void, stop: () => void, fail: (code: ErrorCode) => void}} act
 */
export function onRefusal(c, code, act) {
  const over = RESULTS.includes(phoneKey(c));
  if (over || refusal(code) === "dead") act.drop();
  if (over) act.stop();
  else if (!c.canceling) act.fail(code);
}

/** A claim this phone holds, not yet approved. */
export const liveClaim = (/** @type {LeaveCtx} */ c) =>
  !!c.pid && !c.canceled && (!c.view || LIVE_CLAIM.includes(c.view.state));

/**
 * Back and Done (design.md, frame): a live session keeps its pid, so Revoke can come back.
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
 * The first file of a view's items, or null: the one an approval launches.
 * @param {Item[]} items
 * @returns {FileItem | null}
 */
export const firstFile = (items) => /** @type {FileItem | undefined} */ (items.find((i) => i.kind === "file")) ?? null;

/**
 * A photo or a video: a file with no pages. Never a deck of any type, converting or not: its pages come from its
 * bundle, and a photo's link ask (viewer.js `image`) would mark it refused. @param {Item | null} item
 */
export const onStage = (item) =>
  item?.kind === "file" && item.show !== "deck" && item.type !== "pptx" && item.type !== "pdf";

/** What the screen's own viewer shows of an approved file (a PDF still goes the open way). @type {readonly string[]} */
const VIEWED = ["deck", "image", "video"];

/**
 * A live set's first file the room screen shows itself, from its converted pages or its own bytes, unless the phone
 * chose the app (`via`); a guest's added files are items like any other. A deck still converting counts: the viewer
 * holds its place until the pages arrive.
 * @param {ScreenView | PhoneView | null} v
 */
export function liveViewable(v) {
  if (v?.mode !== "live" || v.shown?.via === "app") return false;
  return VIEWED.includes(firstFile(v.items)?.show ?? "");
}

/**
 * Where the phone's remote shows: a demo's items, or a live deck the viewer holds. A live photo or video takes no
 * command (PAIR-13), so it has no remote.
 * @param {PhoneView | null} v
 */
export const remoteable = (v) =>
  v?.mode === "demo" || (v?.kind === "owner" && liveViewable(v) && firstFile(v.items)?.show === "deck");

/** A deck whose conversion has not finished: its flags arrive with `derivedReady`; a held one never will. @param {Item | null} item */
export const converting = (item) => item?.kind === "file" && item.show === "deck" && !item.derived && !item.held;

/** A deck shown as a PDF is the fallback; a file that is a PDF is just opened as one. */
const pdfKey = (/** @type {ScreenView | PhoneView} */ v) =>
  firstFile(v.items)?.type === "pdf" ? "pdf_file" : "pdf_fallback";

/**
 * Whether a PDF view can exist: a PDF is its own, and a source converts a deck. A guest's deck and any photo or video
 * have none (the route answers `pdf_unavailable`).
 * @param {ScreenView | null} v
 */
export function hasPdf(v) {
  const type = firstFile(v?.items ?? [])?.type;
  return type === "pdf" || (type === "pptx" && v?.kind !== "guest");
}

/**
 * @param {ScreenCtx} c
 * @returns {ScreenStateKey}
 */
export function screenKey(c) {
  if (c.limited) return "rate_limited";
  if (c.link === "offline") return "offline";
  if (c.link === "blocked") return "network_blocked";
  if (c.link === "down") return "service_down";
  if (c.errored) return "error";
  const v = c.view;
  if (!v) return "offline";
  switch (v.state) {
    case "claimed":
      return v.stagedCount > 0 ? "files_waiting" : "scanned";
    case "choosing":
    case "uploading":
      return "choosing";
    case "offered":
      return "files_waiting";
    case "approved":
    case "opening":
    case "open":
      // The page shows the file itself, so a reload or a lost frame lands here too.
      if (v.mode === "demo" || liveViewable(v)) return "demo_open";
      if (v.state === "approved") return "approved";
      if (v.openMode === "download") return "open_fallback";
      if (v.openMode === "pdf") return pdfKey(v);
      return v.state === "opening" ? "opening" : "open";
    case "ended":
      return "ended";
    case "closed":
      return "service_down";
    default:
      return "waiting";
  }
}

/**
 * @param {PhoneCtx} c
 * @returns {PhoneStateKey}
 */
export function phoneKey(c) {
  const v = c.view;
  // A result is final: a refusal pushed after it (the pairing is gone by then) never replaces it.
  if (c.canceled || (v?.state === "ended" && v.endReason === "canceled")) return "canceled";
  if (v?.state === "ended") return "ended";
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
