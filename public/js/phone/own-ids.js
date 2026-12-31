// Which of a session's items are the member's own, by their ids in the library: the one place that asks. Whoever has none, a
// signed-out phone, a guest or another member, is refused, and the list is then bare (phone/session-list.js).
/** @import {PhoneView} from "../../../src/shared/protocol.ts" */
import { pollDelay } from "../core/poll.js";
import { api, c } from "./page.js";

/** What may answer later; any other refusal stands. */
const LATER = new Set(["rate_limited", "offline", "network_blocked"]);

/** Item ids start again with each session, so what is known goes with its pairing. @param {string | null} pid */
const blank = (pid) => ({
  pid,
  /** @type {Map<string, string>} */
  ids: new Map(),
  /** The items an answer was asked for. @type {Set<string>} */
  asked: new Set(),
  busy: false,
  failures: 0,
});

/** @param {() => void} told an answer came that names some */
export function mountOwnIds(told) {
  let known = blank(null);

  /** @param {typeof known} mine @param {string[]} items */
  async function ask(mine, items) {
    mine.busy = true;
    const res = await api.get("/api/session/own", mine.pid);
    if (mine !== known) return;
    if (!res.ok && LATER.has(res.error)) {
      mine.failures += 1;
      setTimeout(
        () => {
          mine.busy = false;
          if (mine === known) sync(c.view);
        },
        pollDelay(mine.failures, document.hidden, res.retryAfter),
      );
      return;
    }
    Object.assign(mine, { busy: false, failures: 0 });
    for (const id of items) mine.asked.add(id);
    const own = Object.entries(/** @type {Record<string, string>} */ (res.ok ? res.value.own : {}));
    // An item keeps its file for as long as the session runs.
    for (const [item, id] of own) mine.ids.set(item, id);
    if (own.length) told();
    // What was added meanwhile.
    sync(c.view);
  }

  /** Asks once for each item, as it comes. @param {PhoneView | null} v */
  function sync(v) {
    if (c.pid !== known.pid) known = blank(c.pid);
    // A guest's are the files it sent, asked only where the phone has folders to put them in.
    const whose = v?.kind === "owner" || !!c.sessionLibrary;
    if (!v || v.mode !== "live" || !whose || c.account || known.busy) return;
    const items = v.items.map((x) => x.id);
    if (items.some((id) => !known.asked.has(id))) void ask(known, items);
  }

  return {
    sync,
    /** The library's id of a session's item, if it is the member's own. @param {string} item */
    of: (item) => known.ids.get(item),
  };
}
