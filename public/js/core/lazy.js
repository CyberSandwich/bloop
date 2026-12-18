// Shared by /a's lazy controls.
/** @import {ErrorCode} from "../../../src/shared/protocol.ts" */
import { OFFLINE_LINE } from "../shared/errors.js";
import { toast } from "./toast.js";

/** @type {Record<string, Promise<void> | undefined>} */
const sheets = {};

/** The sheet of the build this module came from (/v/<build>/css/...), whatever page loaded it. @param {string} href a path from the site root, "/css/x.css" */
const sheetUrl = (href) => {
  if (!href.startsWith("/")) throw new Error(`sheet ${href} must be a path from the site root`);
  return new URL(`../..${href}`, import.meta.url).pathname;
};

/** Never rejected: a failed load shows the part unstyled, and the next call tries again. */
export const styled = (/** @type {string} */ href) =>
  (sheets[href] ??= new Promise((done) => {
    const link = Object.assign(document.createElement("link"), { rel: "stylesheet", href: sheetUrl(href) });
    link.onload = () => done();
    link.onerror = () => {
      link.remove();
      sheets[href] = undefined;
      done();
    };
    document.head.append(link);
  }));

/** @param {string} title @param {ErrorCode} code @returns {import("./toast.js").Toast} */
export const refusedToast = (title, code) => ({
  title,
  body:
    code === "rate_limited"
      ? "Too many changes, wait a minute and try again"
      : code === "offline"
        ? OFFLINE_LINE
        : "Try again in a moment",
  tone: "error",
});

/** A refused change as a toast; an end needs none, since the socket pushes it. */
export const refused = (/** @type {string} */ title) => (/** @type {ErrorCode} */ code) => {
  if (["session_ended", "pairing_invalid", "wrong_state", "screen_gone"].includes(code)) return;
  toast(refusedToast(title, code));
};
