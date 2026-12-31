// What a page that shows one item as large as fits looks like and does (same.js's pairs): its name, picture, page count, box,
// arrows, thumbnails, buttons and menu, then what real clicks and keys leave. It knows the large view's frame, wherever it is
// mounted, and the room screen's viewer, which has a frame of its own. And the rows of a list of files, wherever it stands.

import { working } from "./metrics.js";
import { all, face, menuOf, press, rest } from "./same.js";

/** An item or a page that has not come by then is noted as it stands. */
const LATE_MS = 15_000;
/** A press has done all it does once the page tells the same for this long: a turn slides, and a command is answered. */
const STEADY_MS = 500;

/** Where each part is, by the frame that is there. */
const LARGE = {
  frame: ".fm-large",
  name: ".fm-large-name",
  title: ".fm-large-name h2",
  pic: ".fm-large-pic > *",
  count: ".fm-large .dots",
  box: ".fm-slide",
  // The Library's pane behind it has such arrows too.
  prev: ".fm-large .fm-flip.prev",
  next: ".fm-large .fm-flip.next",
  rail: ".fm-rail",
  thumb: ".fm-rail-item",
  // The page's own row holds the time and End, and on a phone the acts that the large view has at the foot.
  buttons: ".fm-large :is(button, a), .is-driven .buttons :is(button, a)",
};
/** A part the room screen has not. */
const NONE = ":not(*)";
const VIEWER = {
  frame: "#view",
  name: NONE,
  title: "#heading",
  pic: NONE,
  // No figure stands there: the slide says it for a screen reader.
  count: '#frame [aria-label^="Slide"], #frame [alt^="Slide"]',
  box: "#frame",
  prev: "#prev",
  next: "#next",
  rail: NONE,
  thumb: NONE,
  buttons: "body :is(button, a)",
};

/** @param {() => string} says @param {(said: string) => boolean} [good] */
async function steady(says, good = () => true) {
  const till = performance.now() + LATE_MS;
  let [last, since] = [says(), performance.now()];
  while (performance.now() < till) {
    await rest();
    const now = says();
    if (now !== last) [last, since] = [now, performance.now()];
    else if (good(now) && performance.now() - since > STEADY_MS) return;
  }
}

const first = (/** @type {string} */ sel) => all(sel)[0];
/** @param {Element | undefined} e where it stands and how large it is */
function place(e) {
  if (!e) return "";
  const b = e.getBoundingClientRect();
  return [b.x, b.y, b.width, b.height].map(Math.round).join(" ");
}
/** Whether a mouse gets to it: what is presented covers the rest. @param {Element} e */
function reached(e) {
  e.scrollIntoView({ block: "nearest" });
  const b = e.getBoundingClientRect();
  return e.contains(document.elementFromPoint(b.x + b.width / 2, b.y + Math.min(b.height / 2, 40)));
}
const word = (/** @type {Element} */ e) => (e.ariaLabel ?? e.textContent ?? "").replace(/\s+/g, " ").trim();

/** @returns {Promise<Record<string, string>>} */
export async function slide() {
  const here = () => (first(LARGE.frame) ? LARGE : VIEWER);
  const drawn = () => {
    const box = first(here().box);
    if (working()) return false;
    return !!box?.querySelector("canvas, img, video, .fm-module, .module-area") && !box.querySelector(".loader");
  };
  await steady(
    () => [drawn(), place(first(here().box)), place(first(here().next)), all("canvas").length].join(" "),
    (said) => said.startsWith("true"),
  );
  await rest();
  const at = here();
  const forth = () => first(at.next) ?? first('[data-step="1"]');
  const back = () => first(at.prev) ?? first('[data-step="-1"]');
  const says = () => {
    const now = all(at.thumb).findIndex((t) => t.matches("[aria-current]:not([aria-current=false])"));
    // Out of sight while it is presented, and still true.
    const told = document.querySelector(at.count);
    const count =
      /(\d+) (?:\/|of) (\d+)/.exec(
        told?.textContent || (told?.getAttribute("aria-label") ?? told?.getAttribute("alt") ?? ""),
      ) ?? [];
    const stop = first("[data-present]")?.textContent.startsWith("Stop") || !!document.querySelector(".is-presenting");
    const last = back()?.matches(":disabled") ? "the first" : forth()?.matches(":disabled") ? "the last" : "";
    return [
      Number(count[1]) || 0,
      Number(count[2]) || 0,
      now + 1,
      last,
      document.querySelector(at.title)?.textContent,
      stop ? "on" : "",
    ].join("|");
  };
  /** What an act did, told alike for decks of any length. @param {() => unknown} act @param {boolean} [ends] whether it goes to an end */
  const did = async (act, ends = false) => {
    const was = says().split("|");
    await act();
    await steady(says);
    if (!first(at.frame)) return "closed";
    const now = says().split("|");
    const [from, to, thumb] = [Number(was[0]), Number(now[0]), Number(now[2])];
    const end = to === 1 ? "the first" : now[1] === now[0] ? "the last" : "";
    return [
      ends && end
        ? `${end}, no way past ${now[3] || "neither"}`
        : to === from
          ? "stays"
          : Math.abs(to - from) === 1
            ? `one ${to > from ? "on" : "back"}`
            : `to page ${to}`,
      ...(thumb && thumb !== to ? ["the thumbnail is behind"] : []),
      ...(was[4] === now[4] ? [] : ["another file"]),
      ...(was[5] === now[5] ? [] : [now[5] ? "presents" : "stops presenting"]),
    ].join(", ");
  };
  /** @type {Record<string, string>} */
  const out = {};
  const name = first(at.name);
  const pic = first(at.pic);
  const title = first(at.title);
  out.name = title ? `${title.textContent?.trim()} | ${face(title)}` : "";
  out["name, place"] = place(name);
  out.picture = pic
    ? `${pic.matches("canvas, img") ? "a picture" : "an icon"} | ${place(pic).split(" ").slice(2).join(" ")}`
    : "";
  const count = first(at.count);
  out["page count"] = count ? `${(count.textContent ?? "").replace(/\d+/g, "N")} | ${face(count)}` : "";
  out["page count, place"] = place(count);
  out.box = place(first(at.box));
  for (const side of /** @type {const} */ (["prev", "next"])) {
    out[`arrow ${side}`] = place(first(at[side]));
  }
  const thumbs = all(at.thumb);
  out.thumbnails = thumbs.length
    ? `${thumbs.length} | ${place(first(at.rail))} | each ${place(thumbs[0]).split(" ").slice(2).join(" ")}`
    : "";
  for (const e of all(at.buttons)) {
    if (e.closest(`${at.thumb}, ${at.prev}, ${at.next}, ${at.name}, .fm-module, .module-area, .module-bar`)) continue;
    out[`button ${word(e)}`] = `${e.matches(":disabled") ? "off " : ""}${face(e)}`;
    out[`button ${word(e)}, place`] = place(e);
  }
  const box = first(at.box);
  if (box) out.menu = await menuOf(box);
  const module = first(":is(.fm-module, .module-area)");
  if (module) {
    out.module = place(module);
    for (const e of all(":is(.fm-module, .module-area, .module-bar) .btn")) out[`module, ${word(e)}`] = face(e);
    return out;
  }

  const presses = /** @type {[string, () => HTMLElement | undefined][]} */ ([
    ["a click on Next", forth],
    ["a click on Previous", back],
    ["a click on the third thumbnail", () => all(at.thumb).slice(2, 3).find(reached)],
  ]);
  for (const [what, on] of presses) {
    const e = on();
    // A mouse's press takes the focus along.
    e?.focus({ preventScroll: true });
    out[what] = e ? await did(() => press(e)) : "";
  }
  const keys = ["ArrowLeft", "ArrowRight", "PageUp", "PageDown", "ArrowUp", "ArrowDown", "Home", " ", "End", "Escape"];
  for (const key of keys) {
    // The focus is where a person's last press left it.
    const to = document.activeElement ?? document.body;
    out[`key ${key === " " ? "Space" : key}`] = first(at.frame)
      ? await did(
          () => to.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true })),
          /^(Home|End)$/.test(key),
        )
      : "closed before";
  }
  return out;
}

/** The rows of the list that is there, one of each kind: two samples do not hold the same names. @returns {Promise<Record<string, string>>} */
export async function list() {
  /** @type {Record<string, string>} */
  const out = {};
  const rows = () => all("#list .fm-row");
  await steady(
    () => String(rows().length),
    (n) => n !== "0",
  );
  // In a session they open under the name.
  const name = first(".is-driven .fm-large-name");
  if (name) await press(name);
  await steady(() => rows().map(place).join());
  await rest();
  const kindOf = (/** @type {HTMLElement} */ r) =>
    r.matches(".is-link") || r.closest("[data-link]")
      ? "link"
      : (/\.(\w+)$/.exec(r.querySelector(".row-name")?.textContent ?? "")?.[1]?.toLowerCase() ?? "folder");
  const met = new Set();
  for (const r of rows()) {
    const kind = kindOf(r);
    if (met.has(kind)) continue;
    met.add(kind);
    const pic = r.querySelector(".fm-pic, .thumb");
    const main = r.querySelector(".row-name, .fm-name");
    out[`${kind}, row`] = `${face(r)} | ${r.className}`;
    out[`${kind}, picture`] = pic
      ? `${pic.matches("canvas, img") || pic.querySelector("canvas, img") ? "a picture" : "an icon"} | ${place(pic).split(" ").slice(2).join(" ")}`
      : "";
    out[`${kind}, name`] = main ? face(main) : "";
    out[`${kind}, line under`] = (r.querySelector(".fm-line2, .small")?.textContent ?? "").trim();
    out[`${kind}, menu`] = await menuOf(r);
  }
  return out;
}
