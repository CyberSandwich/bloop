// The gallery's poll states (fixtures-modules.js takes them in): questions as plain lines, and what the owner and the room did.
import { questionsOf } from "../js/modules/poll/lines.js";

/** @typedef {[ago: number, raw: object]} Step */

/** @param {string} lines @param {string} [chart] */
export const asks = (lines, chart = "column") => ({ chart, questions: questionsOf(lines) });

const SENSE = "Did this make sense?\nYes\nPartly\nNo";
const SEVEN = "What is 7 × 8?\n54\n*56\n63\n64";
export const QUIZ = `${SEVEN}\n\n${SENSE}`;
export const PRIMES = "Which of these are prime?\n*2\n4\n*7\n9\n*11";
const WORDS = "One word for today?";
/** As long as a question and its answers may be. */
export const LONG = `${"A long question that a lecturer pasted from the slides, with every condition it needs. ".repeat(3).slice(0, 239)}\n${Array.from({ length: 12 }, (_, i) => `${i + 1} is an answer that goes on until the eighty letters an answer may have are used up`.slice(0, 80)).join("\n")}`;
const EXAM = `A man of 58 has had chest pain for an hour. What do you do first?\n${[
  "Give aspirin and wait for the blood results",
  "*Call for help and start the chest pain pathway",
  "Repeat the ECG in an hour",
  "Send the patient home with a letter for the GP",
  "Ask for a chest X-ray first",
].join("\n")}`;
const SEVERAL = `Which day suits you best?\n${["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"].join("\n")}`;

/** The room answered. @param {number[]} counts @param {[string, number][]} [words] @returns {Step} */
const room = (counts, words = []) => {
  const n = words.length ? words.reduce((all, [, one]) => all + one, 0) : counts.reduce((all, one) => all + one, 0);
  return [0, { tally: { n, counts, words } }];
};
/** @param {string} what @param {object} [more] @returns {Step} */
const does = (what, more) => [0, { do: what, ...more }];
const OPEN = does("open");
const CLOSE = does("close");
const SHOW = does("show", { sure: true });
export const TELL = does("tell");
const AGAIN = does("again", { vote: 2 });
/** @param {number[]} counts */
export const opened = (counts) => [OPEN, room(counts)];
/** @param {number[]} counts */
export const closed = (counts) => [...opened(counts), CLOSE];
/** @param {number[]} counts */
export const result = (counts) => [...closed(counts), SHOW];
/** @param {number[]} first @param {number[]} second */
const twice = (first, second) => [...result(first), AGAIN, room(second), CLOSE, SHOW];

/** @type {[string, number][]} */
const SAID = [
  ["Entropy", 41],
  ["Confused", 22],
  ["Quantum", 17],
  ["Lunch", 9],
  ["Good pace", 6],
  ["Rude", 1],
];
const TYPED = [OPEN, room([], SAID), CLOSE, SHOW];
const MANY =
  "Order,Too fast,Clear,Second law,Boltzmann,Tired,Exam,Why though,Coffee,Maths,Examples please,Louder,Gibbs,Fine";
/** @type {[string, number][]} */
const ALL = [
  ...SAID.slice(0, 5),
  ...MANY.split(",").map((word, i) => /** @type {[string, number]} */ ([word, 1 + ((i * 7) % 5)])),
];
const CLOUD = [OPEN, room([], ALL), ...ALL.map(([word]) => does("word", { word, on: true })), CLOSE, SHOW];
const LET = SAID.slice(0, 5).map(([word]) => does("word", { word, on: true }));

/**
 * @param {string} id @param {string} title @param {"mstage" | "mremote"} surface
 * @param {object} setup @param {Step[]} [acts] @param {{join?: boolean, plain?: boolean}} [more]
 */
const state = (id, title, surface, setup, acts = [], more = {}) => ({
  ...{ id, title, group: "Modules", surface, search: "", module: "poll", setup, acts, plain: false },
  ...more,
});

const TWELVE = [40, 3, 18, 22, 9, 0, 31, 12, 7, 2, 25, 14];

export const POLL_STATES = [
  state("m-poll-none", "Poll, no question yet", "mstage", asks("")),
  state("m-poll-ready", "Poll, the question alone", "mstage", asks(QUIZ)),
  state("m-poll-open", "Poll, voting", "mstage", asks(QUIZ), opened([4, 61, 9, 12])),
  state("m-poll-open-join", "Poll, voting, the code beside it", "mstage", asks(QUIZ), opened([4, 61, 9, 12]), {
    join: true,
  }),
  state("m-poll-open-long", "Poll, twelve long answers", "mstage", asks(LONG), opened(TWELVE)),
  state("m-poll-long-join", "Poll, twelve long answers, the code beside", "mstage", asks(LONG), opened(TWELVE), {
    join: true,
  }),
  state("m-poll-closed", "Poll, closed", "mstage", asks(QUIZ), closed([4, 61, 9, 12])),
  state("m-poll-shown", "Poll, the result", "mstage", asks(QUIZ), result([4, 61, 9, 12])),
  state("m-poll-told", "Poll, the right answer", "mstage", asks(QUIZ), [...result([4, 61, 9, 12]), TELL]),
  state("m-poll-twice", "Poll, both votes", "mstage", asks(QUIZ), [...twice([31, 22, 19, 14], [4, 71, 6, 5]), TELL]),
  state("m-poll-seven", "Poll, seven answers lie", "mstage", asks(SEVERAL), result([12, 31, 7, 22, 40, 3, 1])),
  state("m-poll-seven-twice", "Poll, seven answers, both votes", "mstage", asks(SEVERAL, "bar"), [
    ...twice([12, 31, 7, 22, 40, 3, 1], [2, 60, 7, 12, 33, 0, 1]),
  ]),
  state("m-poll-shown-long", "Poll, the result of twelve long answers", "mstage", asks(LONG), result(TWELVE)),
  state("m-poll-long-twice", "Poll, twelve long answers, both votes", "mstage", asks(LONG), [
    ...twice(TWELVE, [...TWELVE].reverse()),
  ]),
  state("m-poll-exam", "Poll, an exam question", "mstage", asks(EXAM), result([12, 9, 4, 20, 7])),
  state("m-poll-exam-told", "Poll, the right answer of few", "mstage", asks(EXAM), [
    ...result([12, 9, 4, 20, 7]),
    TELL,
  ]),
  state("m-poll-ring", "Poll, a ring", "mstage", asks(SENSE, "donut"), result([52, 21, 13])),
  state("m-poll-words-open", "Poll, words, voting", "mstage", asks(WORDS), [OPEN, room([], SAID)]),
  state("m-poll-words-many", "Poll, a cloud of many words", "mstage", asks(WORDS), CLOUD),
  state("m-poll-words", "Poll, words", "mstage", asks(WORDS), [...TYPED, ...LET]),
  state("m-poll-words-none", "Poll, no word let through yet", "mstage", asks(WORDS), TYPED),
  state("m-poll-plain", "Poll, slow PC", "mstage", asks(QUIZ), opened([4, 61, 9, 12]), { plain: true }),
  state("m-poll-remote-none", "Phone: poll, no question yet", "mremote", asks("")),
  state("m-poll-remote", "Phone: poll, ready", "mremote", asks(QUIZ)),
  state("m-poll-remote-open", "Phone: poll, voting", "mremote", asks(QUIZ), opened([4, 61, 9, 12])),
  state("m-poll-remote-few", "Phone: poll, few answers", "mremote", asks(QUIZ), closed([1, 2, 0, 0])),
  state("m-poll-remote-shown", "Phone: poll, the result", "mremote", asks(QUIZ), result([4, 61, 9, 12])),
  state("m-poll-remote-long", "Phone: poll, twelve long answers", "mremote", asks(LONG), result(TWELVE)),
  state("m-poll-remote-words", "Phone: poll, words to let through", "mremote", asks(WORDS), [
    ...TYPED,
    ...LET.slice(0, 2),
  ]),
];
