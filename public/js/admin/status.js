// The Status tab: the launch state, every switch's value in force, and the tripped breakers with their one reset.
import { action, card, chip, table, when } from "../auth/cards.js";
import { ADMIN as T } from "../core/copy-account.js";
import { textRow } from "../core/rows.js";
import { toast } from "../core/toast.js";
import { change, fault, read, titleOf } from "./kit.js";

/** @param {HTMLElement} host */
export async function mount(host) {
  const res = await read("/api/admin/status");
  if (!res.ok) return fault(host, res);
  const s = res.value;
  const done = Object.values(s.gates).filter(Boolean).length;
  const all = Object.keys(s.gates).length;
  const reset = async () => {
    const ok = await change({
      title: T.breakersAsk,
      line: T.breakersLine,
      action: T.breakersReset,
      path: "/api/admin/breakers/reset",
    });
    if (ok) {
      toast({ title: T.breakers, body: T.done, tone: "success" });
      await mount(host);
    }
  };
  host.replaceChildren(
    card("s-launch", T.mode, [
      textRow(T.mode, "", [chip(s.mode === "open" ? T.modeOpen : T.modePreview, s.mode === "open" ? "mint" : "")]),
      textRow(T.lockout, "", [chip(s.lockout ? T.on : T.off, s.lockout ? "rose" : "mint")]),
      textRow(T.ready, "", [chip(s.launchReady ? T.yes : T.no, s.launchReady ? "mint" : "")]),
      textRow(T.gates, T.checksDone(done, all), [chip(done === all ? T.yes : T.no, done === all ? "mint" : "")]),
    ]),
    card(
      "s-switches",
      T.switches,
      s.switches.map((/** @type {any} */ sw) =>
        textRow(titleOf(sw.name), "", [chip(titleOf(sw.value), sw.value === sw.values[0] ? "mint" : "")]),
      ),
    ),
    card("s-breakers", T.breakers, [
      ...(s.trips === null
        ? [textRow(T.breakersUnknown, "")]
        : s.trips.length === 0
          ? [textRow(T.breakersNone, "")]
          : [
              table(
                [T.breakers, T.colValue, T.colSince, T.colReason],
                s.trips.map((/** @type {any} */ t) => [
                  [titleOf(t.switch)],
                  [titleOf(t.value)],
                  [when(t.trippedAt)],
                  [t.reason],
                ]),
              ),
              action(T.breakersReset, "admin-breakers-reset", reset, "secondary"),
            ]),
    ]),
  );
}
