// The gallery's states for /page, a member's public page as its owner works on it (src/worker/pages.ts DEV_LOCAL; fixtures.js
// registers them). The page's answers change with what is done, as far as a state needs it.
import { tree } from "./fixtures-files.js";
import { OFFLINE, ok, refuse } from "./stubs.js";

const DAY = 24 * 60 * 60_000;
const ALL = ["link", "image", "deck", "doc", "sheet", "text", "pdf"];
const PAGED = new Set(["deck", "doc", "sheet", "text", "pdf"]);
const click = (/** @type {string} */ selector) => ({ click: selector });
const feature = (/** @type {string} */ id) => click(`[data-feature='${id}']`);
/** A menu's item by its place, or the button of an open dialog. */
const entry = (/** @type {number} */ n) => click(`:is(.fm-menu, .sheet-menu) .menu-item:nth-of-type(${n})`);

let made = 0;
/** @param {string} kind @param {string} title @param {Record<string, unknown>} [more] */
const item = (kind, title, more = {}) => {
  const id = `y${String(++made).padStart(21, "0")}`;
  const visibility = more.visibility ?? "page";
  return {
    id,
    source: `s-${id}`,
    kind,
    title,
    visibility,
    state: visibility === "me" ? "private" : "live",
    reason: null,
    meanwhile: null,
    address: visibility === "me" ? null : `https://pages.example/i/${id}`,
    pdf: PAGED.has(kind) ? false : null,
    pdfState: null,
    text: PAGED.has(kind) ? false : null,
    textState: null,
    about: null,
    again: null,
    replaced: false,
    ...more,
  };
};
/** @param {string | null} title @param {object[]} items */
const head = (title, items) => ({ id: title === null ? null : `h${String(++made).padStart(21, "0")}`, title, items });

const LINKS = [
  head(null, [item("link", "Tell me what was unclear today"), item("link", "Book an office hour")]),
  head("Find Me", [item("link", "ORCID"), item("link", "Google Scholar")]),
  head("Watch", [item("link", "Comparative advantage in 9 minutes", { visibility: "link" })]),
];
const FILES = [
  head(null, [item("link", "Tell me what was unclear today")]),
  head("This Week", [
    item("deck", "Lecture 5, Trade and Tariffs", { pdf: true, text: true, textState: "on" }),
    item("pdf", "Seminar Reading"),
    item("doc", "Problem Set 3", { state: "updating" }),
  ]),
  head("All Term", [
    item("sheet", "Trade Data 1990 to 2025", { visibility: "link" }),
    item("image", "The whiteboard from week 4", { visibility: "me" }),
  ]),
];
const words = (/** @type {string} */ textState) => ({ text: true, textState });
const TEXTS = [
  item("deck", "Text to read first", words("read")),
  item("deck", "Text being made", words("making")),
  item("deck", "Only pictures in it, no words", words("none")),
  item("pdf", "Text couldn't be made", words("failed")),
  item("deck", "Text is public", words("on")),
  item("deck", "Text waits for a look", words("waiting")),
  item("deck", "Text left out by the look", words("refused")),
  item("pdf", "PDF waits for a look", { pdf: true, text: true, textState: "on", pdfState: "waiting" }),
  item("pdf", "PDF left out by the look", { pdf: true, text: true, textState: "on", pdfState: "refused" }),
];
const EVERY = [
  item("link", "Private", { visibility: "me" }),
  item("deck", "Replaced in the Library", { visibility: "me", again: "page", replaced: true }),
  item("link", "Taken off by the Trash", { visibility: "me", again: "page" }),
  item("deck", "Taken off by the Trash, shared by link", { visibility: "me", again: "link" }),
  item("link", "Refused", { state: "refused", reason: "neutral" }),
  item("deck", "Being checked", { state: "checking" }),
  item("doc", "Can't be prepared", { state: "checking", reason: "unprepared" }),
  item("sheet", "Can't be prepared today", { state: "checking", reason: "held" }),
  item("deck", "Can't be checked in full", { state: "checking", reason: "uncheckable" }),
  item("link", "A person looks first", { state: "looking" }),
  item("link", "On the page"),
  item("pdf", "By link", { visibility: "link" }),
  item("deck", "Being updated", { state: "updating" }),
  item("link", "Hidden", { state: "hidden", reason: "neutral" }),
  item("link", "Made private, still public", { visibility: "me", state: "trying", meanwhile: "open" }),
  item("link", "Changed, as it was before", { state: "trying", meanwhile: "before" }),
  item("link", "New, not public yet", { state: "trying", meanwhile: "nothing" }),
  ...TEXTS,
];
const LONG =
  "Über die wirtschaftlichen Folgen der Zollpolitik: Handelsströme, Preise und Löhne in 27 europäischen Ländern seit 1990!!";

/** A page as its owner reads it. */
export const PAGE = {
  kinds: ["link"],
  name: "ada-okafor",
  address: "https://pages.example/ada-okafor",
  renameAt: null,
  newName: null,
  title: "Ada Okafor",
  about: "I teach trade and development. Slides from my lectures, and what I read for them.",
  on: true,
  openByLink: 1,
  searchable: false,
  publishing: "on",
  initials: "AO",
  color: 0,
  picture: null,
  sections: LINKS,
  room: 195,
};
const withFiles = { kinds: ALL, sections: FILES };
const nameless = {
  name: null,
  address: null,
  title: "",
  about: "",
  on: false,
  openByLink: 0,
  sections: [head(null, [])],
  room: 200,
};

const days = Array.from({ length: 90 }, (_, i) => new Date(Date.now() - (90 - i) * DAY).toISOString().slice(0, 10));
/** A term's rise and fall, five days not counted. @param {number} scale */
const wave = (scale) =>
  days.map((_, i) => (i > 40 && i < 46 ? null : Math.round(scale * (1 + Math.sin(i / 3.5)) + (i % 7 < 5 ? scale : 0))));

const WORDS = [
  "Trade and Tariffs\nWeek 5, International Economics",
  "A tariff is a tax on what comes in\nWho pays it depends on who can turn to another seller",
  "",
  "Answer, hidden until the lecture:\nThe price at home rises by less than the tariff",
];
/** @param {number} n */
const text = (n) => ({
  hash: "a".repeat(64),
  pages: Array.from({ length: n }, (_, i) => ({
    n: i + 1,
    text: i === 4 ? "One long table of prices, 1990 to 2025. ".repeat(100).slice(0, 4000) : (WORDS[i % 4] ?? ""),
    cut: i === 4,
  })),
});
/** The library to choose from: the last of these is of a kind no page shows. */
const library = () => {
  const whole = tree();
  const names = ["Lecture 6, Exchange Rates.pptx", "Reading for Week 6.pdf", "Portrait.jpg", "Clip.mp4"];
  return ok({
    ...whole,
    folders: [],
    files: names.map((name, i) => ({
      ...whole.files[0],
      id: `f-${i + 1}`,
      name,
      ext: name.slice(name.lastIndexOf(".") + 1),
      updatedAt: Date.now() - (i + 1) * DAY,
    })),
  });
};

/**
 * @param {string} id @param {string} title @param {Record<string, unknown>} [over] of the page's answer
 * @param {object[]} [steps] @param {Record<string, any>} [api]
 */
function state(id, title, over = {}, steps = [], api = {}) {
  let page = /** @type {any} */ (structuredClone({ ...PAGE, ...over }));
  const items = () => page.sections.flatMap((/** @type {any} */ s) => s.items);
  /** Of what is sent, only what is there to change. @param {any} old @param {any} to */
  const known = (old, to) => Object.fromEntries(Object.entries(to).filter(([key]) => key in old));
  const change = (/** @type {any} */ to) => {
    page = { ...page, ...known(page, to) };
    return ok(page);
  };
  /** @type {Record<string, any>} */
  const each = {};
  for (const it of items()) {
    const at = `/api/page/items/${it.id}`;
    const set = (/** @type {any} */ to) => {
      Object.assign(it, known(it, to));
      return ok({ ...it });
    };
    each[`PATCH ${at}`] = set;
    each[`POST ${at}/link`] = () => set({ address: `https://pages.example/i/${it.id}-new` });
    each[`GET ${at}/text`] = () => ok(text(12));
    each[`PUT ${at}/text`] = () => set({ textState: "waiting" });
    each[`DELETE ${at}`] = () =>
      change({
        sections: page.sections.map((/** @type {any} */ s) => ({
          ...s,
          items: s.items.filter((/** @type {any} */ i) => i.id !== it.id),
        })),
      });
  }
  return {
    id,
    group: "Your Page",
    title,
    surface: "page",
    search: "",
    api: {
      "GET /api/page": () => ok(page),
      "PATCH /api/page": change,
      "GET /api/page/opens": () =>
        ok({ days, page: wave(4), items: items().map((/** @type {any} */ i) => ({ id: i.id, opens: wave(1) })) }),
      "GET /api/page/name": (/** @type {unknown} */ _body, /** @type {URLSearchParams} */ query) =>
        ok({ answer: answerOf(query.get("try") ?? "", page) }),
      "PUT /api/page/name": (/** @type {{name?: string}} */ { name = "free-name" }) => {
        const answer = answerOf(name, page);
        if (name === page.name) change({ newName: null });
        if (answer !== "free") return ok({ answer, page });
        // A page that has a name was looked at: another waits.
        change(page.name ? { newName: name } : { name, address: `https://pages.example/${name}` });
        return ok({ answer: page.newName ? "looking" : "yours", page });
      },
      "PUT /api/page/order": () => ok(page),
      "PUT /api/page/picture": (/** @type {{file?: string | null}} */ { file = null }) =>
        change({ picture: file && item("image", "Portrait", { state: "checking" }) }),
      "POST /api/page/sections": (/** @type {{title?: string}} */ { title = "New" }) =>
        change({ sections: [...page.sections, head(title, [])] }),
      "POST /api/page/items": (/** @type {any} */ b) => {
        const fresh = [
          ...(b.files ?? []).map((/** @type {string} */ source) => ["deck", source]),
          ...(b.links ?? []).map((/** @type {string} */ source) => ["link", source]),
        ].map(([kind, source]) => item(String(kind), "Just Added", { source, state: "looking" }));
        page.sections[0]?.items.push(...fresh);
        return ok({ items: fresh });
      },
      "POST /api/library/links": (/** @type {any} */ { url }) => {
        const { picture: _, ...one } = /** @type {any} */ (tree().links[0]);
        return ok({ ...one, url });
      },
      "GET /api/library/tree": library,
      ...each,
      ...api,
    },
    frames: () => [],
    steps,
  };
}

/**
 * Share in the library: the same page behind it, public pages switched on, Share asked of `target`.
 * @param {string} id @param {string} title @param {Record<string, unknown>} over @param {string | null} target none: its menu
 * @param {object[]} [steps]
 */
function sharing(id, title, over, target, steps = []) {
  const base = state(id, title, over);
  const whole = tree();
  const wire = { ...whole, switches: { ...whole.switches, public: "on" } };
  const menu = { act: "more", arg: "p1" };
  return {
    ...base,
    group: "Share",
    surface: "library",
    api: { ...base.api, "GET /api/library/tree": () => ok(wire) },
    steps: [target === null ? menu : { act: "share", arg: target }, ...steps],
  };
}

/** The contract's answers, by what is typed. @param {string} name @param {any} page */
function answerOf(name, page) {
  if (page.renameAt) return "wait";
  if (name === page.name) return "yours";
  if (name === page.newName) return "looking";
  if (!/^(?=.{3,30}$)(?=.*[a-z])[a-z0-9]+(?:-[a-z0-9]+)*$/.test(name)) return "form";
  if (name === "oxford") return "reserved";
  if (name === "ada-sixth") return "full";
  return name === "ada" ? "taken" : "free";
}
const typed = (/** @type {string} */ name) => ({ type: [".field", name] });
/** The menu of the item or heading at this place. */
const more = (/** @type {number} */ n) => [
  { wait: ".items .row-act" },
  click(`:nth-child(${n} of li:has(> .row)) .row-act`),
];
const first = [click(".items .row-act")];
const link = [
  feature("page-link"),
  { type: [".fm-field", "forms.office.com/r/8sKq2"] },
  click("dialog .fm-btns > :last-child"),
];
const files = [feature("page-files"), click(".owner-pick .row")];
const deck = [...files, click(".owner-picks [type=submit]")];
const two = [...files, click(".owner-pick .row:nth-child(2)"), click(".owner-picks [type=submit]")];
const refuses = (/** @type {string} */ code, /** @type {number} */ status) => ({
  "PATCH /api/page": () => (code === "offline" ? OFFLINE : refuse(code, status)),
});

export const PAGE_STATES = [
  state("page-claim", "No page yet", nameless),
  ...["ada-okafor2", "ada", "oxford", "a--b"].map((name, i) =>
    state(`page-claim-${["free", "taken", "reserved", "form"][i]}`, `Name: ${name}`, nameless, [typed(name)]),
  ),
  state("page-name", "Change the name", {}, [feature("page-name"), typed("dr-okafor")]),
  state("page-name-wait", "Change the name: too soon", { renameAt: Date.now() + 20 * DAY }, [
    feature("page-name"),
    typed("dr-okafor"),
  ]),
  state("page-name-full", "Change the name: 5 were had", {}, [feature("page-name"), typed("ada-sixth")]),
  state("page-name-looking", "Change the name: a person looks first", {}, [
    feature("page-name"),
    typed("dr-okafor"),
    feature("page-claim"),
  ]),
  state("page-name-new", "A new name waits for a look", { newName: "dr-okafor" }),
  state("page-name-keep", "A new name waits, the present one is taken again", { newName: "dr-okafor" }, [
    feature("page-name"),
  ]),
  state("page-day-limit", "The day's changes are used up", {}, [feature("page-on")], {
    "PATCH /api/page": () => ({ ...refuse("rate_limited", 429), headers: { "Retry-After": "9000" } }),
  }),
  state("page-empty", "A name, nothing on it, off", { ...nameless, name: "ada-okafor", title: "Ada Okafor" }),
  state("page-links", "Links only"),
  state("page-files", "Links and files", withFiles),
  state("page-every", "Every state of an item", { kinds: ALL, sections: [head("In Every State", EVERY)] }),
  state("page-first", "First publication: a person looks", {
    sections: [head(null, [item("link", "Tell me what was unclear today", { state: "looking" })])],
  }),
  state("page-off", "Off, 3 links still open", { on: false, openByLink: 3 }),
  state("page-paused", "Paused by an admin", { publishing: "paused" }),
  state("page-stopped", "Turned off by an admin", { publishing: "off" }),
  state("page-full", "No room left", { room: 0 }),
  state("page-long", "200 items, 30 headings, the longest names", {
    kinds: ALL,
    title: LONG,
    about: LONG.repeat(3).slice(0, 300),
    room: 0,
    sections: [
      head(null, [item("link", LONG)]),
      ...Array.from({ length: 30 }, (_, s) =>
        head(
          s ? `Week ${s}` : LONG,
          Array.from({ length: s < 19 ? 7 : 6 }, (_, k) =>
            item(k % 2 ? "deck" : "link", k ? `Reading ${s}.${k}` : LONG),
          ),
        ),
      ),
    ],
  }),
  state("page-picture", "Its picture is being checked", {
    ...withFiles,
    picture: item("image", "Portrait", { state: "checking" }),
  }),
  state("page-picture-replaced", "Its picture was replaced", {
    ...withFiles,
    picture: item("image", "Portrait", { state: "private", visibility: "me", again: "page", replaced: true }),
  }),
  state("page-opens-none", "No day counted yet", {}, [], {
    "GET /api/page/opens": () => ok({ days, page: days.map(() => null), items: [] }),
  }),
  state("page-menu-link", "A link's menu", {}, first),
  state("page-menu-file", "A file's menu", { kinds: ALL, sections: [head(null, [item("deck", "Lecture 5")])] }, first),
  state(
    "page-menu-text",
    "The menu of a file whose text can be read",
    { kinds: ALL, sections: [head(null, TEXTS)] },
    first,
  ),
  state(
    "page-menu-again",
    "The menu of one the Trash took off",
    { kinds: ALL, sections: [head(null, EVERY)] },
    more(2),
  ),
  state(
    "page-menu-refused",
    "The menu of one that can't be shown",
    { kinds: ALL, sections: [head(null, EVERY)] },
    more(4),
  ),
  state("page-menu-heading", "A heading's menu", {}, [click(".owner-head .row-act")]),
  state("page-edit", "Edit name and text", {}, [feature("page-edit")]),
  state("page-only", "Only Me asks first", {}, [...first, entry(3)]),
  state("page-show-link", "Showing a link", {}, link),
  state("page-pick", "Choosing files", withFiles, files),
  state("page-show-file", "Showing a file, its question open", withFiles, deck),
  state("page-show-other", "Showing a file, the other answers", withFiles, [...deck, click(".owner-more")]),
  state("page-show-two", "Showing 2 files, only pictures", withFiles, [
    ...two,
    click(".owner-choices [value=calm]"),
    click(".owner-more"),
    click(".owner-choices [value=no]"),
  ]),
  state("page-show-unsaid", "Showing a file, neither question answered", withFiles, [
    ...deck,
    click("[data-feature=page-show]"),
  ]),
  state("page-show-harm", "Showing a file with serious violence: it stays private", withFiles, [
    ...deck,
    click(".owner-choices [value=harm]"),
  ]),
  state("page-show-unsaid-text", "Showing a file, the text's question not answered", withFiles, [
    ...deck,
    click(".owner-choices [value=calm]"),
    click("[data-feature=page-show]"),
  ]),
  state("page-text", "Reading a text first", { kinds: ALL, sections: [head(null, TEXTS)] }, [feature("page-text")]),
  state(
    "page-text-down",
    "The text can't be read",
    { kinds: ALL, sections: [head(null, TEXTS)] },
    [feature("page-text")],
    {
      [`GET /api/page/items/${TEXTS[0]?.id}/text`]: () => refuse("internal", 500),
    },
  ),
  state("page-preview", "Preview on a phone", {}, [feature("page-preview")]),
  state("page-offline", "A change while offline", {}, [feature("page-on")], refuses("offline", 0)),
  state("page-rate", "Too many changes", {}, [feature("page-on")], refuses("rate_limited", 429)),
  state("page-changed", "It changed meanwhile", {}, [feature("page-on")], refuses("wrong_state", 409)),
  state("page-down", "A change the server failed", {}, [feature("page-on")], refuses("internal", 500)),
  state("page-dead-offline", "The page can't be read: offline", {}, [], { "GET /api/page": () => OFFLINE }),
  state("page-dead-down", "The page can't be read: Bloop is down", {}, [], {
    "GET /api/page": () => refuse("internal", 500),
  }),
  state("page-dead-off", "Public pages are switched off", {}, [], {
    "GET /api/page": () => refuse("not_found", 404),
  }),
  sharing("share-menu", "Share in a row's menu", {}, null),
  sharing("share-link", "Share: a link that is not public", {}, "l1"),
  sharing("share-file", "Share: a file that is not public", withFiles, "p1"),
  sharing("share-claim", "Share before there is a name", nameless, "l1", [typed("ada-okafor2")]),
  sharing(
    "share-again",
    "Share: public already",
    { sections: [head(null, [item("link", "Live Poll", { source: "l1" })])] },
    "l1",
  ),
  sharing(
    "share-again-file",
    "Share: a file that is public with its text alone",
    { kinds: ALL, sections: [head("This Week", [item("deck", "Slides", { source: "p1", ...words("on") })])] },
    "p1",
  ),
  sharing("share-done", "Shared, a person looks first", {}, "l1", [click("[data-feature=page-show]")]),
  sharing("share-not-yet", "Share: only links for now", {}, "p1"),
];
