// The room PC in a session (loaded with the first one): it stays awake, and five minutes before the session ends by
// itself it says so once, small, by the clock. The phone has the button that adds time (phone/soon.js), while there is
// time to add.
/** @import {ScreenView} from "../../src/shared/protocol.ts" */
import { keepAwake } from "./core/awake.js";
import { moreMinutes } from "./core/more-time.js";
import { toast } from "./core/toast.js";
import { clockLabel } from "./shared/date.js";
import { IN_SESSION } from "./shared/session.js";
import { MINUTE_MS } from "./shared/units.js";

const NOTICE_MS = 5 * MINUTE_MS;
const STANDS_MS = 15_000;
const awake = keepAwake(navigator.wakeLock, document);
/** @type {ReturnType<typeof setTimeout> | undefined} */
let timer;

/** Told of every view. A session that opens inside its last five minutes was set so, and gets no notice. @param {ScreenView} view @param {number} skew the server's clock over this one's */
export function watch(view, skew) {
  const on = IN_SESSION.includes(view.state);
  awake.hold(on);
  clearTimeout(timer);
  const end = on ? view.endsAt : null;
  const left = end === null ? 0 : end - skew - Date.now();
  if (end === null || left <= NOTICE_MS) return;
  timer = setTimeout(() => {
    // A PC that slept wakes to a timer long due.
    if (end - skew <= Date.now()) return;
    toast({
      title: `Ends at ${clockLabel(end - skew)}`,
      body: moreMinutes(end, view.latestEnd) ? "Your phone can add time" : "",
      tone: "warning",
      ms: STANDS_MS,
    });
  }, left - NOTICE_MS);
}
