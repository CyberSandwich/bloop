// The regions around the list: the sidebar, the dock, the storage meter, the keyboard and the menus. None is part of first
// paint (the list is), so they load after it (their styles are in the lazy table); each takes the one store and registers its own commands.
/** @import {createStore} from "./files-state.js" */
/** @import {Host} from "./commands.js" */
import "./adding.js";
import { commandById } from "./commands.js";
import { mountDock } from "./dock.js";
import { gestureOf } from "./gesture.js";
import "./keys.js";
import { mountListMotion } from "./list-motion.js";
import { mountMenus } from "./menus.js";
import { need, warm } from "./regions.js";
import "./pick.js";
import { mountSide } from "./side.js";
import { mountSizes } from "./sizes.js";
import { mountStorage } from "./storage.js";
import { mountStuck } from "./stuck.js";

/** @param {ReturnType<typeof createStore>} state @param {Host} host */
export function mountChrome(state, host) {
  // The sizes this device kept are in before the sidebar and the pane draw.
  mountSizes(state);
  // The sidebar decides which add actions it holds, which the dock then leaves out.
  mountSide(state);
  mountDock(state);
  mountStorage(state);
  mountStuck(state);
  mountListMotion(state);
  mountMenus(host);
  watchPane(state, host);
  warmOnIntent(state);
  // Uploads the page lost (a reload) are listed as paused rows, and a conversion under way is followed: the upload
  // region starts once the page is idle.
  idle(() => void need("upload").then((up) => up?.bind(host)));
}

const idle = globalThis.requestIdleCallback ?? ((/** @type {() => void} */ f) => setTimeout(f, 200));

/**
 * The regions a tap will open, fetched when a pointer or the focus reaches the trigger, and on a row press. The gestures
 * (pointer.js: an edge, a header, the free room) and the drags (dnd.js: a row, a pin, a type, files over the page) load on
 * the press or the file that asks for them, and take it at once.
 * @param {ReturnType<typeof createStore>} state
 */
function warmOnIntent(state) {
  /** The gestures' module once it is in: a press it takes is handled in the press itself, where a default can still be stopped. @type {{down: (e: PointerEvent) => void} | null | undefined} */
  let pointer;
  /** @param {Event} e */
  const intent = (e) => {
    const target = e.target instanceof Element ? e.target : null;
    const act = target?.closest("[data-act]");
    const part = act instanceof HTMLElement ? commandById(act.dataset.act ?? "")?.part : undefined;
    if (part) warm(part);
    if (e.type === "dragenter") void need("dnd");
    if (!target || !(e instanceof PointerEvent)) return;
    const s = state.get();
    const down = e.type === "pointerdown";
    if (down && target.closest(".fm-row")) {
      warm("large");
      if (s.layout !== "phone") warm("pane");
    }
    if (gestureOf(target, { phone: s.layout === "phone", trash: s.view === "trash" })) {
      if (!down) warm("pointer");
      else if (pointer) pointer.down(e);
      else
        void need("pointer").then((p) => {
          pointer = p;
          p?.down(e);
        });
    }
    // A row is dragged by its own press, which makes it draggable as it lands; a pin and a type always are.
    const row = target.closest(".fm-row");
    if (e.pointerType !== "touch" && (row || target.closest("[data-pin], [data-type]"))) {
      if (!down) warm("dnd");
      else void need("dnd").then((d) => row instanceof HTMLElement && d?.arm(row));
    }
  };
  for (const type of ["pointerover", "focusin", "pointerdown", "dragenter"]) document.addEventListener(type, intent);
}

/** The preview pane loads with the first selection, and takes the store from then on; where it shows, it is warmed once idle. @param {ReturnType<typeof createStore>} state @param {Host} host */
function watchPane(state, host) {
  let asked = false;
  const watch = (/** @type {import("./files-state.js").State} */ s) => {
    if (s.sel.size === 0) return;
    // Touch has no hover to warm Download on, and with the pane off nothing else asks for it before the tap.
    if (!s.paneOn) warm("download");
    if (asked) return;
    asked = true;
    void need("pane").then((pane) => pane?.mountPane(state, host));
  };
  state.on(["sel"], watch);
  watch(state.get());
  idle(() => {
    const s = state.get();
    if (s.paneOn && s.layout !== "phone") warm("pane");
  });
}
