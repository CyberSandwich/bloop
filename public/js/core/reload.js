// What stands where a part of the page did not load, with the way on: a release may have replaced the page's files, or the
// network was away, and a reload mends both. Loaded with the parts that need it; for a toast it is did-not-load.js.
import { el } from "./ui.js";

export function reloadButton() {
  const button = el("button", { class: "btn secondary", type: "button" }, ["Reload"]);
  button.addEventListener("click", () => location.reload());
  return button;
}

/** @param {string} words @param {string} look its class */
export const lostPart = (words, look) =>
  el("div", { class: look }, [el("p", { role: "alert" }, [words]), reloadButton()]);
