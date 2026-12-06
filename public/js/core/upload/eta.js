// The time left (UP-10), for one file or for the batch: the same rules, pure.
const ETA_AFTER_S = 5;
const ETA_MOVE = 0.2;
const ETA_WEIGHT = 0.2;

/** @typedef {{at: number, bytes: number, rate: number, secs: number, est: number | null, estAt: number}} Eta */

/** @returns {Eta} */
export const etaStart = () => ({ at: -1, bytes: 0, rate: 0, secs: 0, est: null, estAt: 0 });

/** @param {Eta} s @param {number} now @returns {number | null} the time left as shown, counting down between changes */
export const etaLeft = (s, now) => (s.est === null ? null : Math.max(0, s.est - (now - s.estAt)));

/**
 * Throughput is an EWMA of the bytes moved per second, 0.2 for the newest second; the estimate is bytes left over that
 * mean; it shows after 5 s of samples and moves only when it differs from what is shown by 20 percent or more.
 * @param {Eta} s
 * @param {number} loaded bytes moved so far (confirmed plus in flight, never going back)
 * @param {number} total
 * @param {number} now ms
 * @returns {Eta}
 */
export function etaOf(s, loaded, total, now) {
  if (s.at < 0) return { ...s, at: now, bytes: loaded };
  const dt = now - s.at;
  if (dt < 1000) return s;
  // A file leaving the batch lowers the bytes counted; that is no negative throughput.
  const rate = (Math.max(0, loaded - s.bytes) * 1000) / dt;
  const weight = s.secs ? 1 - (1 - ETA_WEIGHT) ** (dt / 1000) : 1;
  const mean = s.secs ? weight * rate + (1 - weight) * s.rate : rate;
  const next = { ...s, at: now, bytes: loaded, rate: mean, secs: s.secs + dt / 1000 };
  if (next.secs < ETA_AFTER_S || mean <= 0) return next;
  const est = ((total - loaded) * 1000) / mean;
  const shown = etaLeft(s, now);
  return shown === null || Math.abs(est - shown) >= ETA_MOVE * shown ? { ...next, est, estAt: now } : next;
}
