// The search field pulled down above the list, and the query it shares with any other field (the sidebar's): the fields hold
// the one query. The pulled one opens on the phone with a pull gesture, `/` or Cmd K, and anywhere while a query is on and
// no sidebar shows it (`searchAbove`).
/** @import {createStore} from "./state.js" */
/** @import {Host} from "./commands.js" */

import { C } from "../core/copy-library-chrome.js";
import { byId } from "../core/ui.js";
import { register } from "./commands.js";
import { need, warm } from "./regions.js";
import { searchField } from "./search-field.js";
import { sideShown } from "./state.js";

/** Whether the field stands above the list: pulled down or with a query in it, and no sidebar in sight has it. @param {import("./state.js").State} s */
const searchAbove = (s) => (s.pull || s.q !== "") && (s.layout === "phone" || !sideShown(s));

/** A pull down of this many px past the top, or a wheel up of this many, opens the phone's field. */
const PULL_PX = 50;
const WHEEL_UP = -20;

/**
 * Mounts the pulled field into `pull`, wires it and `aside` (the field off the phone layout, and how it is brought into
 * sight) to the one query, and registers Find and Clear Search. With no `aside`, Find opens the pulled field everywhere.
 * @param {ReturnType<typeof createStore>} state @param {HTMLElement} pull
 * @param {{input: HTMLInputElement, show: (host: Host) => void}} [aside]
 */
export function mountPull(state, pull, aside) {
  const field = searchField();
  pull.replaceChildren(field);
  const pulled = /** @type {HTMLInputElement} */ (field.querySelector("input"));
  const inputs = aside ? [aside.input, pulled] : [pulled];

  /**
   * What the fields hold; any typed letter loads search.js, which keeps the finds in step from then on. A search lets the
   * selection go, but never a chooser's ticks.
   * @param {string} q
   */
  function search(q) {
    const { sel, chooser } = state.get();
    state.set({ q, sel: sel.size && !chooser ? new Set() : sel });
    if (q) void need("search").then((m) => m?.mountSearch(state));
  }
  for (const input of inputs) {
    input.addEventListener("focus", () => warm("search"));
    input.addEventListener("input", () => search(input.value));
    input.addEventListener("keydown", (e) => {
      if (e.key !== "Escape") return;
      // A browser that empties the field by itself then says nothing of it.
      if (input.value) search("");
      input.blur();
    });
  }
  // In use it stays, also while its last letter is deleted to type another word.
  pulled.addEventListener("focus", () => state.set({ pull: true }));
  state.on(["q"], (s) => {
    for (const input of inputs) if (input.value !== s.q) input.value = s.q;
  });
  state.on(["pull", "q", "layout", "sideOpen", "sideHidden"], (s) => pull.classList.toggle("is-open", searchAbove(s)));
  /** @param {EventTarget | null} at */
  const reveal = (at) => {
    const s = state.get();
    const list = byId("list");
    // A session's list scrolls inside its panel.
    const atTop = s.show
      ? at instanceof Node && list.contains(at) && list.scrollTop <= 0
      : s.layout === "phone" && scrollY + byId("app").scrollTop <= 0;
    if (atTop && !s.pull && !s.away) state.set({ pull: true });
  };
  let touchY = -1;
  addEventListener("touchstart", (e) => (touchY = e.touches[0]?.clientY ?? -1), { passive: true });
  addEventListener("touchmove", (e) => (e.touches[0]?.clientY ?? 0) - touchY > PULL_PX && reveal(e.target), {
    passive: true,
  });
  addEventListener("wheel", (e) => e.deltaY < WHEEL_UP && reveal(e.target), { passive: true });

  /** Whether the pulled field is the one to use: on the phone, in a session's list, and wherever it already stands open. */
  const above = () => {
    const s = state.get();
    return s.layout === "phone" || !!s.show || searchAbove(s);
  };

  /** Focuses the field to use: the pulled one, else `aside`'s, brought into sight first. @param {Host} host @param {boolean} pulls */
  function focusField(host, pulls) {
    const other = pulls ? undefined : aside;
    if (other) other.show(host);
    else state.set({ pull: true });
    state.flush();
    (other?.input ?? pulled).focus();
  }
  register([
    {
      // "/" as Drive has it, Cmd or Ctrl K as most web apps do.
      id: "find",
      label: C.search,
      keys: [{ key: "/" }, { key: "k", mod: true }],
      when: () => true,
      run: (_arg, host) => focusField(host, above()),
    },
    {
      id: "clear-q",
      label: C.clearSearch,
      keys: [],
      when: () => true,
      run(_arg, host) {
        const pulls = above();
        search("");
        focusField(host, pulls);
      },
    },
  ]);
}
