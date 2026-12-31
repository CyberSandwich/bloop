// The one fetch wrapper: Bearer credentials in a header, JSON bodies, errors as ErrorCode.
// The browser adds Origin and Sec-Fetch-Site; every write declares application/json, which is what
// the Worker's CSRF check (PAIR-06) looks for.
/** @import {AnswerOf, BodyOf, ErrorCode} from "../../../src/shared/protocol.ts" */

/** A request with no answer by now counts as offline. Here, not in timing.js, which most pages would load for it alone. */
const FETCH_TIMEOUT_MS = 10_000;

/**
 * @template T
 * @typedef {{ok: true, value: T, status: number, headers: {get(name: string): string | null}}
 *   | {ok: false, error: ErrorCode, status?: number, code?: unknown, body?: any, retryAfter?: number | undefined, away?: boolean}} Reply
 *   status: bloop's HTTP answer, if any; `body`: the failure's parsed JSON, if it had one; `away`: the person put its proof away (auth/again.js)
 */

/**
 * The table of codes loads on the first failure, not with the page: a read that works never needs it.
 * @param {unknown} code
 * @param {Extra} [extra]
 * @returns {Promise<boolean>} rejects when a table did not load
 */
const isErrorCode = async (code, extra) =>
  typeof code === "string" &&
  (Object.hasOwn((typeof extra === "function" ? await extra() : extra) ?? {}, code) ||
    Object.hasOwn((await import("../shared/errors.js")).ERRORS, code));

/**
 * `answer`, once set, is asked before the server by every api of the page, and answers null for what is the server's: the
 * library of a phone that has none there (phone/session-library.js).
 * @type {{answer?: ((path: string, init: RequestInit) => Promise<Response> | null) | undefined}}
 */
export const here = {};

/**
 * @typedef {object | (() => Promise<object>)} Extra another page's own table of codes, or what loads it
 * @param {{fetch?: typeof fetch, extra?: Extra}} [deps]
 */
export function createApi(deps = {}) {
  const doFetch =
    deps.fetch ??
    ((/** @type {[path: string, init: RequestInit]} */ ...args) => here.answer?.(...args) ?? fetch(...args));

  /**
   * A 304 answers a conditional read (an `If-None-Match` header) as `{ok: true, status: 304, value: null}`: nothing
   * changed.
   * @template {"GET" | "HEAD" | "POST" | "PUT" | "PATCH" | "DELETE"} M
   * @template {string} P a path written out takes its body and answer from the contract (src/shared/contract/)
   * @param {M} method
   * @param {P} path
   * @param {{auth?: string | null | undefined, body?: BodyOf<M, P> | undefined, headers?: Record<string, string>, keepalive?: boolean,
   *   timeout?: boolean | number, signal?: AbortSignal, as?: "json" | "blob", file?: boolean,
   *   onProgress?: (fraction: number | null) => void}} [options]
   *   `timeout`: true for FETCH_TIMEOUT_MS, or the milliseconds (true counts as 1). `as: "blob"`: the value is the
   *   body's bytes, read with `onProgress` (the fraction, null while the length is unknown). `file`: a capability link
   *   on the file origin (no cookies, no referrer, no X-Bloop marker).
   * @returns {Promise<Reply<AnswerOf<M, P>>>}
   */
  async function call(method, path, options = {}) {
    /** @type {Record<string, string>} */
    const headers = { ...(options.as !== "blob" && { Accept: "application/json" }), ...options.headers };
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
    // Writes wait (a slow approve lands), bar the remote's and an End. No AbortSignal.timeout (Safari 15.4).
    const stop = new AbortController();
    if (options.signal?.aborted) stop.abort();
    else options.signal?.addEventListener("abort", () => stop.abort());
    let timer;
    const reads = method === "GET" || method === "HEAD";
    if (reads || options.timeout) {
      timer = setTimeout(
        () => stop.abort(),
        /** @type {number} */ (options.timeout) > 1 ? /** @type {number} */ (options.timeout) : FETCH_TIMEOUT_MS,
      );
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
    if (res.status === 304) return { ok: true, value: /** @type {any} */ (null), status: 304, headers: res.headers };
    // A 200 that is not ours (no marker, or not JSON) is a filter's block page: the network, not bloop (REL-03).
    if (res.ok)
      return body === null || (!options.file && res.headers.get("X-Bloop") !== "1")
        ? { ok: false, error: "network_blocked" }
        : { ok: true, value: body, status: res.status, headers: res.headers };
    const code = body?.code;
    // With no table (a deploy replaced it, or the network went) the server's own code stands: a sign-in refusal must read as one.
    const error = (await isErrorCode(code, deps.extra).catch(() => true))
      ? /** @type {ErrorCode} */ (code)
      : res.status >= 500 || body === null
        ? "service_down"
        : "bad_request";
    return {
      ok: false,
      error,
      status: res.status,
      // The library's own codes are not in ERRORS: their pages read `code`.
      code,
      body,
      // In whole seconds (an HTTP date is not honored).
      retryAfter: +(/** @type {string} */ (res.headers.get("Retry-After"))) || undefined,
    };
  }

  return {
    call,
    /** @template {string} P @param {P} path @param {string | null} [auth] */
    get: (path, auth) => call("GET", path, { auth }),
    /** @template {string} P @param {P} path @param {BodyOf<"POST", P>} [body] @param {string | null} [auth] @param {boolean | number} [timeout] as `call`'s */
    post: (path, body, auth, timeout = false) => call("POST", path, { body, auth, timeout }),
    /** A POST that outlives the page. @param {string} path @param {string | null} [auth] */
    leave: (path, auth) => call("POST", path, { auth, keepalive: true }),
  };
}

/** @typedef {ReturnType<typeof createApi>} Api */
