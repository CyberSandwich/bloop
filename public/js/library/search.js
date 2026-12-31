// Search: what the field finds and in what order. Every typed word must match something the row shows; the better the
// matches, the higher the row. Pure but for `mountSearch`; lazy (loaded when the field is first typed in).
/** @import {Item, Tree} from "./tree.js" */
/** @import {createStore} from "./state.js" */
import { C } from "../core/copy-library-chrome.js";
import { SEARCH } from "../core/copy-library-search.js";
import { DAY_MS } from "../shared/units.js";
import { atPage } from "./places.js";
import { localDayStart, whenOf } from "./when.js";

/** Accents and case folded; any run of non-letters and non-digits splits words, so "Week_2-final.pptx" is four. @param {string} s */
const wordsOf = (s) =>
  s
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean);

/** Damerau (adjacent swap) edit distance, or `max + 1` once it must exceed `max`. @param {string} a @param {string} b @param {number} max */
function dist(a, b, max) {
  if (Math.abs(a.length - b.length) > max) return max + 1;
  /** @type {number[]} */
  let twoBack = [];
  let back = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const row = [i];
    let low = i;
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      row[j] = Math.min((back[j] ?? 0) + 1, (row[j - 1] ?? 0) + 1, (back[j - 1] ?? 0) + cost);
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1])
        row[j] = Math.min(row[j] ?? 0, (twoBack[j - 2] ?? 0) + cost);
      low = Math.min(low, row[j] ?? 0);
    }
    if (low > max) return max + 1;
    [twoBack, back] = [back, row];
  }
  return back[b.length] ?? max + 1;
}

/** How much each kind of match is worth: a whole word over a start, over inside a word, over a typo, over scattered letters. */
const TIER = { exact: 10, prefix: 8, inside: 5, typo1: 4, typo2: 3, scattered: 1 };
const hasDigit = (/** @type {string} */ s) => /\d/.test(s);

/**
 * How well one typed word matches a field's words; 0 is no match. `strict`: whole, as a start or as a plural only (a
 * type's everyday names, the date words: loosely, "doc" would find "deck" and "summary" summer). `name`: also letters in
 * order from a word's start, which over any other field finds noise ("pix" in "plain text").
 * @param {string} q @param {string[]} words @param {"strict" | "name" | undefined} mode
 */
function wordScore(q, words, mode) {
  const strict = mode === "strict";
  let best = 0;
  for (const w of words) {
    if (w === q) return TIER.exact;
    if (w.startsWith(q)) best = TIER.prefix;
    else if (!strict && q.length >= 3 && w.includes(q)) best = Math.max(best, TIER.inside);
  }
  // A plural of a listed word ("pics" for "pic"): the lists keep singulars.
  if (strict) return best || (q.length > 3 && q.endsWith("s") && words.includes(q.slice(0, -1)) ? TIER.exact : 0);
  // Short words and numbers match only as typed: "4" is never "5", "2025" never "2026".
  if (best || q.length < 3 || hasDigit(q)) return best;
  const max = q.length >= 6 ? 2 : 1;
  for (const w of words) {
    if (hasDigit(w)) continue;
    // A typo in the whole word, or in as much of it as has been typed ("lectre", "presnt").
    const d = Math.min(dist(q, w, max), dist(q, w.slice(0, q.length), max), dist(q, w.slice(0, q.length + 1), max));
    if (d <= max) best = Math.max(best, d === 1 ? TIER.typo1 : TIER.typo2);
  }
  if (best || mode !== "name") return best;
  // Letters in order from a word's start, the tighter the better ("trtf" in "trade and tariffs").
  const text = words.join(" ");
  for (let s = 0; s < text.length; s++) {
    if ((s && text[s - 1] !== " ") || text[s] !== q[0]) continue;
    let i = 0;
    let end = s;
    for (let t = s; t < text.length && i < q.length; t++) {
      if (text[t] === q[i]) {
        i++;
        end = t;
      }
    }
    if (i === q.length) best = Math.max(best, TIER.scattered + q.length / (end - s + 1));
  }
  return best;
}

/** Easter Sunday of a year (the anonymous Gregorian computus) as [month index, day]. @param {number} y @returns {[number, number]} */
function easter(y) {
  const [a, b, c] = [y % 19, Math.floor(y / 100), y % 100];
  const [d, e, f] = [Math.floor(b / 4), b % 4, Math.floor((b + 8) / 25)];
  const g = Math.floor((b - f + 1) / 3);
  const h = (19 * a + b - d - g + 15) % 30;
  const [i, k] = [Math.floor(c / 4), c % 4];
  const l = (32 + 2 * e + 2 * i - h - k) % 7;
  const m = Math.floor((a + 11 * h + 22 * l) / 451);
  const at = h + l - 7 * m + 114;
  return [Math.floor(at / 31) - 1, (at % 31) + 1];
}

/** Each holiday's days, by the key SEARCH.dateWords.holidays names it under. Christmas is the run-up and the days between, as people file it. @type {Record<string, (d: Date) => boolean>} */
const HOLIDAYS = {
  christmas: (d) => d.getMonth() === 11 && d.getDate() >= 18,
  newYear: (d) => (d.getMonth() === 11 && d.getDate() === 31) || (d.getMonth() === 0 && d.getDate() <= 2),
  // Good Friday to Easter Monday.
  easter(d) {
    const [month, day] = easter(d.getFullYear());
    const sunday = new Date(d.getFullYear(), month, day).getTime();
    const at = localDayStart(d.getTime());
    return at >= sunday - 2 * DAY_MS && at <= sunday + DAY_MS;
  },
  halloween: (d) => d.getMonth() === 9 && d.getDate() === 31,
  valentine: (d) => d.getMonth() === 1 && d.getDate() === 14,
  // The fourth Thursday of November (US).
  thanksgiving: (d) => d.getMonth() === 10 && d.getDay() === 4 && d.getDate() >= 22 && d.getDate() <= 28,
};

const W = SEARCH.dateWords;
/** The two-word terms: typed whole ("this month") each is one word, so "this" never finds "this year" nor "month" "last month". */
const TERMS = new Set([W.thisWeek, W.lastWeek, W.thisMonth, W.lastMonth, W.thisYear, W.lastYear, W.holidays.newYear]);
const joined = (/** @type {string} */ term) => term.replace(" ", "");

/**
 * When a file was changed, in the words people search by: "november", "monday", "weekend", "summer", "morning",
 * "last week", "this month", "recent", "christmas". Weeks start on Monday. Two-word terms come joined.
 * @param {number} ms @param {number} now
 */
export function dateWords(ms, now) {
  if (!ms) return [];
  const [d, n] = [new Date(ms), new Date(now)];
  const hour = d.getHours();
  const monday = (/** @type {Date} */ x) => localDayStart(x.getTime()) - ((x.getDay() + 6) % 7) * DAY_MS;
  const weeks = Math.round((monday(n) - monday(d)) / (7 * DAY_MS));
  const months = n.getFullYear() * 12 + n.getMonth() - (d.getFullYear() * 12 + d.getMonth());
  const years = n.getFullYear() - d.getFullYear();
  const terms = [
    W.months[d.getMonth()],
    W.weekdays[d.getDay()],
    W.seasons[d.getMonth()],
    d.getDay() === 0 || d.getDay() === 6 ? W.weekend : "",
    hour >= 5 && hour < 12
      ? W.morning
      : hour >= 12 && hour < 17
        ? W.afternoon
        : hour >= 17 && hour < 21
          ? W.evening
          : W.night,
    weeks === 0 ? W.thisWeek : weeks === 1 ? W.lastWeek : "",
    months === 0 ? W.thisMonth : months === 1 ? W.lastMonth : "",
    years === 0 ? W.thisYear : years === 1 ? W.lastYear : "",
    localDayStart(n.getTime()) - localDayStart(ms) <= 7 * DAY_MS ? W.recent : "",
    ...Object.entries(HOLIDAYS).map(([key, on]) =>
      on(d) ? W.holidays[/** @type {keyof typeof W.holidays} */ (key)] : "",
    ),
  ];
  return terms.flatMap((t) => (TERMS.has(t ?? "") ? [joined(t ?? "")] : wordsOf(t ?? "")));
}

/** The words together and in order in the name ("lecture 4") rank above the same words apart. */
const PHRASE_BONUS = 5;
const DATE_WEIGHT = 0.6;

/**
 * 0 when some typed word matches nothing, else higher for better matches. The name counts most.
 * @param {Item} item @param {string} query @param {number} now @param {boolean} [pinned]
 */
function searchScore(item, query, now, pinned = false) {
  const typed = wordsOf(query);
  if (!typed.length) return 1;
  const name = wordsOf(item.name);
  // Of a kind only the words a person searches by ("mpeg", not its "4"); of the date "nov" and "2026", not a day or a
  // time ("4" would find everything changed at 4 o'clock).
  const kind = wordsOf(`${item.group} ${item.label}`).filter((w) => !/^\d+$/.test(w));
  const when = wordsOf(whenOf(item.mod, now)).filter((w) => !hasDigit(w) || /^\d{4}$/.test(w));
  const dates = dateWords(item.mod, now);
  /** @type {[string[], number, ("strict" | "name")?][]} */
  const fields = [
    [name, 1, "name"],
    [[...kind, item.ext], 0.8],
    [wordsOf(SEARCH.kindWords[item.group] ?? ""), 0.8, "strict"],
    [pinned ? wordsOf(C.pinned) : [], 0.8, "strict"],
    [when, DATE_WEIGHT],
    [dates, DATE_WEIGHT, "strict"],
  ];
  let total = 0;
  for (let i = 0; i < typed.length; i++) {
    // A two-word date term typed whole is one match, on this item or not; otherwise its words go on their own (a file
    // named "New Year Party" still finds "new year").
    const pair = `${typed[i]} ${typed[i + 1]}`;
    if (TERMS.has(pair) && dates.includes(joined(pair))) {
      total += 2 * TIER.exact * DATE_WEIGHT;
      i++;
      continue;
    }
    const best = Math.max(...fields.map(([words, weight, mode]) => wordScore(typed[i] ?? "", words, mode) * weight));
    if (!best) return 0;
    total += best;
  }
  return ` ${name.join(" ")} `.includes(` ${typed.join(" ")}`) ? total + PHRASE_BONUS : total;
}

/**
 * The ids the query finds in the library, best match first; equal matches newest modified first (the column shown), not
 * the column sort, which a search hides: "nov 2026" ties every row.
 * @param {Pick<Tree, "all">} space the library, or the public page @param {string} query @param {number} now @param {readonly string[]} pins
 */
export function rank(space, query, now, pins) {
  const pinned = new Set(pins);
  return space.all
    .map((item) => ({ item, score: searchScore(item, query, now, pinned.has(item.id)) }))
    .filter((r) => r.score > 0)
    .sort((a, b) => b.score - a.score || b.item.mod - a.item.mod)
    .map((r) => r.item.id);
}

let mounted = false;

/**
 * Keeps `found` in step with what is typed, the library and the pins, from now on. Once per page.
 * @param {ReturnType<typeof createStore>} store
 */
export function mountSearch(store) {
  if (mounted) return;
  mounted = true;
  /** @param {import("./state.js").State} s */
  const sync = (s) => {
    const space = atPage(s) ? s.tree?.page : s.tree;
    const found = s.q && space ? rank(space, s.q, s.now, s.pins) : null;
    store.set({ found });
  };
  store.on(["q", "tree", "pins"], sync);
  sync(store.get());
}
