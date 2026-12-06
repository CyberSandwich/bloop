// What the engine does to the page while bytes move: a screen wake lock, the prompt before the page goes, and the
// page's online, offline and visibility events. A refused lock (low battery, hidden page) is no failure: the waiting
// state covers a lock screen.
/** @import {Deps, WakeLock} from "./deps.js" */

/**
 * @param {Deps} d
 * @param {{wake: () => void, halt: () => void}} on `wake`: the page is online or visible again; `halt`: it went offline
 */
export function createEffects(d, { wake, halt }) {
  /** @type {Awaited<ReturnType<WakeLock["request"]>> | null} */
  let lock = null;
  let locking = false;
  let moving = false;
  let disposed = false;

  /** @param {{preventDefault: () => void, returnValue?: unknown}} e */
  const leaving = (e) => {
    e.preventDefault();
    e.returnValue = "";
  };
  const release = () => {
    const held = lock;
    lock = null;
    held?.release().catch(() => {});
  };
  async function hold() {
    if (lock || locking || !d.wakeLock) return;
    locking = true;
    try {
      const held = await d.wakeLock.request("screen");
      lock = held;
      held.addEventListener("release", () => {
        if (lock === held) lock = null;
      });
    } catch {
      // refused: nothing to hold
    }
    locking = false;
    if (!moving || disposed) release();
  }
  const visible = () => {
    if (d.doc.visibilityState !== "visible") return;
    wake();
    if (moving) void hold();
  };
  d.win.addEventListener("online", wake);
  d.win.addEventListener("offline", halt);
  d.doc.addEventListener("visibilitychange", visible);

  return {
    /** Bytes are moving: hold the screen and prompt before the page goes; otherwise let go of both. @param {boolean} on */
    move(on) {
      moving = on;
      if (on) {
        d.win.addEventListener("beforeunload", leaving);
        void hold();
      } else {
        d.win.removeEventListener("beforeunload", leaving);
        release();
      }
    },
    dispose() {
      disposed = true;
      d.win.removeEventListener("online", wake);
      d.win.removeEventListener("offline", halt);
      d.doc.removeEventListener("visibilitychange", visible);
      d.win.removeEventListener("beforeunload", leaving);
      release();
    },
  };
}
