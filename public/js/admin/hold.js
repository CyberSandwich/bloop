// Hold, and the end of a hold, for a report's person or a member: copies kept as evidence whatever happens to the files
// (src/worker/library/hold.ts).
import { chip } from "../auth/cards.js";
import { ADMIN as T } from "../core/copy-admin.js";
import { dateLabel } from "../shared/date.js";
import { DAY_MS } from "../shared/units.js";
import { change } from "./kit.js";

/** A hold this long names its year. */
const YEAR_SHOWN_MS = 180 * DAY_MS;
/** The chip of a hold in force. @param {number | null | undefined} until */
export const heldChip = (until) =>
  !!until && chip(T.held(dateLabel(until, { year: until - Date.now() > YEAR_SHOWN_MS })));

/**
 * Both stand while a hold is in force: a report can have its one file held already, and the person's others not. A filing with
 * the NCA keeps its copies, so it has no way to end them, and a child abuse report is decided first. A report that names no file has nothing to hold, but one of a
 * whole public page can have a hold to end.
 * @param {"members" | "reports"} kind @param {any} r the row @param {() => Promise<unknown>} again
 * @returns {import("../auth/cards.js").Act[]} for the row's menu
 */
export function holdWork(kind, r, again) {
  const path = `/api/admin/${kind}/${encodeURIComponent(r.id)}`;
  const hold = async () => {
    const done = await change({
      title: r.guestFile ? T.holdGuestAsk : T.holdAsk,
      line: r.guestFile ? T.holdGuestLine : kind === "reports" ? T.holdReportLine : T.holdLine,
      action: T.hold,
      path: `${path}/hold`,
      send: holdAll,
      fails: { bad_request: T.holdNone },
      done: (value) => T.holdDone(value.held, value.missing),
    });
    if (done) await again();
  };
  const release = async () => {
    const done = await change({
      title: T.releaseAsk,
      line: T.releaseLine,
      action: T.release,
      rose: true,
      path: `${path}/release`,
      // What a child-safety report or a filing keeps is not a member's to end.
      fails: { forbidden: kind === "members" ? T.releaseReport : T.releaseLaw },
      done: (value) => (value.heldUntil ? T.releaseSome : T.releaseDone),
    });
    if (done) await again();
  };
  // `hasFile` is false for a guest file, which can be held but not disabled.
  const undecided = r.status === "open" && r.category === "child_safety";
  const names = kind === "members" || r.hasFile || r.guestFile;
  return [
    ...(names && !(r.guestFile && r.heldUntil)
      ? [{ label: T.hold, feature: "admin-hold", icon: "copy", run: hold }]
      : []),
    ...(r.heldUntil && !r.ncaFiled && !undecided
      ? [{ label: T.release, feature: "admin-release", icon: "circle-x", danger: true, run: release }]
      : []),
  ];
}

/**
 * A call copies a few files: the same call again until none is left, and never on when one adds nothing.
 * @type {NonNullable<Parameters<typeof change>[0]["send"]>}
 */
async function holdAll(call) {
  let res = await call();
  while (res.ok && res.value.more) {
    const before = res.value.held;
    res = await call();
    if (res.ok && res.value.more && res.value.held <= before) return { ...res, ok: false, error: "service_down" };
  }
  return res.ok && res.value.held === 0 ? { ...res, ok: false, error: "bad_request" } : res;
}
