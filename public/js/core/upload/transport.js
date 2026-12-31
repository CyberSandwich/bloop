// The wire: calls to bloop with their retries, the connection's outages, and the parts (their URLs, the XHR that sends
// each, the pace and the abort). XMLHttpRequest sends the parts because only it reports upload progress in every phone
// browser. It decides nothing about a file's place in a batch: a refusal or an end goes through `flow`.
/** @import {Answer, Pace, Put, Rec} from "./rec.js" */
/** @import {Deps} from "./deps.js" */
import { UPLOAD_RETRY_MS } from "../../shared/units.js";
import { etaStart } from "./eta.js";
import { END } from "./rec.js";

const MAX_URLS = 8;
const MAX_CONCURRENT = 4;
const FAST_MS = 10_000;
const STALL_MS = 30_000;
const PROBE_MS = 15_000;
// A Retry-After beyond this is a limit to report, not to wait out; no long timers (a hidden tab throttles them).
const MAX_WAIT_S = 120;
const MAX_429 = 5;
// A request with no answer by then is the network.
const CALL_MS = 30_000;

/** Concurrency starts at 2, gains one (to 4) after 2 parts in a row finish under 10 s, and drops to 1 on a failure. @type {Pace} */
export const PACE = { limit: 2, fast: 0 };

/**
 * @param {Pace} pace
 * @param {{ok: boolean, ms: number}} part the part that just ended
 * @returns {Pace}
 */
function nextConcurrency(pace, part) {
  if (!part.ok) return { limit: 1, fast: 0 };
  const fast = part.ms < FAST_MS ? pace.fast + 1 : 0;
  return fast >= 2 && pace.limit < MAX_CONCURRENT ? { limit: pace.limit + 1, fast: 0 } : { limit: pace.limit, fast };
}

/** @param {string | null | undefined} header @returns {number | undefined} whole seconds (an HTTP date is not honored) */
const seconds = (header) => {
  const n = Number.parseInt(header ?? "", 10);
  return n > 0 ? n : undefined;
};

/** A 5xx is the service failing, unless it names a code of its own (quota_exceeded is a 507): that is the answer. @param {Answer} res */
const isFinal = (res) =>
  typeof res.body?.code === "string" && res.body.code !== "service_busy" && res.body.code !== "internal";
/** @param {Answer} res @param {number} ms @returns {number} ms: the backoff, or the server's Retry-After if longer */
export const backoff = (res, ms) => Math.max(ms, Math.min(res.retryAfter ?? 0, MAX_WAIT_S) * 1000);
/** @param {{body?: any}} res @returns {string} the code an answer carries, or a bad request */
export const codeOf = (res) => (typeof res.body?.code === "string" ? res.body.code : "bad_request");

/**
 * @param {object} args
 * @param {Deps} args.d
 * @param {ReturnType<typeof import("../api.js").createApi>} args.api
 * @param {{pid: string} | null} args.guest the phone's Bearer credential rides on every request to bloop
 * @param {string} args.root the uploads route: the library's, or the guest's stage
 * @param {ReturnType<typeof import("./flow.js").createFlow>} args.flow
 * @param {(r: Rec, state: Rec["state"]) => void} args.set
 * @param {(r: Rec) => void} args.bump the fill moved
 * @param {() => void} args.outageBegan the batch's time left is estimated afresh
 */
export function createTransport({ d, api, guest, root, flow, set, bump, outageBegan }) {
  const { pause, park, finishRec, refuse } = flow;
  // The library keeps a lost upload's place to choose the file again. A phone's row has no such place: it fails with the
  // file still held, so Try Again opens a new upload.
  const gone = guest ? (/** @type {Rec} */ r) => refuse(r, "upload_gone") : flow.gone;

  /**
   * @param {"GET" | "POST" | "DELETE"} method @param {string} path @param {unknown} [body]
   * @param {Record<string, string>} [headers]
   * @param {number} [ms] how long it may take: a half-open connection never answers, and past it the request is the network
   * @returns {Promise<Answer>} status 0 for the network, or for a 2xx that is not bloop's (a filter's page, REL-03)
   */
  async function call(method, path, body, headers = {}, ms = CALL_MS) {
    const res = await api.call(method, path, { body, headers, timeout: ms, auth: guest?.pid });
    if (res.ok) return { status: 200, body: res.value };
    if (!res.status) return { status: 0 };
    return { status: res.status, body: { code: res.code }, ...(res.retryAfter ? { retryAfter: res.retryAfter } : {}) };
  }

  /** @param {string} id @returns {string} */
  const pathOf = (id) => `${root}/${encodeURIComponent(id)}`;
  /** @param {Rec} r @returns {string} */
  const base = (r) => pathOf(/** @type {string} */ (r.uploadId));
  /** @param {Rec} r @param {number} n */
  const partPath = (r, n) => `${base(r)}/parts/${n}`;

  /** A 429: wait out its Retry-After, or refuse when it asks for too long or comes too often. @param {Rec} r @param {Answer} res @param {number} times 429s so far in this request */
  async function wait429(r, res, times) {
    const wait = res.retryAfter && res.retryAfter > 0 ? res.retryAfter : 5;
    // The guests' month is spent: no wait of a day helps.
    if (res.body?.code === "guests_paused") refuse(r, "guests_paused");
    // A long wait is a day's count or share: the row says so, and its code is in NOT_AGAIN.
    if (wait > MAX_WAIT_S) refuse(r, "limit_reached");
    if (times > MAX_429) refuse(r, res.body?.code ?? "rate_limited");
    await pause(r, wait * 1000);
    if (r.stopped) throw END;
  }

  /** Retry after 1, 3 and 9 s on the network or a 5xx; wait out a 429. Null: the network is out; a 5xx that stays is service_busy. @param {Rec} r @param {() => Promise<Answer>} send @param {boolean} [keep] hand back the answer of a file that ended meanwhile */
  async function tryRequest(r, send, keep = false) {
    let tries = 0;
    let limited = 0;
    for (;;) {
      const res = await send();
      if (r.stopped) {
        if (keep) return res;
        throw END;
      }
      if (res.status === 429) {
        await wait429(r, res, ++limited);
        continue;
      }
      if (res.status !== 0 && (res.status < 500 || isFinal(res))) return res;
      if (tries >= UPLOAD_RETRY_MS.length) return res.status ? refuse(r, "service_busy") : null;
      await pause(r, backoff(res, UPLOAD_RETRY_MS[tries++] ?? 0));
      if (r.stopped) throw END;
    }
  }
  /** One request that outlives the network: retried, then waiting until the connection is back, then again. @param {Rec} r @param {() => Promise<Answer>} send @param {boolean} [keep] */
  async function ask(r, send, keep = false) {
    for (;;) {
      const res = await tryRequest(r, send, keep);
      if (res) return res;
      await outage(r);
    }
  }

  /** @param {Rec} r a 4xx that is no answer to the request: its code, or a bad request @param {Answer} res @returns {never} */
  function failed(r, res) {
    if (res.status === 404 || res.status === 410) return gone(r);
    return refuse(r, codeOf(res));
  }

  /** What the server holds: the parts it has. False when it cannot be asked now. @param {Rec} r @returns {Promise<boolean>} */
  async function sync(r) {
    if (!r.uploadId) return true;
    const res = await call("GET", base(r));
    if (r.stopped) throw END;
    if (res.status === 0 || res.status === 429 || res.status >= 500) return false;
    if (res.status !== 200) return failed(r, res);
    if (res.body?.state === "aborted") return gone(r);
    for (const n of Array.isArray(res.body?.done) ? res.body.done : [])
      if (Number.isInteger(n) && n >= 1 && n <= r.plan.length) r.done.add(n);
    return true;
  }

  /** Waiting: until `online`, the page visible again, or a 15 s probe; then what the server holds. @param {Rec} r */
  async function outage(r) {
    if (r.outages++ === 0) {
      r.before = r.state;
      if (r.state !== "checking" && r.state !== "user-paused") set(r, "waiting");
    }
    // The time left counted down while it was out; it is estimated afresh from the next samples.
    outageBegan();
    r.eta = etaStart();
    const out = d.now();
    try {
      do {
        await pause(r, PROBE_MS, true);
        if (r.stopped) throw END;
      } while (!(await sync(r)));
    } finally {
      r.lost += d.now() - out;
      if (--r.outages === 0 && r.state === "waiting") set(r, r.before);
    }
  }

  /** @param {Rec} r @returns {number[]} the parts still to send, in order */
  const gaps = (r) => r.plan.flatMap((_, i) => (r.done.has(i + 1) ? [] : [i + 1]));

  /**
   * Keeps a part's URL for the next send. It is the one path the part has, so what the server sent is checked against
   * it and never used as given.
   * @param {Rec} r @param {unknown} list
   */
  function keepUrls(r, list) {
    for (const item of Array.isArray(list) ? list : []) {
      const n = item?.n;
      if (Number.isInteger(n) && n >= 1 && n <= r.plan.length && item.url === partPath(r, n)) r.urls.set(n, item.url);
    }
  }

  /** Asks for the next batch of up to 8 pending parts' URLs, the wanted one first. @param {Rec} r @param {number} n */
  async function mint(r, n) {
    const want = [n];
    for (const m of gaps(r)) if (want.length < MAX_URLS && m !== n && !r.urls.has(m) && !r.sending.has(m)) want.push(m);
    const res = await ask(r, () => call("POST", `${base(r)}/urls`, { parts: want }));
    if (res.status !== 200) return failed(r, res);
    keepUrls(r, res.body?.urls);
    if (!r.urls.has(n)) refuse(r, "service_down");
  }
  /** @param {Rec} r @param {number} n @returns {Promise<string>} */
  async function urlFor(r, n) {
    for (;;) {
      const url = r.urls.get(n);
      if (url) return url;
      if (r.minting) {
        await r.minting;
        continue;
      }
      r.minting = mint(r, n).finally(() => {
        r.minting = null;
      });
      await r.minting;
    }
  }

  /** @param {Rec} r @param {number} n @param {string} url @param {Blob} blob @returns {Promise<Put>} */
  function put(r, n, url, blob) {
    return new Promise((resolve) => {
      const x = d.xhr();
      /** @type {unknown} */
      let timer = null;
      let stalled = false;
      const arm = () => {
        d.clearTimeout(timer);
        timer = d.setTimeout(() => {
          stalled = true;
          x.abort();
        }, STALL_MS);
      };
      /** @param {Put} out */
      const end = (out) => {
        d.clearTimeout(timer);
        r.xhrs.delete(x);
        resolve(out);
      };
      x.open("PUT", url);
      x.setRequestHeader("Content-Type", "application/octet-stream");
      if (guest) x.setRequestHeader("Authorization", `Bearer ${guest.pid}`);
      x.upload.onprogress = (e) => {
        arm();
        r.inflight.set(n, Math.min(e.loaded, blob.size));
        bump(r);
      };
      x.onerror = () => end({ status: 0 });
      x.onabort = () => end({ status: 0, aborted: !stalled });
      x.onload = () => {
        const retryAfter = seconds(x.getResponseHeader("Retry-After"));
        /** @type {any} */
        let body = null;
        try {
          body = JSON.parse(x.responseText);
        } catch {
          // not bloop's answer: only the status matters
        }
        end({
          status: x.status,
          ours: x.getResponseHeader("X-Bloop") === "1",
          body,
          ...(retryAfter ? { retryAfter } : {}),
        });
      };
      r.xhrs.add(x);
      arm();
      x.send(blob);
    });
  }

  /** One part to its end: stored, or the loop halted. @param {Rec} r @param {number} n */
  async function sendPart(r, n) {
    const [start, end] = /** @type {[number, number]} */ (r.plan[n - 1]);
    let tries = 0;
    let limited = 0;
    for (;;) {
      if (r.stopped) throw END;
      if (r.halted) return;
      const url = await urlFor(r, n);
      if (r.halted) return;
      const began = d.now();
      const res = await put(r, n, url, /** @type {NonNullable<Rec["file"]>} */ (r.file).slice(start, end));
      r.inflight.delete(n);
      if (r.stopped) throw END;
      if (res.aborted) {
        r.halted = true;
        return;
      }
      // A stored part is proven by bloop's mark on the answer; a 2xx without it is the network (a filter's page).
      const ok = res.status >= 200 && res.status < 300;
      const status = ok && !res.ours ? 0 : res.status;
      if (ok && status !== 0) {
        r.done.add(n);
        r.pace = nextConcurrency(r.pace, { ok: true, ms: d.now() - began });
        bump(r);
        return;
      }
      bump(r);
      if (status === 404 || status === 410) return gone(r);
      if (status === 429) {
        await wait429(r, res, ++limited);
        continue;
      }
      if ((status >= 400 && status < 500) || (status >= 500 && isFinal(res))) return refuse(r, codeOf(res));
      r.pace = nextConcurrency(r.pace, { ok: false, ms: 0 });
      if (tries >= UPLOAD_RETRY_MS.length) {
        // The network is out (wait for it), or the service keeps failing (a refusal).
        if (status >= 500) refuse(r, "service_busy");
        r.halted = true;
        return;
      }
      await pause(r, backoff(res, UPLOAD_RETRY_MS[tries++] ?? 0));
    }
  }

  /** @param {Rec} r @param {number[]} todo parts to send, in order */
  function pump(r, todo) {
    const queue = [...todo];
    /** @type {Set<Promise<void>>} */
    const live = new Set();
    return new Promise((resolve) => {
      const next = () => {
        for (;;) {
          const left = queue.length + live.size;
          const room = (left < 2 ? 1 : r.pace.limit) - live.size;
          const n = queue[0];
          if (r.halted || r.stopped || room <= 0 || n === undefined) break;
          queue.shift();
          r.sending.add(n);
          const task = sendPart(r, n).then(
            () => {},
            (e) => {
              // An ended file already has its state; anything else is a bug, shown as the service being down.
              r.halted = true;
              if (e !== END && !r.stopped) {
                finishRec(r, "refused", { error: "internal" });
              }
            },
          );
          const tracked = task.finally(() => {
            r.sending.delete(n);
            live.delete(tracked);
            next();
          });
          live.add(tracked);
        }
        if (!live.size && (r.halted || r.stopped || !queue.length)) resolve(undefined);
      };
      next();
    });
  }

  return {
    call,
    pathOf,
    base,
    ask,
    failed,
    sync,
    outage,
    keepUrls,

    /** Every part the server lacks, until none is left: pumped, and again after a pause or an outage. @param {Rec} r */
    async sendParts(r) {
      set(r, "uploading");
      for (;;) {
        const todo = gaps(r);
        if (!todo.length) return;
        if (r.userPaused) {
          await park(r);
          if (r.stopped) throw END;
          set(r, "uploading");
          r.eta = etaStart();
          // The server may have moved on while the file sat paused.
          if (!(await sync(r))) await outage(r);
          continue;
        }
        r.halted = false;
        const seen = r.pauses;
        await pump(r, todo);
        if (r.stopped) throw END;
        // A Pause (and maybe a Resume) came while the parts drained: the loop reads it again from the top.
        if (r.pauses === seen && r.halted) await outage(r);
      }
    },

    /** Closes an upload on the server: once more after a second if the first try did not get through. @param {string} id */
    async close(id) {
      for (let i = 0; i < 2; i++) {
        const res = await call("DELETE", pathOf(id));
        if (res.status && res.status < 500) return;
        await new Promise((resolve) => d.setTimeout(() => resolve(undefined), UPLOAD_RETRY_MS[0] ?? 0));
      }
    },
  };
}
