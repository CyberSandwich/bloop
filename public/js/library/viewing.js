// What the list has around it wherever it is shown, the Library and a public page alike: the dock, the header's hold, the
// motion, the menus, the keyboard, picking, the preview pane and the gestures. What only an owner has (the sidebar,
// storage, uploads, Your Page, preselecting) is chrome.js's; what a guest may run is commands.js's one list.
/** @import {createStore} from "./state.js" */
/** @import {Host} from "./commands.js" */
import { commandById, page } from "./commands.js";
import { mountDock } from "./dock.js";
import "./pending.js";
import "./keys.js";
import { mountListMotion } from "./list-motion.js";
import { mountMenus } from "./menus.js";
import "./pick.js";
import { shownOf } from "./chosen.js";
import { wirePress } from "./press.js";
import { need, warm } from "./regions.js";
import { mountStuck } from "./stuck.js";

export const idle = globalThis.requestIdleCallback ?? ((/** @type {() => void} */ f) => setTimeout(f, 200));

/** What frames the list, before anything measures its rows. @param {ReturnType<typeof createStore>} state */
export function mountFrame(state) {
  mountDock(state);
  mountStuck(state);
}

/** What moves, opens and answers a press, once all that shifts the rows is drawn. @param {ReturnType<typeof createStore>} state @param {Host} host */
export function mountActs(state, host) {
  page.host = host;
  mountListMotion(state);
  mountMenus();
  watchPane(state, host);
  warmOnIntent(state);
}

/**
 * The regions a tap will open, fetched when a pointer or the focus reaches the trigger, and on a row press. The gestures
 * (press.js) and the drags (dnd.js: a row, a pin, a type, files over the page) load on the press or the file that asks for
 * them, and take it at once. A guest has nothing to drag.
 * @param {ReturnType<typeof createStore>} state
 */
function warmOnIntent(state) {
  /** @param {Event} e */
  const intent = (e) => {
    const target = e.target instanceof Element ? e.target : null;
    const act = target?.closest("[data-act]");
    const part = act instanceof HTMLElement ? commandById(act.dataset.act ?? "")?.part : undefined;
    const s = state.get();
    if (part) warm(part);
    const own = !s.guest && !s.bare && !s.show;
    if (e.type === "dragenter" && own) void need("dnd");
    if (!target || !(e instanceof PointerEvent)) return;
    const down = e.type === "pointerdown";
    if (down && !s.show && target.closest(".fm-row")) {
      warm("large");
      if (s.layout !== "phone") warm("pane");
    }
    // A row is dragged by its own press, which makes it draggable as it lands; a pin and a type always are.
    const row = target.closest(".fm-row");
    if (own && e.pointerType !== "touch" && (row || target.closest("[data-pin], [data-type]"))) {
      if (!down) warm("dnd");
      else void need("dnd").then((d) => row instanceof HTMLElement && d?.arm(row));
    }
  };
  for (const type of ["pointerover", "focusin", "pointerdown", "dragenter"]) document.addEventListener(type, intent);
  // After the warming above, so a press warms what it opens before its gesture takes it.
  wirePress(state);
}

/** The preview pane loads with the first selection, and takes the store from then on; where it shows, it is warmed once idle. @param {ReturnType<typeof createStore>} state @param {Host} host */
function watchPane(state, host) {
  let asked = false;
  const watch = (/** @type {import("./state.js").State} */ s) => {
    if (s.show || shownOf(s).length === 0) return;
    // Touch has no hover to warm Download on, and with the pane off nothing else asks for it before the tap.
    if (!s.paneOn) warm("download");
    if (asked) return;
    asked = true;
    void need("pane").then((pane) => pane?.mountPane(state, host));
  };
  state.on(["sel", "peek", "tree"], watch);
  watch(state.get());
  idle(() => {
    const s = state.get();
    if (s.paneOn && s.layout !== "phone") warm("pane");
  });
}
