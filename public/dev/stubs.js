// The gallery's network boundary: what the pages call (fetch for /api/* and /j/*, WebSocket) answers from a state's fixture,
// so the real page modules run unchanged. Anything else (images, video, lazy modules) goes to the real network.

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
 *   frames?: (url: string) => object[], session?: Record<string, string>, local?: Record<string, string>,
 *   live?: (push: (frame: object) => void) => void, heard?: Record<string, () => object[]>, parts?: "ok" | "hang" | "part"}} Wiring `heard`: the frames that answer one the page sends, by its name; `live`: what is pushed later than the first frames
 */

const HOLD_MS = 3000;
/** The share of a file's bytes a `part` upload sends before it stalls. */
const PART_SENT = 0.42;

/**
 * The dev server compresses a pack and cuts a range of the compressed bytes, which no page decodes: the whole file is read and
 * the bytes asked for are cut here, as the file origin sends them.
 * @param {typeof fetch} realFetch @param {Parameters<typeof fetch>[0]} input @param {RequestInit} init
 */
async function ranged(realFetch, input, init) {
  const headers = new Headers(init.headers);
  const range = /^bytes=(\d+)-(\d+)$/.exec(headers.get("Range") ?? "");
  if (!range) return realFetch(input, init);
  headers.delete("Range");
  const res = await realFetch(input, { ...init, headers });
  const bytes = (await res.blob()).slice(Number(range[1]), Number(range[2]) + 1);
  return new Response(bytes, { status: 206, headers: { "Content-Type": res.headers.get("Content-Type") ?? "" } });
}

/**
 * @param {{fetch: typeof fetch, setTimeout: typeof setTimeout, location: Location, sessionStorage: Storage,
 *   localStorage: Storage, WebSocket: unknown, addEventListener?: typeof addEventListener}} win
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
  // a poll, a toast's dismissal) never fires, so the state shown is the state asked for. Once a person presses anything, what
  // they start runs as it does for real: a toast goes by itself.
  let used = false;
  for (const press of ["pointerdown", "keydown"])
    win.addEventListener?.(
      press,
      (e) => {
        used ||= e.isTrusted;
      },
      true,
    );
  const timer = win.setTimeout.bind(win);
  win.setTimeout = /** @type {typeof setTimeout} */ (
    (/** @type {TimerHandler} */ fn, /** @type {number | undefined} */ ms, /** @type {any[]} */ ...args) =>
      !used && (ms ?? 0) >= HOLD_MS ? 0 : timer(fn, ms, ...args)
  );

  win.fetch = /** @type {typeof fetch} */ (
    async (input, init = {}) => {
      const url = new URL(
        typeof input === "string" ? input : "url" in input ? input.url : String(input),
        win.location.href,
      );
      if (!/^\/(api|j)\//.test(url.pathname)) return ranged(realFetch, input, init);
      const method = (init.method ?? "GET").toUpperCase();
      const body = typeof init.body === "string" && init.body ? JSON.parse(init.body) : null;
      const route = wiring.api?.[`${method} ${url.pathname}`];
      const reply = route ? await route(body, url.searchParams) : refuse("bad_request", 404);
      if (reply === HANG) return new Promise(() => {});
      if (reply === OFFLINE) throw new TypeError("offline");
      // A Blob answers as itself (a picture the page reads by its credential), anything else as JSON.
      return new Response(reply.body instanceof Blob ? reply.body : JSON.stringify(reply.body), {
        status: reply.status,
        headers: {
          "Content-Type": "application/json",
          "X-Bloop": "1",
          ...reply.headers,
        },
      });
    }
  );

  // An upload's parts go by XHR, not fetch: a state that uploads says whether they land or never finish.
  if (wiring.parts) {
    win.XMLHttpRequest = /** @type {any} */ (
      class {
        upload = /** @type {{onprogress?: (e: {loaded: number}) => void}} */ ({});
        status = 0;
        responseText = "{}";
        /** @type {(() => void) | null} */ onload = null;
        /** @type {(() => void) | null} */ onabort = null;
        open() {}
        setRequestHeader() {}
        /** @param {string} name */
        getResponseHeader(name) {
          return name === "X-Bloop" ? "1" : null;
        }
        /** @param {Blob} blob */
        send(blob) {
          if (wiring.parts === "hang") return;
          // Part way: some of the bytes go, then none more, so a ring or a fill holds mid-way.
          if (wiring.parts === "part") {
            setTimeout(() => this.upload.onprogress?.({ loaded: Math.round(blob.size * PART_SENT) }), 0);
            return;
          }
          setTimeout(() => {
            this.upload.onprogress?.({ loaded: blob.size });
            this.status = 200;
            this.onload?.();
          }, 0);
        }
        abort() {
          this.onabort?.();
        }
      }
    );
  }

  win.WebSocket = class {
    /** @param {string} url */
    constructor(url) {
      this.url = url;
      this.onopen = this.onmessage = this.onclose = this.onerror = null;
      setTimeout(() => this.onopen?.({}), 0);
      wiring.live?.((frame) => this.onmessage?.({ data: JSON.stringify({ v: 1, ...frame }) }));
    }

    /** The first frame (hello) is answered with the state's frames; a ping with a pong. @param {string} data */
    send(data) {
      const t = JSON.parse(data).t;
      const frames =
        t === "hello"
          ? (wiring.frames?.(this.url) ?? [])
          : t === "ping"
            ? [{ t: "pong" }]
            : (wiring.heard?.[t]?.() ?? []);
      for (const frame of frames) setTimeout(() => this.onmessage?.({ data: JSON.stringify({ v: 1, ...frame }) }), 0);
    }

    close() {}
  };
}
