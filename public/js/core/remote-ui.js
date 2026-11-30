// The phone's remote (design.md section 7, Phone page), its stylesheet first. Markup: a.html's #remote-parts.
/** @import {PhoneView} from "../../../src/shared/protocol.ts" */
/** @import {PhonePage} from "../types.js" */

import { tuneOf } from "../shared/session.js";
import { createApi } from "./api.js";
import { pagesOf, swipeStep } from "./demo.js";
import { isVideo, itemName } from "./format.js";
import { refused, styled } from "./lazy.js";
import { canPresent, createRemote } from "./remote.js";
import { el, setText } from "./ui.js";

await styled("/css/remote.css");
// A link row's tap asks the screen (LINK-02); without it the row still opens the link on the phone.
const links = await import("./link-ask.js").catch(() => null);

const api = createApi();

/**
 * @param {PhonePage} c
 * @param {(view: PhoneView) => void} onView
 * @returns {(on: boolean) => void} shows or takes away the remote
 */
export function mount(c, onView) {
  const parts = /** @type {HTMLTemplateElement} */ (document.getElementById("remote-parts")).content;
  const preview = /** @type {HTMLElement} */ (parts.querySelector(".preview"));
  const note = /** @type {HTMLElement} */ (parts.querySelector("[data-note]"));
  const bubbles = /** @type {HTMLElement} */ (parts.querySelector(".bubbles"));
  const count = /** @type {HTMLElement} */ (preview.querySelector(".count"));
  const present = /** @type {HTMLButtonElement} */ (bubbles.querySelector("[data-present]"));
  const back = /** @type {HTMLButtonElement} */ (bubbles.querySelector("[data-step='-1']"));
  const ahead = /** @type {HTMLButtonElement} */ (bubbles.querySelector("[data-step='1']"));
  const play = /** @type {HTMLButtonElement} */ (bubbles.querySelector("[data-play]"));
  const sound = /** @type {HTMLButtonElement} */ (bubbles.querySelector("[data-sound]"));
  const list = /** @type {HTMLElement} */ (document.getElementById("file-list"));
  const panel = /** @type {HTMLElement} */ (document.querySelector(".column > .actions"));
  const column = /** @type {HTMLElement} */ (list.parentElement);
  let on = false;
  const answered = links?.mount(c, onView, () => on);
  let drawn = "";
  /** A paged item: the one the preview shows. */
  let paged = false;
  /**
   * The notes (core/notes.js), loaded at the first Present of a paged item and told on every `place`, which every
   * paint and resize ends in; a failed load leaves the plain layout.
   * @type {Promise<(() => void) | void> | undefined}
   */
  let notes;

  // The slide and the notes sit over the panel only where the list above them keeps two rows (remote.css holds the list
  // at two): where the column would then overflow, the slide gives way first, then the notes, and Previous and Next
  // still step. The slot check measures the column; no viewport width decides.
  const place = async () => {
    (await notes)?.();
    const box = column.querySelector(":scope > .notes");
    if (paged && !preview.isConnected) (box ?? panel).before(preview);
    const full = () => column.scrollHeight > column.clientHeight;
    if (!paged || full()) preview.remove();
    if (full()) box?.remove();
  };
  addEventListener("resize", place);

  const remote = createRemote({
    view: () => c.view,
    post: (command) => api.post("/api/control", command, c.pid, true),
    adopt: onView,
    refused: refused("The Screen Didn't Change"),
    paint,
  });

  function paint() {
    answered?.();
    const v = c.view;
    const at = remote.at();
    const item = at && v?.items.find((x) => x.id === at.item);
    if (!on || !v || !at || !item) {
      paged = false;
      place();
      note.remove();
      bubbles.remove();
      return;
    }
    if (!bubbles.isConnected) panel.prepend(bubbles);
    for (const row of list.querySelectorAll("[data-id]")) {
      if (row.getAttribute("data-id") === at.item) row.setAttribute("aria-current", "true");
      else row.removeAttribute("aria-current");
    }
    const pages = pagesOf(item, v);
    const video = isVideo(item);
    // Only a paged item has a preview: a photo, video or link row already shows what the screen does.
    const key = `${at.item}:${at.page}`;
    if (pages && key !== drawn) {
      drawn = key;
      const kind = item.kind === "file" && item.type === "pdf" ? "Page" : "Slide";
      preview.setAttribute("aria-label", `${itemName(item)}, ${kind} ${at.page} of ${pages.length}`);
      // The demo's page is a picture, so the browser fetches the format it picks; a live deck's is drawn from what the
      // pairing reads (core/live-pages.js: the credential is a header, which an <img> cannot send).
      const p = pages[at.page - 1];
      const slide =
        c.info?.mode === "live"
          ? import("./live-pages.js").then((m) => {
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
      // Another item cross-fades over the last (core/crossfade.js); not loaded, the page swaps at once.
      const tally = `${at.page} / ${pages.length}`;
      slide
        .then(({ pic, ready }) =>
          import("./crossfade.js").then(
            // The decoded page can change the preview's height: place again once it lands.
            (m) =>
              m
                .swap(preview, pic, count, tally, () => drawn === key, ready)
                .then((landed) => {
                  if (landed) place();
                }),
            () => {
              preview.replaceChildren(pic, count);
              setText(count, tally);
            },
          ),
        )
        .catch(() => {});
    }
    paged = !!pages;
    if (at.present && pages)
      notes ??= import("./notes.js").then(
        (m) => m.mount(c, () => on && remote.at(), place),
        () => {},
      );
    // The screen holds sound until a tap there: the phone says so under the list.
    if (video && at.sound === "blocked") {
      if (!note.isConnected) list.after(note);
    } else note.remove();
    // After the note: it changes the column's height, which decides whether the preview fits.
    place();
    // A video's bubbles play and sound, not step.
    for (const [b, on] of /** @type {const} */ ([
      [play, tuneOf(at).play],
      [sound, tuneOf(at).sound === "on"],
    ])) {
      b.hidden = !video;
      b.setAttribute("aria-pressed", String(on));
      b.children[0]?.toggleAttribute("hidden", !on);
      b.children[1]?.toggleAttribute("hidden", on);
    }
    back.hidden = ahead.hidden = video;
    back.disabled = !pages || at.page === 1;
    ahead.disabled = !pages || at.page === pages.length;
    present.disabled = !canPresent(item, v);
    setText(present, at.present ? "Stop" : "Present");
    present.classList.toggle("primary", at.present);
    present.classList.toggle("secondary", !at.present);
  }

  list.addEventListener("click", (e) => {
    const row = on && e.target instanceof Element && e.target.closest("[data-id]");
    if (row) remote.tap({ item: row.getAttribute("data-id") ?? "" });
  });
  bubbles.addEventListener("click", (e) => {
    const b = e.target instanceof Element && e.target.closest("button");
    if (!b || b.disabled) return;
    if (b === present) remote.tap({ present: true });
    else if (b === play) remote.tap({ play: true });
    else if (b === sound) remote.tap({ sound: true });
    else remote.tap({ step: Number(b.getAttribute("data-step")) });
  });
  // A tap on a half steps that way, as does a swipe; a drag is no tap.
  let x = 0;
  let y = 0;
  preview.addEventListener("pointerdown", (e) => {
    [x, y] = [e.clientX, e.clientY];
  });
  // touch-action: pan-y (remote.css) leaves vertical drags to the page, which cancels the pointer: no pointerup.
  preview.addEventListener("pointerup", (e) => {
    const step = swipeStep(e.clientX - x, e.clientY - y);
    if (step) remote.tap({ step });
  });
  preview.addEventListener("click", (e) => {
    if (Math.hypot(e.clientX - x, e.clientY - y) > 10) return;
    const box = preview.getBoundingClientRect();
    remote.tap({ step: e.clientX < box.left + box.width / 2 ? -1 : 1 });
  });

  return (next) => {
    on = next;
    paint();
  };
}
