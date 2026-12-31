// What stands round the file on the room screen's page until it is presented, as in the account's view of one: over it its picture
// and name, which open the session's files, to put another on the page; beside it its pages, small (library/large-rail.js), to
// turn to one. A turn or a pick here is the phone's too, and the phone's is shown here (viewer.js).
/** @import {Item, ScreenView} from "../../src/shared/protocol.ts" */
import { thumbOf } from "./core/demo.js";
import { itemName } from "./core/format.js";
import { ICONS } from "./core/icons.js";
import { palette } from "./core/kinds.js";
import { openMenu } from "./core/menu.js";
import { nameParts } from "./core/name.js";
import { pageCount } from "./core/page-count.js";
import { cover } from "./core/thumb.js";
import { kindTile, pictureOr } from "./core/tiles.js";
import { byId, el, icon } from "./core/ui.js";
import { glyphOf } from "./shared/formats.js";

/** @param {Item} item */
const tileOf = (item) =>
  item.kind === "file"
    ? kindTile({ glyph: glyphOf(item.type), palette: palette(item.type) })
    : kindTile({ glyph: item.kind, palette: item.kind });

/** The widest a small page is read, in device pixels. */
const SMALL = 480;

/**
 * The column of pages, loaded with the first item that has any; without it the item stands alone.
 * @param {(page: number) => void} turn
 */
function createPages(turn) {
  const main = byId("main");
  /** @type {Promise<{rail: ReturnType<typeof import("./library/large-rail.js").createRail>, live: typeof import("./core/live-pages.js")} | null> | null} */
  let loaded = null;
  const load = () =>
    (loaded ??= Promise.all([import("./library/large-rail.js"), import("./core/live-pages.js")]).then(
      ([m, live]) => {
        const rail = m.createRail({
          scrolledTo() {},
          shaped: (ratio) => main.style.setProperty("--page-ar", String(ratio)),
          sized() {},
        });
        rail.node.addEventListener("click", (e) => {
          const page = /** @type {Element} */ (e.target).closest("[data-act='large-page']");
          if (page) turn(Number(page.getAttribute("data-arg")));
        });
        byId("files").after(rail.node);
        return { rail, live };
      },
      () => null,
    ));
  /** The same object for as long as its pages come from the same place: its reader goes with it. */
  let [held, from] = [/** @type {import("./library/tree.js").Item | null} */ (null), ""];
  let last = "";
  return (/** @type {Pages | null} */ now) => {
    main.classList.toggle("has-pages", !!now);
    last = JSON.stringify(now);
    if (!now && !loaded) return;
    const mine = last;
    void load().then((got) => {
      if (!got) return main.classList.remove("has-pages");
      if (mine !== last) return;
      if (!now) return got.rail.show(null, 0, "rail");
      const key = JSON.stringify([now.id, now.site, now.bundle]);
      if (key !== from) {
        const { site, bundle } = now;
        from = key;
        held = /** @type {import("./library/tree.js").Item} */ (
          /** @type {unknown} */ ({
            id: now.id,
            pages: now.pages,
            glyph: now.glyph,
            from: site
              ? got.live.previewsOf((n) => got.live.sitePicture(`${site[n - 1]}.webp`))
              : (/** @type {() => void} */ changed, /** @type {number} */ keep) =>
                  got.live.openDeck(bundle ?? "", changed, SMALL, keep),
          })
        );
      }
      got.rail.show(held, now.page, "rail", pageCount(now.page, now.pages));
    });
  };
}

/** @typedef {{id: string, glyph: string | null, pages: number, page: number, site: string[] | null, bundle: string | null}} Pages `site`: the demo's own; else read by `bundle` */

/** @param {{picks: (i: number) => boolean, pick: (i: number) => void, turn: (page: number) => void}} viewer */
export function createFileBar({ picks, pick, turn }) {
  const showPages = createPages(turn);
  const pic = el("span", { class: "fm-large-pic" });
  const title = el("h2");
  const name = /** @type {HTMLButtonElement} */ (
    el("button", { class: "fm-large-name glass", type: "button", title: "Files in This Session" }, [
      pic,
      title,
      icon(ICONS["chevron-up"], true),
    ])
  );
  /** @type {readonly Item[]} */
  let items = [];
  let [at, drawn] = [0, ""];
  /** What `seen` drew, by the item's id: read with the item itself, so it costs no byte more. @type {Map<string, HTMLCanvasElement>} */
  const pics = new Map();
  /** @type {ReturnType<typeof openMenu> | null} */
  let list = null;
  name.addEventListener("click", () => {
    list = openMenu({
      opener: name,
      label: "Files in This Session",
      items: items.map((item, i) => ({
        label: itemName(item),
        icon: ICONS.check,
        checked: i === at,
        disabled: i !== at && !picks(i),
        run: () => pick(i),
      })),
      closed: () => {
        list = null;
      },
    });
  });
  byId("files").append(name);
  const close = () => list?.close();
  const ids = (/** @type {readonly Item[]} */ of) => of.map((x) => x.id).join();
  return {
    close,
    /** The session is over: nothing of its files stays on a screen others use. */
    clear() {
      close();
      showPages(null);
      [items, drawn] = [[], ""];
      pics.clear();
      pic.replaceChildren();
      title.replaceChildren();
    },
    /**
     * @param {ScreenView} view @param {number} i the one on the page @param {Pages | null} pages its pages, where it has several
     * @param {boolean} presenting it fills the screen: an open list goes, and the pages wait until they are seen again
     */
    show(view, i, pages, presenting) {
      // Its rows are places: with other files, or in another order, each would put the wrong one on the page.
      if (presenting || ids(items) !== ids(view.items)) close();
      if (!presenting) showPages(pages);
      [items, at] = [view.items, i];
      const item = items[i];
      if (!item) return;
      // The list is a popover: without them the name is a name.
      name.disabled = items.length < 2 || !("showPopover" in name);
      const now = JSON.stringify(item);
      if (now === drawn) return;
      drawn = now;
      pic.replaceChildren(pics.get(item.id) ?? pictureOr(thumbOf(item, view), () => tileOf(item)));
      title.replaceChildren(...nameParts(itemName(item)));
    },
    /** The item on the page is drawn: its first page or its photo, small, is its picture from now on. @param {HTMLCanvasElement} from */
    seen(from) {
      const item = items[at];
      if (!item || pics.has(item.id) || !from.width) return;
      const small = cover({ source: from, w: from.width, h: from.height });
      small.className = "thumb";
      small.ariaHidden = "true";
      pics.set(item.id, small);
      pic.replaceChildren(small);
    },
  };
}
