// The gallery's network boundary: what the pages call (fetch for /api/*, WebSocket) answers from a state's fixture, so the
// real page modules run unchanged. Anything that is not /api/* (images, video, lazy modules) goes to the real network.

/** The tab's mark: the state asked for. states.js sets it, stage.js reads it, and each page's one dev line tests it. */
export const MARK = "bloop.gallery";

/** A route answers with one of these. */
export const ok = (/** @type {unknown} */ body, /** @type {Record<string, string>} */ headers = {}) => ({
  status: 200,
  body,
  headers,
});
export const refuse = (/** @type {string} */ code, status = 400, /** @type {unknown} */ extra = {}) => ({
  status,
  body: { code, ...(extra && typeof extra === "object" ? extra : {}) },
  headers: {},
});
/** No answer at all: the fetch rejects, as offline does. */
export const OFFLINE = Symbol("offline");
/** The request never settles: a page stuck loading. */
export const HANG = Symbol("hang");

/**
 * @typedef {ReturnType<typeof ok> | typeof OFFLINE | typeof HANG} Reply
 * @typedef {{api?: Record<string, (body: any, query: URLSearchParams) => Reply | Promise<Reply>>,
 *   frames?: (url: string) => object[], session?: Record<string, string>, local?: Record<string, string>}} Wiring
 */

const HOLD_MS = 3000;

/**
 * @param {{fetch: typeof fetch, setTimeout: typeof setTimeout, location: Location, sessionStorage: Storage,
 *   localStorage: Storage, WebSocket: unknown}} win
 * @param {Wiring} wiring
 * @param {typeof fetch} [realFetch]
 */
export function installStubs(win, wiring, realFetch = win.fetch.bind(win)) {
  try {
    for (const [area, seed] of [
      [win.sessionStorage, wiring.session],
      [win.localStorage, wiring.local],
    ]) {
      area.clear();
      for (const [key, value] of Object.entries(seed ?? {})) area.setItem(key, value);
    }
  } catch {
    // storage blocked: the page runs on memory alone, as it does for a visitor
  }

  // A still stays still: a timer of this length or more (a code's rotation, an error's recovery, Session Ended's return,
  // a poll, a toast's dismissal) never fires, so the state shown is the state asked for.
  const timer = win.setTimeout.bind(win);
  win.setTimeout = /** @type {typeof setTimeout} */ (
    (/** @type {TimerHandler} */ fn, /** @type {number | undefined} */ ms, /** @type {any[]} */ ...args) =>
      (ms ?? 0) >= HOLD_MS ? 0 : timer(fn, ms, ...args)
  );

  win.fetch = /** @type {typeof fetch} */ (
    async (input, init = {}) => {
      const url = new URL(
        typeof input === "string" ? input : "url" in input ? input.url : String(input),
        win.location.href,
      );
      if (!url.pathname.startsWith("/api/")) return realFetch(input, init);
      const method = (init.method ?? "GET").toUpperCase();
      const body = typeof init.body === "string" && init.body ? JSON.parse(init.body) : null;
      const route = wiring.api?.[`${method} ${url.pathname}`];
      const reply = route ? await route(body, url.searchParams) : refuse("bad_request", 404);
      if (reply === HANG) return new Promise(() => {});
      if (reply === OFFLINE) throw new TypeError("offline");
      return new Response(JSON.stringify(reply.body), {
        status: reply.status,
        headers: {
          "Content-Type": "application/json",
          "X-Bloop": "1",
          ...reply.headers,
        },
      });
    }
  );

  win.WebSocket = class {
    /** @param {string} url */
    constructor(url) {
      this.url = url;
      this.onopen = this.onmessage = this.onclose = this.onerror = null;
      setTimeout(() => this.onopen?.({}), 0);
    }

    /** The first frame (hello) is answered with the state's frames; a ping with a pong. @param {string} data */
    send(data) {
      const t = JSON.parse(data).t;
      const frames = t === "hello" ? (wiring.frames?.(this.url) ?? []) : t === "ping" ? [{ t: "pong" }] : [];
      for (const frame of frames) setTimeout(() => this.onmessage?.({ data: JSON.stringify({ v: 1, ...frame }) }), 0);
    }

    close() {}
  };
}
