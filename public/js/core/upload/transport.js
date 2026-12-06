// The wire: calls to bloop with their retries, the connection's outages, and the parts (their URLs, the XHR that sends
// each, the pace and the abort). XMLHttpRequest sends the parts because only it reports upload progress in every phone
// browser. It decides nothing about a file's place in a batch: a refusal or an end goes through `flow`.
/** @import {Answer, PartUrl, Pace, Put, Rec} from "./rec.js" */
/** @import {Deps} from "./deps.js" */
import { MINUTE_MS } from "../../shared/units.js";
import { etaStart } from "./eta.js";
import { END } from "./rec.js";

const MAX_URLS = 8;
const MAX_CONCURRENT = 4;
const FAST_MS = 10_000;
const STALL_MS = 30_000;
const PROBE_MS = 15_000;
// A direct URL is minted again this long before it ends, but never sooner than half its life.
const REMINT_MS = MINUTE_MS;
// Direct URLs are the R2 EU endpoint's, nobody else's.
const DIRECT_HOST = /\.eu\.r2\.cloudflarestorage\.com$/;
const DEFAULT_TTL_MS = 300_000;
const RETRY_MS = [1000, 3000, 9000];
// A Retry-After beyond this is a limit to report, not to wait out; no long timers (a hidden tab throttles them).
const MAX_WAIT_S = 120;
const MAX_429 = 5;
const MAX_REJECTED = 3;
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
  const { pause, park, finishRec, refuse, gone } = flow;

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
  const proxyPath = (r, n) => `${base(r)}/parts/${n}`;

  /** A 429: wait out its Retry-After, or refuse when it asks for too long or comes too often. @param {Rec} r @param {Answer} res @param {number} times 429s so far in this request */
  async function wait429(r, res, times) {
    const wait = res.retryAfter && res.retryAfter > 0 ? res.retryAfter : 5;
    if (wait > MAX_WAIT_S || times > MAX_429) refuse(r, res.body?.code ?? "rate_limited");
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
      if (tries >= RETRY_MS.length) return res.status ? refuse(r, "service_busy") : null;
      await pause(r, backoff(res, RETRY_MS[tries++] ?? 0));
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
  const gaps = (r) => r.plan.flatMap((_, i) => (r.done.has(i + 1) || r.rider?.n === i + 1 ? [] : [i + 1]));

  /**
   * Keeps a part's URL for the next send. A direct URL must be https; a proxy URL is the one path the part has, so
   * what the server sent is checked against it and never used as given.
   * @param {Rec} r @param {unknown} list @param {unknown} ttl
   */
  function keepUrls(r, list, ttl) {
    const at = d.now();
    const life = typeof ttl === "number" && ttl > 0 ? ttl : DEFAULT_TTL_MS;
    for (const item of Array.isArray(list) ? list : []) {
      const n = item?.n;
      if (!Number.isInteger(n) || n < 1 || n > r.plan.length || typeof item.url !== "string") continue;
      if (r.mode === "proxy") {
        if (item.url === proxyPath(r, n))
          r.urls.set(n, { url: item.url, direct: false, expires: Number.POSITIVE_INFINITY });
        continue;
      }
      try {
        // The storage host's, never bloop's or another's: this page's cookies must not ride on a part.
        const { protocol, hostname, username, password } = new URL(item.url);
        if (protocol === "https:" && DIRECT_HOST.test(hostname) && !username && !password)
          r.urls.set(n, { url: item.url, direct: true, expires: at + Math.max(life - REMINT_MS, life / 2) });
      } catch {
        // not a URL: never used
      }
    }
  }

  /** @param {Rec} r @param {number} n @returns {boolean} */
  const fresh = (r, n) => {
    const u = r.urls.get(n);
    return !!u && d.now() < u.expires;
  };

  /** Mints the next batch of up to 8 pending parts, the wanted one first. @param {Rec} r @param {number} n */
  async function mint(r, n) {
    const want = [n];
    for (const m of gaps(r)) if (want.length < MAX_URLS && m !== n && !fresh(r, m) && !r.sending.has(m)) want.push(m);
    const res = await ask(r, () => call("POST", `${base(r)}/urls`, { parts: want }));
    if (res.status !== 200) return failed(r, res);
    keepUrls(r, res.body?.urls, res.body?.ttlMs);
    if (!r.urls.has(n)) refuse(r, "service_down");
  }
  /** @param {Rec} r @param {number} n @returns {Promise<PartUrl>} */
  async function urlFor(r, n) {
    for (;;) {
      if (fresh(r, n)) return /** @type {PartUrl} */ (r.urls.get(n));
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

  /** @param {Rec} r @param {number} n @param {PartUrl} u @param {Blob} blob @returns {Promise<Put>} */
  function put(r, n, u, blob) {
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
      x.open("PUT", u.url);
      // A direct URL is another host and carries its own signature: only bloop's gets a header.
      if (!u.direct) {
        x.setRequestHeader("Content-Type", "application/octet-stream");
        if (guest) x.setRequestHeader("Authorization", `Bearer ${guest.pid}`);
      }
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
          // storage answers XML: only the status and the ETag matter
        }
        end({
          status: x.status,
          etag: x.getResponseHeader("ETag"),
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

  /** A direct part is the server's once it says so. @param {Rec} r @param {number} n @param {string} etag @param {number} bytes */
  async function confirm(r, n, etag, bytes) {
    const res = await ask(r, () => call("POST", `${base(r)}/parts/${n}/done`, { etag, bytes }));
    if (res.status !== 200) return failed(r, res);
    r.done.add(n);
  }

  /** One part to its end: sent, confirmed, or the loop halted. @param {Rec} r @param {number} n */
  async function sendPart(r, n) {
    const [start, end] = /** @type {[number, number]} */ (r.plan[n - 1]);
    let tries = 0;
    let limited = 0;
    let reminted = false;
    for (;;) {
      if (r.stopped) throw END;
      if (r.halted) return;
      const u = await urlFor(r, n);
      if (r.halted) return;
      const began = d.now();
      const res = await put(r, n, u, /** @type {NonNullable<Rec["file"]>} */ (r.file).slice(start, end));
      r.inflight.delete(n);
      if (r.stopped) throw END;
      if (res.aborted) {
        r.halted = true;
        return;
      }
      // A direct part is proven by the ETag the storage host exposes (CORS), a proxied one by bloop's marked JSON;
      // a 2xx without it is the network (a filter's page, or a host that does not answer as ours).
      const ok = res.status >= 200 && res.status < 300;
      const etag = res.etag ?? "";
      const status = ok && !(u.direct ? etag : res.ours) ? 0 : res.status;
      if (ok && status !== 0) {
        if (!u.direct) r.done.add(n);
        // The last part, once every other is done, is confirmed by complete itself.
        else if (n === r.plan.length && r.done.size === n - 1) r.rider = { n, etag, bytes: end - start };
        else await confirm(r, n, etag, end - start);
        if (u.direct) r.rejected = 0;
        r.pace = nextConcurrency(r.pace, { ok: true, ms: d.now() - began });
        bump(r);
        return;
      }
      bump(r);
      if (status === 404 || status === 410) {
        if (!u.direct) return gone(r);
        // A storage host's 404 is not bloop's word that the upload is gone: bloop is asked, which ends it if so.
        await sync(r);
        r.urls.delete(n);
      }
      if (status === 429) {
        await wait429(r, res, ++limited);
        continue;
      }
      if (!reminted && u.direct && (status === 403 || (status === 0 && d.now() >= u.expires))) {
        // An expired or badly signed URL is minted again once, and is not a failure.
        reminted = true;
        r.urls.delete(n);
        continue;
      }
      // bloop's own answer to a part is final; a storage host's 4xx is retried a few times, then it is refused.
      if (
        (status >= 400 && status < 500 && (!u.direct || ++r.rejected > MAX_REJECTED)) ||
        (status >= 500 && isFinal(res))
      )
        return refuse(r, codeOf(res));
      r.pace = nextConcurrency(r.pace, { ok: false, ms: 0 });
      if (tries >= RETRY_MS.length) {
        // The network is out (wait for it), or the service keeps failing (a refusal).
        if (status >= 500) refuse(r, "service_busy");
        r.halted = true;
        return;
      }
      await pause(r, backoff(res, RETRY_MS[tries++] ?? 0));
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
        await new Promise((resolve) => d.setTimeout(() => resolve(undefined), RETRY_MS[0] ?? 0));
      }
    },
  };
}
