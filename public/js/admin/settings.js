// The Settings tab: the launch mode, its lockout and checks, the open-site preview, every switch (its allowed values
// only), and Stop All. Each change asks for a reason, and the server logs it with the change (OSA-05).
import { action, card } from "../auth/cards.js";
import { ADMIN as T } from "../core/copy-account.js";
import { textRow } from "../core/rows.js";
import { el } from "../core/ui.js";
import { change, fault, read, titleOf } from "./kit.js";

/** @param {HTMLElement} host @param {string} key @param {string} value @param {{title: string, line: string, action: string, rose?: boolean}} words */
const set = (host, key, value, words) =>
  change({ ...words, method: "PUT", path: `/api/admin/settings/${key}`, body: { value } }).then(async (ok) => {
    if (ok) await mount(host);
  });

/** @param {HTMLElement} host */
export async function mount(host) {
  const res = await read("/api/admin/status");
  if (!res.ok) return fault(host, res);
  const s = res.value;
  const open = s.mode === "open";
  const preview = (/** @type {boolean} */ on) => () =>
    change({
      title: on ? T.viewOn : T.viewOff,
      line: on ? T.viewOnLine : T.viewOffLine,
      action: on ? T.viewOn : T.viewOff,
      path: "/api/admin/view",
      body: { open: on },
    });
  const stop = async () => {
    const ok = await change({
      title: T.stopAsk,
      line: T.stopLine,
      action: T.stopAll,
      rose: true,
      path: "/api/admin/stop",
    });
    if (ok) await mount(host);
  };
  host.replaceChildren(
    card("g-launch", T.mode, [
      textRow(T.mode, open ? T.modeOpen : T.modePreview, [
        open
          ? action(T.backToPreview, "admin-mode-preview", () =>
              set(host, "launch_mode", "preview", {
                title: T.backAsk,
                line: T.backLine,
                action: T.backToPreview,
                rose: true,
              }),
            )
          : action(T.openUp, "admin-mode-open", () =>
              set(host, "launch_mode", "open", { title: T.openAsk, line: T.openLine, action: T.openUp }),
            ),
      ]),
      textRow(T.lockout, T.lockoutLine, [
        action(s.lockout ? T.lockoutOff : T.lockoutOn, "admin-lockout", () =>
          set(host, "preview_lockout", s.lockout ? "0" : "1", {
            title: s.lockout ? T.lockoutOff : T.lockoutOn,
            line: T.lockoutLine,
            action: s.lockout ? T.lockoutOff : T.lockoutOn,
            rose: !s.lockout,
          }),
        ),
      ]),
      ...Object.entries(s.gates).map(([key, done]) =>
        textRow(T.gateNames[/** @type {keyof typeof T.gateNames} */ (key)], done ? T.done : "", [
          action(done ? T.undo : T.markDone, "admin-gate", () =>
            set(host, key, done ? "0" : "1", {
              title: T.gateNames[/** @type {keyof typeof T.gateNames} */ (key)],
              line: "",
              action: done ? T.undo : T.markDone,
            }),
          ),
        ]),
      ),
      textRow(T.view, T.viewLine, [
        action(T.viewOn, "admin-view-on", preview(true)),
        action(T.viewOff, "admin-view-off", preview(false)),
      ]),
    ]),
    card("g-switches", T.switches, [
      textRow(T.stopAll, T.stopLine, [action(T.stopAll, "admin-stop-all", stop, "rose")]),
      ...s.switches.map((/** @type {any} */ sw) => {
        const pick = el(
          "select",
          { class: "field", "aria-label": titleOf(sw.name), "data-feature": "admin-switch", autocomplete: "off" },
          sw.values.map((/** @type {string} */ v) => el("option", { value: v }, [titleOf(v)])),
        );
        pick.value = sw.value;
        pick.addEventListener("change", async () => {
          const ok = await change({
            title: T.switchLine(titleOf(sw.name)),
            line: titleOf(pick.value),
            action: T.set,
            method: "PUT",
            path: `/api/admin/settings/${sw.name}`,
            body: { value: pick.value },
          });
          if (ok) await mount(host);
          else pick.value = sw.value;
        });
        return textRow(titleOf(sw.name), "", [pick]);
      }),
    ]),
  );
}
