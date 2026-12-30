// The phone's remote (design.md section 7, Phone page), its stylesheet first. Markup: a.html's #remote-parts. Where each
// part stands is css/live.css's.
/** @import {PhoneView} from "../../../src/shared/protocol.ts" */
/** @import {PhonePage} from "../types.js" */

import { tuneOf } from "../shared/session.js";
import { createApi } from "./api.js";
import { keepAwake } from "./awake.js";
import { countLabel } from "./copy-phone.js";
import { PREPARING } from "./copy-screen.js";
import { pagesOf } from "./demo.js";
import { isVideo, itemName } from "./format.js";
import { refused, styled } from "./lazy.js";
import { buildsOf, buildTo, canPresent, createRemote } from "./remote.js";
import { converting } from "./states.js";
import { swipe } from "./swipe.js";
import { solved } from "./toast.js";
import { ariaFlag, el, setText } from "./ui.js";

const UNCHANGED = "Screen Unchanged";

await styled("/css/live.css");

const api = createApi();
/** A tap the room screen has not followed by now says so. */
const SLOW_MS = 1000;
const WAITING = "Waiting for the Screen";

/**
 * @param {PhonePage} c
 * @param {(view: PhoneView) => void} onView
 * @returns {(on: boolean) => void} shows or takes away the remote
 */
export function mount(c, onView) {
  const parts = /** @type {HTMLTemplateElement} */ (document.getElementById("remote-parts")).content;
  const part = (/** @type {string} */ s) => /** @type {HTMLElement} */ (parts.querySelector(s));
  const button = (/** @type {string} */ s) => /** @type {HTMLButtonElement} */ (parts.querySelector(s));
  const slot = part(".slot");
  const preview = part(".preview");
  const count = part(".count");
  const bubbles = part(".bubbles");
  const note = part("[data-note]");
  const tally = part(".tally");
  const onAir = part(".on-air");
  const [present, stop, black] = [button("[data-present]"), button("[data-stop]"), button("[data-black]")];
  const [back, ahead] = [button("[data-step='-1']"), button("[data-step='1']")];
  const [play, sound] = [button("[data-play]"), button("[data-sound]")];
  const list = /** @type {HTMLElement} */ (document.getElementById("file-list"));
  const ends = /** @type {HTMLElement} */ (document.getElementById("ends"));
  const column = /** @type {HTMLElement} */ (list.parentElement);
  const awake = keepAwake(navigator.wakeLock, document);
  let on = false;
  let drawn = "";
  /** The page the preview shows, for its neighbours. @type {{item: string, page: number, pages: string[], live: boolean} | null} */
  let shown = null;
  /** The live pages' module, once the first live page has loaded it. @type {typeof import("./live-pages.js") | undefined} */
  let reader;
  /**
   * The notes (core/notes.js), loaded at the first Present of a paged item and told on every paint and resize; a failed
   * load leaves the plain layout.
   * @type {Promise<(() => void) | void> | undefined}
   */
  let notes;
  const place = async () => (await notes)?.();
  addEventListener("resize", place);
  // A toast stands over the pads, never on them (live.css --toast-lift).
  new ResizeObserver(() =>
    document.documentElement.style.setProperty("--drive-h", `${bubbles.isConnected ? bubbles.offsetHeight : 0}px`),
  ).observe(bubbles);

  const remote = createRemote({
    view: () => c.view,
    post: async (command) => {
      const res = await api.post("/api/control", command, c.pid, true);
      if (res.ok) solved(UNCHANGED);
      return res;
    },
    adopt: onView,
    refused: refused(UNCHANGED),
    paint,
  });

  /** Since when the room screen has owed this phone its last tap; 0 when it owes none. */
  let owed = 0;
  /** @type {ReturnType<typeof setTimeout> | undefined} */
  let timer;
  /** Whether the room screen has not followed the last tap for SLOW_MS. */
  function slow() {
    const waits = on && (remote.busy() || !!c.view?.awaits);
    if (!waits) owed = 0;
    else if (!owed) owed = Date.now();
    clearTimeout(timer);
    const left = owed && owed + SLOW_MS - Date.now();
    if (left > 0) timer = setTimeout(paint, left);
    return !!owed && left <= 0;
  }

  /** What stands in the slide's place. @param {Node} node */
  const fill = (node) => slot.firstChild !== node && slot.replaceChildren(node);
  let faced = "";
  /** @param {string} key @param {() => Node} make */
  function face(key, make) {
    if (faced !== key || !slot.firstChild || slot.firstChild === preview) slot.replaceChildren(make());
    faced = key;
  }

  function paint() {
    const v = c.view;
    const at = remote.at();
    const item = at && v?.items.find((x) => x.id === at.item);
    const late = slow();
    awake.hold(on && !!at?.present);
    if (!on || !v || !at || !item) {
      place();
      for (const node of [slot, bubbles, onAir]) node.remove();
      return;
    }
    if (!slot.isConnected) list.after(slot);
    if (!bubbles.isConnected) column.append(bubbles);
    if (!onAir.isConnected) ends.after(onAir);
    // The one-device demo's way back shares Present's row.
    const home = ends.parentElement?.querySelector("[data-action='back']");
    if (home) {
      bubbles.querySelector("[data-action='back']")?.remove();
      home.className = "framed";
      present.before(home);
    }
    for (const row of list.querySelectorAll("[data-id]")) {
      const here = row.getAttribute("data-id") === at.item;
      ariaFlag(row, "aria-current", here);
      const word = row.querySelector(".on-screen");
      if (!here) word?.remove();
      else if (!word) row.querySelector(".small")?.prepend(el("span", { class: "on-screen" }, ["On Screen · "]));
    }
    const pages = pagesOf(item, v);
    // A step that came from elsewhere (the screen's keys, another phone) slides the same way; this phone's own is under way.
    const way = pages && shown?.item === at.item ? at.page - shown.page : 0;
    if (Math.abs(way) === 1 && !slide.busy()) slide.go(way, () => {});
    shown = pages ? { item: at.item, page: at.page, pages, live: c.info?.mode === "live" } : null;
    const video = isVideo(item);
    const can = canPresent(item, v);
    const key = `${at.item}:${at.page}`;
    const label = pages
      ? countLabel({
          noun: item.kind === "file" && item.type === "pdf" ? "Page" : "Slide",
          page: at.page,
          total: pages.length,
          ...buildsOf(at),
        })
      : null;
    // The room's state in the count's place, where the eye already is.
    const state = late ? WAITING : at.black ? "The Screen Is Black" : "";
    const pill = state || label?.pill || "";
    if (pages && label) preview.setAttribute("aria-label", `${itemName(item)}, ${label.name}`);
    setText(tally, pill);
    // A build turn keeps the picture: only the pill changes.
    if (label && key === drawn) setText(count, pill);
    if (pages && label) fill(preview);
    // A photo or a video has its own small picture, or its type's tile, large; anything else says why it has neither.
    else if (can) {
      const thumb = list.querySelector("[aria-current] .thumb");
      face(`${key}:${thumb?.localName}`, () =>
        el("div", { class: "face", "aria-hidden": "true" }, thumb ? [thumb.cloneNode(true)] : []),
      );
    } else {
      const why = converting(item) ? PREPARING : "No Preview for This File";
      face(why, () => el("p", { class: "wait" }, [why]));
    }
    if (pages && label && key !== drawn) {
      drawn = key;
      // The demo's page is a picture, so the browser fetches the format it picks; a live deck's is drawn from what the
      // pairing reads (core/live-pages.js: the credential is a header, which an <img> cannot send).
      const p = pages[at.page - 1];
      const slide =
        c.info?.mode === "live"
          ? import("./live-pages.js").then((m) => {
              reader = m;
              const { canvas, ready } = m.previewOf(c.pid ?? "", at.item, at.page);
              return {
                pic: el("picture", { "data-item": at.item }, [canvas]),
                ready,
              };
            })
          : Promise.resolve({
              pic: el("picture", { "data-item": at.item }, [
                el("source", { type: "image/avif", srcset: `${p}.avif` }),
                el("img", { src: `${p}.webp`, alt: "" }),
              ]),
              ready: undefined,
            });
      // Another item cross-fades over the last (core/motion.js); not loaded, the page swaps at once.
      slide
        .then(({ pic, ready }) =>
          import("./motion.js").then(
            // The decoded page gives the slide's place its shape.
            (m) =>
              m
                .swap(preview, pic, count, pill, () => drawn === key, ready)
                .then((landed) => {
                  if (!landed) return;
                  shape();
                  setText(count, tally.textContent ?? "");
                }),
            () => {
              preview.replaceChildren(pic, count);
              setText(count, pill);
            },
          ),
        )
        .catch(() => {});
    }
    if (at.present && pages)
      notes ??= import("./notes.js").then(
        (m) => m.mount(c, () => on && remote.at(), place, bubbles),
        () => (notes = undefined),
      );
    place();
    // The screen holds sound until a tap there. A deck's count shows what this says, so there it is for a screen reader.
    const muted = video && at.sound === "blocked";
    setText(note, state || (muted ? "Tap the screen once for sound" : (label?.name ?? "")));
    note.classList.toggle("sr", !!pages || !note.textContent);
    // A video's pads play and sound, not step; a photo has nothing to step through.
    for (const [b, on] of /** @type {const} */ ([
      [play, tuneOf(at).play],
      [sound, tuneOf(at).sound === "on"],
    ])) {
      b.hidden = !video;
      b.setAttribute("aria-pressed", String(on));
      b.children[0]?.toggleAttribute("hidden", !on);
      b.children[1]?.toggleAttribute("hidden", on);
    }
    back.hidden = ahead.hidden = !pages;
    const { step, steps } = buildsOf(at);
    back.disabled = !pages || (at.page === 1 && step === 0);
    ahead.disabled = !pages || (at.page === pages.length && step === steps);
    black.setAttribute("aria-pressed", String(!!at.black));
    bubbles.classList.toggle("is-on", at.present);
    // The one ink button is the next thing to do: Present, then Next.
    for (const b of [ahead, play]) b.classList.toggle("fm-ink", at.present);
    // Focus goes from the button that leaves to the one that takes its place.
    const had = document.activeElement;
    // An item only a later version can present has none of the three: its Stop would send nothing.
    stop.hidden = black.hidden = !(at.present && can);
    present.hidden = at.present || !can;
    if (had === present && at.present) stop.focus();
    else if ((had === stop || had === black) && !at.present) present.focus();
  }

  /** The slide's own shape, for the place it stands in (live.css --ratio). */
  function shape() {
    const pic = /** @type {any} */ (preview.querySelector("picture:not(.ghost):not([inert]) :is(img, canvas)"));
    const ratio = (pic?.naturalWidth || pic?.width) / (pic?.naturalHeight || pic?.height);
    if (ratio > 0) column.style.setProperty("--ratio", String(ratio));
  }
  preview.addEventListener("load", shape, true);

  list.addEventListener("click", (e) => {
    const row = on && e.target instanceof Element && e.target.closest("[data-id]");
    if (row) remote.tap({ item: row.getAttribute("data-id") ?? "" });
  });
  present.addEventListener("click", () => remote.tap({ present: true }));
  stop.addEventListener("click", () => remote.tap({ present: true }));
  black.addEventListener("click", () => remote.tap({ black: true }));
  play.addEventListener("click", () => remote.tap({ play: true }));
  sound.addEventListener("click", () => remote.tap({ sound: true }));
  back.addEventListener("click", () => turn(-1));
  ahead.addEventListener("click", () => turn(1));
  /** Next (1) or Prev (-1): a build, or the picture back from black, changes the pill only; a page slides, Prev landing on its last build. */
  function turn(/** @type {number} */ dir) {
    const from = remote.at();
    if (from && (from.black || buildTo(from, dir) !== null)) remote.tap({ step: dir });
    else slide.go(dir, () => remote.tap({ step: dir }));
  }
  // A drag follows the finger and the pads step the same way; a tap on the slide does nothing, so none is made by a grip.
  // touch-action: pan-y (live.css) leaves vertical drags to the page.
  const slide = swipe(preview, {
    face: () => preview.querySelector(":scope > picture:not(.ghost):not([inert]) :is(img, canvas)"),
    ghost: (dir) => {
      const n = shown ? shown.page + dir : 0;
      if (!shown || n < 1 || n > shown.pages.length) return null;
      if (shown.live) return reader ? el("picture", {}, [reader.previewOf(c.pid ?? "", shown.item, n).canvas]) : null;
      const base = shown.pages[n - 1];
      return el("picture", {}, [
        el("source", { type: "image/avif", srcset: `${base}.avif` }),
        el("img", { src: `${base}.webp`, alt: "" }),
      ]);
    },
    can: (dir) => !!shown && shown.page + dir >= 1 && shown.page + dir <= shown.pages.length,
    step: (dir) => remote.tap({ slide: dir }),
  });

  return (next) => {
    on = next;
    paint();
  };
}
