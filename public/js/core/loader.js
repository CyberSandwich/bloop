// The one loading part.
import { el } from "./ui.js";

/** @param {string} label @param {string | null} thumb a same-origin thumbnail, or none */
export function loader(label, thumb) {
  // aria-valuemin and aria-valuemax default to 0 and 100 on a progressbar.
  return el("div", { class: "loader", role: "progressbar", "aria-label": `Loading ${label}` }, [
    ...(thumb ? [el("img", { class: "loader-thumb", src: thumb, alt: "" })] : []),
    el("span", { class: "glass" }),
    el("span", { class: "loader-fill" }),
  ]);
}

/**
 * The loader under a panel's own words while its request is in flight: the panel keeps its buttons, the sheen runs behind
 * them. No length is known, so no fill.
 * @param {HTMLElement} panel @param {boolean} on @param {string} label what is loading
 */
export function setBusy(panel, on, label) {
  const had = panel.querySelector(":scope > .loader");
  if (on && !had) panel.prepend(loader(label, null));
  else if (!on) had?.remove();
}

/** @param {HTMLElement} part @param {number | null} fraction 0 to 1, or null while the length is unknown */
export function setProgress(part, fraction) {
  if (fraction === null) {
    part.removeAttribute("aria-valuenow");
    return part.style.removeProperty("--progress");
  }
  const f = Math.min(1, Math.max(0, fraction));
  part.setAttribute("aria-valuenow", String(Math.round(f * 100)));
  part.style.setProperty("--progress", String(f));
}
