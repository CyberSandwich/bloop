// A module's half of the phone's remote (core/remote-ui.js): the module's own controls, and one row of buttons under them
// that always stays in view. In it stand Undo and what the module marks `data-often`; behind More, what it marks
// `data-rare`, with Save and Reset. Loaded with the first module on the stage.
/** @import {Item, PhoneView} from "../../../src/shared/protocol.ts" */
/** @import {PhonePage} from "../types.js" */

import { MODULES } from "../modules/index.js";
import { IN_SESSION } from "../shared/session.js";
import { createActs } from "./acts.js";
import { createApi } from "./api.js";
import { boardRoom } from "./board-room.js";
import { copyText } from "./copy-text.js";
import { refused, refusedToast, styled } from "./lazy.js";
import { openGame } from "./open-game.js";
import { lostPart } from "./reload.js";
import { toast } from "./toast.js";
import { el } from "./ui.js";

await styled("/css/module-box.css");

/** How often controls that failed are opened again, each time with a new view. */
const REOPENS = 3;

/** @param {PhonePage} c @param {(view: PhoneView) => void} adopt @param {() => void} paint */
export function mount(c, adopt, paint) {
  const api = createApi();
  /** `lost`: the view its controls failed on. @type {{id: string, node: HTMLElement, lost: () => PhoneView | null, draw: () => void, stop: () => void} | null} */
  let shown = null;
  let reopened = 0;

  /** @param {Extract<Item, {kind: "module"}>} item */
  function start(item) {
    const area = el("div", { class: "module-area" });
    // As in the Library: with room for it, as large as on the big screen. A chess board keeps its own measure here.
    const unfit = item.module === "chess" ? () => {} : boardRoom(area, area);
    const button = (/** @type {string} */ label, /** @type {() => void} */ run) => {
      const b = el("button", { class: "btn secondary", type: "button" }, [label]);
      b.addEventListener("click", run);
      return b;
    };
    let saving = false;
    async function save() {
      if (saving) return;
      saving = true;
      const done = await Promise.resolve(on.settle())
        .then(async (ok) => ok && (await import("./unsaved.js")).save(item, c.pid))
        .catch(() => null);
      saving = false;
      const beside = done === "beside" ? { body: "As a new file in your Library" } : { body: item.title };
      toast(done ? { title: "Saved", ...beside } : { title: "Couldn't Save", body: item.title, tone: "error" });
    }
    let over = false;
    /** @type {{close: () => void} | undefined} */
    let menu;
    /** @param {string} label @param {string} text */
    const copy = (label, text) =>
      void copyText(label, text, { title: "Copied", body: item.title }, () => !over).then((sheet) => {
        if (sheet) menu = sheet;
      });
    /**
     * The module's rare acts are its own buttons, out of sight here: a tap in the menu presses them. One with `data-copy`
     * gives that text, and the page copies it and says so.
     */
    async function openMore() {
      const [{ openSheetMenu }, { menuLook, MODULE_MENU_ICONS: icons }] = await Promise.all([
        import("./menu-sheet.js"),
        import("./module-menu.js"),
        styled("/css/library-menus.css"),
      ]);
      if (over) return;
      const rare = () => /** @type {HTMLButtonElement[]} */ ([...area.querySelectorAll("[data-rare]:not([hidden])")]);
      /** @returns {(import("./menu.js").MenuItem | "-")[]} */
      const items = () => [
        // The code has its place in the row (seats-bar.js).
        ...(undo.hidden && !undo.disabled ? [{ label: "Undo", icon: icons.undo, run: () => undo.click() }] : []),
        ...rare().map((b) => {
          const label = b.textContent ?? "";
          const press = () => {
            // A button that has turned into another since (Hide Code, Show Code) is not the one meant; a new count is.
            if (label.replace(/\d+/g, "") === b.textContent?.replace(/\d+/g, "")) b.click();
          };
          return { label, ...menuLook(b), run: () => (b.dataset.copy ? copy(label, b.dataset.copy) : press()) };
        }),
        "-",
        { label: "Save", icon: icons.save, disabled: saving, run: save },
        { label: "Reset", icon: icons.reset, run: () => acts.push({ do: "reset" }) },
      ];
      const sheet = openSheetMenu({ label: item.title, titled: true, done: "Done", items: items() });
      menu = sheet;
      // Drawn at once from the last count of seats, and again if the newest says otherwise.
      seats?.fresh().then(() => sheet.redraw(items()));
    }
    const undo = button("Undo", () => acts.push({ do: "undo" }));
    // Out of sight until there has been a step to take back (css/module-box.css).
    undo.setAttribute("data-undo", "");
    const more = button("More", () =>
      openMore().catch(() => toast({ title: "More Didn't Open", body: "Tap it again", tone: "error" })),
    );
    more.setAttribute("aria-haspopup", "menu");
    const bar = el("div", { class: "module-bar" }, [undo, more]);
    const node = el("div", { class: "module-remote" }, [area, bar]);
    /** The people who join this module from their own phones. @type {ReturnType<typeof import("./seats-bar.js").seatsBar> | null} */
    let seats = null;
    const { player, audience } = MODULES[item.module] ?? {};
    /** Presenting, the row has the place of Present (live.css). */
    const roomy = () => !!c.view?.shown?.present;
    if (player || audience)
      import("./seats-bar.js").then(
        (m) => {
          if (on.failed || over) return;
          seats = m.seatsBar(api, c.pid, { area, bar, undo, stays: audience && roomy });
          if (on.ready) seats.draw();
        },
        () => {},
      );
    const game = () => (c.view?.game?.item === item.id ? c.view.game : null);
    const now = () => Date.now() + c.skew;
    const acts = createActs({
      send(step) {
        seats?.acted();
        return api.post("/api/control/module", { item: item.id, ...step }, c.pid, true);
      },
      game,
      adopt,
      refused(code) {
        const title = `${item.title} Unchanged`;
        // Not the end, which is told by itself: modules were switched off, and the controls look alive.
        if (code === "wrong_state" && c.view && IN_SESSION.includes(c.view.state)) toast(refusedToast(title, code));
        else refused(title)(code);
      },
      draw: () => on.draw(),
      now,
    });
    /** @type {PhoneView | null} */
    let lost = null;
    let presented = roomy();
    const on = openGame(item, "remote", area, {
      view: () => c.view,
      act: (act, done) => acts.push({ do: "act", act }, done),
      reset: () => acts.push({ do: "reset" }),
      now,
      who: { role: "owner", seat: 0 },
      changed() {
        if (on.failed) {
          lost = c.view;
          node.replaceChildren(lostPart(`${item.title} Didn't Load`, "wait"));
        } else bar.prepend(...area.querySelectorAll("[data-often]"));
        paint();
      },
    });
    const settle = () => on.settle();
    c.settle = settle;
    return {
      id: item.id,
      node,
      lost: () => lost,
      draw() {
        on.draw();
        bar.hidden = !on.ready;
        undo.disabled = !game()?.undo;
        if (!undo.disabled) undo.setAttribute("data-undo", "had");
        if (on.stepless) undo.remove();
        if (on.ready) seats?.draw();
        // The room sees what was typed here too.
        const was = presented;
        presented = roomy();
        if (presented && !was) void settle();
      },
      stop() {
        if (c.settle === settle) c.settle = undefined;
        over = true;
        unfit();
        menu?.close();
        seats?.stop();
        // What was tapped or typed here still goes: the server takes it for an item that has left the stage.
        on.stop();
      },
    };
  }

  function stop() {
    shown?.stop();
    shown = null;
  }
  return {
    /**
     * The controls of `item`, drawn as the game now is: the same node for as long as it is on the stage, unless they
     * failed; then a new view opens them again, a few times. @param {Extract<Item, {kind: "module"}>} item
     */
    show(item) {
      const failed = shown?.id === item.id ? shown.lost() : null;
      const again = !!failed && failed !== c.view && reopened < REOPENS;
      if (shown?.id !== item.id || again) {
        reopened = again ? reopened + 1 : 0;
        stop();
        shown = start(item);
      }
      shown.draw();
      return shown.node;
    },
    stop,
  };
}
