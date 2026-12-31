// How /report stands in a window too low for it. Only the page knows how much the form asks for now, so the ways it can stand
// are tried here, best first (core/first-fit.js), and css/report.css lays out the words of the one that fits. A phone's
// upright window keeps the one column and scrolls.
import { firstFit, standsClear } from "./core/first-fit.js";
import { byId } from "./core/ui.js";

const { body } = document;
const detail = byId("detail");

/** What a way can give up, a step at a time: the message's empty lines (8 steps), then the room round everything (4). */
const STEPS = 12;
/** @param {number} steps how many are given up */
function give(steps) {
  const { style } = body;
  if (steps) style.setProperty("--lines", `${140 - 8 * Math.min(steps, 8)}px`);
  else style.removeProperty("--lines");
  if (steps > 8) style.setProperty("--give", String(steps - 8));
  else style.removeProperty("--give");
}

/** The ways to stand, best first. @param {number} width the window's */
const ways = (width) =>
  width < 700
    ? ["down", "down row", "row top", "row top small"]
    : ["down", "side", "side corner", "side row", "side row corner", "side row corner small"];

const fits = () => standsClear([byId("back"), byId("help")]);

/** Stands the page as the window and what the form asks for allow. */
export function arrange() {
  // Lines typed make the message grow: that scrolls, and never turns the page while someone writes.
  const dragged = detail.style.height;
  detail.style.height = "0";
  const whole = innerWidth < 480 || body.classList.contains("is-ended");
  body.dataset.fit = "";
  give(0);
  if (!whole && !fits()) {
    // The first way that fits with all given, then as little given as it needs: by halves, as more given never fits less.
    give(STEPS);
    firstFit(body, ways(innerWidth), fits);
    let [low, high] = [0, STEPS];
    while (low < high) {
      const mid = (low + high) >> 1;
      give(mid);
      if (fits()) high = mid;
      else low = mid + 1;
    }
    give(low);
  }
  // A height someone dragged comes back, but not where the message stands beside two menus, as tall as both.
  const beside = body.dataset.fit?.includes("row") && !byId("standing-field").hidden;
  detail.style.height = beside ? "" : dragged;
}

addEventListener("resize", arrange);
// A challenge that asks for a tap makes the form higher (core/turnstile.js).
new MutationObserver(arrange).observe(byId("captcha"), { attributeFilter: ["class"] });
