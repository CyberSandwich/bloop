// The words of a file's pages, page by page, as text: its owner reads them before anyone gets them, and an admin before they
// are let out. They can hold what the pictures hide.
import { messageCard } from "../core/ask.js";
import { PAGE as T } from "../core/copy-page.js";
import { openModal } from "../core/modal.js";
import { el } from "../core/ui.js";
import { TRY_LATER } from "../shared/errors.js";

/** @typedef {{hash: string, pages: {n: number, text: string, cut: boolean}[]}} Words */

/**
 * @param {object} o
 * @param {string} o.title the file's
 * @param {string} o.kind
 * @param {string} o.line what these words are to the reader
 * @param {() => Promise<{ok: true, value: Words} | {ok: false, error?: string}>} o.read
 * @param {(hash: string) => void} [o.agree] asked of the owner while nobody has them yet; else the sheet is only to read
 */
export async function textSheet({ title, kind, line, read, agree }) {
  const unit = kind === "deck" ? "Slide" : "Page";
  const res = await read();
  const pages = res.ok ? res.value.pages : [];
  const asks = !res.ok || agree !== undefined;
  const part = (/** @type {Words["pages"][number]} */ p) =>
    el("section", { class: "owner-words-page" }, [
      el("h3", {}, [`${unit} ${p.n}`]),
      p.text ? el("p", {}, [p.text]) : el("p", { class: "small" }, [T.textNone(unit.toLowerCase())]),
      ...(p.cut ? [el("p", { class: "small" }, [T.textCut])] : []),
    ]);
  const dialog = el("dialog", { class: "fm-dialog glass owner-sheet owner-text", "aria-labelledby": "ask-title" }, [
    messageCard({
      title: !res.ok ? T.textFail : agree ? T.textTitle : title,
      line: res.ok ? line : TRY_LATER,
    }),
    // A stop for Tab: a list that scrolls and holds no control is out of reach of the keyboard in Safari.
    ...(res.ok
      ? [el("div", { class: "owner-scroll", tabindex: "0", role: "region", "aria-label": title }, pages.map(part))]
      : []),
    el(
      "form",
      { class: "fm-btns", method: "dialog" },
      asks
        ? [
            el("button", { class: "framed", value: "" }, [T.cancel]),
            el("button", { class: "framed fm-ink", value: "go" }, [res.ok ? T.textShow : T.tryAgain]),
          ]
        : [el("button", { class: "framed fm-ink", value: "" }, [T.done])],
    ),
  ]);
  dialog.addEventListener("close", () => {
    if (dialog.returnValue !== "go") return;
    if (res.ok) agree?.(res.value.hash);
    else void textSheet({ title, kind, line, read, ...(agree ? { agree } : {}) });
  });
  openModal(dialog);
}
