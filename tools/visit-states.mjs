// A made-up member's public page and items in every state a visitor can meet, drawn by the code that draws the real ones
// (src/shared/public/render.ts): `/dev/visit/<state>` in a dev build alone (tools/build-assets-cli.mjs), listed at
// `/dev/visit/all`. Sweep them at every size with `/dev/fit?pages=` and the addresses the list gives.
import {
  ABOUT_MAX,
  atItem,
  atPage,
  COLORS,
  encode,
  FOLDERS_MAX,
  ITEM_ABOUT_MAX,
  ITEMS_MAX,
  TITLE_MAX,
} from "../src/shared/public/manifest.ts";
import { renderItem, renderNotice, renderPage } from "../src/shared/public/render.ts";
import { PREVIEW_SHEET } from "../src/worker/page-registry.ts";
import { visitorFiles } from "./build-assets.mjs";

const AT = "/dev/visit";
const HOST = "https://pages.example";
const PORTRAIT = "/dev/fixtures/portrait.jpg";

let made = 0;
const id = () => String(++made).padStart(22, "0");
const filled = (/** @type {string} */ text, /** @type {number} */ length) =>
  text.repeat(Math.ceil(length / text.length)).slice(0, length);
/** The longest a title may be, with letters of two bytes, one word that cannot break and one that can. */
const LONG = filled("Über die Handelsströme und Außenwirtschaftsverkehrsbeziehungen seit 1990, ", TITLE_MAX);
const link = (/** @type {string} */ title, /** @type {string} */ url) => ({
  ...{ kind: /** @type {const} */ ("link"), slug: id(), title, url, folder: null },
});
const file = (/** @type {string} */ kind, /** @type {string} */ title, /** @type {string} */ ext) => ({
  ...{ kind, slug: id(), title, copy: id(), ext, folder: /** @type {string | null} */ (null), at: "2026-12-20" },
});
const updating = { kind: "updating", slug: id(), title: "Problem Set 3", folder: null };
/** @param {string} title @param {any[]} items @param {string | null} [parent] */
const folder = (title, items, parent = null) => {
  const own = { id: id(), title, parent };
  return { folders: [own], items: items.map((one) => ({ ...one, folder: own.id })) };
};

const TODAY = [
  link("Tell me what was unclear today", "https://forms.example.com/r/8sKq2"),
  link("Comparative Advantage in 9 Minutes", "https://www.youtube.com/watch?v=abcdefghijk"),
];
const WEEK = folder("This Week", [
  file("deck", "Lecture 5, Trade", "pptx"),
  file("pdf", "Seminar Reading", "pdf"),
  updating,
]);
const TERM = folder("All Term", [
  ...[file("doc", "Reading List", "docx"), file("sheet", "Trade Data", "xlsx"), file("text", "How to Cite", "txt")],
  file("image", "The Whiteboard from Week 4", "jpg"),
]);
const FILES = {
  folders: [...WEEK.folders, ...TERM.folders],
  items: [...TODAY, ...WEEK.items, ...TERM.items],
};
const SIGNS = [
  ...["youtube.com", "vimeo.com", "open.spotify.com", "instagram.com", "tiktok.com", "facebook.com", "x.com"],
  ...["bsky.app", "linkedin.com", "github.com", "orcid.org", "scholar.google.com", "en.wikipedia.org"],
  "notyoutube.com",
].map((host) => link(host, `https://${host}/ada`));

const page = (/** @type {object} */ over) => ({
  ...{ is: "page", id: id(), name: "ada-okafor", title: "Ada Okafor", search: false, initials: "AO", color: 1 },
  about: "I teach trade and development. My lectures, and what I read for them.",
  ...{ picture: null, ...FILES },
  ...over,
});
const wide = (/** @type {number} */ n) => Array(n).fill({ w: 1920, h: 1080 });
const tall = (/** @type {number} */ n) => Array(n).fill({ w: 1240, h: 1754 });
/** @param {{w: number, h: number}[]} pages @param {object} [over] */
const item = (pages, over) => ({
  ...{ is: "file", kind: "deck", slug: id(), copy: id(), title: "Lecture 5, Trade", page: "ada-okafor", search: false },
  ...{ pages, packs: pages.length ? { 480: pages.map(() => [0, 1]), 1920: pages.map(() => [0, 1]) } : {}, image: [] },
  ...{ pdf: false, pdfBytes: null, text: false, about: null },
  ...over,
});
const PDF = { pdf: true, pdfBytes: 97_600_000 };
const WORDS = {
  v: /** @type {const} */ (1),
  pages: [
    { n: 1, text: "Trade\nWho gains, who pays", cut: false },
    { n: 3, text: "A tariff, step by step", cut: true },
  ],
};
const photo = { kind: "image", title: "The Whiteboard from Week 4", image: [1920] };
const alone = (/** @type {object} */ over) => ({ slug: id(), title: LONG, page: null, search: false, ...over });

/** @type {Record<string, {page: object} | {item: object, words?: typeof WORDS} | {notice: "missing" | "busy" | "limit"}>} */
const STATES = {
  page: { page: page({}) },
  "page-links": { page: page({ folders: [], items: TODAY }) },
  "page-one": { page: page({ about: "", folders: [], items: TODAY.slice(0, 1) }) },
  "page-empty": { page: page({ folders: [], items: [] }) },
  "page-no-card": { page: page({ title: "", about: "", folders: [], items: TODAY }) },
  "page-picture": { page: page({ picture: { slug: id(), copy: id() } }) },
  "page-signs": { page: page({ ...folder("Find Me", SIGNS) }) },
  "page-long": {
    page: page({
      ...{ title: LONG, about: filled("Who pays for a tariff, and what happens to a town. ", ABOUT_MAX) },
      folders: Array.from({ length: FOLDERS_MAX }, (_, i) => ({
        id: String(9e9 + i).padStart(22, "0"),
        title: LONG,
        parent: null,
      })),
      items: Array.from({ length: ITEMS_MAX }, () => file("deck", LONG, "pptx")),
    }),
  },
  ...Object.fromEntries(
    Array.from({ length: COLORS }, (_, color) => [
      `page-color-${color}`,
      { page: page({ color, folders: [], items: TODAY }) },
    ]),
  ),
  deck: { item: item(wide(12)) },
  "deck-pdf": { item: item(wide(12), PDF) },
  "deck-one": { item: item(wide(1)) },
  "deck-long": { item: item(wide(200), { ...PDF, title: LONG }) },
  "deck-link": { item: item(wide(12), { page: null }) },
  "deck-about": { item: item(wide(3), { about: filled("Two curves that cross. ", ITEM_ABOUT_MAX) }) },
  "deck-words": { item: item(wide(3), { text: true }), words: WORDS },
  // The last page was never drawn.
  "deck-short": { item: item(wide(3), { packs: { 1920: wide(2).map(() => [0, 1]) } }) },
  doc: { item: item(tall(6), { kind: "doc", title: "Seminar Reading", ...PDF }) },
  "doc-mixed": { item: item([...tall(1), ...wide(1), ...tall(1)], { kind: "sheet", title: "Trade Data" }) },
  image: { item: item([], photo) },
  "image-about": { item: item([], { ...photo, about: filled("Two curves that cross. ", ITEM_ABOUT_MAX) }) },
  link: { item: alone({ is: "link", title: "Lab Site", url: "https://example.org/lab" }) },
  "link-long": { item: alone({ is: "link", url: `https://${"department.".repeat(8)}example/${"part/".repeat(60)}` }) },
  updating: { item: alone({ is: "updating", title: "Problem Set 3", page: "ada-okafor" }) },
  "updating-link": { item: alone({ is: "updating" }) },
  missing: { notice: "missing" },
  busy: { notice: "busy" },
  limit: { notice: "limit" },
};

/** @param {string} _slug @param {string} _copy @param {string} name the last part of a visitor's address */
const picture = (_slug, _copy, name) => {
  const n = Number(/^p\/(\d+)/.exec(name)?.[1] ?? 1);
  return name.startsWith("image") ? PORTRAIT : `/img/demo-slide-${((n - 1) % 5) + 1}.webp`;
};

/** The files of a dev build, by path under dist/: the public Worker's own, a page for each state and their list. */
export function visitStates() {
  const place = { origin: HOST, report: "https://bloop.here/report", picture, style: PREVIEW_SHEET };
  const at = { ...place, style: "/assets/visit.css", script: "/assets/visit.js" };
  /** @type {Map<string, Buffer | string>} */
  const files = visitorFiles();
  for (const [name, state] of Object.entries(STATES)) {
    // Written and read as the app and the public Worker do, so a state the schemas refuse is no state.
    const html =
      "notice" in state
        ? renderNotice(state.notice, at)
        : "page" in state
          ? renderPage(JSON.parse(encode(atPage, /** @type {any} */ (state.page))), at)
          : renderItem(JSON.parse(encode(atItem, /** @type {any} */ (state.item))), at, state.words ?? null);
    files.set(`dev/visit/${name}.html`, html);
  }
  const names = Object.keys(STATES);
  const rows = names.map((name) => `<li><a href="${AT}/${name}">${name}</a></li>`).join("");
  const sweep = `/dev/fit?pages=${names.map((name) => `${AT}/${name}`).join(",")}`;
  files.set(
    "dev/visit/all.html",
    `<!doctype html><html lang="en"><meta charset="utf-8"><title>Visitor States</title><p><a href="${sweep}">All at every size</a></p><ul>${rows}</ul></html>`,
  );
  // The build writes a font's bytes as they are; its type for what exists only in dist/ names text alone.
  return new Map([...files].map(([rel, text]) => [rel, () => /** @type {string} */ (text)]));
}
