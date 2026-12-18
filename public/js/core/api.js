// The one fetch wrapper: Bearer credentials in a header, JSON bodies, errors as ErrorCode.
// The browser adds Origin and Sec-Fetch-Site; every write declares application/json, which is what
// the Worker's CSRF check (PAIR-06) looks for.
/** @import {ErrorCode} from "../../../src/shared/protocol.ts" */
import { FETCH_TIMEOUT_MS } from "./timing.js";

/**
 * @template T
 * @typedef {{ok: true, value: T, status: number, headers: {get(name: string): string | null}}
 *   | {ok: false, error: ErrorCode, status?: number, code?: unknown, body?: any, retryAfter?: number | undefined}} Reply
 *   status: bloop's HTTP answer, if any; `body`: the failure's parsed JSON, if it had one
 */

/**
 * The table of codes loads on the first failure, not with the page: a read that works never needs it.
 * @param {unknown} code
 * @param {object} [extra] another page's own table of codes (the account pages': errors-app.js)
 * @returns {Promise<boolean>} rejects when the table did not load (offline), which the caller reports as such
 */
const isErrorCode = async (code, extra) =>
  typeof code === "string" &&
  (Object.hasOwn(extra ?? {}, code) || Object.hasOwn((await import("../shared/errors.js")).ERRORS, code));

/**
 * @param {{fetch?: typeof fetch, extra?: object}} [deps]
 */
export function createApi(deps = {}) {
  const doFetch = deps.fetch ?? ((/** @type {Parameters<typeof fetch>} */ ...args) => globalThis.fetch(...args));

  /**
   * A 304 answers a conditional read (an `If-None-Match` header) as `{ok: true, status: 304, value: null}`: nothing
   * changed.
   * @param {"GET" | "HEAD" | "POST" | "PUT" | "PATCH" | "DELETE"} method
   * @param {string} path
   * @param {{auth?: string | null | undefined, body?: unknown, headers?: Record<string, string>, keepalive?: boolean,
   *   timeout?: boolean | number, signal?: AbortSignal, as?: "json" | "blob", file?: boolean,
   *   onProgress?: (fraction: number | null) => void}} [options]
   *   `timeout`: true for FETCH_TIMEOUT_MS, or the milliseconds (true counts as 1). `as: "blob"`: the value is the
   *   body's bytes, read with `onProgress` (the fraction, null while the length is unknown). `file`: a capability link
   *   on the file origin (no cookies, no referrer, no X-Bloop marker).
   * @returns {Promise<Reply<any>>}
   */
  async function call(method, path, options = {}) {
    /** @type {Record<string, string>} */
    const headers = { ...(options.as === "blob" ? {} : { Accept: "application/json" }), ...options.headers };
    if (options.auth) headers.Authorization = `Bearer ${options.auth}`;
    /** @type {RequestInit} */
    const init = {
      method,
      headers,
      cache: "no-store",
      credentials: "same-origin",
      keepalive: !!options.keepalive,
    };
    if (options.file) {
      init.credentials = "omit";
      init.referrerPolicy = "no-referrer";
    }
    // Writes wait (a slow approve lands), bar the remote's. No AbortSignal.timeout (Safari 15.4).
    const stop = new AbortController();
    if (options.signal?.aborted) stop.abort();
    else options.signal?.addEventListener("abort", () => stop.abort(), { once: true });
    let timer;
    const reads = method === "GET" || method === "HEAD";
    if (reads || options.timeout) {
      timer = setTimeout(() => stop.abort(), typeof options.timeout === "number" ? options.timeout : FETCH_TIMEOUT_MS);
    }
    init.signal = stop.signal;
    if (!reads) {
      headers["Content-Type"] = "application/json";
      init.body = JSON.stringify(options.body ?? {});
    }
    let res;
    let body = null;
    try {
      res = await doFetch(path, init);
      if (options.as === "blob" && res.ok)
        body = options.onProgress
          ? await (await import("./read-all.js")).readAll(res, options.onProgress)
          : await res.blob();
      else body = JSON.parse((await res.text()) || "{}");
    } catch {
      // No answer, or one that is not JSON (body stays null)
      if (!res) return { ok: false, error: "offline" };
    } finally {
      clearTimeout(timer);
    }
    if (res.status === 304) return { ok: true, value: null, status: 304, headers: res.headers };
    // A 200 that is not ours (no marker, or not JSON) is a filter's block page: the network, not bloop (REL-03).
    if (res.ok)
      return body === null || (!options.file && res.headers.get("X-Bloop") !== "1")
        ? { ok: false, error: "network_blocked" }
        : { ok: true, value: body, status: res.status, headers: res.headers };
    const code = body?.code;
    // Retry-After in whole seconds (an HTTP date is not honored).
    const after = Number(res.headers.get("Retry-After"));
    const known = await isErrorCode(code, deps.extra).catch(() => null);
    if (known === null) return { ok: false, error: "offline" };
    const error = known
      ? /** @type {ErrorCode} */ (code)
      : res.status >= 500 || body === null
        ? "service_down"
        : "bad_request";
    // The library's own codes are not in ERRORS: their pages read `code`.
    return { ok: false, error, status: res.status, code, body, retryAfter: after || undefined };
  }

  return {
    call,
    /** @param {string} path @param {string | null} [auth] */
    get: (path, auth) => call("GET", path, { auth }),
    /** @param {string} path @param {unknown} [body] @param {string | null} [auth] @param {boolean} [timeout] */
    post: (path, body, auth, timeout = false) => call("POST", path, { body, auth, timeout }),
    /** A POST that outlives the page. @param {string} path @param {string | null} [auth] */
    leave: (path, auth) => call("POST", path, { auth, keepalive: true }),
  };
}

/** @typedef {ReturnType<typeof createApi>} Api */
