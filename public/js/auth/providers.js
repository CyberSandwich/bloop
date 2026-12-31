// The other ways in on /signin: one button for each provider the server has set up, in a row after the address (login.js
// loads this only when there is one). A provider's sign-in ends on the code step, where an account is linked or made.
import { SIGNIN } from "../core/copy-signin.js";
import { byId, el } from "../core/ui.js";
import { change, loadCard } from "../signin.js";

/** @param {string[]} names @param {string | null} next the page asked for, which the provider's way back carries on */
export async function showProviders(names, next) {
  await loadCard();
  // In the order of the words, whatever the config's is; one with no words has no way here either.
  const ours = Object.entries(SIGNIN.providers).filter(([name]) => names.includes(name));
  const buttons = ours.map(([name, says]) => {
    const button = el(
      "button",
      { class: "btn secondary", type: "button", "aria-label": says, title: says, "data-feature": `signin-${name}` },
      [el("img", { src: `/img/${name}.svg`, alt: "" })],
    );
    button.addEventListener("click", () =>
      location.assign(`/auth/${name}/start${next ? `?next=${encodeURIComponent(next)}` : ""}`),
    );
    return button;
  });
  change(() => byId("ways").after(el("div", { class: "providers" }, buttons)));
}
