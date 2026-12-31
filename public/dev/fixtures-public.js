// The gallery's states for the admin's side of public pages (fixtures.js registers them): the Public tab, a look, and what
// the Reports and Spend tabs say of them. A look's frame and its pictures are the server's: here they are only asked for.

import { GATES } from "../js/core/copy-gates.js";
import { inMenu, REPORTS, STATUS, TAB } from "./fixtures-account.js";
import { admin } from "./fixtures-auth.js";
import { ok, refuse } from "./stubs.js";

const HOUR = 3_600_000;
const NOW = Date.now();
const feature = (/** @type {string} */ id) => ({ click: `[data-feature='${id}']` });
/** A button of the row with this name. @param {string} key @param {string} id */
const inRow = (key, id) => ({ click: `[data-key='${key}'] [data-feature='${id}']` });
/** The same in the fold of a switch's steps, which opens first. @param {string} key @param {string} id */
const inFold = (key, id) => [
  { click: `button[data-key='${key.startsWith("gate.files") ? "public_files" : "public"}']` },
  inRow(key, id),
];
/** A menu's item by its place. */
const entry = (/** @type {number} */ n) => ({ click: `:is(.fm-menu, .sheet-menu) .menu-item:nth-of-type(${n})` });
const GO = [{ type: ["dialog[open] .field", "It asks for bank cards"] }, feature("ask-go")];

const id = (/** @type {string} */ name) => name.slice(0, 22).padEnd(22, "0");
/** @param {string} kind @param {string} title @param {Record<string, unknown>} [more] */
const item = (kind, title, more = {}) => ({
  id: id(title.replace(/[^A-Za-z]/g, "").slice(0, 18)),
  title,
  kind,
  state: "looking",
  url: null,
  unanswered: false,
  words: null,
  pdf: null,
  pages: kind === "link" ? null : kind === "image" ? 1 : 12,
  ...more,
});
const FORM = item("link", "Tell me what was unclear today", { url: "https://forms.example.com/r/8sKq2" });
const DECK = item("deck", "Lecture 5, Trade and Tariffs");
const READING = item("pdf", "Seminar Reading");
const PRIZE = item("link", "Win a free laptop", {
  url: `https://prize.example.net/${"claim/".repeat(20)}?id=8821`,
  unanswered: true,
});
/** @param {string} name @param {number} hours @param {Record<string, unknown>} more */
const on = (name, hours, more) => ({ page: id(name), rev: 4, name, since: NOW - hours * HOUR, ...more });
/** @param {string} key @param {string | null} name @param {string} category @param {string} detail @param {number} due @param {object | null} it @param {number} [earlier] */
const report = (key, name, category, detail, due, it, earlier = 0) => ({
  page: id(name ?? "nameless"),
  rev: 4,
  name,
  report: id(key),
  category,
  detail,
  at: NOW - HOUR,
  dueAt: NOW + due * HOUR,
  item: it,
  earlier,
});
const QUEUE = {
  waiting: [
    on("ada-okafor", 5, { items: [FORM, DECK, READING, PRIZE] }),
    on("bo-lindqvist", 2, { items: [PRIZE] }),
    on("dara-quinn", 1, {
      items: [{ ...FORM, state: "live" }, item("deck", "Lecture 2, Prices", { state: "live", words: "waiting" })],
    }),
    on("history-of-art-reading-group", 1, {
      items: [{ ...READING, state: "live", pdf: "waiting", words: "waiting" }],
    }),
    // Only a name and words.
    on("eve-marlow", 1, { items: [] }),
  ],
  paused: [on("economics-society", 41 * 24, {})],
  stopped: [
    on("chen-wei", 20, { by: "match", item: item("image", "Beach, August", { state: "hidden" }) }),
    on("bo-lindqvist", 3, { by: "link", item: { ...PRIZE, id: id("listed"), unanswered: false, state: "hidden" } }),
    on("ada-okafor", 7, { by: "slow", item: item("deck", "Week 9, Every Slide", { state: "checking" }) }),
    on("dara-quinn", 1, { by: "waits", item: item("deck", "Week 1", { state: "checking" }) }),
    on("chen-wei", 2, { by: "enabled", item: item("deck", "Week 4, Elasticity", { state: "hidden" }) }),
  ],
  reports: [
    report(
      "r-child",
      "chen-wei",
      "child_safety",
      "Chen Wei, Slides. There is a picture on slide 4 that should not be there",
      0,
      item("deck", "Slides", { state: "hidden" }),
    ),
    report(
      "r-page",
      "dara-quinn",
      "impersonation",
      "Dara Quinn, the page. This is not Dara, it asks students for their password",
      9,
      null,
      2,
    ),
    report("r-games", "dara-quinn", "harmful_to_children", "Party Games. It dares people to hurt themselves", 22, {
      ...item("deck", "Party Games"),
      state: "live",
    }),
    report(
      "r-june",
      null,
      "intimate_image",
      "Photos from June. It's of me. I never agreed to it",
      31,
      item("image", "Photos from June", { state: "hidden" }),
    ),
  ],
};
/** @param {string} name @param {"item" | "page" | "words"} what @param {number} days @param {string | null} reason @param {object | null} it @param {boolean} [closed] */
const gone = (name, what, days, reason, it, closed = false) => ({
  ...{ page: id(name), rev: 4, name, what, at: NOW - days * 24 * HOUR, reason, closed },
  item: it,
});
const TAKEN = [
  gone(
    "ada-okafor",
    "item",
    1,
    "It copies a whole textbook chapter, the publisher asked for it to come down",
    item("doc", "Reading List", { state: "hidden" }),
  ),
  gone("chen-wei", "words", 2, "Slide 4 names a student", item("deck", "Week 3", { state: "live", words: "refused" })),
  gone("not-dara-quinn", "page", 6, "The page pretends to be another person", null),
  gone("quiet-corner", "page", 8, null, null),
  gone("chen-wei", "item", 9, "Confirmed", item("deck", "Slides", { id: id("closed"), state: "hidden" }), true),
];

const WORDS = {
  hash: "a".repeat(64),
  pages: [
    { n: 1, text: "Supply and Demand\nWeek 2", cut: false },
    { n: 2, text: "Covered on the slide: grades of three students", cut: false },
  ],
};
/** What a decision answers. @param {() => ReturnType<typeof ok>} reply @returns {Record<string, () => ReturnType<typeof ok>>} */
const decisions = (reply) =>
  Object.fromEntries([
    ...[...QUEUE.waiting, ...QUEUE.paused].map((w) => [`POST /api/admin/public/pages/${w.page}`, reply]),
    ...[...QUEUE.waiting.flatMap((/** @type {any} */ w) => w.items), ...QUEUE.reports.flatMap((r) => r.item ?? [])].map(
      (it) => [`POST /api/admin/public/items/${it.id}`, reply],
    ),
  ]);
/** @param {string} key @param {string} title @param {object[]} [steps] @param {Record<string, unknown>} [api] */
const state = (key, title, steps = [], api = {}) =>
  admin(
    `admin-public${key && `-${key}`}`,
    `Admin: public pages, ${title}`,
    {
      "GET /api/admin/public": () => ok(QUEUE),
      "GET /api/admin/public/taken": (/** @type {unknown} */ _body, /** @type {URLSearchParams} */ query) =>
        ok(
          query.has("after")
            ? { taken: [gone("economics-society", "page", 60, "A scam", null)], next: null }
            : { taken: TAKEN, next: "1765958400000.x" },
        ),
      [`GET /api/admin/public/items/${id("LecturePrices")}/words`]: () => ok(WORDS),
      ...decisions(() => ok({ projected: true })),
      ...api,
    },
    [...TAB("public"), ...steps],
  );
const empty = () => ok({ waiting: [], paused: [], stopped: [], reports: [] });
/** Find, with this typed, and what it answers. @param {string} typed @param {object | null} page */
const found = (typed, page) => ({
  steps: [{ type: ["[data-key='find'] .field", typed] }, feature("admin-public-find")],
  api: { "GET /api/admin/public/find": () => (page ? ok(page) : refuse("not_found", 404)) },
});
/** @param {string} publishing */
const quiet = (publishing) => ({
  ...{ page: id("quiet-corner"), rev: 4, name: "quiet-corner", publishing },
  items: [
    { ...FORM, id: id("quiet"), state: "live" },
    { ...DECK, id: id("quiet-deck"), state: "hidden" },
  ],
});
/** @param {string} key @param {string} title @param {ReturnType<typeof found>} o @param {object[]} [steps] */
const seek = (key, title, o, steps = []) => state(key, title, [...o.steps, ...steps], o.api);
const look = (/** @type {string} */ name) => inRow(id(name), "admin-public-look");
const finding = {
  ...REPORTS[0],
  id: id("r-found"),
  channel: "site",
  detail: "Chen Wei, Slides. There is a picture on slide 4 that should not be there",
  page: id("chen-wei"),
  item: id("Slides"),
  rev: 1,
  finding: true,
  status: "resolved",
  resolution: "child_abuse",
};

const stepsOf = (/** @type {number} */ gate) => Object.keys(GATES[gate]?.steps ?? {});
const LINKS = stepsOf(0);
const day = (/** @type {number} */ ago) => new Date(NOW - ago * 24 * HOUR).toISOString().slice(0, 10);
/** Every step done 40 days ago, but those `none` names, and a notice only 9 days ago where `waits`. @param {string[]} [none] @param {string[]} [waits] */
const days = (none = [], waits = []) =>
  Object.fromEntries(
    [...LINKS, ...stepsOf(1)].map((key) => [key, none.includes(key) ? null : day(waits.includes(key) ? 9 : 40)]),
  );
/**
 * The Settings tab with the steps like this.
 * @param {string} key @param {string} title @param {{pages?: string, files?: string, none?: string[], waits?: string[], held?: string[], told?: object | null}} o `held`: what else keeps the shown switch off
 * @param {object[]} [steps] @param {Record<string, unknown>} [api]
 */
const steps = (key, title, o, act = [], api = {}) => {
  const { pages = "off", files = "off", none = [], waits = [], held = [] } = o;
  const needs = (/** @type {number} */ gate) => stepsOf(gate).filter((k) => none.includes(k) || waits.includes(k));
  const status = {
    ...STATUS,
    publicSteps: days(none, waits),
    publicTold: o.told === undefined ? { state: pages === "off" ? "off" : "on", files: files === "on" } : o.told,
    publicNeeds: [...needs(0), ...(pages === "on" ? [] : held)],
    publicOwnerNeeds: pages === "off" ? held : [],
    publicFilesNeeds: [...needs(1), ...(pages === "on" ? held : ["public"])],
    switches: [
      ...STATUS.switches.filter((s) => s.name !== "public"),
      { name: "public", values: ["off", "owner", "on"], value: pages },
      { name: "public_files", values: ["on", "off"], value: files },
    ],
  };
  return admin(
    `admin-steps${key && `-${key}`}`,
    `Admin: the steps before public pages, ${title}`,
    { "GET /api/admin/status": () => ok(status), ...api },
    [...TAB("settings"), ...act],
  );
};
const ON = { pages: "on" };
/** The menu of the pages' switch, taken to this position. */
const pick = (/** @type {string} */ to) => ({ type: ["[data-feature='admin-public']", to] });
const SAY = [{ type: ["dialog[open] .field", "Kids Code review is over"] }, feature("ask-go")];
const [CHECK, NOTICE, DATA] = ["gate.links.check", "gate.links.notice", "gate.links.data"];
const FILES_NOTICE = "gate.files.notice";

export const PUBLIC_STATES = [
  steps("", "some missing, their fold open", { none: [DATA, CHECK] }, inFold(DATA, "admin-step-day").slice(0, 1)),
  steps("none", "nothing done yet", {
    none: [...LINKS, ...stepsOf(1)],
    held: ["PUBLIC_PAGES", "PUBLIC_PAGES_ORIGIN", "CF_ANALYTICS_TOKEN"],
  }),
  steps("day", "the day of a step", { none: [DATA] }, inFold(DATA, "admin-step-day")),
  steps("notice", "the day of the notice", { none: [NOTICE] }, inFold(NOTICE, "admin-step-day")),
  steps("undo", "taking a step back", {}, inFold(CHECK, "admin-step-undo")),
  steps("server", "the server still holds them off", { held: ["CF_ANALYTICS_TOKEN", "SWITCH_PUBLIC"] }),
  steps("ready", "public pages can be turned on", {}),
  steps("owner", "pages are open for admins alone", { pages: "owner" }),
  steps("owner-ask", "opening pages for admins alone asks first", {}, [pick("owner")]),
  steps("on", "pages are on, steps for files missing", {
    ...ON,
    none: ["gate.files.c9", "gate.files.c14"],
    waits: [FILES_NOTICE],
  }),
  steps("files", "files can be turned on", ON),
  steps("files-ask", "turning files on asks first", ON, [feature("admin-public-files-on")]),
  steps("files-on", "pages and files are on", { ...ON, files: "on" }),
  steps("told-off", "on, but off for visitors", { ...ON, files: "on", told: { state: "off", files: false } }),
  steps("told-files", "files are on, but off for visitors", {
    ...ON,
    files: "on",
    told: { state: "on", files: false },
  }),
  steps("told-busy", "visitors read Back Soon", { ...ON, files: "on", told: { state: "busy", files: true } }),
  steps("told-on", "off, but still on for visitors", { told: { state: "on", files: true } }),
  steps("told-unread", "what visitors get can't be read", { ...ON, told: null }),
  steps(
    "day-held",
    "a day that doesn't count yet, the switch on",
    { ...ON, files: "on", none: [FILES_NOTICE] },
    [
      ...inFold(FILES_NOTICE, "admin-step-day"),
      { type: ["dialog[open] input[type='date']", day(3)] },
      { type: ["dialog[open] .field:not([type='date'])", "The mail went out again"] },
      feature("ask-go"),
    ],
    { [`PUT /api/admin/settings/${FILES_NOTICE}`]: () => refuse("switch_off_first", 409) },
  ),
  steps("turn-off", "turning pages off asks first", { ...ON, files: "on" }, [pick("off")]),
  steps("held", "a step can't be taken back meanwhile", {}, [...inFold(CHECK, "admin-step-undo"), ...SAY], {
    [`PUT /api/admin/settings/${CHECK}`]: () => refuse("switch_off_first", 409),
  }),
  steps("refused", "turning on was refused", {}, [pick("on"), ...SAY], {
    "PUT /api/admin/settings/public": () => refuse("gate_incomplete", 409),
  }),
  steps("late", "visitors aren't told yet", ON, [pick("off"), ...SAY], {
    "PUT /api/admin/settings/public": () => refuse("internal", 500),
  }),
  state("", "the lists"),
  state("none", "nothing to do", [], {
    "GET /api/admin/public": empty,
    "GET /api/admin/public/taken": () => ok({ taken: [], next: null }),
  }),
  state("off", "switched off", [], { "GET /api/admin/public": () => refuse("not_found", 404) }),
  state("down", "can't be read", [], { "GET /api/admin/public": () => refuse("internal", 500) }),
  state("more", "more of what was taken down", [feature("admin-public-more")]),
  state("look", "a look before it is public, one link's check unanswered", [look("ada-okafor")]),
  state("look-none", "no check has answered, only the words to look at", [look("bo-lindqvist")]),
  state("late", "approving a link whose check has not answered", [
    look("bo-lindqvist"),
    feature("admin-public-approve"),
  ]),
  state("pictures", "a file's pictures in the look", [look("ada-okafor"), feature("admin-public-pictures")]),
  state("words", "only words wait", [look("dara-quinn")]),
  state("name", "putting a name right", [look("ada-okafor"), feature("admin-public-others"), entry(2)]),
  state(
    "name-kept",
    "the right name is somebody else's",
    [
      look("ada-okafor"),
      feature("admin-public-others"),
      entry(2),
      { type: ["dialog[open] [aria-label='Right Name']", "ada"] },
      { type: ["dialog[open] [aria-label='Reason']", "A typo"] },
      feature("ask-go"),
    ],
    decisions(() => /** @type {any} */ (refuse("wrong_state", 409))),
  ),
  state("text", "the words of a file", [look("dara-quinn"), feature("admin-public-text")]),
  state("both", "its words and its PDF wait", [look("history-of-art-reading-group")]),
  state("others", "what else can be done to a page", [look("ada-okafor"), feature("admin-public-others")]),
  state("look-report", "a look from a report opens gray", [look("r-games")]),
  state("look-page", "a look at a reported page", [look("r-page")]),
  state("look-match", "what a weak match stopped", [look("BeachAugust")]),
  state("look-enabled", "a file enabled again after a report", [look("WeekElasticity")]),
  state("look-taken", "what was taken down", [look("ReadingList")]),
  seek("find", "a page found by its address", found("https://pages.example/quiet-corner", quiet("on"))),
  seek("find-paused", "a paused page found by its address", found("quiet-corner", quiet("paused"))),
  seek("find-off", "a page that is off, what else can be done to it", found("quiet-corner", quiet("off")), [
    feature("admin-public-others"),
  ]),
  seek("find-none", "no page at that address", found("quiet", null)),
  state("hide", "Hide asks why, the owner reads it", inMenu(id("r-june"), "admin-public-hide")),
  state("hide-children", "Hide with a reason to start from", inMenu(id("r-games"), "admin-public-hide")),
  state("child", "a confirmed finding asks first", [inRow(id("r-child"), "admin-public-child_abuse")]),
  state("back", "put back", [...inMenu(id("r-june"), "admin-public-put_back"), ...GO]),
  state("hidden", "hidden", [...inMenu(id("r-june"), "admin-public-hide"), ...GO]),
  state(
    "changed",
    "it changed since the look",
    [...inMenu(id("r-june"), "admin-public-hide"), ...GO],
    decisions(() => /** @type {any} */ (refuse("wrong_state", 409))),
  ),
  state(
    "trying",
    "not hidden yet",
    [...inMenu(id("r-june"), "admin-public-hide"), ...GO],
    decisions(() => ok({ projected: false })),
  ),
  state(
    "copying",
    "hidden, its evidence copy still to be made",
    [...inMenu(id("r-june"), "admin-public-hide"), ...GO],
    decisions(() => ok({ projected: true, copying: true })),
  ),
  admin(
    "admin-finding",
    "Admin: a confirmed finding on a public page, in the Reports tab",
    {
      "GET /api/admin/reports": () =>
        ok({
          reports: [{ ...finding, id: id("r-open"), finding: false, status: "open", resolution: null }, finding],
          next: null,
          ordinaryCopiesFull: false,
        }),
    },
    TAB("reports"),
  ),
  admin(
    "admin-finding-undo",
    "Admin: undoing a finding asks why",
    { "GET /api/admin/reports": () => ok({ reports: [finding], next: null, ordinaryCopiesFull: false }) },
    [...TAB("reports"), ...inMenu(id("r-found"), "admin-report-undo")],
  ),
  admin(
    "admin-finding-hold",
    "Admin: a report of a whole page whose evidence copy is missing, its hold can be ended",
    {
      "GET /api/admin/reports": () =>
        ok({
          reports: [
            {
              ...finding,
              ...{
                item: null,
                hasFile: false,
                fileDisabled: false,
                finding: false,
                ncaFiled: false,
                resolution: "off",
              },
              ...{ copyMissing: true, heldUntil: Date.now() + 360 * 24 * 3_600_000 },
            },
          ],
          next: null,
          ordinaryCopiesFull: false,
        }),
    },
    TAB("reports"),
  ),
];
