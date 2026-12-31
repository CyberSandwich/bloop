// The gallery's states for Your Page, a member's public page as its owner works on it in the Library (library/your-page.js;
// fixtures.js registers them): the Library's own tree with a second space in it, and the page's answer over that. The answers
// change with what is done, as far as a state needs it.
import { tree } from "./fixtures-files.js";
import { OFFLINE, ok, refuse } from "./stubs.js";

const DAY = 24 * 60 * 60_000;
const ALL = ["link", "image", "deck", "doc", "sheet", "text", "pdf"];
const click = (/** @type {string} */ selector) => ({ click: selector });

// What stands on the page: [id, name, folder, age in hours, size in KB, extra], as fixtures-files.js has its own.
/** @type {Parameters<typeof tree>[0]} */
const SEED = [
  ["pw", "This Week", null, 3, 0, { folder: true }],
  ["pa", "Lecture 5 - Trade and Tariffs.pptx", "pw", 3, 12000, { pages: 3 }],
  ["pb", "Seminar Reading.pdf", "pw", 30, 800, { pages: 2 }],
  ["pc", "Problem Set 3.docx", null, 50, 120, { pages: 2 }],
  ["pd", "Trade Data 1990 to 2025.xlsx", null, 90, 340, { pages: 2 }],
];
/** Added since the last Confirm: it is in the draft and in no list of the page's answer. */
const ADDED = /** @type {Parameters<typeof tree>[0]} */ ([
  ["pn", "Lecture 6 - Exchange Rates.pptx", null, 1, 9000, { pages: 3 }],
]);
const LINK_IDS = ["pl1", "pl2"];
const CONFIRMED = ["pa", "pb", "pc", "pd", ...LINK_IDS];

/** @param {string} source @param {string} [state] @param {string | null} [reason] */
const item = (source, state = "live", reason = null) => ({ source, state, reason });

/** A page as its owner reads it. */
export const PAGE = {
  kinds: ALL,
  name: "ada-okafor",
  address: "https://bloop.here/ada-okafor",
  title: "Ada Okafor",
  about: "I teach trade and development. Slides from my lectures, and what I read for them.",
  initials: "AO",
  color: 0,
  picture: null,
  on: true,
  visitors: "open",
  reviewed: true,
  publishing: "on",
  searchable: false,
  downloads: false,
  waits: false,
  undoShows: 0,
  seen: "1",
  items: CONFIRMED.map((id) => item(id)),
};
const nameless = { name: null, address: null, title: "", about: "", on: false, reviewed: false, items: [] };
const changed = { waits: true, seen: "2" };

const days = Array.from({ length: 90 }, (_, i) => new Date(Date.now() - (90 - i) * DAY).toISOString().slice(0, 10));
/** A term's rise and fall, five days not counted. @param {number} scale */
const wave = (scale) =>
  days.map((_, i) => (i > 40 && i < 46 ? null : Math.round(scale * (1 + Math.sin(i / 3.5)) + (i % 7 < 5 ? scale : 0))));
export const OPENS = { days, page: wave(4), items: CONFIRMED.map((source) => ({ source, opens: wave(1) })) };

/** The member's library with the page's space beside All Files. @param {boolean} added one item not confirmed yet @param {boolean} bare nothing on the page */
export function library(added, bare, /** @type {Record<string, unknown>} */ prefs) {
  const own = tree();
  const page = tree(added ? [...(SEED ?? []), ...(ADDED ?? [])] : SEED);
  const inPage = (/** @type {any} */ row) => ({ ...row, space: "page" });
  const links = LINK_IDS.map((id, i) => inPage({ ...own.links[i], id }));
  return {
    ...own,
    folders: [...own.folders, ...(bare ? [] : page.folders.map(inPage))],
    files: [...own.files, ...(bare ? [] : page.files.map(inPage))],
    links: [...own.links, ...(bare ? [] : links)],
    switches: { ...own.switches, public: "on" },
    prefs: { ...own.prefs, ...prefs },
  };
}

/** The contract's answers, by what is typed. @param {string} name @param {any} page */
function answerOf(name, page) {
  if (name === page.name) return "yours";
  if (!/^(?=.{3,30}$)(?=.*[a-z])[a-z0-9]+(?:-[a-z0-9]+)*$/.test(name)) return "form";
  if (name === "oxford") return "reserved";
  return name === "ada" || page.name !== null ? "taken" : "free";
}

/**
 * @param {string} id @param {string} title @param {Record<string, unknown>} [over] of the page's answer
 * @param {object[]} [steps] @param {Record<string, any>} [api]
 * @param {{bare?: boolean, prefs?: Record<string, unknown>}} [o]
 */
function state(id, title, over = {}, steps = [], api = {}, { bare = false, prefs = {} } = {}) {
  let page = /** @type {any} */ (structuredClone({ ...PAGE, ...over }));
  /** What visitors get, where the state does not say it. */
  const drawn = () => {
    const opens = page.publishing !== "on" ? "stopped" : page.reviewed ? "open" : "looking";
    return { ...page, visitors: page.on ? (over.visitors ?? opens) : "private" };
  };
  page = drawn();
  const change = (/** @type {any} */ to) => {
    page = { ...page, ...to };
    page = drawn();
    return ok(page);
  };
  /** @type {any} */
  let wire = null;
  return {
    id,
    group: "Your Page",
    title,
    surface: "library",
    search: "space=page",
    api: {
      "GET /api/library/tree": () => {
        wire ??= library(page.waits, bare, prefs);
        return ok(wire, { ETag: '"gallery-page"' });
      },
      "PUT /api/me/prefs": (/** @type {any} */ patch) => ok({ prefs: patch }),
      "GET /api/page": () => ok(page),
      "PATCH /api/page": change,
      "POST /api/page/confirm": () =>
        change({ waits: false, items: [...CONFIRMED.map((c) => item(c)), item("pn", "looking")] }),
      "POST /api/page/undo": () => change({ waits: false, undoShows: 0 }),
      "GET /api/page/opens": () => ok(OPENS),
      "GET /api/page/name": (/** @type {unknown} */ _body, /** @type {URLSearchParams} */ query) =>
        ok({ answer: answerOf(query.get("try") ?? "", page) }),
      "PUT /api/page/name": (/** @type {{name?: string}} */ { name = "free-name" }) => {
        const answer = answerOf(name, page);
        if (answer !== "free") return ok({ answer, page });
        page = { ...page, name, address: `https://bloop.here/${name}` };
        return ok({ answer: "yours", page });
      },
      "PUT /api/page/picture": (/** @type {{file?: string | null}} */ { file = null }) =>
        change({ picture: file === null ? null : { thumb: null, state: "checking" } }),
      ...api,
    },
    frames: () => [],
    steps,
  };
}

const claimIt = [click(".fm-page-intro .fm-ink")];
const typed = (/** @type {string} */ name) => [...claimIt, { type: [".fm-field input", name] }];
const PRIVATE = ".tabs[role=group] .tab:nth-child(1)";
const confirms = (/** @type {object[]} */ ...more) => [click(".fm-page-confirm"), ...more];
const refuses = (/** @type {string} */ path, /** @type {string} */ code, /** @type {number} */ status) => ({
  [path]: () => (code === "offline" ? OFFLINE : refuse(code, status)),
});
const PATCH = "PATCH /api/page";
const CONFIRM = "POST /api/page/confirm";

export const PAGE_STATES = [
  state("page-claim", "Not claimed", nameless, [], {}, { bare: true }),
  state(
    "page-claim-dismissed",
    "Not claimed, the card dismissed",
    nameless,
    [],
    {},
    {
      bare: true,
      prefs: { pageIntro: "dismissed" },
    },
  ),
  ...["ada-okafor2", "ada", "oxford", "a--b"].map((name, i) =>
    state(
      `page-claim-${["free", "taken", "reserved", "form"][i]}`,
      `Name: ${name}`,
      nameless,
      typed(name),
      {},
      { bare: true },
    ),
  ),
  state("page-empty", "Claimed, nothing on it", { on: false, reviewed: false, items: [] }, [], {}, { bare: true }),
  state("page-public", "Public"),
  state("page-private", "Private", { on: false }),
  state("page-waits", "A draft waits to be confirmed", changed),
  state("page-confirmed", "Confirmed: a person looks at the new file", changed, confirms()),
  state("page-harm", "Confirm asks about violence", changed, confirms(), refuses(CONFIRM, "violence_unanswered", 409)),
  state("page-full", "Confirm refused: the page is full", changed, confirms(), refuses(CONFIRM, "page_full", 409)),
  state("page-changed", "It changed meanwhile", changed, confirms(), refuses(CONFIRM, "wrong_state", 409)),
  state("page-undo", "Undo All asks about what was taken off", { ...changed, undoShows: 2 }, [click(".fm-page-undo")]),
  state("page-leave", "Leaving with changes waiting", changed, [click('#side [data-arg="recents"]')]),
  state("page-first", "First look: a person looks", {
    reviewed: false,
    items: CONFIRMED.map((id) => item(id, "looking")),
  }),
  state(
    "page-nothing",
    "Public, with nothing on it to look at",
    { visitors: "empty", reviewed: false, title: "", about: "", items: [] },
    [],
    {},
    { bare: true },
  ),
  state(
    "page-words",
    "Public with a name and words alone: a person looks",
    { reviewed: false, items: [] },
    [],
    {},
    { bare: true },
  ),
  state("page-late", "The last change has not reached visitors", {
    visitors: "trying",
    items: CONFIRMED.map((id) => item(id, "trying")),
  }),
  state("page-shut", "No page of anybody opens", {
    visitors: "shut",
    items: CONFIRMED.map((id) => item(id, "private")),
  }),
  state("page-marks", "What each file waits for", {
    items: [
      item("pa", "looking"),
      item("pb", "checking"),
      item("pc", "refused", "neutral"),
      item("pd", "checking", "uncheckable"),
      item("pl1", "updating"),
      item("pl2"),
    ],
  }),
  state("page-paused", "Paused by an admin", { publishing: "paused" }),
  state("page-stopped", "Turned off by an admin", { publishing: "off" }),
  state("page-picture", "Its picture is being checked", { picture: { thumb: null, state: "checking" } }),
  state("page-picture-refused", "Its picture can't be shown", { picture: { thumb: null, state: "refused" } }),
  state("page-offline", "A change while offline", {}, [click(PRIVATE)], refuses(PATCH, "offline", 0)),
  state("page-rate", "Too many changes", {}, [click(PRIVATE)], refuses(PATCH, "rate_limited", 429)),
  state("page-day-limit", "The day's changes are used up", {}, [click(PRIVATE)], {
    [PATCH]: () => ({ ...refuse("rate_limited", 429), headers: { "Retry-After": "9000" } }),
  }),
  state("page-down", "A change the server failed", {}, [click(PRIVATE)], refuses(PATCH, "internal", 500)),
  state("page-dead-offline", "The page can't be read: offline", {}, [], { "GET /api/page": () => OFFLINE }),
  state("page-dead-down", "The page can't be read: Bloop is down", {}, [], {
    "GET /api/page": () => refuse("internal", 500),
  }),
];
