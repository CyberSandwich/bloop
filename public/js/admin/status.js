// The Status tab: the launch state, every switch's value in force, and the tripped breakers with their one reset.
import { action, card, chip, note, redraw, row } from "../auth/cards.js";
import { ADMIN as T } from "../core/copy-admin.js";
import { el } from "../core/ui.js";
import { dateLabel } from "../shared/date.js";
import { change, fault, read, titleOf } from "./kit.js";

/** A name and its value. @param {string} name @param {string} value @param {"mint" | "rose" | ""} tone @param {string} [line] */
const fact = (name, value, tone, line) => row({ name, line, end: [chip(value, tone)] });

/** @param {HTMLElement} host @returns {Promise<unknown>} */
export async function mount(host) {
  const res = await read("/api/admin/status");
  if (!res.ok) return fault(host, res, () => mount(host), T.status);
  const s = res.value;
  const done = Object.values(s.gates).filter(Boolean).length;
  const all = Object.keys(s.gates).length;
  const open = s.mode === "open";
  const reset = async () => {
    const ok = await change({
      title: T.breakersAsk,
      line: T.breakersLine,
      action: T.breakersReset,
      path: "/api/admin/breakers/reset",
      done: T.breakersDone,
    });
    if (ok) await mount(host);
  };
  const breakers = () => {
    if (s.trips === null) return [note(T.breakersUnknown)];
    if (s.trips.length === 0) return [note(T.breakersNone)];
    return [
      ...s.trips.map((/** @type {any} */ t) =>
        row({
          name: titleOf(t.switch),
          line: T.since(dateLabel(t.trippedAt)),
          chips: [chip(titleOf(t.value), "rose")],
          detail: t.reason,
        }),
      ),
      el("div", { class: "actions" }, [action(T.breakersReset, "admin-breakers-reset", reset, "secondary")]),
    ];
  };
  redraw(host, [
    card("s-launch", T.launch, [
      ...(s.restoreHeld ? [fact(T.restoreHeld, T.yes, "rose", T.restoreHeldLine)] : []),
      fact(T.mode, open ? T.modeOpen : T.modePreview, open ? "mint" : ""),
      fact(T.lockout, s.lockout ? T.on : T.off, s.lockout ? "rose" : "mint"),
      fact(T.ready, s.launchReady ? T.yes : T.no, s.launchReady ? "mint" : ""),
      fact(T.gates, done === all ? T.yes : T.no, done === all ? "mint" : "", T.checksDone(done, all)),
    ]),
    card(
      "s-switches",
      T.switches,
      s.switches.map((/** @type {any} */ sw) =>
        fact(titleOf(sw.name), titleOf(sw.value), sw.value === sw.values[0] ? "mint" : ""),
      ),
    ),
    card("s-breakers", T.breakers, breakers()),
  ]);
}
