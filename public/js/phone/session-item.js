// A session's item as the Library's own (library/tree.js Item), so the Library's large view draws it with no case of its own.
// What the Library reads by a link to a file's bundle, a phone that drives a session reads page by page as its pairing: the
// item carries that reader (`from`). A photo or a film is one page.
/** @import {Item, PhoneView} from "../../../src/shared/protocol.ts" */
/** @import {Item as Shown} from "../library/tree.js" */
import { pagesOf, photoOf, thumbOf } from "../core/demo.js";
import { headOf } from "../core/head.js";
import { ICONS } from "../core/icons.js";
import { itemName } from "../core/item-name.js";
import { palette } from "../core/kinds.js";
import { pairedPage, previewsOf } from "../core/live-pages.js";
import { converting, onStage } from "../core/states.js";
import { el } from "../core/ui.js";
import { textOf } from "../library/links.js";
import { fileItem } from "../library/tree.js";
import { FORMATS, isFormat, presentable } from "../shared/formats.js";

/** A page of a demo account: a picture of the site's own. @param {string} src @returns {Promise<Blob>} */
const sitePicture = (src) =>
  fetch(src).then((res) => (res.ok ? res.blob() : Promise.reject(Error(String(res.status)))));

/** Whether a picture's own file can stand for its preview: a browser shows it as it is. @param {Shown} it */
export const showsOwn = (it) => it.glyph === "image" && isFormat(it.ext) && presentable(it.ext, false);

/**
 * A picture from its own file, for one whose preview is missing. It is asked for as it is drawn, so for the one in view
 * alone, never a neighbor; one still loading when another is drawn is stopped. An <img>, not a canvas: a picture of any
 * size is decoded as the browser sees fit.
 * @param {(id: string) => Promise<string | null>} original the link to the file itself, null where there is none
 * @returns {(it: Shown, repaint: () => void) => HTMLImageElement | "loading" | null} null: none, today's words
 */
export function originalPictures(original) {
  /** @type {Map<string, {img: HTMLImageElement, state: "loading" | "ready" | "failed"}>} */
  const held = new Map();
  return (it, repaint) => {
    if (!showsOwn(it)) return null;
    let mine = held.get(it.id);
    if (!mine) {
      // One that did not come is asked for again when it is next looked at.
      for (const [id, other] of held) {
        if (other.state === "ready") continue;
        other.img.removeAttribute("src");
        held.delete(id);
      }
      const img = /** @type {HTMLImageElement} */ (el("img", { alt: "", decoding: "async" }));
      // The box is drawn again with each view: without this the picture would fade in each time.
      img.style.animation = "none";
      const made = { img, state: /** @type {"loading" | "ready" | "failed"} */ ("loading") };
      mine = made;
      held.set(it.id, made);
      /** @param {"ready" | "failed"} state */
      const done = (state) => {
        if (held.get(it.id) !== made) return;
        made.state = state;
        repaint();
      };
      img.addEventListener("load", () => done("ready"));
      img.addEventListener("error", () => done("failed"));
      void original(it.id).then((url) => {
        if (held.get(it.id) !== made) return;
        if (url) img.src = url;
        else done("failed");
      });
    }
    return mine.state === "ready" ? mine.img : mine.state === "loading" ? "loading" : null;
  };
}

/** What stands for a page that did not load, with the way on. @param {() => void} again */
function lostPage(again) {
  const button = el("button", { class: "btn secondary", type: "button" }, ["Try Again"]);
  button.addEventListener("click", again);
  const says = { mark: ICONS["triangle-alert"], title: "Preview Didn't Load", line: "The screen may still show it" };
  return el("div", { class: "fm-lost" }, [headOf(says), button]);
}

/**
 * What reads the item's pages, or undefined where none can be had.
 * @param {Item} item @param {PhoneView} view @param {string} pid @param {boolean} paged
 * @returns {import("../library/tree.js").Reader | undefined}
 */
function readerOf(item, view, pid, paged) {
  if (item.kind !== "file" || !(paged || onStage(item))) return undefined;
  // The demo's own files alone have pictures on this site; one added there is read as anywhere.
  const site = item.derived ? null : (pagesOf(item, view) ?? [photoOf(item, view)]);
  const open = previewsOf((n) => (site?.[n - 1] ? sitePicture(`${site[n - 1]}.webp`) : pairedPage(pid, item.id, n)));
  return (changed, keep) => {
    const deck = open(changed, keep);
    /** One node a page, so that a redraw keeps the focus on its button. @type {Map<number, HTMLElement>} */
    const lost = new Map();
    const words = (/** @type {number} */ n) => {
      const node =
        lost.get(n) ??
        lostPage(() => {
          lost.delete(n);
          deck.retry(n);
          changed();
        });
      lost.set(n, node);
      return node;
    };
    // A page of several says that it is missing; a photo or a film shows as its kind (core/remote-ui.js `media`).
    return { ...deck, ...(paged && { lost: words }) };
  };
}

/**
 * @param {Item} item @param {PhoneView} view @param {string} pid
 * @param {(id: string) => Promise<string | null>} original the link to a file itself, null where there is none
 * @returns {Shown}
 */
export function libraryItem(item, view, pid, original) {
  const pages = pagesOf(item, view)?.length ?? 0;
  const file = item.kind === "file" ? item : null;
  const base = fileItem(
    {
      id: item.id,
      name: itemName(item),
      ext: file?.type ?? "",
      kind: file ? FORMATS[file.type].glyph : "document",
      bytes: file?.size ?? 0,
      status: "ready",
      createdAt: 0,
      updatedAt: 0,
      disabled: false,
      // A demo account's deck has its pages from the site: nothing of it is prepared.
      derived: { state: pages ? "ready" : converting(item) ? "preparing" : file?.held ? "failed" : "ready", pages },
      space: null,
      ...(item.kind === "module" && { module: item.module }),
    },
    0,
  );
  if (item.kind === "module") return { ...base, glyph: null, palette: "module" };
  if (item.kind === "link")
    return { ...base, glyph: "link", palette: "link", label: "Link", url: item.url, pic: thumbOf(item, view) };
  if (file?.show === "text")
    return {
      ...base,
      palette: palette(file.type),
      text: async () => {
        const link = await original(file.id);
        return link ? textOf(base, link) : null;
      },
    };
  const from = readerOf(item, view, pid, pages > 0);
  return {
    ...base,
    palette: file ? palette(file.type) : "any",
    thumb: thumbOf(item, view),
    ...(from && { from }),
    // Until its link is there, and where there is none, its picture stands for it.
    ...(file?.show === "video" && { film: () => original(file.id) }),
  };
}
