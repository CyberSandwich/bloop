// The one way to every chart: `(await chart("bar"))(host, data)`. A new chart is one file beside this one, which
// answers the elements of a picture of the box it is handed (frame.js), and one line in CHARTS. The page draws the
// title, the number of answers and the table a screen reader reads; the picture is hidden from it.
import { rowsOf } from "./frame.js";

export const CHARTS = {
  bar: () => import("./bar.js"),
  column: () => import("./column.js"),
  donut: () => import("./donut.js"),
  words: () => import("./words.js"),
};

/** The picture's surface, whatever its shape: so words keep about the same share of any space. */
const AREA = 750_000;

/** @typedef {{setAttribute(n: string, v: string): void, replaceChildren(...kids: any[]): void, getBoundingClientRect?(): {width: number, height: number}}} Host */

/** The box in the shape of the host; 4 to 3 while the host has no size yet. @param {Host} host */
function boxOf(host) {
  const { width = 0, height = 0 } = host.getBoundingClientRect?.() ?? {};
  const tall = width > 0 && height > 0 ? height / width : 0.75;
  return { W: Math.round(Math.sqrt(AREA / tall)), H: Math.round(Math.sqrt(AREA * tall)) };
}

/** The last drawing of each host, done again when its space changes: a phone turned, a window resized. */
const drawn = new WeakMap();

/**
 * @param {string} name a key of CHARTS; any other draws bars, so a file that names a newer chart still shows its votes
 * @returns {Promise<(host: Host, data: import("./frame.js").Data) => void>} the host is an svg element of the caller's,
 *   who gives it its width and height; each call replaces all that is in it
 */
export async function chart(name) {
  const known = Object.hasOwn(CHARTS, name) ? /** @type {keyof typeof CHARTS} */ (name) : "bar";
  const { default: draw } = await CHARTS[known]();
  return (host, data) => {
    const paint = () => {
      const box = boxOf(host);
      host.setAttribute("viewBox", `0 0 ${box.W} ${box.H}`);
      host.setAttribute("aria-hidden", "true");
      host.replaceChildren(...draw(rowsOf(data), box, host));
    };
    if (!drawn.has(host) && globalThis.ResizeObserver)
      new ResizeObserver(() => drawn.get(host)?.()).observe(/** @type {any} */ (host));
    drawn.set(host, paint);
    paint();
  };
}
