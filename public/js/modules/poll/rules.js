// The poll's rules: a list of questions, the one on show, and what its audience answered. A question with a right answer is
// a quiz; one without answers to choose from asks for a short text. Who answered what never comes here: only totals.
/** @import {Env, Rules, Tally} from "../contract.js" */
import { saidOf, sameSaid } from "../../shared/answer.js";
import { MARKS } from "./lines.js";

/**
 * `right`: the numbers of the right answers; none: a poll. `many`: more than one answer may be chosen. No options: a text.
 * @typedef {{text: string, options: string[], right: number[], many: boolean}} Question
 * A word with how many said it and whether the owner has let it onto the big screen (1).
 * @typedef {[word: string, n: number, on: 0 | 1]} Word
 * `counts`: for each option; `words`: for a text.
 * @typedef {{n: number, counts: number[], words: Word[]}} Result
 * `vote`: 1, then one more with each Vote Again. `told`: the right answer is out. `was`: the vote before. `run`: by chance
 * and new with each vote that opens, so no answer counts in another one, after Undo or Reset either; `old`: the one before.
 * @typedef {Question & {id: number, vote: number, run: number, old: number, phase: "ready" | "open" | "closed" | "shown", told: boolean,
 *   now: Result, was: Result | null}} Round
 * @typedef {{next: number, at: number, chart: string, list: Round[]}} State
 * What `see` answers: `at` of `of` questions, `typed` one that asks for a text. The rest by who looks and when.
 * @typedef {{n: number, counts: number[], words: [word: string, n: number][]}} Shown
 * @typedef {{phase: Round["phase"] | "none", at: number, of: number, chart: string, vote: number, many: boolean,
 *   told: boolean, typed: boolean, options: string[], id?: number, text?: string, n?: number, now?: Shown,
 *   was?: Shown | null, right?: number[], few?: boolean, words?: [word: string, on: 0 | 1][]}} Seen
 * @typedef {{chart: string, questions: Question[]}} Setup
 * @typedef {{do: "write", id: number | null, q: Question} | {do: "drop", id: number} | {do: "go", to: number}
 *   | {do: "open" | "close" | "tell"} | {do: "show", sure: boolean} | {do: "again", vote: number}
 *   | {do: "many", on: boolean} | {do: "chart", name: string} | {do: "word", word: string, on: boolean}} Act
 */

/** `few`: under this many answers the owner is asked before they are shown. `words`: bytes of the words a question keeps. */
export const MOST = { questions: 20, text: 240, option: 80, options: 12, votes: 99, words: 1000, few: 5 };
export const CHARTS = ["column", "bar", "donut"];
const STATE = 8192;
const RUNS = 1e9;
const PHASES = ["ready", "open", "closed", "shown"];

const encoder = new TextEncoder();
/** @param {unknown} value in bytes, as it is sent and kept */
export const size = (value) => encoder.encode(JSON.stringify(value)).length;
/** @param {unknown} raw @returns {Record<string, unknown>} */
const obj = (raw) => /** @type {Record<string, unknown>} */ (raw && typeof raw === "object" ? raw : {});
/** @param {unknown} n @param {number} most @returns {n is number} */
const upTo = (n, most) => Number.isInteger(n) && /** @type {number} */ (n) >= 0 && /** @type {number} */ (n) <= most;
/** @param {unknown} raw @param {number} most @returns {raw is string} one line, as lines.js leaves it */
const line = (raw, most) => typeof raw === "string" && raw !== "" && [...raw].length <= most && !MARKS.test(raw);

/** @param {unknown} raw @returns {Question | null} */
function question(raw) {
  const { text, options, right, many } = obj(raw);
  if (!line(text, MOST.text) || !Array.isArray(options) || !Array.isArray(right) || typeof many !== "boolean")
    return null;
  if (options.length === 1 || options.length > MOST.options || !options.every((o) => line(o, MOST.option))) return null;
  if (new Set(options).size !== options.length || new Set(right).size !== right.length) return null;
  if (!right.every((n) => upTo(n, options.length - 1)) || (right.length > 1 && !many) || (many && !options.length))
    return null;
  return { text, options: [...options], right: [...right].sort((a, b) => a - b), many };
}

/** @param {Question} q @returns {Result} */
const none = ({ options }) => ({ n: 0, counts: options.map(() => 0), words: [] });

/** @param {unknown} raw @param {Question} q @returns {Result | null} */
function result(raw, { options }) {
  const { n, counts, words } = obj(raw);
  if (!upTo(n, 9999) || !Array.isArray(counts) || counts.length !== options.length || !Array.isArray(words))
    return null;
  if (!counts.every((c) => upTo(c, 9999)) || (words.length && options.length)) return null;
  /** @type {Word[]} */
  const said = [];
  for (const word of words) {
    if (!Array.isArray(word) || word.length !== 3) return null;
    const [w, c, on] = word;
    if (saidOf(w) !== w || !upTo(c, 9999) || (on !== 0 && on !== 1)) return null;
    said.push([w, c, on]);
  }
  return size(said) <= MOST.words ? { n, counts: [...counts], words: said } : null;
}

/** @param {unknown} raw @returns {Round | null} */
function round(raw) {
  const q = question(raw);
  const { id, vote, run, old, phase, told, now, was } = obj(raw);
  if (!q || !upTo(id, 1e6) || !upTo(vote, MOST.votes) || vote < 1 || !PHASES.includes(String(phase))) return null;
  if (!upTo(run, RUNS) || !upTo(old, RUNS)) return null;
  const [count, before] = [result(now, q), was === null ? null : result(was, q)];
  if (!count || typeof told !== "boolean" || (was !== null && !before)) return null;
  return { ...q, id, vote, run, old, phase: /** @type {Round["phase"]} */ (phase), told, now: count, was: before };
}

/** @param {number} id @param {Question} q @returns {Round} */
const fresh = (id, { text, options, right, many }) => {
  const q = { text, options, right, many };
  return { ...q, id, vote: 1, run: 0, old: 0, phase: "ready", told: false, now: none(q), was: null };
};

/** Whether the state stays within its limit however the audience answers: a count that no longer fits would stand still. @param {State} s */
const holds = (s) => {
  const votes = s.list.reduce(
    (sum, { options }) => sum + (options.length ? 80 + options.length * 10 : 80 + MOST.words),
    0,
  );
  // A little more for numbers that grow a digit.
  const bare = s.list.map((q) => ({ ...q, run: RUNS, old: RUNS, now: 0, was: 0 }));
  return size({ ...s, list: bare }) + votes + 40 <= STATE;
};

/** The name of the round, for the core's count. @param {Pick<Round, "id" | "vote" | "run">} q */
const roundOf = ({ run, id, vote }) => `${run}.${id}.${vote}`;
/** @param {Pick<Env, "rand">} env */
const drawn = ({ rand }) => Math.floor(rand * RUNS);

/** Another state of the question at `at`. @param {State} s @param {Partial<Round>} change @returns {State} */
const put = (s, change) => ({ ...s, list: s.list.map((q, i) => (i === s.at ? { ...q, ...change } : q)) });

/**
 * The words of a count, those here before in their places, so none moves under the owner's finger: what is on the big
 * screen always, then the most said, for as long as there is room.
 * @param {Word[]} had @param {[string, number][]} got @returns {Word[]}
 */
function merged(had, got) {
  const counts = new Map(got.map(([word, n]) => [sameSaid(word), { word, n }]));
  /** @type {Word[]} */
  const all = had.flatMap(([word, , on]) => {
    const now = counts.get(sameSaid(word));
    counts.delete(sameSaid(word));
    return now ? [/** @type {Word} */ ([word, now.n, on])] : [];
  });
  for (const { word, n } of counts.values()) all.push([word, n, 0]);
  const first = [...all].sort((a, b) => b[2] - a[2] || b[1] - a[1]);
  let room = MOST.words - 2;
  const kept = new Set(
    first.filter((w) => {
      room -= size(w) + 1;
      return room >= 0;
    }),
  );
  return all.filter((w) => kept.has(w));
}

/** Asked before a result of few is shown: whoever sits beside them may guess who chose what. @param {{now: {n: number}, was: {n: number} | null}} q */
const fewest = ({ now, was }) => Math.min(now.n, was?.n ?? now.n);

/** A result as the room may see it: of the words only those let through. @param {Result} r */
const out = ({ n, counts, words }) => ({
  n,
  counts,
  words: words.filter(([, , on]) => on).map(([word, c]) => [word, c]),
});

/** @type {Rules<Setup, State, Act>} */
export default {
  id: "poll",
  version: 1,
  limits: { state: STATE, act: 1024, undo: 20 },
  seats: { max: 400, role: "audience" },

  setup(raw) {
    const { chart, questions } = obj(raw);
    if (!CHARTS.includes(String(chart)) || !Array.isArray(questions) || questions.length > MOST.questions) return null;
    const read = questions.map(question);
    return read.includes(null) ? null : { chart: String(chart), questions: /** @type {Question[]} */ (read) };
  },

  load(raw) {
    const { next, at, chart, list } = obj(raw);
    if (!upTo(next, 1e6) || !CHARTS.includes(String(chart)) || !Array.isArray(list)) return null;
    const read = list.map(round);
    if (read.includes(null) || list.length > MOST.questions || !upTo(at, Math.max(0, list.length - 1))) return null;
    const rounds = /** @type {Round[]} */ (read);
    if (rounds.some(({ id }) => id >= next) || new Set(rounds.map(({ id }) => id)).size !== rounds.length) return null;
    return { next, at, chart: String(chart), list: rounds };
  },

  act(raw) {
    const { do: what, id, q, to, sure, vote, on, name, word } = obj(raw);
    if (what === "write") {
      const read = question(q);
      return read && (id === null || upTo(id, 1e6)) ? { do: what, id, q: read } : null;
    }
    if (what === "drop") return upTo(id, 1e6) ? { do: what, id } : null;
    if (what === "go") return upTo(to, MOST.questions) ? { do: what, to } : null;
    if (what === "open" || what === "close" || what === "tell") return { do: what };
    if (what === "show") return { do: what, sure: sure === true };
    if (what === "again") return upTo(vote, MOST.votes) ? { do: what, vote } : null;
    if (what === "many") return typeof on === "boolean" ? { do: what, on } : null;
    if (what === "chart") return CHARTS.includes(String(name)) ? { do: what, name: String(name) } : null;
    if (what === "word")
      return typeof word === "string" && word.length <= 200 && typeof on === "boolean" ? { do: what, word, on } : null;
    return null;
  },

  start({ chart, questions }) {
    const list = questions.map((q, i) => fresh(i + 1, q));
    const s = { next: list.length + 1, at: 0, chart, list };
    // A file with more than the audience's answers leave room for is refused where it is read.
    if (!holds(s)) throw new Error("too many questions");
    return s;
  },

  apply(s, a, { text = false, rand }) {
    if (a.do === "chart") return a.name === s.chart ? s : { ...s, chart: a.name };
    if (a.do === "write") {
      const { id, q } = a;
      if (!q.options.length && !text) return null;
      const known = s.list.some((one) => one.id === id);
      if ((id !== null && !known) || (!known && s.list.length >= MOST.questions)) return null;
      // Changed, it is a new question: the answers to the old one are not answers to it.
      const list = known
        ? s.list.map((one) => (one.id === id ? fresh(s.next, q) : one))
        : [...s.list, fresh(s.next, q)];
      const next = { ...s, next: s.next + 1, list };
      return holds(next) ? next : null;
    }
    if (a.do === "drop") {
      const gone = s.list.findIndex(({ id }) => id === a.id);
      if (gone < 0) return null;
      const list = s.list.filter((_, i) => i !== gone);
      return { ...s, at: Math.max(0, Math.min(s.at - (gone < s.at ? 1 : 0), list.length - 1)), list };
    }
    const q = s.list[s.at];
    if (!q) return null;
    if (a.do === "go") {
      if (a.to >= s.list.length) return null;
      if (a.to === s.at) return s;
      return { ...(q.phase === "open" ? put(s, { phase: "closed" }) : s), at: a.to };
    }
    const { phase } = q;
    if (a.do === "open") {
      if (!q.options.length && !text) return null;
      if (phase === "ready") return put(s, { phase: "open", run: drawn({ rand }) });
      return phase === "closed" ? put(s, { phase: "open" }) : phase === "open" ? s : null;
    }
    if (a.do === "close") return phase === "open" ? put(s, { phase: "closed" }) : phase === "closed" ? s : null;
    if (a.do === "show") {
      if (phase === "shown") return s;
      if (phase !== "closed" || (fewest(q) < MOST.few && !a.sure)) return null;
      return put(s, { phase: "shown" });
    }
    if (a.do === "tell") return phase === "shown" && q.right.length ? (q.told ? s : put(s, { told: true })) : null;
    if (a.do === "again") {
      // By its number: a second tap on the same button is the same vote.
      if (a.vote === q.vote) return s;
      if (a.vote !== q.vote + 1 || (phase !== "closed" && phase !== "shown") || (!q.options.length && !text))
        return null;
      const next = { vote: a.vote, run: drawn({ rand }), old: q.run };
      const was = q.options.length ? q.now : null;
      return put(s, { ...next, phase: "open", told: false, was, now: none(q) });
    }
    if (a.do === "many") {
      if (!q.options.length || phase !== "ready" || (!a.on && q.right.length > 1)) return null;
      return a.on === q.many ? s : put(s, { many: a.on });
    }
    if (a.do !== "word" || (!text && a.on)) return null;
    const words = q.now.words.map((w) => (w[0] === a.word ? /** @type {Word} */ ([w[0], w[1], a.on ? 1 : 0]) : w));
    return q.now.words.some(([word]) => word === a.word) ? put(s, { now: { ...q.now, words } }) : null;
  },

  /** An open vote lies still closed: the audience it asked is gone when the file is opened again. A word nobody let through goes. */
  save: (s) => ({
    ...s,
    list: s.list.map((q) => ({
      ...q,
      phase: q.phase === "open" ? "closed" : q.phase,
      now: { ...q.now, words: q.now.words.filter(([, , on]) => on) },
    })),
  }),

  /** The questions stay, whoever typed them; all answers go. */
  reset: (s) => ({ ...s, at: 0, list: s.list.map((q) => fresh(q.id, q)) }),

  see(s, { role }) {
    const q = s.list[s.at];
    const [owner, audience] = [role === "owner", role === "audience"];
    if (!q) {
      const none = { vote: 0, many: false, told: false, typed: false, options: [] };
      return { phase: "none", at: 0, of: 0, chart: s.chart, ...none };
    }
    const { id, text, options, many, vote, phase, told, right, now, was } = q;
    return {
      ...{ id, text, many, vote, phase, told, typed: !options.length, chart: s.chart, at: s.at, of: s.list.length },
      // Before the vote opens the room reads the question alone.
      options: phase === "ready" && !owner ? [] : options,
      ...(audience ? {} : { n: now.n }),
      ...(phase === "shown" ? { now: out(now), was: was && out(was) } : {}),
      ...(owner || (phase === "shown" && told) ? { right } : {}),
      // What waits for the owner's tap, without how many said it.
      ...(owner ? { few: fewest(q) < MOST.few, words: now.words.map(([word, , on]) => [word, on]) } : {}),
    };
  },

  collect(s) {
    const q = s.list[s.at];
    if (!q) return null;
    const { phase, options, many } = q;
    return { round: roundOf(q), open: phase === "open", shown: phase === "shown", options: options.length, many };
  },

  counted(s, { round: name, n, counts, words }) {
    const list = s.list.map((q) => {
      // The last answers of a vote, when the next one was opened at once.
      if (q.was && roundOf({ id: q.id, vote: q.vote - 1, run: q.old }) === name)
        return n >= q.was.n ? { ...q, was: { n, counts, words: [] } } : q;
      // A result that is out is not taken back by an audience that was emptied.
      if (roundOf(q) !== name || q.phase === "ready" || (q.phase === "shown" && n < q.now.n)) return q;
      return {
        ...q,
        now: { n, counts: q.options.length ? counts : [], words: q.options.length ? [] : merged(q.now.words, words) },
      };
    });
    return { ...s, list };
  },

  said(s) {
    const q = s.list[s.at];
    return q?.phase === "shown" ? out(q.now).words.map(([word]) => String(word)) : [];
  },
};
