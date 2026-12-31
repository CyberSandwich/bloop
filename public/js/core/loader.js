// The one loading part. Whoever shows one brings its sheet, loader.css.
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

/**
 * A button held while its work runs (loader.css .is-held): its own progress bar, the loader's fill under `label`,
 * the share in its name (a button's inner parts are not read out, so the progressbar's own value would be lost). Made
 * once, then moved in place, so the fill glides; the caller lets it go by setting the button's words again.
 * @param {HTMLElement} button @param {string} label @param {number} fraction 0 to 1
 */
export function holdButton(button, label, fraction) {
  let bar = /** @type {HTMLElement | null} */ (button.querySelector(":scope > .loader"));
  if (!bar) {
    bar = loader(label, null);
    button.replaceChildren(bar, el("span", {}), el("span", { class: "sr" }));
  }
  setProgress(bar, fraction);
  const [words, share] = [bar.nextElementSibling, bar.nextElementSibling?.nextElementSibling];
  if (words) words.textContent = label;
  if (share) share.textContent = ` ${bar.getAttribute("aria-valuenow")}%`;
  button.classList.add("is-held");
  button.setAttribute("aria-disabled", "true");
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
