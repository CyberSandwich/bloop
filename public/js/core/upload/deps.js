// The browser's side of the engine, behind one object so a unit test hands in fakes: no module of the engine reads a
// global of its own.
/** @import {Xhr} from "../../types.js" */

/**
 * @typedef {{request: (type: "screen") => Promise<{release: () => Promise<void>,
 *   addEventListener: (type: "release", fn: () => void) => void}>}} WakeLock
 * @typedef {{addEventListener: (type: string, fn: (e: any) => void) => void,
 *   removeEventListener: (type: string, fn: (e: any) => void) => void}} Events
 * @typedef {object} Deps
 * @property {typeof fetch} fetch
 * @property {() => Xhr} xhr
 * @property {() => number} now a clock that never goes back (performance.now)
 * @property {(fn: () => void, ms: number) => unknown} setTimeout
 * @property {(timer: unknown) => void} clearTimeout
 * @property {() => string} uuid
 * @property {Pick<SubtleCrypto, "digest">} subtle
 * @property {Events & {location?: {origin: string}}} win online, offline, beforeunload; the page's origin
 * @property {Events & {visibilityState: string}} doc visibilitychange
 * @property {WakeLock | undefined} wakeLock
 * @property {((ms: number) => unknown) | undefined} vibrate
 */

/** @returns {Deps} the browser's, read when an uploader is made so a test can stub the globals first */
export function browserDeps() {
  const g = /** @type {any} */ (globalThis);
  return {
    fetch: (...args) => g.fetch(...args),
    xhr: () => new g.XMLHttpRequest(),
    now: () => g.performance.now(),
    setTimeout: (fn, ms) => g.setTimeout(fn, ms),
    clearTimeout: (timer) => g.clearTimeout(timer),
    uuid: () => g.crypto.randomUUID(),
    subtle: g.crypto.subtle,
    win: g,
    doc: g.document,
    wakeLock: g.navigator?.wakeLock,
    vibrate: g.navigator?.vibrate?.bind(g.navigator),
  };
}
