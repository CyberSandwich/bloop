// The wheel of names on the big screen. Up to WHEEL_MOST names it is a wheel; past that no slice could be read, so it is
// a list that rolls to the name, which holds at any number with a few rows of its own. Both move by `transform` alone,
// once per draw. The pointer stands at the right, where a name lies level and is read whole.
/** @import {View} from "../view.js" */
/** @import {State, Act} from "./rules.js" */
import { svg } from "../../core/svg.js";
import { el, setText } from "../../core/ui.js";
import { leftOf, listOf, SPIN_MS, waitOf } from "./rules.js";

/** Above this many names on the wheel its letters would be too small to read from the back of a room. */
const WHEEL_MOST = 30;
/** Full turns of a whole spin, and the rows a list rolls past. */
const TURNS = 3;
const ROLL = 30;
/** How long the others take to close a gap. */
const CLOSE_MS = 800;
/** Where the slices end, in a drawing 100 from its middle to its edge: the rest is the rim. */
const R = 94;
/** Pale ones and a dark one, which takes white letters, so that slices are told apart without their colour. */
const COLOURS = ["robin", "mint", "amber", "mint-ink"];

/** How wide a name is, in letters: a Chinese or Japanese one, or a picture, takes two. @param {string[]} letters */
const width = (letters) => letters.reduce((sum, one) => sum + (one > "\u2e80" ? 2 : 1), 0);

/** A slice's middle in degrees, from the first slice's edge. @param {number} k @param {number} n */
const middle = (k, n) => ((k + 0.5) / n) * 360;
/** @param {number} deg */
const turned = (deg) => `rotate(${deg}deg)`;
/** Within a full turn from 0. @param {number} deg */
const round = (deg) => ((deg % 360) + 360) % 360;

/** One of `n` slices, its middle at the right, or a frame `out` around it. @param {number} n @param {number} [out] */
function slice(n, out = 0) {
  const r = R + out;
  if (n === 1) return svg("circle", { r: `${r}` });
  const half = Math.PI / n + Math.asin(out / r);
  const x = r * Math.cos(half);
  const y = r * Math.sin(half);
  // A narrow frame's corner lies past the middle: it stays under the hub.
  const corner = Math.max(-11, -out / Math.sin(Math.PI / n));
  return svg("path", { d: `M${corner} 0L${x} ${-y}A${r} ${r} 0 ${x < 0 ? 1 : 0} 1 ${x} ${y}Z` });
}

/** @param {string[]} all the names @param {number[]} lines of those on the wheel */
function wheelOf(all, lines) {
  const n = lines.length;
  const words = lines.map((line) => [...(all[line] ?? "")]);
  // The largest letters for lines this wide: no taller than the slice where they begin, no longer than the slice.
  const largest = (/** @type {string[][]} */ rows, wide = Math.max(...rows.map(width))) =>
    Math.min(26, 553 / (0.9 * n * rows.length + 3.5 * wide), 118 / wide);
  /** A name in the lines, up to four, that let its letters be this large, or as near it as they get. @param {string[]} letters @param {number} [size] */
  const folded = (letters, size = 26) => {
    let best = [letters];
    // Turned at its gaps, for lines ever shorter, down to its longest word.
    for (let wide = width(letters); wide && largest(best) < size; wide--) {
      /** @type {string[]} */
      let row = [];
      const rows = [row];
      for (const part of letters.join("").match(/[^\s-]*[\s-]*/g) ?? []) {
        if (row.length && width([...row, ...part]) > wide) {
          row = [];
          rows.push(row);
        }
        row.push(...part);
      }
      if (rows.length < 5 && largest(rows) > largest(best)) best = rows;
    }
    return best;
  };
  // One size for all: as large as every name allows in the lines it needs, and never under what 12 letters in one allow.
  const most = Math.max(
    largest([[]], Math.min(12, Math.max(...words.map(width)))),
    Math.min(...words.map((letters) => largest(folded(letters)))),
  );
  /** @type {number[]} */
  const colours = [];
  const slices = words.map((letters, k) => {
    // A colour keeps to its name, whoever leaves, unless a neighbour has it.
    let colour = (lines[k] ?? 0) % 4;
    while (colour === colours[k - 1] || (k === n - 1 && colour === colours[0])) colour = (colour + 1) % 4;
    colours.push(colour);
    // A longer one goes down to about half of it, and past that ends in dots (the card has it whole).
    const rows = folded(letters, most);
    const size = Math.max(0.44 * most, Math.min(most, largest(rows)));
    for (const row of rows)
      if (largest(rows, width(row)) < size) {
        while (largest(rows, width(row) + 1) < size) row.pop();
        row.push("…");
      }
    const ink = colour === 3 ? "var(--surface)" : "var(--ink)";
    const spans = rows.map((row, i) =>
      svg("tspan", { x: "88", y: `${(i - (rows.length - 1) / 2) * 1.15 * size}` }, [row.join("").trim()]),
    );
    const label = svg("text", { "font-size": `${size}`, fill: ink }, spans);
    const group = svg("g", { fill: `var(--${COLOURS[colour]})` }, [slice(n), label]);
    group.style.transform = turned(middle(k, n));
    return group;
  });
  const viewBox = "-100 -100 200 200";
  const disc = svg("svg", { viewBox, class: "wheel-disc" }, slices);
  // What does not turn: the frame of the drawn slice, the hub and the pointer.
  const front = svg("svg", { viewBox, class: "wheel-front" }, [
    // Closer the narrower the slices are, or it would lie on the names beside.
    slice(n, Math.min(24 / n, 2)),
    svg("circle", { r: "13", fill: "var(--surface)", stroke: "var(--hairline)" }),
    svg("path", { d: "M93 0L107-7V7Z", fill: "var(--ink)" }),
  ]);
  return { node: el("div", { class: "wheel-box" }, [el("div", { class: "wheel-turn" }, [disc]), front]), disc, slices };
}

/** @type {View<State, Act>} */
export default {
  mount(host, io) {
    // For the eye alone: the card says who it is.
    const area = el("div", { class: "wheel-area", "aria-hidden": "true" });
    const name = el("p", { class: "wheel-name" });
    const note = el("p", { class: "wheel-note mod-note" });
    const root = el("div", { class: "wheel-room" }, [
      area,
      el("div", { class: "wheel-result mod-side" }, [name, note]),
    ]);
    host.append(el("div", { class: "wheel-stage" }, [root]));

    /** @type {State | undefined} */
    let state;
    /** The wheel's degrees, kept so that a spin goes on from where it stands. */
    let angle = 0;
    /** Where each name's middle stands on the wheel, in degrees from the pointer. @type {Map<number, number>} */
    let stands = new Map();
    /** Runs while the wheel turns. @type {ReturnType<typeof setTimeout> | undefined} */
    let turning;

    const settle = () => {
      clearTimeout(turning);
      turning = undefined;
    };

    /** The card with the name, once the wheel stands. @param {State} s @param {boolean} aloud read out too: it was drawn just now */
    function say(s, aloud) {
      const all = listOf(s.names);
      const left = leftOf(s).length;
      const winner = all[s.last];
      const off = s.off[s.last] === "1";
      const text = turning ? "" : winner || (left ? "Ready" : all.length ? "All Taken Off" : "No Names");
      setText(name, text);
      // The sheet sizes the name by its letters and those of its longest word, so that it is whole.
      const long = (/** @type {string} */ part) => width([...part]) || 1;
      name.style.setProperty("--len", `${long(text)}`);
      name.style.setProperty("--word", `${Math.max(...text.split(/[\s-]+/).map(long))}`);
      setText(note, all.length ? `${off ? "Taken Off. " : ""}${left} of ${all.length} Left` : "Add them to spin");
      root.toggleAttribute("data-won", !turning && !!winner && !off);
      if (aloud && winner) io.say(winner);
    }

    /**
     * Puts a new `node`'s transform at `to`, over `ms` from `from`, or at once.
     * @param {HTMLElement | SVGElement} node @param {(at: number) => string} css @param {number} from @param {number} to @param {number} ms
     */
    function move(node, css, from, to, ms) {
      if (ms) {
        node.style.transform = css(from);
        // One look at the layout, so that the start is taken before the end is named.
        node.getBoundingClientRect();
        node.style.transition = `transform ${ms}ms cubic-bezier(0.25, 0.1, 0.4, 1)`;
      }
      node.style.transform = css(to);
    }

    /** @param {State} s @param {number} ms how long it turns; 0: it stands */
    function show(s, ms) {
      const all = listOf(s.names);
      const left = leftOf(s);
      const n = left.length;
      const at = left.indexOf(s.last);
      // Slices before the pointer. With nobody drawn, or the drawn one taken off, a whole number: it stands on the line
      // between two, where the drawn one was, and so on nobody.
      const place = at < 0 ? left.filter((i) => i < s.last).length : at + 0.5;
      if (!n || n > WHEEL_MOST) {
        stands = new Map();
        area.replaceChildren();
        if (!n) return;
        // The list: five rows in view, the drawn name in the middle one. What rolls past it is for the eye alone.
        const lead = ms ? ROLL : 2;
        const from = Math.floor(place) - lead + n * ROLL;
        const rows = Array.from({ length: lead + 3 }, (_, k) => el("div", {}, [all[left[(from + k) % n] ?? 0] ?? ""]));
        const strip = el("div", { class: "wheel-strip" }, rows);
        // The drawn one is gone from the list: the rows stand without a marked middle.
        area.append(el("div", { class: `wheel-reel${at < 0 ? "" : " wheel-drawn"}` }, [strip]));
        return move(strip, (row) => `translateY(calc(${-row} * var(--row)))`, 0, lead - 2, ms);
      }
      const { node, disc, slices } = wheelOf(all, left);
      area.replaceChildren(node);
      const to = (-place / n) * 360;
      const next = ms ? angle + Math.round((TURNS * ms) / SPIN_MS) * 360 + round(to - angle) : to;
      move(disc, turned, angle, next, ms);
      angle = next;
      const were = stands;
      stands = new Map(left.map((i, k) => [i, middle(k, n) + next]));
      // One name more or fewer: the others make room for it or close the gap, each from where it stood, the shorter way.
      if (ms || io.still || Math.abs(were.size - n) !== 1) return;
      slices.forEach((one, k) => {
        const own = middle(k, n);
        const was = (were.get(left[k] ?? 0) ?? own + next) - next;
        move(one, turned, own + round(was - own + 180) - 180, own, CLOSE_MS);
      });
    }

    return {
      draw(seen) {
        const before = state;
        state = seen;
        if (JSON.stringify(before) === JSON.stringify(seen)) return;
        // A Screen that comes in late, or anew, turns for what is left, and stops with the phone's word.
        const wait = io.still ? 0 : waitOf(seen, io.now());
        settle();
        show(seen, wait);
        if (wait)
          turning = setTimeout(() => {
            settle();
            say(seen, true);
          }, wait);
        say(seen, !wait && !!before && seen.at > before.at);
      },
      stop: settle,
    };
  },
};
