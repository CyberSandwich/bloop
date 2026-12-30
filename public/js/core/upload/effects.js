// What the engine does to the page while bytes move: a screen wake lock, the prompt before the page goes, and the
// page's online, offline and visibility events. A refused lock (low battery, hidden page) is no failure: the waiting
// state covers a lock screen.
/** @import {Deps} from "./deps.js" */

import { keepAwake } from "../awake.js";

/**
 * @param {Deps} d
 * @param {{wake: () => void, halt: () => void}} on `wake`: the page is online or visible again; `halt`: it went offline
 */
export function createEffects(d, { wake, halt }) {
  const awake = keepAwake(d.wakeLock, d.doc);

  /** @param {{preventDefault: () => void, returnValue?: unknown}} e */
  const leaving = (e) => {
    e.preventDefault();
    e.returnValue = "";
  };
  const visible = () => {
    if (d.doc.visibilityState === "visible") wake();
  };
  d.win.addEventListener("online", wake);
  d.win.addEventListener("offline", halt);
  d.doc.addEventListener("visibilitychange", visible);

  return {
    /** Bytes are moving: hold the screen and prompt before the page goes; otherwise let go of both. @param {boolean} on */
    move(on) {
      awake.hold(on);
      if (on) d.win.addEventListener("beforeunload", leaving);
      else d.win.removeEventListener("beforeunload", leaving);
    },
    dispose() {
      d.win.removeEventListener("online", wake);
      d.win.removeEventListener("offline", halt);
      d.doc.removeEventListener("visibilitychange", visible);
      d.win.removeEventListener("beforeunload", leaving);
      awake.hold(false);
    },
  };
}
