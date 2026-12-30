// What the preview pane and the information sheet say of the selection: its picture, its name and its Information rows;
// for several items a stack of their pictures and their total; for a failed file its card. Both draw it the same way.
/** @import {State} from "./state.js" */
/** @import {Item} from "./tree.js" */
import { fontsLine } from "../core/copy-fonts.js";
import { F } from "../core/copy-library.js";
import { M } from "../core/copy-library-menus.js";
import { V } from "../core/copy-library-pane.js";
import { loader, setProgress } from "../core/loader.js";
import { toast } from "../core/toast.js";
import { el, icon } from "../core/ui.js";
import { playerOf } from "../shared/links.js";
import { sizeLabel } from "../shared/units.js";
import { register } from "./commands.js";
import { bytesOf, infoRows } from "./info.js";
import { linkRows } from "./link-info.js";
import { picture } from "./list.js";
import { bigTile, boxMedia, hasPic } from "./media.js";
import { MENU_ICONS } from "./menu-icons.js";
import { isLink } from "./tree.js";

/** @param {string} shown @param {string} [full] */
const copyable = (shown, full = shown) =>
  el(
    "button",
    { class: "fm-copy", type: "button", "data-act": "copy-text", "data-arg": full, title: V.copyValue(shown) },
    [shown],
  );

register([
  {
    id: "copy-text",
    label: V.copy,
    keys: [],
    when: (_s, arg) => arg !== undefined,
    run: (arg) =>
      void navigator.clipboard.writeText(arg ?? "").then(
        () => toast({ title: V.copied, body: "", tone: "success", icon: MENU_ICONS.copy }),
        () => toast({ title: V.copyFailed, body: "", tone: "error" }),
      ),
  },
]);

/**
 * The bar floating under the phone's sheet and large view: the item's act (white) and Done (black).
 * @param {...Node} acts
 */
export const doneBar = (...acts) =>
  el("div", { class: "fm-controls glass" }, [
    ...acts,
    el("button", { class: "btn primary", type: "button", "data-close": "" }, [V.done]),
  ]);

/** The pictures of up to three items fanned on one spot. @param {Item[]} items */
const stack = (items) =>
  el(
    "div",
    { class: "fm-stack" },
    items.slice(0, 3).map((it) => el("span", {}, hasPic(it) ? picture(it) : [bigTile(it)])),
  );

/** Retries asked this visit, by file id: how many, and the ones running (the card stays up while they do). */
export const retries = {
  tried: new Map(/** @type {[string, number][]} */ ([])),
  running: new Set(/** @type {string[]} */ ([])),
};

/** Whether a file's failed card is up: it failed, or a retry of it is running. @param {Item} it */
export const failing = (it) => it.status === "failed" || retries.running.has(it.id);

/** The line under a failed file's title: the user's fix where there is one, else ours. @param {Item} it */
export const failLine = (it) => V.failWhy[it.code ?? ""] ?? V.failedOurs;

/** A running retry's button: its progress, over the upload's fill. @param {Item} it */
function retryBar(it) {
  const p = Math.round((it.status === "converting" ? it.progress : 0) * 100);
  const fill = loader(it.name, null);
  setProgress(fill, p / 100);
  return el("button", { class: "btn primary is-held", type: "button", "aria-disabled": "true" }, [
    fill,
    el("span", {}, [V.retryingPct(p)]),
  ]);
}

/**
 * A failed file's card: what it says, and Retry (its progress while it runs). On desktop Download goes before them; in
 * the phone's sheet it is the floating bar's, so Get Help takes its place.
 * @param {Item} it @param {boolean} [sheet]
 */
export function failCard(it, sheet = false) {
  // The row menu's Get Help glyph (support mails a person), so the command looks the same everywhere.
  const help = el("button", { class: "btn secondary", type: "button", "data-act": "support", "data-arg": it.id }, [
    icon(MENU_ICONS.mail),
    V.getHelp,
  ]);
  const running = retries.running.has(it.id);
  const retry = running
    ? retryBar(it)
    : el("button", { class: "btn primary", type: "button", "data-act": "retry", "data-arg": it.id }, [V.retry]);
  const download = el("button", { class: "btn secondary", type: "button", "data-act": "download", "data-arg": it.id }, [
    V.download,
  ]);
  // After a retry the card says it ran: back unchanged, it would read as if nothing happened.
  const tries = running ? 0 : (retries.tried.get(it.id) ?? 0);
  return el("div", { class: "fm-fix glass" }, [
    el("div", { class: "fm-why" }, [
      el("p", { class: "fm-fail" }, [F.failed]),
      ...(tries ? [el("p", { class: "small fm-tried" }, [V.retried(tries)])] : []),
      el("p", { class: "small" }, [failLine(it)]),
    ]),
    el("div", { class: "fm-fixb" }, sheet ? [help, retry] : [download, retry, help]),
  ]);
}

/**
 * The picture box. A link's picture opens its site, except a video's, which plays in place (its Play is a button, so the
 * box cannot be a link).
 * @param {Item} it @param {Node[]} kids
 */
function boxOf(it, kids) {
  if (!isLink(it) || !it.url || playerOf(it.url)) return el("div", { class: "fm-media" }, kids);
  return el(
    "a",
    {
      class: "fm-media",
      href: it.url,
      target: "_blank",
      rel: "noopener noreferrer",
      "aria-label": M.link.openNamed(it.name),
    },
    kids,
  );
}

/**
 * The selection's face: the picture box then the information, or for several items their stack and total.
 * @param {State} s @param {{sheet?: boolean, repaint: () => void}} o @returns {HTMLElement[]}
 */
export function detail(s, { sheet = false, repaint }) {
  const { tree } = s;
  const items = tree ? [...s.sel].flatMap((id) => tree.byId.get(id) ?? []) : [];
  const [it] = items;
  if (!tree || !it) return [];
  if (items.length > 1) {
    const total = items.reduce((n, item) => n + bytesOf(tree, item), 0);
    return [
      el("div", { class: "fm-media" }, [stack(items)]),
      el("div", { class: "fm-info" }, [
        el("h2", {}, [V.selected(V.nItems(items.length))]),
        el("p", { class: "small" }, [V.inTotal(sizeLabel(total))]),
      ]),
    ];
  }
  const rows = isLink(it) ? linkRows(it, s.now, s.answer) : infoRows(tree, it, s.now);
  // A failed file on the phone: its card leads the sheet in the tile's place (the red tile says only what the card does).
  const lead =
    failing(it) && sheet ? failCard(it, true) : boxOf(it, boxMedia(it, { sheet, slide: s.slide[it.id] ?? 0, repaint }));
  // The chooser says the fonts of what is ticked over its Approve (phone/fonts.js).
  const note = V.heldWhy[it.code ?? ""] || (s.chooser ? "" : fontsLine(it.fonts ?? []));
  return [
    lead,
    el("div", { class: "fm-info" }, [
      el("h2", {}, [copyable(it.name)]),
      ...(note ? [el("p", { class: "small" }, [note])] : []),
      el(
        "dl",
        {},
        rows.flatMap(([label, value, full]) => [el("dt", {}, [label]), el("dd", {}, [copyable(value, full)])]),
      ),
    ]),
  ];
}
