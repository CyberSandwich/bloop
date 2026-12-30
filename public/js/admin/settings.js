// The Settings tab: the launch mode, its lockout and checks, the open-site preview, every switch (its allowed values
// only), Stop All, and the steps before public pages. Each change asks for a reason, and the server logs it with the change (OSA-05).
import { action, card, redraw, row } from "../auth/cards.js";
import { ADMIN as T } from "../core/copy-admin.js";
import { gateCards, OWN_SWITCHES } from "./gates.js";
import { change, fault, menu, read, titleOf } from "./kit.js";

/** @param {HTMLElement} host @returns {Promise<unknown>} */
export async function mount(host) {
  const res = await read("/api/admin/status");
  if (!res.ok) return fault(host, res, () => mount(host), T.settings);
  const s = res.value;
  /** One change, then the tab as it now is. @param {Parameters<typeof change>[0]} o */
  const write = async (o) => {
    const ok = await change({ fails: T.fails, ...o });
    if (ok) await mount(host);
    return ok;
  };
  /** @param {string} key @param {string} value @param {{title: string, line: string, action: string, rose?: boolean}} words */
  const set = (key, value, words) =>
    write({ ...words, method: "PUT", path: `/api/admin/settings/${key}`, body: () => ({ value }) });
  const preview = (/** @type {boolean} */ on) => () =>
    change({
      title: on ? T.viewOn : T.viewOff,
      line: on ? T.viewOnLine : T.viewOffLine,
      action: on ? T.viewOn : T.viewOff,
      path: "/api/admin/view",
      body: () => ({ open: on }),
    });
  const stop = () =>
    write({ title: T.stopAsk, line: T.stopLine, action: T.stopAll, rose: true, path: "/api/admin/stop" });
  const open = s.mode === "open";
  const lock = s.lockout ? T.lockoutOff : T.lockoutOn;
  redraw(host, [
    card("g-launch", T.launch, [
      row({
        name: T.mode,
        line: open ? T.modeOpen : T.modePreview,
        end: [
          open
            ? action(T.backToPreview, "admin-mode-preview", () =>
                set("launch_mode", "preview", {
                  title: T.backAsk,
                  line: T.backLine,
                  action: T.backToPreview,
                  rose: true,
                }),
              )
            : action(T.openUp, "admin-mode-open", () =>
                set("launch_mode", "open", { title: T.openAsk, line: T.openLine, action: T.openUp }),
              ),
        ],
      }),
      row({
        name: T.lockout,
        line: T.lockoutLine,
        end: [
          action(lock, "admin-lockout", () =>
            set("preview_lockout", s.lockout ? "0" : "1", {
              title: lock,
              line: T.lockoutLine,
              action: lock,
              rose: !s.lockout,
            }),
          ),
        ],
      }),
      ...Object.entries(s.gates).map(([key, done]) => {
        const name = T.gateNames[/** @type {keyof typeof T.gateNames} */ (key)];
        const label = done ? T.undo : T.markDone;
        const flip = () => set(key, done ? "0" : "1", { title: name, line: "", action: label });
        return row({ name, line: done ? T.done : "", end: [action(label, "admin-gate", flip)] });
      }),
      row({
        name: T.view,
        line: T.viewLine,
        end: [action(T.viewOn, "admin-view-on", preview(true)), action(T.viewOff, "admin-view-off", preview(false))],
      }),
    ]),
    card("g-switches", T.switches, [
      row({ name: T.stopAll, line: T.stopLine, end: [action(T.stopAll, "admin-stop-all", stop, "rose")] }),
      ...s.switches.flatMap((/** @type {any} */ sw) => {
        if (OWN_SWITCHES.includes(sw.name)) return [];
        const name = titleOf(sw.name);
        const { pick, node } = menu(
          name,
          sw.values.map((/** @type {string} */ v) => [v, titleOf(v)]),
          { "data-feature": "admin-switch" },
        );
        pick.value = sw.value;
        pick.addEventListener("change", async () => {
          const words = { title: T.switchLine(name), line: titleOf(pick.value), action: T.set };
          if (!(await set(sw.name, pick.value, words))) pick.value = sw.value;
        });
        return [row({ name, end: [node] })];
      }),
    ]),
    ...gateCards(s, () => mount(host)),
  ]);
}
