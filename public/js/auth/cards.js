// The parts of the account page and the admin tabs: a white card with a heading, two-line rows with a text action at
// the end, and the status chip (design-surfaces.md "Account and admin"). Needs /css/auth.css on the page.
import { el } from "../core/ui.js";

/** @param {string} id @param {string} title @param {Node[]} kids */
export const card = (id, title, kids) =>
  el("section", { class: "card", "aria-labelledby": id }, [el("h2", { id }, [title]), ...kids]);

/** Two lines of text, then whatever ends the row (a text action, a chip). @param {string} name @param {string} line @param {Node[]} [end] */
export const row = (name, line, end = []) =>
  el("div", { class: "row" }, [
    el("span", { class: "row-text" }, [
      el("span", { class: "row-name" }, [name]),
      ...(line ? [el("span", { class: "small" }, [line])] : []),
    ]),
    ...end,
  ]);

/** A text action: disabled while its work runs, so one tap is one change. @param {string} label @param {string} feature @param {() => Promise<unknown>} run @param {string} [kind] */
export function action(label, feature, run, kind = "secondary text") {
  const button = el("button", { class: `btn ${kind}`, type: "button", "data-feature": feature }, [label]);
  button.addEventListener("click", async () => {
    button.disabled = true;
    await run();
    button.disabled = false;
  });
  return button;
}

/** @param {string} text @param {"on" | "off" | ""} [tone] on is mint, off is rose, none is amber */
export const chip = (text, tone = "") => el("span", { class: `status ${tone}`.trim() }, [text]);
