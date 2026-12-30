// Shared by /a's lazy controls.
/** @import {ErrorCode} from "../../../src/shared/protocol.ts" */
import { OFFLINE_TOAST, TRY_LATER } from "../shared/errors.js";
import { toast } from "./toast.js";

export { styled } from "./sheet.js";

/** @param {string} title @param {ErrorCode} code @returns {import("./toast.js").Toast} */
export const refusedToast = (title, code) =>
  code === "offline"
    ? OFFLINE_TOAST
    : { title, body: code === "rate_limited" ? "Too many changes, wait a minute" : TRY_LATER, tone: "error" };

/** A refused change as a toast; an end needs none, since the socket pushes it. */
export const refused = (/** @type {string} */ title) => (/** @type {ErrorCode} */ code) => {
  if (["session_ended", "pairing_invalid", "wrong_state", "screen_gone"].includes(code)) return;
  toast(refusedToast(title, code));
};
