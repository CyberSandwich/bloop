// The Settings tab: what a breaker turned off, every switch (its allowed values only) with Stop All, the launch mode with what
// counts in preview, and public pages. What is done once before a release is folded. Each change asks for a reason, and the
// server logs it with the change (OSA-05).
import { action, card, chip, note, redraw, row } from "../auth/cards.js";
import { sidesOf } from "../auth/sides.js";
import { ADMIN as T } from "../core/copy-admin.js";
import { dateLabel } from "../shared/date.js";
import { gateCards, OWN_SWITCHES } from "./gates.js";
import { change, fault, folded, menu, read, titleOf } from "./kit.js";

/** The lockout's two sides, as the server keeps them. @type {[string, string][]} */
const ON_OFF = [
  ["0", T.off],
  ["1", T.on],
];
/** What Stop All leaves a switch at. */
const STOPPED = ["off", "stopped"];
/** A switch's value in one word: off is Off, whatever the server calls it. @param {string} value */
const sideOf = (value) => (STOPPED.includes(value) ? T.off : titleOf(value));
/** What each switch it turned off was before, until it is turned on again; for as long as the page is open. @type {Map<string, string>} */
const before = new Map();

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
  const stop = async () => {
    const words = { title: T.stopAsk, line: T.stopLine, action: T.stopAll, rose: true };
    const done = await change({ fails: T.fails, ...words, path: "/api/admin/stop" });
    if (!done) return;
    for (const { name, value } of s.switches)
      if (done.stopped.includes(name) && !STOPPED.includes(value)) before.set(name, value);
    await mount(host);
  };
  for (const { name, value } of s.switches) if (!STOPPED.includes(value)) before.delete(name);
  const were = [...before].map(([name, value]) => `${titleOf(name)} ${sideOf(value)}`).join(", ");
  const open = s.mode === "open";
  const lock = s.lockout ? T.lockoutOff : T.lockoutOn;
  const reset = () =>
    write({
      title: T.breakersAsk,
      line: T.breakersLine,
      action: T.breakersReset,
      path: "/api/admin/breakers/reset",
      done: T.breakersDone,
    });
  /** What went off by itself; nothing while all is well. */
  const stops = () => {
    const trips = s.trips ?? [];
    if (s.trips !== null && trips.length === 0 && !s.restoreHeld) return [];
    return [
      card(
        "g-breakers",
        T.breakers,
        [
          ...(s.restoreHeld ? [row({ name: T.restoreHeld, line: T.restoreHeldLine })] : []),
          ...(s.trips === null ? [note(T.breakersUnknown)] : []),
          ...trips.map((/** @type {any} */ t) =>
            row({
              name: titleOf(t.switch),
              line: T.since(dateLabel(t.trippedAt)),
              chips: [chip(sideOf(t.value))],
              detail: t.reason,
            }),
          ),
        ],
        trips.length ? action(T.breakersReset, "admin-breakers-reset", reset) : undefined,
      ),
    ];
  };
  const checks = Object.entries(s.gates);
  const launch = [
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
      // It counts in preview alone (src/worker/mode.ts).
      ...(open
        ? []
        : [
            row({
              name: T.lockout,
              line: T.lockoutLine,
              end: [
                sidesOf(T.lockout, "admin-lockout", ON_OFF, s.lockout ? "1" : "0", (to) =>
                  set("preview_lockout", to, {
                    title: lock,
                    line: T.lockoutLine,
                    action: lock,
                    rose: !s.lockout,
                  }),
                ),
              ],
            }),
            row({
              name: T.view,
              line: T.viewLine,
              // Whether it is on in this browser can't be read here, so it is no switch.
              end: [
                action(T.viewStop, "admin-view-off", preview(false)),
                action(T.viewGo, "admin-view-on", preview(true)),
              ],
            }),
            folded(
              "checks",
              T.gates,
              T.checksDone(checks.filter(([, done]) => done).length, checks.length),
              checks.map(([key, done]) => {
                const name = T.gateNames[/** @type {keyof typeof T.gateNames} */ (key)];
                const label = done ? T.undo : T.markDone;
                const flip = () => set(key, done ? "0" : "1", { title: name, line: "", action: label });
                return row({ name, line: done ? T.done : "", end: [action(label, "admin-gate", flip)] });
              }),
            ),
          ]),
    ]),
  ];
  const switches = card(
    "g-switches",
    T.switches,
    [
      ...(were ? [row({ name: T.stopped, line: were })] : []),
      ...s.switches.flatMap((/** @type {any} */ sw) => {
        if (OWN_SWITCHES.includes(sw.name)) return [];
        const name = titleOf(sw.name);
        /** @type {[string, string][]} */
        const values = sw.values.map((/** @type {string} */ v) => [v, sideOf(v)]);
        const take = (/** @type {string} */ to) =>
          set(sw.name, to, { title: T.switchLine(name), line: sideOf(to), action: T.set });
        // Two values are a switch, off at the left as everywhere; more are a menu.
        if (values.length === 2)
          return [row({ name, end: [sidesOf(name, `admin-switch-${sw.name}`, values.reverse(), sw.value, take)] })];
        const { pick, node } = menu(name, values, { "data-feature": "admin-switch" });
        pick.value = sw.value;
        pick.addEventListener("change", async () => {
          if (!(await take(pick.value))) pick.value = sw.value;
        });
        return [row({ name, end: [node] })];
      }),
    ],
    action(T.stopAll, "admin-stop-all", stop, "slim rose"),
  );
  redraw(host, [...stops(), switches, ...launch, ...gateCards(s, () => mount(host))]);
}
