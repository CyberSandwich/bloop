// The screen wake lock, one for each thing that needs the display on: an upload, the room screen in a session, the phone
// while it presents. A refused lock (low battery, a hidden page) is no failure; a page that comes back asks again.

/**
 * @typedef {{request: (type: "screen") => Promise<{release: () => Promise<void>,
 *   addEventListener: (type: "release", fn: () => void) => void}>}} WakeLock
 */

/**
 * @param {WakeLock | undefined} lock `navigator.wakeLock`, absent where the browser has none
 * @param {{visibilityState: string, addEventListener: (type: string, fn: () => void) => void, removeEventListener: (type: string, fn: () => void) => void}} doc
 */
export function keepAwake(lock, doc) {
  /** @type {Awaited<ReturnType<WakeLock["request"]>> | null} */
  let held = null;
  let asking = false;
  let wanted = false;

  const release = () => {
    const was = held;
    held = null;
    was?.release().catch(() => {});
  };
  async function ask() {
    if (held || asking || !lock || doc.visibilityState !== "visible") return;
    asking = true;
    try {
      const got = await lock.request("screen");
      held = got;
      got.addEventListener("release", () => {
        if (held === got) held = null;
      });
    } catch {
      // refused: nothing to hold
    }
    asking = false;
    if (!wanted) release();
  }

  return {
    /** Keeps the display on, or lets it sleep. @param {boolean} on */
    hold(on) {
      if (on === wanted) return;
      wanted = on;
      if (on) {
        doc.addEventListener("visibilitychange", ask);
        void ask();
      } else {
        doc.removeEventListener("visibilitychange", ask);
        release();
      }
    },
  };
}
