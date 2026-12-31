// Live updates for one credential, screen or phone. The credential travels in the
// first frame, never in the URL.
/** @import {ErrorCode} from "../../../src/shared/protocol.ts" */
/** @import {ChannelOptions, SocketLike} from "../types.js" */

import { encodeFrame, FRAME_VERSION } from "../shared/frame.js";
import { MINUTE_MS } from "../shared/units.js";

/** Errors after which the credential is dead and retrying is pointless. */
const FATAL = /** @type {ReadonlySet<ErrorCode>} */ (new Set(["unauthorized", "pairing_invalid", "screen_gone"]));

/** A refused read: dead drops the credential; the rest retry. @param {ErrorCode} code */
export const refusal = (code) =>
  code === "offline" || code === "service_down" ? "offline" : FATAL.has(code) ? "dead" : "retry";

/** Reconnect delays after the 1st, 2nd, ... failure; 30 s from the fifth on. */
const RECONNECT_DELAYS = [1000, 2000, 5000, 10_000];
/** A socket with no first frame by now is abandoned and polling starts at once (a proxy that holds the upgrade). */
const CONNECT_TIMEOUT_MS = 4000;
/** Once the socket is found blocked, it is tried again this often while polling carries the page. */
const BLOCKED_PROBE_MS = MINUTE_MS;

/**
 * Half to all of a step, so screens that lost their sockets together (a deploy) do not return in the same second.
 * @param {number} ms
 */
const jitter = (ms) => (0.5 + Math.random() / 2) * ms;

/** The wait after the `n`th failure in a row (1 for the first), spread by `jitter`. @param {number} n */
export const retryIn = (n) => jitter(RECONNECT_DELAYS[n - 1] ?? 30_000);

/** The close code of a full room (do/crowd.ts): one of our own, which no proxy or restart sends. */
const FULL = 4013;

/** The tab's memory that its network swallows the socket; not a `bloop.` key, so a session's end keeps it. */
const BLOCKED_KEY = "ws";

/** @typedef {{t: string, [key: string]: unknown}} Frame */

/** @param {ChannelOptions} o */
export function openChannel(o) {
  let closed = false;
  let failures = 0;
  let live = false;
  /** @type {SocketLike | null} */
  let socket = null;
  /** The socket that has said its hello: the server takes one from each. @type {SocketLike | null} */
  let greeted = null;
  /** What a hello says beside the credential. @type {{fo?: "main"}} */
  let extra = {};
  /** @type {ReturnType<typeof setTimeout> | null} */
  let retryTimer = null;
  /** @type {ReturnType<typeof setTimeout> | null} */
  let connectTimer = null;
  /** The ping rule, loaded when a socket opens. @type {ReturnType<typeof import("./health.js").watch> | null} */
  let health = null;
  /** Connect timeouts in a row with no socket ever opening. */
  let timeouts = 0;
  let lastHeard = 0;
  /** State frames seen: a read older than a push is stale. */
  let pushed = 0;
  const hidden = () => /** @type {any} */ (globalThis).document.hidden;
  /** The tab's blocked flag: read with no argument, set or cleared with one. @param {boolean} [set] */
  const flag = (set) => {
    try {
      if (set === undefined) return sessionStorage.getItem(BLOCKED_KEY) === "blocked";
      if (set) sessionStorage.setItem(BLOCKED_KEY, "blocked");
      else sessionStorage.removeItem(BLOCKED_KEY);
    } catch {
      // storage blocked: the next screen probes first
    }
    return false;
  };

  const clear = () => {
    for (const t of [retryTimer, connectTimer]) if (t) clearTimeout(t);
    health?.stop();
    retryTimer = connectTimer = health = null;
  };

  /** The polling fallback loads the first time it is needed. @type {Promise<ReturnType<typeof import("./poll.js").createPoller>> | null} */
  let poller = null;
  const poll = () =>
    (poller ??= import("./poll.js").then((m) =>
      m.createPoller({
        api: o.api,
        // Read at each poll: a player's own address and pace are known once the first view is here (join/live.js).
        get path() {
          return o.statePath;
        },
        auth: o.credential,
        get every() {
          return o.pollMs;
        },
        hidden,
        active: () => !closed && !live,
        fatal: (code) => FATAL.has(code) && refused(code),
        onView: o.onView,
        onLink: o.onLink,
      }),
    ));
  /** Polls now; one loop at a time. */
  const startPolling = () => {
    if (closed || live) return;
    poll().then(
      (p) => !closed && !live && p.start(),
      () => {
        // The network went before the polling was ever loaded: that is offline too, and the next failure asks again.
        poller = null;
        if (!closed && !live) o.onLink("offline");
      },
    );
  };
  const stopPolling = () => void poller?.then((p) => p.stop());

  /** @param {boolean} [full] the server is full, and this socket was the one to give way: polling carries the page */
  function lost(full) {
    if (closed) return;
    live = false;
    clear();
    socket = null;
    failures += 1;
    // Three failed reconnects in a row start the polling fallback.
    if (full || failures >= 3) startPolling();
    const first = o.spread && failures === 1 ? Math.random() * o.spread : retryIn(failures);
    retryTimer = setTimeout(connect, full || flag() ? jitter(BLOCKED_PROBE_MS) : first);
  }

  function connect() {
    retryTimer = null;
    if (closed || socket) return;
    const ws = o.connect(o.url);
    socket = ws;
    let opened = false;
    ws.onopen = () => {
      opened = true;
      lastHeard = Date.now();
      ws.send(encodeFrame({ t: "hello", [o.helloKey]: o.credential, ...extra }));
      greeted = ws;
      void import("./health.js").then((m) => {
        if (socket !== ws) return;
        health = m.watch({
          ws,
          heard: () => lastHeard,
          hidden,
          drop,
          replace,
        });
      });
    };
    ws.onmessage = (e) => {
      lastHeard = Date.now();
      /** @type {any} */
      let frame;
      try {
        frame = JSON.parse(String(e.data));
      } catch {
        return;
      }
      if (frame?.v !== FRAME_VERSION || frame.t === "pong") return;
      // Also the answer to a hello that came late, over a session that runs on: a read decides, while the socket retries.
      // Before the block below: a refusal is no connection, so the retries keep their growing wait.
      if (frame.t === "error" && frame.code === "unauthorized") {
        drop(ws);
        return startPolling();
      }
      if (!live) {
        live = true;
        failures = 0;
        timeouts = 0;
        if (connectTimer) clearTimeout(connectTimer);
        connectTimer = null;
        flag(false);
        stopPolling();
        o.onLink("ok");
      }
      if (frame.t === "state") {
        pushed += 1;
        o.onView(frame.view);
      } else if (frame.t === "error") refused(frame.code);
      else o.onFrame?.(frame);
    };
    ws.onerror = () => drop(ws);
    ws.onclose = (e) => drop(ws, e?.code === FULL);
    // A proxy that holds the upgrade (or the first frame) fires neither close nor error: poll now, retry the socket.
    // Two in a row with the socket never opening say the network swallows it, which the tab remembers.
    connectTimer = setTimeout(() => {
      connectTimer = null;
      if (socket !== ws || live) return;
      if (!opened) timeouts += 1;
      if (timeouts >= 2) flag(true);
      startPolling();
      drop(ws);
    }, CONNECT_TIMEOUT_MS);
  }

  /** The one way a socket is given up: no handler of it fires again, and the channel retries or polls. @param {SocketLike} ws @param {boolean} [full] */
  function drop(ws, full) {
    if (socket !== ws) return;
    shut(ws);
    lost(full);
  }

  /** Drops it and connects again now. @param {SocketLike} ws */
  function replace(ws) {
    drop(ws);
    nudge();
  }

  /** @param {SocketLike} ws */
  function shut(ws) {
    ws.onclose = ws.onerror = ws.onmessage = ws.onopen = null;
    ws.close();
  }

  /** Tells the page; a dead credential stops the channel first. @param {ErrorCode} code */
  function refused(code) {
    if (FATAL.has(code)) stop();
    o.onError(code);
    return true;
  }

  function stop() {
    closed = true;
    clear();
    if (socket) shut(socket);
    socket = null;
  }

  // A tab that already found its socket blocked polls from the first second and tries the socket once a minute.
  if (flag()) {
    startPolling();
    retryTimer = setTimeout(connect, jitter(BLOCKED_PROBE_MS));
  } else connect();

  return {
    /** @param {Frame} frame */
    send(frame) {
      if (live && socket) socket.send(encodeFrame(frame));
      return live;
    },
    refresh,
    /** The socket carries the page; else it polls. */
    live: () => live,
    /** Every hello from now on says this too; a socket that has said its own is replaced. @param {typeof extra} more */
    rehello(more) {
      extra = more;
      if (socket && socket === greeted) replace(socket);
    },
    /**
     * The tab is visible again, or the network is back or another. A live socket is pinged, to be replaced if nothing
     * answers; one that is down reconnects, and its hello carries the state (no read), or, polling, the next poll comes now.
     */
    wake() {
      if (live) return health?.probe();
      nudge();
      void poller?.then((p) => p.soon());
    },
    stop,
  };

  /** Retry now: a socket that is down does not wait out its delay. */
  function nudge() {
    if (closed || live) return;
    if (retryTimer) clearTimeout(retryTimer);
    retryTimer = null;
    connect();
  }

  /** Fetch the state once, whatever the socket says. */
  async function refresh() {
    const at = pushed;
    const res = await o.api.get(o.statePath, o.credential);
    if (res.ok && !closed && at === pushed) o.onView(res.value);
    return res.ok;
  }
}
