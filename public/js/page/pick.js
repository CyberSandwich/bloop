// Choosing files of the library for a public page: those of a kind that can be shown and are not shown yet, newest first,
// with a field that finds one by its name. Several for the page, one for its picture.
import { messageCard } from "../core/ask.js";
import { PAGE as T } from "../core/copy-page.js";
import { fileRow } from "../core/file-rows.js";
import { openModal } from "../core/modal.js";
import { el } from "../core/ui.js";
import { dateLabel } from "../shared/date.js";
import { button, call, kindOfFile, refused, say, tileOf } from "./parts.js";

/** @import {Kind} from "./parts.js" */
/** @import {Thing} from "./show.js" */
/** @typedef {import("../../../src/shared/protocol.ts").LibraryTree["files"][number]} LibraryFile */

/** Rows drawn at once: a longer library is found by typing. */
const ROWS_MAX = 200;
/** What one request shows (contract/public.ts `showBody`). */
const PICK_MAX = 50;

/** A file's name without its extension: what a page would call it. @param {string} name @param {string} ext */
const bare = (name, ext) => (name.toLowerCase().endsWith(`.${ext}`) ? name.slice(0, -ext.length - 1) : name);

/**
 * @param {object} o
 * @param {string} o.title
 * @param {readonly Kind[]} o.kinds
 * @param {ReadonlySet<string>} o.shown library ids to leave out
 * @param {boolean} [o.one]
 * @returns {Promise<Thing[] | null>} null when canceled
 */
export async function pickFiles({ title, kinds, shown, one = false }) {
  const res = await call("GET", "/api/library/tree");
  if (!res.ok) {
    if (res.status !== 401) refused(res.error);
    return null;
  }
  /** @type {LibraryFile[]} */
  const files = res.value.files;
  const things = files
    .filter((f) => f.purgeAfter === undefined && !f.disabled && f.status !== "checking" && !shown.has(f.id))
    .sort((a, b) => b.updatedAt - a.updatedAt)
    .flatMap((f) => {
      const ext = f.ext.toLowerCase();
      const kind = kindOfFile(ext);
      return kind && kinds.includes(kind)
        ? [{ source: f.id, kind, title: bare(f.name, ext), name: f.name, at: f.updatedAt }]
        : [];
    });
  return new Promise((resolve) => {
    /** @type {Set<string>} */
    const ticks = new Set();
    /** @type {Thing[] | null} */
    let chosen = null;
    const find = el("input", {
      class: "field",
      type: "search",
      "aria-label": T.pickSearch,
      placeholder: T.pickSearch,
      autocomplete: "off",
      spellcheck: "false",
    });
    const list = el("div", { class: "list owner-scroll owner-pick", role: "group", "aria-label": title });
    const go = el("button", { class: "framed fm-ink", type: "submit" }, [T.choose]);
    const draw = () => {
      const typed = find.value.trim().toLowerCase();
      const rows = things.filter((t) => t.name.toLowerCase().includes(typed)).slice(0, ROWS_MAX);
      list.replaceChildren(
        ...rows.map((t) => {
          const input = el("input", { type: one ? "radio" : "checkbox", name: "pick", value: t.source });
          input.checked = ticks.has(t.source);
          return fileRow({
            tag: "label",
            lead: [input],
            picture: [tileOf(t.kind)],
            name: t.name,
            line: el("span", { class: "small" }, [`${T.kind[t.kind]} · ${dateLabel(t.at)}`]),
          });
        }),
        ...(rows.length ? [] : [el("p", { class: "small owner-none" }, [T.pickNone])]),
      );
    };
    find.addEventListener("input", draw);
    list.addEventListener("change", (e) => {
      const input = /** @type {HTMLInputElement} */ (e.target);
      if (one) ticks.clear();
      if (input.checked && ticks.size === PICK_MAX) {
        input.checked = false;
        return void say(T.pickMany, "", { tone: "warning" });
      }
      if (input.checked) ticks.add(input.value);
      else ticks.delete(input.value);
      go.disabled = ticks.size === 0;
    });
    const form = el("form", { class: "fm-btns" }, [button(T.cancel, () => dialog.close()), go]);
    const dialog = el("dialog", { class: "fm-dialog glass owner-sheet owner-picks", "aria-labelledby": "ask-title" }, [
      messageCard({ title }),
      ...(things.length ? [find] : []),
      list,
      form,
    ]);
    form.addEventListener("submit", (e) => {
      e.preventDefault();
      chosen = things.filter((t) => ticks.has(t.source));
      dialog.close();
    });
    dialog.addEventListener("close", () => resolve(chosen));
    go.disabled = true;
    draw();
    openModal(dialog, { light: false });
  });
}
