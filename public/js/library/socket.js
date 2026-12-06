// The library socket (seam: library), open while the page is visible: progress frames move the row's count in place;
// `first`, `ready`, `failed`, `quota` and `changed` (a write from another device) refetch the list. Until it is open,
// and whenever it drops, the page polls every 10 s; a blocked socket (a campus proxy) shows nothing, since nothing is wrong.
import { wsUrl } from "../core/ui.js";
import { withRow } from "./model.js";
import { load, polling } from "./nav.js";
import { setList } from "./row-view.js";
import { fileRow, state } from "./state.js";

/** Closed by the server for the user's session ending: the next fetch says so, so no reconnect. */
const SESSION_ENDED = 4001;
const RETRY_CAP_MS = 30_000;

export function start() {
  /** @type {WebSocket | null} */
  let ws = null;
  let retries = 0;
  /** @type {ReturnType<typeof setTimeout> | undefined} */
  let timer;

  /** @param {string} id @param {number} done @param {number} total */
  function progress(id, done, total) {
    const list = state.list;
    const row = fileRow(id);
    if (!list || !row || row.derived.state !== "preparing") return;
    if (row.derived.done === done && row.derived.total === total) return;
    setList(withRow(list, { ...row, derived: { ...row.derived, done, total } }));
  }

  /** @param {unknown} data */
  function frame(data) {
    let f;
    try {
      f = JSON.parse(String(data));
    } catch {
      return;
    }
    if (f?.t === "hello" && Array.isArray(f.progress)) {
      for (const p of f.progress) progress(String(p?.id), Number(p?.done), Number(p?.total));
    } else if (f?.t === "progress") {
      progress(String(f.id), Number(f.done), Number(f.total));
    } else if (["first", "ready", "failed", "quota", "changed"].includes(f?.t)) {
      void load(true);
    }
  }

  function connect() {
    if (ws || document.visibilityState !== "visible") return;
    try {
      ws = new WebSocket(wsUrl("/api/library/ws"));
    } catch {
      polling(true);
      return;
    }
    const socket = ws;
    socket.onopen = () => {
      retries = 0;
      polling(false);
    };
    socket.onmessage = (e) => frame(e.data);
    socket.onclose = (e) => {
      if (ws === socket) ws = null;
      if (document.visibilityState !== "visible") return;
      polling(true);
      if (e.code === SESSION_ENDED) return void load(true);
      timer = setTimeout(connect, Math.min(RETRY_CAP_MS, 1000 * 2 ** retries++));
    };
  }

  /** Open while the page is visible, closed while it is hidden: a hidden page costs nothing. */
  function watch() {
    if (document.visibilityState === "visible") return connect();
    clearTimeout(timer);
    const socket = ws;
    ws = null;
    socket?.close(1000);
    polling(false);
  }

  document.addEventListener("visibilitychange", watch);
  return { watch };
}
