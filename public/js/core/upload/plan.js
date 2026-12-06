// What a file is to the server and how it is cut: its fingerprint (the resume key) and its parts. Pure: no network, no
// state.
import { toHex } from "../../shared/hex.js";
import { KIB, MIB } from "../../shared/units.js";

const SAMPLE_BYTES = 64 * KIB;
const BOUNDARY_BYTES = 4 * KIB;
const BOUNDARY_STEP = 5 * MIB;
const MAX_BOUNDARIES = 32;
const MAX_PARTS = 10_000;

/** @type {Promise<typeof import("../../shared/file-name.js")> | null} */
let nameRule = null;
/** The stored-name rule, fetched on first use; a failed fetch is forgotten so the next call tries again. */
export const loadNameRule = () =>
  (nameRule ??= import("../../shared/file-name.js").catch((error) => {
    nameRule = null;
    throw error;
  }));

/**
 * Where the interior samples start: multiples of 5 MiB (R2's smallest part), spread so there are at most 32. The server's
 * part size is not known before the create, so the offsets depend only on the file's size.
 * @param {number} size
 * @returns {number[]}
 */
function boundaries(size) {
  const step = BOUNDARY_STEP * Math.ceil(size / (BOUNDARY_STEP * (MAX_BOUNDARIES + 1)));
  /** @type {number[]} */
  const at = [];
  for (let start = step; start < size; start += step) at.push(start);
  return at;
}

/**
 * SHA-256 over the name as the server keeps it, the size, the first and last 64 KiB and 4 KiB at each boundary, so a
 * same-size edit in the middle of the file is a different file to resume. No `lastModified`: an iOS picker stamps each
 * copy with the current time, which would break resuming.
 * @param {{name: string, size: number, slice: (start: number, end: number) => Blob}} file
 * @param {Pick<SubtleCrypto, "digest">} subtle
 * @returns {Promise<string>} 64 lowercase hex characters
 */
export async function fingerprint(file, subtle) {
  const { cleanName } = await loadNameRule();
  const len = Math.min(SAMPLE_BYTES, file.size);
  /** @type {(string | Blob)[]} */
  const parts = [
    JSON.stringify([cleanName(file.name), file.size]),
    file.slice(0, len),
    file.slice(file.size - len, file.size),
    ...boundaries(file.size).map((start) => file.slice(start, start + BOUNDARY_BYTES)),
  ];
  const digest = await subtle.digest("SHA-256", await new Blob(parts).arrayBuffer());
  return toHex(digest);
}

/**
 * The parts the server's create answer names: where each starts and ends (end exclusive; part n is index n - 1, the
 * last the remainder). Null when the answer does not describe this file: the server does not get to size the loop.
 * @param {number} bytes
 * @param {{partBytes?: unknown, parts?: unknown}} answer
 * @returns {[number, number][] | null}
 */
export function planParts(bytes, { partBytes, parts }) {
  if (typeof partBytes !== "number" || typeof parts !== "number") return null;
  if (!Number.isInteger(partBytes) || partBytes < 1) return null;
  if (!Number.isInteger(parts) || parts < 1 || parts > MAX_PARTS || Math.ceil(bytes / partBytes) !== parts) return null;
  /** @type {[number, number][]} */
  const plan = [];
  for (let start = 0; start < bytes; start += partBytes) plan.push([start, Math.min(bytes, start + partBytes)]);
  return plan;
}
