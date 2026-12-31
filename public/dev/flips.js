// Two looks of one state where the choice is open: the first name is the page as it is, the second what `css` or `on` makes of
// it. `?state=<id>&flip=1` opens a state in its second look. An entry goes once its answer is in the page's own code.

/**
 * @typedef {{states: RegExp, names: [string, string], css?: string, on?: [who: string, name: string, value: string]}} Flip
 *   `on`: an attribute the page reads
 */

/** @type {Flip[]} */
const FLIPS = [
  // A second press is asked for after all: named for what it does. As it is, a file is on the screen at once (fixtures.js approve).
  {
    states: /^p-remote-files-off$/,
    names: ["Present", "Full Screen"],
    css: `.is-driven .btn[data-present][aria-label="Present"] { font-size: 0; &::after { content: "Full Screen"; font-size: 16px; } }`,
  },
  {
    states: /^p-remote-(files|notes-long|live-notes)$/,
    names: ["Notes Beside", "Notes Under"],
    on: ["body", "data-notes-under", ""],
  },
];

/** @param {string} id the state to show in its second look */
export function flip(id) {
  const it = FLIPS.find((f) => f.states.test(id));
  if (!it) return;
  const sheet = new CSSStyleSheet();
  sheet.replaceSync(it.css ?? "");
  document.adoptedStyleSheets = [...document.adoptedStyleSheets, sheet];
  const [who, name, value] = it.on ?? [];
  if (who && name) document.querySelector(who)?.setAttribute(name, value ?? "");
  dispatchEvent(new Event("resize"));
}
