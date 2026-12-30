// The name of a public page: the form that says as it is typed whether a name can be had, on /page for the first claim, in a
// dialog for a change and for a Share before there is a page.
import { messageCard } from "../core/ask.js";
import { PAGE as T } from "../core/copy-page.js";
import { openModal } from "../core/modal.js";
import { el } from "../core/ui.js";
import { dateLabel } from "../shared/date.js";
import { button, call, refused } from "./parts.js";
import { labeled, verdict } from "./sheet-parts.js";

/** @import {PageView} from "./parts.js" */

/** A name is asked about once the typing rests this long. */
const REST_MS = 300;

/**
 * @param {object} o
 * @param {PageView} o.page
 * @param {string} o.go the button's words
 * @param {(page: PageView) => void} o.done runs once the name is theirs, or waits for a look
 * @param {() => void} [o.cancel] in a dialog
 */
export function nameForm({ page, go, done, cancel }) {
  const input = el("input", {
    class: "field",
    "aria-describedby": "name-says name-most",
    autocomplete: "off",
    autocapitalize: "none",
    autocorrect: "off",
    spellcheck: "false",
    maxlength: "64",
    placeholder: T.namePlaceholder,
  });
  input.value = page.name ?? "";
  const says = el("p", { class: "owner-says", id: "name-says", role: "status" });
  const send = el(
    "button",
    { class: cancel ? "framed fm-ink" : "btn primary", type: "submit", "data-feature": "page-claim" },
    [go],
  );
  const typed = () => input.value.trim().toLowerCase();
  const tell = (/** @type {string} */ answer) => {
    const good = ["free", "yours", "keep", "looking"].includes(answer);
    const line = T.name[answer]?.(typed(), page.renameAt ? dateLabel(page.renameAt) : "") ?? "";
    says.classList.toggle("is-good", answer === "free");
    says.replaceChildren(...(line ? verdict(line, good) : []));
  };
  let rest = 0;
  const check = () => {
    clearTimeout(rest);
    const name = typed();
    if (name === "" || name === page.name) return tell(name && (page.newName ? "keep" : "yours"));
    rest = window.setTimeout(async () => {
      const res = await call("GET", `/api/page/name?try=${encodeURIComponent(name)}`);
      // An answer to what stands there now, or none: Take This Name says the rest.
      if (res.ok && name === typed()) tell(res.value.answer);
    }, REST_MS);
  };
  input.addEventListener("input", () => {
    tell("");
    check();
  });
  const form = el("form", {}, [
    labeled(T.nameLabel, input),
    says,
    el("p", { class: "small", id: "name-most" }, [T.namesMax]),
    el("div", { class: cancel ? "fm-btns" : "actions" }, [...(cancel ? [button(T.cancel, cancel)] : []), send]),
  ]);
  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    if (send.disabled || typed() === "") return input.focus();
    clearTimeout(rest);
    send.disabled = true;
    const res = await call("PUT", "/api/page/name", { name: typed() });
    send.disabled = false;
    if (!res.ok) return void refused(res.error, res.retryAfter);
    // Theirs, or theirs once a person has looked at it: the page says which.
    if (["yours", "looking"].includes(res.value.answer)) return done(res.value.page);
    tell(res.value.answer);
    input.focus();
  });
  check();
  return { form, input };
}

/**
 * The same in a dialog: a change, or the claim a Share needs first.
 * @param {PageView} page @param {{title: string, line: string, go: string}} words
 * @returns {Promise<PageView | null>} null when canceled
 */
export function askName(page, { title, line, go }) {
  return new Promise((resolve) => {
    const dialog = el("dialog", { class: "fm-dialog glass owner-sheet", "aria-labelledby": "ask-title" }, [
      messageCard({ title, line }),
    ]);
    /** @type {PageView | null} */
    let made = null;
    const { form, input } = nameForm({
      page,
      go,
      cancel: () => dialog.close(),
      done(view) {
        made = view;
        dialog.close();
      },
    });
    form.prepend(el("p", { class: "small owner-q", "aria-hidden": "true" }, ["bloop.here/"]));
    dialog.append(form);
    dialog.addEventListener("close", () => resolve(made));
    openModal(dialog, { light: false });
    input.focus();
    input.select();
  });
}
