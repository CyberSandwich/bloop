// The preview pane: the right column beside the list, with the selection's picture, name and Information, and under it the
// card with what can be done (Open, Download, or a failed file's Retry). It shows with a selection and goes with none, with
// the phone's layout (its details are the information sheet), or when switched off (Alt+P). In a chooser it shows the
// previewed row alone, with no card.
/** @import {createStore} from "./state.js" */
/** @import {Item} from "./tree.js" */

import { C } from "../core/copy-library-chrome.js";
import { M } from "../core/copy-library-menus.js";
import { V } from "../core/copy-library-pane.js";
import { fade, glide, slide as slideOut, timing } from "../core/motion.js";
import { swipe } from "../core/swipe.js";
import { byId, el } from "../core/ui.js";
import { playerOf } from "../shared/links.js";
import { keyLabel } from "./chords.js";
import { shownOf } from "./chosen.js";
import { commandById, perform, register } from "./commands.js";
import { detail, failCard, warning } from "./detail.js";
import { glyph } from "./glyph.js";
import { actsOf, failing } from "./item-acts.js";
import { paintUp } from "./list.js";
import { copyOf, dropDecks, settled, shotAt, showPage } from "./media.js";
import { downloadable } from "./source.js";
import { isLink } from "./tree.js";

/** A button of the card under the pane. @param {"primary" | "secondary"} kind @param {string} act @param {string} label @param {string} title */
const cardButton = (kind, act, label, title) =>
  el("button", { class: `btn ${kind}`, type: "button", "data-act": act, title }, [label]);

/** An act's button with its key in the tooltip. @param {"primary" | "secondary"} kind @param {string} id @param {string} label */
const actButton = (kind, id, label) => cardButton(kind, id, label, C.tip(label, keyLabel(commandById(id))));

/** The square icon beside a video's Open: leaving for its site. @param {Item} it @param {string} label */
const tabButton = (it, label) =>
  el(
    "button",
    {
      class: "btn primary fm-tab",
      type: "button",
      "data-act": "open-tab",
      "data-arg": it.id,
      "aria-label": label,
      title: label,
    },
    [glyph("arrow-up-right")],
  );

/** The card's one row. @param {string} shape @param {HTMLElement[]} buttons */
const row = (shape, buttons) => (buttons.length ? [el("div", { class: `fm-fixb ${shape}` }, buttons)] : []);

/**
 * A link's row. A video opens in Bloop (white) with its site as the black icon beside it; any other link only opens its
 * site. @param {Item} it @param {import("./item-acts.js").Act[]} acts
 */
function linkRow(it, [open, tab]) {
  if (!open) return [];
  if (tab && playerOf(it.url ?? ""))
    return row("fm-tabbed", [actButton("secondary", open.id, open.label), tabButton(it, tab.label)]);
  return row("fm-halves", [actButton("primary", open.id, open.label)]);
}

/** One item's row: what can be done with it but Present, which is the large view's. @param {Item} it */
function itemRow(it) {
  const acts = actsOf(it, { trash: false, bare: false }).filter((a) => a.id !== "present");
  if (it.paused)
    return row(
      "",
      acts.map((a) => cardButton("primary", a.id, a.label, a.label)),
    );
  if (isLink(it)) return linkRow(it, acts);
  return row(
    "fm-halves",
    acts.map((a) => actButton(a.id === "open" ? "secondary" : "primary", a.id, a.label)),
  );
}

/** Several items' row: a folder of them, their Download. @param {import("./state.js").State} s @param {Item[]} items */
function selectionRow(s, items) {
  const folder = commandById("folder-with")?.when(s, undefined)
    ? [cardButton("secondary", "folder-with", V.newFolderWith, M.cmd.folderWith(items.length))]
    : [];
  const save = items.some(downloadable) ? [actButton("primary", "download", V.download)] : [];
  return row("fm-halves", [...folder, ...save]);
}

/** The card under the pane: none in Trash. @param {import("./state.js").State} s @param {Item[]} items */
function card(s, items) {
  const [one] = items;
  if (!one || s.view === "trash") return [];
  const alone = items.length === 1;
  if (alone && failing(one)) return [failCard(one)];
  const parts = alone ? [...warning(one, s), ...itemRow(one)] : selectionRow(s, items);
  return parts.length ? [el("div", { class: "fm-fix glass" }, parts)] : [];
}

/** The newest swap: one that finds another took the pane over leaves it be. */
let swaps = 0;

/** How long the old face stays over an incoming one still being read (ms); past it the incoming loader shows. */
const HOLD = 700;
/** When the old face now held went over the incoming one, so a redraw that carries it on keeps the same deadline. */
let heldAt = 0;

/**
 * One swap, whatever the kinds: the box holds its old size, the old one on top, until the new one has its picture (measured
 * sooner it would be the empty box's or the loader's, then snap); then its size glides to the new, the old fading out over
 * the new fading in, both hung from the top left. An incoming face slower than HOLD lets the old one fade at HOLD, the size
 * still held until the picture comes. Width and height both: a picture's box takes its width from its height (--ar), so
 * holding the height alone would widen it. `old` is the old box, or the old face a redraw carries on from. Reduced motion
 * holds the same way and hands over in one frame (motion.js leaves the end state).
 * @param {HTMLElement | null} box @param {{w: number, h: number} | null} from @param {HTMLElement | null} old
 */
function morph(box, from, old) {
  if (!box) return;
  const run = ++swaps;
  if (old && !old.classList.contains("is-ghost")) heldAt = performance.now();
  const ghost = old && from ? ghostOf(old, box, from) : null;
  if (from)
    for (const [k, v] of [
      ["width", from.w],
      ["height", from.h],
    ])
      box.style.setProperty(String(k), `${v}px`);
  const opts = timing();
  let shown = !ghost;
  const show = () => {
    if (run !== swaps || shown || !ghost) return;
    shown = true;
    for (const kid of box.children) if (kid !== ghost) fade(/** @type {HTMLElement} */ (kid), false, opts);
    fade(ghost, true, opts);
  };
  if (ghost) setTimeout(show, Math.max(0, heldAt + HOLD - performance.now()));
  // A loader with no old face over it (the same item redrawn, as an upload's bar is) is what the box shows for now.
  const waits = ghost || !box.firstElementChild?.matches(".loader");
  void (waits ? settled(box) : Promise.resolve()).then(() => {
    if (run !== swaps) return;
    for (const k of ["width", "height"]) box.style.removeProperty(k);
    if (!from) return;
    const to = { left: 0, top: 0, width: box.offsetWidth, height: box.offsetHeight };
    glide(box, { ...to, width: from.w, height: from.h }, to, true, opts);
    show();
  });
}

/** The old box itself, laid over the new one at its old size. A player reloads when moved, so it gives no ghost. @param {HTMLElement} old @param {HTMLElement} box @param {{w: number, h: number}} size */
function ghostOf(old, box, { w, h }) {
  if (old.querySelector("iframe")) return null;
  old.querySelector("video")?.pause();
  old.classList.add("is-ghost");
  for (const [k, v] of [
    ["width", w],
    ["height", h],
  ])
    old.style.setProperty(String(k), `${v}px`);
  box.append(old);
  return old;
}

/** @param {ReturnType<typeof createStore>} store @param {import("./commands.js").Host} host */
export function mountPane(store, host) {
  const pane = byId("pane");
  const right = /** @type {HTMLElement} */ (pane.parentElement);
  const fix = el("div", { id: "fix" });
  // The divider is drawn so the column's place is its own; dragging it to resize is the resize owner's (S5).
  const divide = el("div", {
    class: "fm-divide grip",
    id: "divide",
    role: "separator",
    "aria-orientation": "vertical",
    "aria-label": V.resizePane,
    hidden: "",
  });
  right.before(divide);
  right.append(fix);

  /** What the box was drawn from, so a change that is not the box's own leaves it be. */
  let shown = "";
  let slide = 0;
  /** The selection the box was drawn for. */
  let shownSel = "";

  /** The deck the pane pages: one selected item of several pages. */
  const pagedItem = () => {
    const s = store.get();
    const ids = shownOf(s);
    const it = ids.length === 1 ? s.tree?.byId.get(ids[0] ?? "") : undefined;
    return it && it.glyph === "deck" && it.pages > 1 && it.status === "ready" ? it : null;
  };
  const at = (/** @type {Item} */ it) => store.get().slide[it.id] ?? 0;

  function draw(force = false) {
    const s = store.get();
    const ids = shownOf(s);
    const hide = !s.paneOn || ids.length === 0 || s.layout === "phone";
    divide.hidden = hide;
    slideOut(right, hide, 1);
    if (hide) return;
    const items = ids.flatMap((id) => s.tree?.byId.get(id) ?? []);
    dropDecks("pane", new Set(ids));
    const [one] = items;
    const paged = items.length === 1 && one ? at(one) : 0;
    const key = JSON.stringify([
      s.view,
      items.map((i) => [
        i.id,
        i.name,
        i.status,
        i.progress,
        i.bytes,
        i.mod,
        i.pages,
        // A film may be playing here: a new address of its small picture (own.js) is not a reason to draw it again.
        i.glyph === "video" && !i.days && items.length === 1 ? !!i.thumb : i.thumb,
        i.count,
        i.days,
        i.paused,
        i.code,
        i.url,
        i.pic,
        s.waits?.get(i.id),
      ]),
    ]);
    if (!force && key === shown && paged === slide) return;
    const box = /** @type {HTMLElement | null} */ (pane.querySelector(":scope > .fm-media"));
    if (items.length === 1 && one && key === shown && box?.querySelector(":scope > .fm-flip")) {
      slide = paged;
      return showPage(box, one, paged, false, () => draw(true));
    }
    // The old box as it stands (mid-glide too, so a quick second swap carries on from there); none while hidden.
    const r = box?.getBoundingClientRect();
    const from = r?.height ? { w: r.width, h: r.height } : null;
    // Another item (not the same one redrawn, as an upload's progress is) fades over from the old picture; a redraw while
    // the old picture is still over it (a page's link come in) carries it on.
    const picked = ids.join();
    const old =
      picked !== shownSel ? box : /** @type {HTMLElement | null} */ (box?.querySelector(":scope > .is-ghost") ?? null);
    [shown, slide, shownSel] = [key, paged, picked];
    // detail.js draws the selection: a chooser's preview stands in for it. With no library behind the list there is nothing to do with it here: no card.
    pane.replaceChildren(...detail(s.chooser ? { ...s, sel: new Set(ids) } : s, { repaint: () => draw(true) }));
    paintUp(pane, s.sent);
    fix.replaceChildren(...(s.bare ? [] : card(s, items)));
    morph(/** @type {HTMLElement | null} */ (pane.querySelector(":scope > .fm-media")), from, old);
  }
  store.on(["sel", "tree", "paneOn", "layout", "view", "slide", "chooser", "peek", "waits"], () => draw());

  /** Steps a deck's page; the pane draws it from the store. @param {Item} it @param {number} d */
  function step(it, d) {
    const to = at(it) + d;
    if (to >= 0 && to < it.pages) store.set({ slide: { ...store.get().slide, [it.id]: to } });
  }
  const turn = swipe(pane, {
    face: () => (pagedItem() ? pane.querySelector(":scope > .fm-media > canvas:not(.ghost)") : null),
    ghost(d) {
      const it = pagedItem();
      const shot = it && shotAt("pane", it.id, at(it) + d + 1);
      return shot?.ready ? copyOf(shot.node) : null;
    },
    can(d) {
      const it = pagedItem();
      return !!it && at(it) + d >= 0 && at(it) + d < it.pages;
    },
    step(d) {
      const it = pagedItem();
      if (it) step(it, d);
    },
  });
  register([
    {
      id: "flip",
      label: V.nextSlide,
      keys: [],
      when: () => pagedItem() !== null,
      run: (arg) => turn.go(Number(arg)),
    },
  ]);
  // The arrows page a deck while the pane has the focus.
  pane.addEventListener("keydown", (e) => {
    if (!/^Arrow(Left|Right)$/.test(e.key) || !pagedItem()) return;
    e.preventDefault();
    perform("flip", e.key === "ArrowRight" ? "1" : "-1", host);
  });
  draw();
}
