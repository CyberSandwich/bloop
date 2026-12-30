// The phone's last five minutes (phone/actions.js, loaded then): one toast says when the session ends, and one tap on it
// adds time. It stands until it is tapped or the end moves.
/** @import {PhoneView} from "../../../src/shared/protocol.ts" */
/** @import {PhonePage} from "../types.js" */
/** @import {Toast} from "../core/toast.js" */
import { refused } from "../core/lazy.js";
import { moreMinutes } from "../core/more-time.js";
import { toast, untoast } from "../core/toast.js";
import { clockLabel } from "../shared/date.js";
import { IN_SESSION } from "../shared/session.js";
import { api } from "./page.js";

/**
 * @param {PhonePage} c
 * @param {(view: PhoneView) => void} onView
 * @returns {(at: number | null) => void} told each second: the session's end once it is near, else null
 */
export function createSoon(c, onView) {
  /** @type {number | null} */
  let told = null;
  /** @type {Toast | null} */
  let standing = null;
  const clock = (/** @type {number} */ at) => clockLabel(at - c.skew);

  async function add(/** @type {number} */ endsAt, /** @type {number} */ minutes) {
    const left = Math.floor((endsAt - Date.now() - c.skew) / 1000);
    const res = await api.post("/api/session/length", { seconds: left + minutes * 60 }, c.pid);
    if (res.ok) return res.value.v > (c.view?.v ?? -1) && onView(res.value);
    // The toast went with the tap: it comes back with the next second.
    told = null;
    refused("End Time Unchanged")(res.error);
  }

  return (at) => {
    if (at === told) return;
    const last = standing;
    const moved = told !== null;
    told = at;
    standing = null;
    const end = c.view && IN_SESSION.includes(c.view.state) ? c.view.endsAt : null;
    if (at === null) {
      if (last) untoast(last);
      if (moved && end) toast({ title: `Ends at ${clock(end)}`, body: "", tone: "success" });
      return;
    }
    const minutes = moreMinutes(at, c.view?.latestEnd ?? null);
    standing = {
      title: `Ends at ${clock(at)}`,
      body: minutes ? "" : "This is the longest a session runs",
      tone: "warning",
      ms: 0,
      ...(minutes ? { action: { label: `Add ${minutes} Min`, run: () => void add(at, minutes) } } : {}),
      ...(last ? { replaces: last } : {}),
    };
    toast(standing);
  };
}
