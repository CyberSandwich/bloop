// The claim of a public page's link: a dialog as Add Link's, with one field that starts with bloop.here/. Once the typing
// rests the dialog turns green for a name that is free, and red, with a toast that says why, for one that can't be had.
// A claimed link is final.
/** @import {PageView} from "./parts.js" */
import { messageCard } from "../core/ask.js";
import { PAGE as T } from "../core/copy-page.js";
import { ICONS } from "../core/icons.js";
import { openModal } from "../core/modal.js";
import { styled } from "../core/sheet.js";
import { toast, untoast } from "../core/toast.js";
import { el } from "../core/ui.js";
import { isNewPageName, nameOf, PAGE_NAME_MAX } from "../shared/page-name.js";
import { button, call, refused, say } from "./parts.js";

/** How long the typing rests before the server is asked: a person has 120 requests a minute for all of the Library. */
const REST_MS = 400;

/** What a tap on a claim opens is dressed by these, wherever the tap was. */
const sheets = () =>
  Promise.all(["library-tokens", "library-menus", "page-sheets"].map((n) => styled(`/css/${n}.css`)));

/**
 * @param {PageView} page
 * @returns {Promise<PageView | null>} the page with its link claimed; null when canceled
 */
export async function claimName(page) {
  await sheets();
  return new Promise((resolve) => {
    const input = el("input", {
      "aria-label": T.nameLabel,
      autocomplete: "off",
      autocapitalize: "none",
      autocorrect: "off",
      spellcheck: "false",
      maxlength: String(PAGE_NAME_MAX),
      placeholder: T.namePlaceholder,
    });
    input.value = page.name ?? "";
    const field = el("label", { class: "fm-field" }, [el("span", { "aria-hidden": "true" }, ["bloop.here/"]), input]);
    const send = el("button", { class: "framed fm-ink", type: "submit", "data-feature": "page-claim" }, [T.claim]);
    const form = el("form", {}, [
      field,
      el("div", { class: "fm-btns" }, [button(T.cancel, () => dialog.close()), send]),
    ]);
    const dialog = el("dialog", { class: "fm-dialog glass owner-sheet", "aria-labelledby": "ask-title" }, [
      messageCard({ title: T.claimTitle, line: T.claimFinal, mark: ICONS.link }),
      form,
    ]);
    /** @type {PageView | null} */
    let made = null;
    /** What the server said of each name typed here. @type {Map<string, string>} */
    const known = new Map();
    let rest = 0;
    /** @type {import("../core/toast.js").Toast | null} */
    let warned = null;

    /** Shows what a name is; "" is nothing known. A refusal is a toast, which a screen reader hears too. @param {string} answer */
    const tell = (answer) => {
      const good = answer === "free" || answer === "yours";
      const bad = answer !== "" && !good;
      dialog.classList.toggle("is-good", good);
      dialog.classList.toggle("is-bad", bad);
      input.setAttribute("aria-invalid", String(bad));
      if (warned) untoast(warned);
      warned = null;
      if (!bad) return;
      warned = { title: T.name[answer]?.(nameOf(input.value)) ?? "", body: "", tone: "error" };
      toast(warned);
    };
    /** The member's own name goes to the server whatever its form. @param {string} name */
    const fit = (name) => name === page.name || isNewPageName(name);
    const check = () => {
      clearTimeout(rest);
      tell("");
      const name = nameOf(input.value);
      // One too short or of the wrong form is never asked about.
      if (!fit(name)) return;
      const said = known.get(name);
      if (said) return tell(said);
      rest = window.setTimeout(async () => {
        const res = await call("GET", `/api/page/name?try=${encodeURIComponent(name)}`);
        // Without an answer nothing is said: Claim says it.
        if (!res.ok) return;
        known.set(name, res.value.answer);
        if (dialog.open && name === nameOf(input.value)) tell(res.value.answer);
      }, REST_MS);
    };

    // As a link has it, while it is typed: small letters, a hyphen for a space.
    input.addEventListener("input", () => {
      const as = input.value.toLowerCase().replace(/\s/g, "-");
      if (as !== input.value) {
        const at = input.selectionStart;
        input.value = as;
        input.setSelectionRange(at, at);
      }
      check();
    });
    form.addEventListener("submit", async (e) => {
      e.preventDefault();
      const name = nameOf(input.value);
      if (send.disabled || name === "") return input.focus();
      clearTimeout(rest);
      if (!fit(name)) return tell("form");
      send.disabled = true;
      const res = await call("PUT", "/api/page/name", { name });
      send.disabled = false;
      const { answer, page: now } = res.ok ? res.value : {};
      if (answer === "yours") {
        made = now;
        // Closed while the answer was on its way: the link is claimed all the same.
        return dialog.open ? dialog.close() : settle();
      }
      if (!dialog.open) return settle();
      if (!res.ok) return void refused(res.error, res.retryAfter);
      known.set(name, answer);
      tell(answer);
      input.focus();
    });
    const settle = () => {
      if (made) say(T.claimed);
      resolve(made);
    };
    dialog.addEventListener("close", () => {
      clearTimeout(rest);
      if (warned) untoast(warned);
      // A claim on its way answers first.
      if (!send.disabled) settle();
    });
    openModal(dialog, { light: false });
    input.focus();
    input.select();
  });
}
