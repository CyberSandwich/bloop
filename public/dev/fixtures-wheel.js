// The gallery's states of the wheel of names (fixtures-modules.js registers them): a wheel, a list past what a wheel can
// show, the long name and no names.

const PEOPLE = [
  "Ada",
  "Grace",
  "Alan",
  "Zoë",
  "Li Wei",
  "Edsger",
  "Barbara",
  "Katherine",
  "Donald",
  "Radia",
  "Tim",
  "Annie",
];
const LONG = "Maximiliane Alexandra Freifrau von und zu Guttenberg-Wirtschaftsingenieurwesen";
/** @param {number} n */
const many = (n) => Array.from({ length: n }, (_, i) => `${PEOPLE[i % PEOPLE.length]} ${i + 1}`);
/** Drawn long enough ago that the wheel stands. @type {[number, object]} */
const SPUN = [10_000, { do: "spin" }];

/**
 * @param {string} id @param {string} title @param {"mstage" | "mremote"} surface @param {string[]} names
 * @param {[number, object][]} [acts] @param {boolean} [plain]
 */
const wheel = (id, title, surface, names, acts = [], plain = false) => ({
  id,
  title,
  group: "Modules",
  surface,
  search: "",
  module: "wheel",
  setup: { names },
  acts,
  plain,
});

export const WHEEL_STATES = [
  wheel("m-wheel-none", "Wheel of names, no names", "mstage", []),
  wheel("m-wheel-ready", "Wheel of names, before the draw", "mstage", PEOPLE),
  wheel("m-wheel-drawn", "Wheel of names, one drawn", "mstage", PEOPLE, [SPUN]),
  wheel("m-wheel-30", "Wheel of names, thirty", "mstage", many(30), [SPUN]),
  wheel("m-wheel-300", "Wheel of names, three hundred", "mstage", many(300), [SPUN]),
  wheel("m-wheel-long", "Wheel of names, a long name, slow PC", "mstage", [LONG, "Ada", "Grace"], [SPUN], true),
  wheel("m-wheel-out", "Wheel of names, the drawn one taken off", "mstage", PEOPLE, [SPUN, [0, { do: "off", i: 0 }]]),
  wheel("m-wheel-remote", "Phone: wheel of names", "mremote", PEOPLE, [SPUN]),
  wheel("m-wheel-remote-none", "Phone: no names", "mremote", []),
  wheel("m-wheel-remote-long", "Phone: a long name drawn", "mremote", [LONG, "Ada"], [SPUN]),
  wheel("m-wheel-remote-out", "Phone: names taken off", "mremote", many(300), [
    [20_000, { do: "off", i: 1 }],
    [20_000, { do: "off", i: 2 }],
    SPUN,
    [0, { do: "off", i: 0 }],
  ]),
];
