// Settings and Admin in the Library's frame: every section stands on one page, under each other, and the Library's sidebar
// names them. A name goes to its section, and the name of the section being read is marked. A section is an address
// (`#devices`), so Back, a reload and a link to it work by themselves. Where the window has no room for the
// sidebar the bar's button opens it over the page, as in the Library (css/sections.css).
/** @import {IconPart} from "../types.js" */
import { afterPaint } from "../core/after-paint.js";
import { F } from "../core/copy-library.js";
import { settleDock } from "../core/dock.js";
import { styled } from "../core/sheet.js";
import { byId, el, icon } from "../core/ui.js";
import { CHROME_ICONS } from "../library/chrome-icons.js";
import { LIBRARY_ICONS } from "../library/icons.js";
import { searchField } from "../library/search-field.js";
import { redraw } from "./cards.js";

/**
 * @typedef {object} Section
 * @property {string} id its address @property {string} name @property {IconPart[]} mark
 * @property {Node[]} kids its cards
 */

/** A row of the sidebar, as the Library's. @param {string} href @param {IconPart[]} mark @param {string} name @param {Record<string, string>} [more] */
const place = (href, mark, name, more = {}) =>
  el("a", { class: "fm-nav", href, ...more }, [icon(mark), el("span", { class: "fm-nav-t", "data-t": name }, [name])]);

/** Scrolls in one step, where the page's own way is to glide (css/sections.css). @param {() => void} scroll */
export function atOnce(scroll) {
  const { style } = document.documentElement;
  style.scrollBehavior = "auto";
  scroll();
  style.scrollBehavior = "";
}

/** @param {[string, IconPart[], string][]} links the sidebar's second card: address, icon, name */
export function mountSections(links) {
  const [side, view, root] = [byId("side"), byId("view"), document.documentElement];
  const list = el("div", { class: "list" });
  const rest = links.map(([href, mark, name]) =>
    place(href, mark, name, href.startsWith("mailto:") ? {} : { target: "_blank", rel: "noopener" }),
  );
  /** @type {Section[]} */
  let parts = [];
  const field = searchField();
  const input = /** @type {HTMLInputElement} */ (field.querySelector("input"));
  /** The search's work (flat-list.js): asked for once the page is idle, or as soon as the field is meant.
   * @type {ReturnType<typeof import("./flat-list.js").mountFlat> | undefined} */
  let flat;
  /** @type {Promise<void> | undefined} */
  let finding;
  const search = () => {
    finding ??= import("./flat-list.js").then(
      (m) => {
        flat = m.mountFlat(view, field, (id) => parts.find((s) => s.id === id)?.name ?? "");
        // What was focused or typed meanwhile is searched now.
        if (document.activeElement === input || input.value) flat.show();
      },
      () => {
        finding = undefined;
      },
    );
  };
  for (const by of ["pointerover", "pointerdown", "focusin"]) field.addEventListener(by, search, { passive: true });
  afterPaint(search);
  /** What moves (core/motion.js) and its sheet; until they are in, a change is made without the motion.
   * @type {typeof import("../core/motion.js") | undefined} */
  let motion;
  /** @type {Promise<void> | undefined} */
  let moving;
  const move = () => {
    moving ??= Promise.all([
      import("../core/motion.js"),
      styled("/css/library-motion.css"),
      // Named here so that it comes beside motion.js, not after it.
      import("../core/still.js"),
    ]).then(
      ([m]) => {
        motion = m;
      },
      () => {
        moving = undefined;
      },
    );
  };
  afterPaint(move);
  /** The section that was asked for by its name or address: it stays the marked one until the reader scrolls. */
  let held = location.hash.slice(1);
  /** @type {string | undefined} */
  let marked;

  const hosts = () => /** @type {HTMLElement[]} */ ([...view.children].filter((s) => s.id));

  /** The section at the window's top; over the last window's height of the page the line goes down to its foot, so the last ones get their turn. */
  function reading() {
    const most = root.scrollHeight - innerHeight;
    const span = Math.min(innerHeight, most);
    const line = span > 0 ? innerHeight * Math.max(0, 1 - (most - scrollY) / span) : 0;
    const all = hosts();
    return all.filter((s) => s.getBoundingClientRect().top <= Math.max(line, 100)).at(-1) ?? all[0];
  }

  function mark() {
    const on = (hosts().find((s) => s.id === held) ?? reading())?.id;
    if (on === marked) return;
    marked = on;
    for (const row of /** @type {NodeListOf<HTMLElement>} */ (list.querySelectorAll("a"))) {
      const is = row.getAttribute("href") === `#${on}`;
      if (!is) row.removeAttribute("aria-current");
      else {
        row.setAttribute("aria-current", "true");
        // Where the names have less room than they need, the marked one is in sight.
        const [at, foot] = [row.offsetTop, row.offsetTop + row.offsetHeight];
        if (at < side.scrollTop || foot > side.scrollTop + side.clientHeight)
          side.scrollTo(0, at - (side.clientHeight - row.offsetHeight) / 2);
      }
    }
  }

  let due = 0;
  addEventListener(
    "scroll",
    () => {
      due ||= requestAnimationFrame(() => {
        due = 0;
        mark();
      });
    },
    { passive: true },
  );
  const free = () => {
    held = "";
  };
  for (const by of ["wheel", "touchmove", "keydown", "pointerdown"]) addEventListener(by, free, { passive: true });

  function hold() {
    const at = hosts().find((s) => s.id === location.hash.slice(1));
    if (!at) return;
    held = at.id;
    mark();
    // In a window that shows them all nothing moves, so the cards themselves say which they are.
    for (const card of at.querySelectorAll(".card"))
      card.animate({ backgroundColor: ["var(--sel)", "var(--surface)"] }, { duration: 900, easing: "ease-out" });
  }
  addEventListener("hashchange", hold);
  list.addEventListener("click", (e) => {
    const row = /** @type {Element} */ (e.target).closest("a");
    // The page is back before the browser goes to the section.
    if (row) flat?.shut();
    // The same name once more changes no address.
    if (row?.getAttribute("href") === location.hash) hold();
  });
  // A section over it that is filled later does not push away what was asked for.
  new ResizeObserver(() => {
    const at = held && hosts().find((s) => s.id === held);
    if (at) atOnce(() => at.scrollIntoView());
    mark();
  }).observe(view);
  side.replaceChildren(list, el("div", { class: "list" }, rest));

  // ---- The sidebar where it has no room
  const narrow = matchMedia("(max-width: 719.98px)");
  const toggle = el("button", { class: "framed fm-apart fm-s0", type: "button", "data-feature": "sections-side" }, [
    icon({ ...LIBRARY_ICONS, ...CHROME_ICONS }["panel-left"] ?? []),
  ]);
  const dock = el("div", { class: "fm-dock", hidden: "" }, [
    el("div", { class: "fm-bars" }, [el("div", { class: "fm-bar glass" }, [toggle])]),
  ]);
  const scrim = el("div", { class: "fm-scrim" });
  let over = false;
  function lay(/** @type {boolean} */ open) {
    over = open && narrow.matches && parts.length > 0;
    const words = over ? F.hideSidebar : F.showSidebar;
    toggle.setAttribute("aria-expanded", String(over));
    toggle.setAttribute("aria-label", words);
    toggle.title = words;
    dock.hidden = !narrow.matches || parts.length === 0;
    settleDock(dock, byId("fm-main"));
    const away = parts.length === 0 || (narrow.matches && !over);
    if (motion) motion.slide(side, away, -1);
    else side.hidden = away;
    if (over) byId("app").append(scrim);
    else scrim.remove();
  }
  function fit() {
    byId("fm-main").dataset.layout = narrow.matches ? "narrow" : "wide";
    // Without the sidebar it stands over the cards, once the page is pulled down, as in the Library.
    if (narrow.matches) view.before(field);
    else list.prepend(field);
    field.hidden = narrow.matches && !flat?.isOpen();
    lay(false);
  }
  const pull = () => {
    if (narrow.matches && scrollY <= 0 && !over) field.hidden = false;
  };
  let touchY = 0;
  addEventListener("touchstart", (e) => (touchY = e.touches[0]?.clientY ?? 0), { passive: true });
  addEventListener("touchmove", (e) => (e.touches[0]?.clientY ?? 0) - touchY > 50 && pull(), { passive: true });
  addEventListener("wheel", (e) => e.deltaY < -20 && pull(), { passive: true });
  toggle.addEventListener("click", () => lay(!over));
  scrim.addEventListener("click", () => lay(false));
  side.addEventListener("click", (e) => {
    if (/** @type {Element} */ (e.target).closest("a")) lay(false);
  });
  addEventListener("keydown", (e) => {
    if (e.key !== "Escape" || !over) return;
    lay(false);
    toggle.focus();
  });
  narrow.addEventListener("change", fit);
  byId("app").append(dock);
  document.addEventListener("pointerover", (e) => (motion ? motion.hover(e) : move()));
  // A right click on a row is its menu, as on a file.
  view.addEventListener("contextmenu", (e) => {
    const more = /** @type {Element} */ (e.target).closest(".row")?.querySelector("[aria-haspopup=menu]");
    if (!more) return;
    e.preventDefault();
    more.dispatchEvent(new CustomEvent("rowmenu", { detail: { x: e.clientX, y: e.clientY } }));
  });

  return {
    /** The sections as they now are. None is no sidebar (a page that did not load). @param {Section[]} all */
    draw(all) {
      parts = all;
      field.hidden = all.length === 0;
      if (all.length === 0) return lay(false);
      list.replaceChildren(...all.map((s) => place(`#${s.id}`, s.mark, s.name)));
      redraw(
        view,
        all.map((s) =>
          el("section", { id: s.id, class: "part", "aria-labelledby": `h-${s.id}` }, [
            el("h2", { id: `h-${s.id}`, class: "part-head" }, [s.name]),
            ...s.kids,
          ]),
        ),
      );
      fit();
      marked = undefined;
      mark();
    },
  };
}
