// The preview sheet (design-surfaces.md "Library"), by the file's tier (formats.js `previewTier`): a picture, a film or
// text inline, the rendition's pages read one by one (core/live-pages.js), or the thumbnail and Preparing until the
// conversion it waits on has finished, behind a 5-minute `/p/` link minted on the row's pointerdown. A file it cannot
// show gets the file card with Download.
/** @import {Row} from "./model.js" */
import { reasonOf, T } from "../core/copy-library.js";
import { fontSentence, P, pagesWord } from "../core/copy-library-preview.js";
import { loader } from "../core/loader.js";
import { swipe } from "../core/swipe.js";
import { el, setText } from "../core/ui.js";
import { FORMATS, isNative, previewTier } from "../shared/formats.js";
import { MINUTE_MS, sizeLabel } from "../shared/units.js";
import { canTick, converted, extOf, kindWord } from "./model.js";
import { openMenu } from "./nav.js";
import { glyph, tile } from "./row-view.js";
import { head, sheet } from "./sheet.js";
import { api, codeOf, fileRow, path, state } from "./state.js";
import { download, say, setTick } from "./writes.js";

/** A link refreshes this long before it lapses, so a step never fetches with a dead one. */
const EARLY_MS = 15_000;
/** "Preparing" this long reads as slow (design.md). */
const LONG_MS = 5 * MINUTE_MS;

/** The width of the converter's small pages: a stage wider than that has room for Rename. */
const SMALL_PAGE = 480;

/**
 * What the sheet shows of a row now: `card` the file card, `wait` the thumbnail and Preparing, `pages` the rendition's
 * pages, `text`, `image` or `video` the file inline. `asset` is what the /preview mint is asked for; `rels` the names
 * under its link that are tried in turn ("" for the link itself).
 * @typedef {{show: "card" | "wait" | "pages" | "text" | "image" | "video", asset: "bundle" | "original", rels: string[]}} View
 */

/** @param {Row} row @returns {View} */
function viewOf(row) {
  const ext = extOf(row.ext);
  /** @type {View} */
  const card = { show: "card", asset: "original", rels: [] };
  if (!ext || state.list?.switches.previews !== "on" || row.disabled) return card;
  const tier = previewTier(ext, converted(row));
  // A conversion that failed is never coming: the card says why.
  if (tier === "thumb-only") return row.derived.state === "failed" ? card : { ...card, show: "wait" };
  if (tier === "pages") return (row.derived.pages ?? 0) > 0 ? { show: "pages", asset: "bundle", rels: [] } : card;
  const { kind, present } = FORMATS[ext];
  if (kind === "text") return { show: "text", asset: "original", rels: [""] };
  if (present === "image") return { show: "image", asset: "bundle", rels: ["i/1920.jpg"] };
  // The full encode, or the 720p when it is the final one (file-source/library.ts serves the same).
  if (present === "video") return { show: "video", asset: "bundle", rels: ["m/0.mp4", "m/720.mp4"] };
  return { show: kind === "video" ? "video" : "image", asset: "original", rels: [""] };
}

/** @param {string} base @param {string} rel */
const urlOf = (base, rel) => (rel ? `${base}/${rel}` : base);

/** "slide" or "page", by the file's kind. @param {string} ext */
const unitOf = (ext) => pagesWord(ext, 1).replace(/^1 /, "");

/** A copy of a drawn page, for the neighbour a swipe brings in: the page's own canvas stays where it is shown. @param {HTMLCanvasElement} from */
function copyOf(from) {
  const to = /** @type {HTMLCanvasElement} */ (el("canvas", { "aria-hidden": "true" }));
  to.width = from.width;
  to.height = from.height;
  to.getContext("2d")?.drawImage(from, 0, 0);
  return to;
}

export function start() {
  /** @type {Map<string, Promise<{base: string, exp: number} | {code: string}>>} */
  const links = new Map();

  /**
   * A minted link, reused while it has more than EARLY_MS left; a refusal is never kept, so the next tap asks again.
   * @param {string} id @param {boolean} [fresh] @returns {Promise<{base: string, exp: number} | {code: string}>}
   */
  async function link(id, fresh = false) {
    const row = fileRow(id);
    if (!row) return { code: "not_found" };
    const { asset } = viewOf(row);
    const key = `${id}:${asset}`;
    const held = fresh ? null : await links.get(key);
    if (held && "exp" in held && held.exp - Date.now() > EARLY_MS) return held;
    const made = api
      .call("POST", `${path(id)}/preview`, { body: { asset } })
      .then((a) => (a.ok ? { base: String(a.value.base), exp: Number(a.value.exp) } : { code: codeOf(a) }));
    links.set(key, made);
    return made;
  }

  /** The row's pointerdown: the link is on its way before the tap lands. @param {string} id */
  function prefetch(id) {
    const row = fileRow(id);
    if (row && !["card", "wait"].includes(viewOf(row).show)) void link(id);
  }

  /** @param {string} id @param {HTMLElement | null} opener */
  async function open(id, opener) {
    const row = fileRow(id);
    if (!row || row.disabled) return;
    const title = el("h2", { id: "preview-title", tabindex: "-1" }, [row.name]);
    const line = el("p", { class: "small" }, []);
    const stage = el("div", { class: "lib-stage" });
    const notes = el("div", { class: "lib-body" });
    const actions = el("div", { class: "buttons" });
    // The page turned, said in the dialog: the page's own region is inert under a modal.
    const where = el("p", { class: "sr", role: "status" });
    const dialog = await sheet(
      "preview-title",
      [head(title), line, stage, notes, actions, where],
      opener,
      "lib-preview",
    );
    const wide = () => stage.clientWidth > SMALL_PAGE;
    const started = Date.now();
    let n = 1;
    let shownState = "";
    /** Whether the stage shows a page of several, which is what swipes. */
    let paged = false;
    /** @type {{base: string, exp: number} | null} */
    let current = null;
    /** The pages' reader and the link it reads under: a new link is a new reader. */
    /** @type {{deck: ReturnType<typeof import("../core/live-pages.js").openDeck>, base: string} | null} */
    let pages = null;
    /** What the stage drew of page n, its shot's state: a page landing repaints only when it changes that. */
    let drawn = "";
    /** A text file's view, read once a sheet. @type {Promise<HTMLElement[] | null> | null} */
    let text = null;

    const gone = () => {
      dialog.close();
      say({ title: T.gone, body: T.goneLine });
    };

    /** The link for the next step, minted again once it is near its end; a refusal closes the sheet. */
    async function fresh() {
      if (current && current.exp - Date.now() > EARLY_MS) return current;
      const got = await link(id, current !== null);
      if ("code" in got) {
        if (got.code === "not_found") gone();
        return null;
      }
      current = got;
      return got;
    }

    /** The file card: its tile, and the reason a failed conversion gave. @param {Row} now @param {string} reason */
    const card = (now, reason) =>
      stage.replaceChildren(
        el("div", { class: "lib-card" }, [
          tile({ ...now, thumb: undefined }),
          ...(reason ? [el("p", {}, [reason])] : []),
        ]),
      );

    /** @param {{ready: boolean, failed: boolean}} shot */
    const stateOf = (shot) => (shot.ready ? "ready" : shot.failed ? "failed" : "wait");

    /** A page landed or failed: the stage repaints only when that changes what it shows. */
    function landed() {
      const shot = pages?.deck.shot(n);
      if (paged && shot && stateOf(shot) !== drawn) void paintStage();
    }

    /** The pages' reader for this link; the widest page it reads is the stage's own width. @param {string} base */
    async function deckFor(base) {
      const { openDeck } = await import("../core/live-pages.js");
      if (pages?.base === base) return pages.deck;
      pages?.deck.stop();
      const deck = openDeck(`${base}/`, landed, stage.clientWidth * devicePixelRatio);
      pages = { deck, base };
      return deck;
    }

    async function paintStage() {
      const now = fileRow(id);
      if (!now) return gone();
      shownState = now.derived.state;
      paged = false;
      const view = viewOf(now);
      const count = now.derived.pages ?? 0;
      stage.classList.toggle("is-text", view.show === "text");
      const words = [kindWord(now.ext), sizeLabel(now.bytes)];
      if (view.show === "pages") words.push(pagesWord(now.ext, count));
      setText(line, words.join(" · "));
      const fonts = now.derived.fontsMissing ?? [];
      notes.replaceChildren(
        ...(fonts.length ? [el("p", { class: "lib-fonts" }, [glyph("triangle-alert"), fontSentence(fonts)])] : []),
      );
      if (view.show === "wait") {
        const ext = extOf(now.ext);
        const slow = Date.now() - started > LONG_MS || Date.now() - now.updatedAt > LONG_MS;
        const why =
          !ext || !isNative(ext)
            ? P.preparingOther
            : FORMATS[ext].glyph === "deck"
              ? P.preparingDeck
              : P.preparingPages;
        return stage.replaceChildren(
          loader(now.name, now.thumb ?? null),
          el("p", { class: "small" }, [why, ...(slow ? [" ", P.slow] : [])]),
        );
      }
      if (view.show === "card") return card(now, now.derived.state === "failed" ? reasonOf(now.refusal) : "");
      const got = await fresh();
      if (!got) return;
      if (view.show === "video")
        return stage.replaceChildren(
          el(
            "video",
            { controls: "", preload: "metadata" },
            view.rels.map((rel) => el("source", { src: urlOf(got.base, rel) })),
          ),
        );
      if (view.show === "image")
        return stage.replaceChildren(el("img", { src: urlOf(got.base, view.rels[0] ?? ""), alt: now.name }));
      if (view.show === "text") {
        if (!text) stage.replaceChildren(loader(now.name, now.thumb ?? null));
        text ??= import("./preview-text.js").then(async (m) => {
          const head = await m.readHead(api, got.base, now.bytes);
          return head ? m.textView(extOf(now.ext) ?? "txt", head) : null;
        });
        const shown = await text.catch(() => null);
        if (!shown) {
          text = null;
          return stage.replaceChildren(el("p", { class: "small" }, [T.notLoaded]));
        }
        return stage.replaceChildren(...shown);
      }
      const deck = await deckFor(got.base);
      const shot = deck.shot(n);
      drawn = stateOf(shot);
      paged = true;
      const prev = el("button", { class: "lib-half", type: "button", "aria-label": "Previous" });
      const next = el("button", { class: "lib-half next", type: "button", "aria-label": "Next" });
      prev.addEventListener("click", () => slide.go(-1));
      next.addEventListener("click", () => slide.go(1));
      shot.node.setAttribute("aria-label", `${unitOf(now.ext)} ${n}`);
      const face = shot.ready
        ? shot.node
        : shot.failed
          ? el("p", { class: "small" }, [T.notLoaded])
          : loader(now.name, n === 1 ? (now.thumb ?? null) : null);
      stage.replaceChildren(face, prev, next, el("p", { class: "count-pill glass" }, [`${n} / ${count}`]));
      // The next page is read while this one is looked at, so a step rarely waits.
      if (shot.ready && n < count) deck.shot(n + 1);
    }

    /** @param {number} delta */
    function step(delta) {
      const count = fileRow(id)?.derived.pages ?? 0;
      const to = Math.min(count, Math.max(1, n + delta));
      if (to === n) return;
      n = to;
      pages?.deck.retry(n);
      setText(where, `${unitOf(fileRow(id)?.ext ?? "")} ${n} of ${count}`);
      void paintStage();
    }

    // Only pages swipe: a video's drag scrubs, a picture is one page. The click ending a drag is swallowed by the helper.
    const gesture = new AbortController();
    dialog.addEventListener("close", () => {
      gesture.abort();
      pages?.deck.stop();
    });
    const slide = swipe(stage, {
      face: () => (paged ? stage.querySelector(":scope > canvas:not(.ghost):not([inert])") : null),
      ghost: (dir) => {
        const at = n + dir;
        const shot = pages && at >= 1 && at <= (fileRow(id)?.derived.pages ?? 0) ? pages.deck.shot(at) : null;
        return shot?.ready ? copyOf(shot.node) : null;
      },
      can: (dir) => n + dir >= 1 && n + dir <= (fileRow(id)?.derived.pages ?? 0),
      step,
      signal: gesture.signal,
    });
    // A video keeps its own keys, the text its scrolling, and a button its Space; elsewhere the arrows, Home and End
    // turn pages and Space never scrolls the page under the sheet. Escape is the dialog's (core/modal.js), which
    // returns focus to the row.
    dialog.addEventListener("keydown", (/** @type {KeyboardEvent} */ e) => {
      const target = /** @type {Element} */ (e.target);
      if (target.closest("video, input, .lib-plain") || e.altKey || e.metaKey || e.ctrlKey) return;
      const count = fileRow(id)?.derived.pages ?? 0;
      if (e.key === " " && !target.closest("button, a")) e.preventDefault();
      if (!paged) return;
      if (e.key === "ArrowRight" || e.key === "ArrowLeft") slide.go(e.key === "ArrowRight" ? 1 : -1);
      else if (e.key === "Home") step(1 - n);
      else if (e.key === "End") step(count - n);
      else return;
      e.preventDefault();
    });

    function paintActions() {
      const now = fileRow(id);
      if (!now) return;
      const save = el("button", { class: "btn secondary", type: "button" }, [T.download]);
      save.addEventListener("click", () => void download(id));
      /** @type {HTMLElement[]} */
      const parts = [save];
      if (wide()) {
        const rename = el("button", { class: "btn secondary", type: "button" }, [T.rename]);
        rename.addEventListener("click", () => {
          dialog.close();
          void openMenu(id, opener, "rename");
        });
        parts.push(rename);
      }
      if (canTick(now)) {
        const tick = el("button", { class: "btn primary", type: "button" }, [now.selected ? T.removeUp : T.addUp]);
        tick.addEventListener("click", async () => {
          await setTick(id, !now.selected);
          paintActions();
          /** @type {HTMLElement | null} */ (actions.querySelector(".btn.primary"))?.focus();
        });
        parts.push(tick);
      }
      actions.replaceChildren(...parts);
    }

    // The socket's `ready` refetches the list; the sheet turns into the pages, and gains its tick, without closing.
    const watcher = setInterval(() => {
      const now = fileRow(id);
      if (!now) return gone();
      if (now.derived.state === shownState) return;
      paintActions();
      void paintStage();
    }, 1000);
    dialog.addEventListener("close", () => clearInterval(watcher));

    paintActions();
    await paintStage();
  }

  return { prefetch, open };
}
