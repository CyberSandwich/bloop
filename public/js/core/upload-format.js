// What the pill says about progress: the share sent, and the time left.
import { GIB, KIB, MIB, MINUTE_MS, sizeLabel } from "../shared/units.js";

/** @param {number} ms @returns {string} whole minutes rounded up, so it never counts by seconds */
const etaLabel = (ms) => (ms < MINUTE_MS ? "Under a minute left" : `${Math.ceil(ms / MINUTE_MS)} min left`);

/** @type {Record<string, number>} */
const UNIT = { KB: KIB, MB: MIB, GB: GIB };

/**
 * "34 of 88 MB": the total as the one size label (core size owner), the sent share in its unit, one decimal under 10,
 * whole above. The sent share rounds down, so it never reads ahead of the bytes.
 * @param {number} loaded
 * @param {number} total
 */
export function formatBytes(loaded, total) {
  const [number = "", name = "KB"] = sizeLabel(total).split(" ");
  const sent = loaded / (UNIT[name] ?? KIB);
  const done = name !== "KB" && Number(number) < 10 ? Math.floor(sent * 10) / 10 : Math.floor(sent);
  return `${done} of ${number} ${name}`;
}

/** @param {number} loaded @param {number} total @param {number | null} left the time left, when known @returns {string} "34 of 88 MB · 2 min left" */
export const progressLine = (loaded, total, left) =>
  `${formatBytes(loaded, total)}${left === null ? "" : ` · ${etaLabel(left)}`}`;
