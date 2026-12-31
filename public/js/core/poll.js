// The polling fallback, loaded when the socket cannot carry the page (a rare path, so it is not in every page's bundle),
// and the "bloop isn't responding" rule a boot shares.

/** @import {ErrorCode} from "../../../src/shared/protocol.ts" */

/** Poll delays after the 1st, 2nd, ... failed poll; the last repeats. */
const POLL_BACKOFF = [5000, 10_000, 30_000];
/** A poll while the tab is seen, in every state: the phone turns the open file's pages, so a slower read is a late page. */
export const POLL_MS = 3000;
export const POLL_HIDDEN_MS = 30_000;
/** The longest a `Retry-After` is honored. */
export const RETRY_AFTER_MAX_MS = 120_000;

/**
 * The wait before the next poll: short while the tab is seen, long when it is hidden; a failure backs off from that, and
 * a `Retry-After` is a floor.
 * @param {number} failures consecutive failed polls, 0 when the last one worked
 * @param {boolean} [hidden]
 * @param {number} [retryAfter] seconds the server asked for
 * @param {number} [seen] the page's own wait while the tab is seen
 */
export const pollDelay = (failures, hidden = false, retryAfter = 0, seen = POLL_MS) => {
  const base = hidden ? POLL_HIDDEN_MS : seen;
  const backoff = failures <= 0 ? 0 : (POLL_BACKOFF[Math.min(failures, POLL_BACKOFF.length) - 1] ?? 30_000);
  return Math.max(base, backoff, Math.min(retryAfter * 1000, RETRY_AFTER_MAX_MS));
};

/** A server-side failure: the 5xx answers, which a page reads as one rule (poll and boot alike). @param {string} code */
export const isDown = (code) => code === "service_down" || code === "internal";

/**
 * Whether this is the second server failure in a row: one 5xx is not yet "bloop isn't responding". Any other answer
 * (ok, offline, blocked, a refusal) resets the count.
 * @returns {(down: boolean) => boolean}
 */
export function downGate() {
  let run = 0;
  return (down) => {
    run = down ? run + 1 : 0;
    return run >= 2;
  };
}

/** The room screen's boot shares the rule. */
export const bootGate = downGate();

/**
 * The link state a refused boot leaves. A first server failure leaves the link as it was only when a view
 * is already shown (nothing else would say "down" while it waits); with no view it says so at once.
 * @param {string} error @param {"ok" | "offline" | "down" | "blocked"} link @param {boolean} hasView
 */
export const bootFailed = (error, link, hasView) => {
  const down = isDown(error);
  const sure = bootGate(down);
  if (error === "offline") return "offline";
  if (error === "network_blocked") return "blocked";
  return down && !sure && hasView ? link : "down";
};

/**
 * One polling loop. `start` is idempotent; a poll answered after `stop` or a restart ends there.
 * @param {{
 *   api: {get: (path: string, auth?: string | null) => Promise<any>},
 *   path: string,
 *   auth: string,
 *   every?: number | undefined,
 *   hidden: () => boolean,
 *   active: () => boolean,
 *   fatal: (code: ErrorCode) => boolean,
 *   onView: (view: any) => void,
 *   onLink: (link: "ok" | "offline" | "down" | "blocked") => void,
 * }} h
 */
export function createPoller(h) {
  /** @type {ReturnType<typeof setTimeout> | null} */
  let timer = null;
  let gen = 0;
  let running = false;
  let failures = 0;
  const gate = downGate();

  async function poll() {
    timer = null;
    if (!running || !h.active()) return;
    const mine = gen;
    const res = await h.api.get(h.path, h.auth);
    if (mine !== gen || !h.active()) return;
    let retryAfter = 0;
    if (res.ok) {
      failures = 0;
      gate(false);
      h.onLink("ok");
      h.onView(res.value);
    } else if (h.fatal(res.error)) return;
    else {
      failures += 1;
      retryAfter = res.retryAfter ?? 0;
      const sure = gate(isDown(res.error));
      if (res.error === "offline") h.onLink("offline");
      else if (res.error === "network_blocked") h.onLink("blocked");
      else if (sure) h.onLink("down");
    }
    timer = setTimeout(poll, pollDelay(failures, h.hidden(), retryAfter, h.every));
  }

  return {
    start() {
      if (running) return;
      running = true;
      gen += 1;
      timer = setTimeout(poll, 0);
    },
    stop() {
      if (timer) clearTimeout(timer);
      timer = null;
      running = false;
      gen += 1;
      failures = 0;
    },
    /** The tab is visible again: poll now rather than wait out a slow delay. */
    soon() {
      if (!timer) return;
      clearTimeout(timer);
      timer = setTimeout(poll, 0);
    },
  };
}
