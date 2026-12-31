// The Usage tab: the last 7 days beside the 7 before, as counts and times. No money (Spend) and nobody by name (Members).
import { card, note, redraw, row } from "../auth/cards.js";
import { USAGE as T } from "../core/copy-admin.js";
import { dateLabel } from "../shared/date.js";
import { MINUTE_MS } from "../shared/units.js";
import { fault, read, titleOf } from "./kit.js";

/** @typedef {import("zod").infer<typeof import("../../../src/shared/contract/admin.ts").usageWeek>} Week */

const count = (/** @type {number} */ n) => n.toLocaleString("en-US");
const span = (/** @type {number} */ ms) =>
  ms < MINUTE_MS ? `${(ms / 1000).toFixed(1)} s` : `${(ms / MINUTE_MS).toFixed(1)} min`;
const timed = (/** @type {Week["convert"]} */ t) =>
  t.p50Ms === null || t.p90Ms === null ? T.untimed : T.times(span(t.p50Ms), span(t.p90Ms), count(t.n));
const day = (/** @type {number} */ ms) => dateLabel(ms, { timeZone: "UTC" });

/** @param {Week[]} weeks @param {string} name @param {(w: Week) => number} of */
const figure = ([now, before], name, of) =>
  row({ name, line: T.both(count(of(/** @type {Week} */ (now))), count(of(/** @type {Week} */ (before)))) });

/** A row for every name either week has, the last 7 days' order first. @param {Week[]} weeks @param {(w: Week) => {name: string, n: number}[]} of @param {(name: string) => string} label */
function named(weeks, of, label) {
  const names = [...new Set(weeks.flatMap((w) => of(w).map((r) => r.name)))];
  return names.map((name) => figure(weeks, label(name), (w) => of(w).find((r) => r.name === name)?.n ?? 0));
}

/** @param {string} code */
const limitName = (code) => (code === "rate_limited" ? T.minutes : T.limit(titleOf(code)));

/** @param {HTMLElement} host @returns {Promise<unknown>} */
export async function mount(host) {
  const res = await read("/api/admin/usage");
  if (!res.ok) return fault(host, res, () => mount(host), T.usage);
  const weeks = /** @type {Week[]} */ (res.value.weeks);
  const [now, before] = /** @type {[Week, Week]} */ (weeks);
  const active = [now, before].flatMap((w) => [count(w.activeWeek.members), day(w.activeWeek.from)]);
  const times = (/** @type {string} */ name, /** @type {"scanToOpen" | "convert"} */ key) =>
    row({ name, line: T.both(timed(now[key]), timed(before[key])) });
  const blocked = [
    ...named(weeks, (w) => w.limits, limitName),
    ...named(
      weeks,
      (w) => w.conversionsFailed,
      (why) => T.failed(why ? titleOf(why) : T.unknown),
    ),
  ];
  redraw(host, [
    card("p-use", T.use, [
      note(T.about),
      figure(weeks, T.member, (w) => w.sessions.member),
      figure(weeks, T.guest, (w) => w.sessions.guest),
      row({ name: T.active, line: T.activeLine(active) }),
    ]),
    card("p-through", T.through, [
      figure(weeks, T.codes, (w) => w.codesShown),
      figure(weeks, T.connected, (w) => w.connected),
      figure(weeks, T.presented, (w) => w.presented),
      figure(weeks, T.opened, (w) => w.opened),
      ...named(
        weeks,
        (w) => w.notOpened,
        (why) => T.notOpened(why ? titleOf(why) : T.unknown),
      ),
      times(T.scan, "scanToOpen"),
    ]),
    card(
      "p-bring",
      T.bring,
      Object.entries(T.kinds).map(([kind, name]) =>
        figure(weeks, name, (w) => w.files[/** @type {keyof Week["files"]} */ (kind)]),
      ),
    ),
    card("p-way", T.way, [...(blocked.length ? blocked : [note(T.none)]), times(T.convert, "convert")]),
  ]);
}
