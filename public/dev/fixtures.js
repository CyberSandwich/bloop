// Every state the gallery renders: the data a page would be given for it (views, lists, refusals) and the steps a person
// would take to reach it. The pages themselves are never copied; states.js loads the real one and stubs.js answers it.
import { CODE_TTL_MS } from "../js/core/timing.js";
import { ACCOUNT_STATES } from "./fixtures-account.js";
import { addStates } from "./fixtures-add.js";
import { AUTH_STATES } from "./fixtures-auth.js";
import { FILES_STATES } from "./fixtures-files.js";
import { folderStates } from "./fixtures-folders.js";
import { liveStates } from "./fixtures-live.js";
import { REPORT_STATES } from "./fixtures-report.js";
import { uploadStates } from "./fixtures-upload.js";
import { HANG, OFFLINE, ok, refuse } from "./stubs.js";

const MIN = 60_000;
const MB = 1024 * 1024;
const now = () => Date.now();
const abs = (/** @type {string} */ path) => new URL(path, location.href).href;

// ---- Items: the demo account's files (src/shared/demo-catalog.ts), a PDF and a link ---------------------------------
const file = (/** @type {string} */ id, /** @type {string} */ name, /** @type {string} */ type, show = "image") => ({
  kind: "file",
  id,
  name,
  type,
  size: null,
  show,
  derived: null,
});
const DECK = file("demo-deck", "Deck.pptx", "pptx", "deck");
const HORIZONTAL = file("demo-horizontal", "Horizontal.jpg", "jpg");
const VERTICAL = file("demo-vertical", "Vertical.jpg", "jpg");
const CLIP = file("demo-clip", "Clip.mp4", "mp4", "video");
const CLIP_TALL = file("demo-clip-tall", "Tall Clip.mp4", "mp4", "video");
const PDF = file("pdf-1", "Handout.pdf", "pdf", "pdf");
const LINK = {
  kind: "link",
  id: "demo-link",
  url: "https://example.com/talk",
  title: "A Talk on Startups",
};
const MEDIA = {
  "demo-horizontal": "/img/demo-slide-1.webp",
  "demo-vertical": "/dev/fixtures/portrait.jpg",
  "demo-clip": "/dev/fixtures/clip-landscape.mp4",
  "demo-clip-tall": "/dev/fixtures/clip-portrait.mp4",
  "demo-missing": "/dev/fixtures/none.mp4",
};
const MISSING = file("demo-missing", "Broken.mp4", "mp4", "video");

// ---- Views -----------------------------------------------------------------------------------------------------------
const ROOM = { name: "Meeting Room 4", registered: true };
const code = () => ({
  code: "482915",
  expiresAt: now() + CODE_TTL_MS * 0.7,
  qrUrl: abs("/a?c=482915"),
});
const screenView = (/** @type {object} */ o) => ({
  state: "waiting",
  mode: "live",
  kind: "owner",
  room: ROOM,
  code: null,
  match: null,
  confirmed: true,
  items: [],
  shown: null,
  linkOpen: null,
  openMode: null,
  endsAt: null,
  endReason: null,
  upload: null,
  choiceBytes: 0,
  stagedCount: 0,
  seq: 0,
  v: 1,
  now: now(),
  ...o,
});
const phoneView = (/** @type {object} */ o) => ({
  state: "claimed",
  mode: "live",
  kind: "owner",
  room: ROOM,
  match: "42",
  choices: null,
  confirmed: true,
  firstShownAt: null,
  items: [],
  staged: [],
  shown: null,
  linkOpen: null,
  openMode: null,
  endsAt: null,
  endReason: null,
  dropMaxBytes: 50 * MB,
  sessionMaxBytes: 100 * MB,
  maxMinutes: 60,
  latestEnd: null,
  seq: 0,
  v: 1,
  now: now(),
  ...o,
});
const demo = { mode: "demo" };
const ends = () => ({ endsAt: now() + 45 * MIN });
const shown = (/** @type {string} */ item, /** @type {object} */ o = {}) => ({
  item,
  page: 1,
  present: false,
  ...o,
});

// ---- The room screen (/s) ------------------------------------------------------------------------------------------
/**
 * @param {string} id @param {string} title @param {Record<string, any>} view the view the screen is created with
 * @param {{demo?: boolean, frames?: object[], create?: (body: any) => any}} [o] frames: pushed after the view
 */
function screen(id, title, view, o = {}) {
  const make = () => ({ ...view, now: now() });
  return {
    id,
    group: "Room screen",
    title,
    surface: "s",
    search: view.mode === "demo" || o.demo ? "mode=demo" : "",
    api: {
      "POST /api/screens": o.create ?? (() => ok({ sid: "gallery.screen-secret", view: make() })),
      "POST /api/screen/link": (/** @type {any} */ body) => {
        const at = body?.item ?? view.items.findIndex((/** @type {any} */ i) => i.kind === "file");
        const media = /** @type {Record<string, string>} */ (MEDIA)[view.items[at]?.id ?? ""];
        // A file with no media here mints nothing, so no window opens and no download starts by itself.
        if (!media) return ok({ item: at, links: {} });
        const url = abs(media);
        return ok({
          item: at,
          links: body?.purpose === "download" ? { download: url } : { view: url },
        });
      },
      "GET /api/screen/state": () => ok(make()),
    },
    frames: () => [{ t: "state", view: make() }, ...(o.frames ?? [])],
  };
}

/** The viewer: a demo room showing the item itself. */
const viewing = (/** @type {string} */ id, /** @type {string} */ title, /** @type {any[]} */ items, o = {}) =>
  screen(
    id,
    title,
    screenView({
      ...demo,
      state: "open",
      items,
      openMode: "view",
      ...ends(),
      shown: shown(items[0].id, o),
    }),
  );

// ---- The phone (/a) ---------------------------------------------------------------------------------------------------
const entry = (
  /** @type {any} */ item,
  /** @type {number} */ bytes = 4 * MB,
  /** @type {number} */ ago = 2 * 60 * MIN,
) => ({
  ...item,
  size: bytes,
  modifiedAt: now() - ago,
});
const OWN_FILES = [
  entry({ ...DECK, id: "e1", name: "Quarterly Review.pptx" }, 4.2 * MB),
  entry({ ...PDF, id: "e2", name: "Budget.pdf" }, 1.1 * MB, 26 * 60 * MIN),
  entry({ ...HORIZONTAL, id: "e3", name: "Site Photo.jpg" }, 3 * MB, 5 * 24 * 60 * MIN),
];
const DEMO_FILES = [DECK, HORIZONTAL, VERTICAL, CLIP, LINK].map((i) => ({
  ...i,
  size: null,
  modifiedAt: 0,
}));
const PID = "gallery.phone-secret";

/**
 * @param {string} id @param {string} title @param {Record<string, any>} view what the phone resumes with
 * @param {{files?: any[], api?: Record<string, any>, steps?: object[], notes?: string[]}} [o]
 */
function phone(id, title, view, o = {}) {
  const make = () => ({ ...view, now: now() });
  const files = o.files ?? (view.mode === "demo" ? DEMO_FILES : OWN_FILES);
  return {
    id,
    group: "Phone",
    title,
    surface: "a",
    search: "",
    local: { "bloop.pid": PID },
    api: {
      "GET /api/pair/state": () => ok(make()),
      "GET /api/files": () => ok({ items: files }),
      "GET /api/me": () => ok({ source: "mock", signedIn: false }),
      "GET /api/notes": () => ok({ notes: o.notes ?? [] }),
      ...o.api,
    },
    frames: () => [{ t: "state", view: make() }],
    steps: o.steps ?? [],
  };
}

/** A phone that has only the code: the claim's own answer. @param {string} id @param {string} title @param {any} reply */
const claim = (id, title, reply) => ({
  id,
  group: "Phone",
  title,
  surface: "a",
  search: "c=482915",
  api: {
    "POST /api/claim": () => reply,
    "GET /api/me": () => ok({ source: "mock", signedIn: false }),
  },
  frames: () => [],
});

// ---- The library (/library) -----------------------------------------------------------------------------------------
const GB = 1024 * MB;
const row = (
  /** @type {string} */ id,
  /** @type {string} */ name,
  /** @type {string} */ ext,
  /** @type {number} */ bytes,
  o = {},
) => ({
  id,
  name,
  ext,
  bytes,
  status: "ready",
  updatedAt: now() - 3 * 60 * MIN,
  selected: false,
  disabled: false,
  derived: { state: "none" },
  ...o,
});
const FILES = [
  row("f1", "Quarterly Review.pptx", "pptx", 18 * MB, {
    selected: true,
    kind: "deck",
    derived: { state: "ready", pages: 24 },
  }),
  row("f2", "Board Update with a Very Long Name That Has To Wrap.pptx", "pptx", 42 * MB, {
    selected: true,
    kind: "deck",
    derived: { state: "ready", pages: 61, fontsMissing: ["Gotham"] },
  }),
  row("f3", "Site Photo.jpg", "jpg", 3 * MB, {
    kind: "image",
    updatedAt: now() - 3 * 24 * 60 * MIN,
  }),
  row("f4", "Product Demo.mp4", "mp4", 120 * MB, {
    kind: "video",
    updatedAt: now() - 9 * 24 * 60 * MIN,
  }),
  row("f5", "Handout.pdf", "pdf", 1 * MB, {
    kind: "document",
    updatedAt: now() - 20 * 24 * 60 * MIN,
  }),
];
const list = (/** @type {object} */ o = {}) => ({
  view: "files",
  sort: "updated",
  files: FILES,
  next: null,
  uploads: [],
  upNext: ["f1", "f2"],
  quota: { used: 230 * MB, reserved: 230 * MB, limit: 5 * GB },
  trash: { count: 0, bytes: 0 },
  limits: { upNext: 10, folderDepth: 8, trashDays: 30, maxFileBytes: 500 * MB },
  switches: { uploads: "on", previews: "on", export: "on" },
  account: { state: "active" },
  ...o,
});

/** @param {string} id @param {string} title @param {any} reply @param {object[]} [steps] */
const library = (id, title, reply, steps = []) => ({
  id,
  group: "Library",
  title,
  surface: "library",
  search: "",
  api: { "GET /api/library": () => reply },
  frames: () => [],
  steps,
});
const listed = (/** @type {object} */ o) => ok(list(o), { ETag: '"gallery"' });
/**
 * The preview sheet of one file, opened: its preview link is `base`, a dev/fixtures path (a phone opens on the tap,
 * a desk on the double-click that follows).
 * @param {string} id @param {string} title @param {ReturnType<typeof row>} file @param {string} base
 */
const preview = (id, title, file, base) => ({
  ...library(id, title, listed({ files: [file], upNext: [] }), [
    { click: `[data-key='all:${file.id}:open']` },
    { dblclick: `[data-key='all:${file.id}:open']` },
  ]),
  api: {
    "GET /api/library": () => listed({ files: [file], upNext: [] }),
    [`POST /api/library/${file.id}/preview`]: () => ok({ base, exp: Date.now() + 5 * 60_000 }),
  },
});
/** Three pages in one pack, read by range as a rendition's are. */
const BUNDLE = "/dev/fixtures/bundle";
/**
 * A text file's preview, its original being dev/fixtures/text/<stem>.<ext>.
 * @param {string} id @param {string} title @param {string} stem @param {"txt" | "csv" | "md"} ext @param {number} bytes
 */
const textPreview = (id, title, stem, ext, bytes) =>
  preview(
    id,
    title,
    row(id, `${stem}.${ext}`, ext, bytes, { kind: ext === "csv" ? "sheet" : "document" }),
    `/dev/fixtures/text/${encodeURIComponent(stem)}.${ext}`,
  );

/** @type {ReturnType<typeof screen>[]} */
export const STATES = [
  // Room screen: the QR and the claim
  screen("s-waiting", "Waiting, with the QR (room-sized windows only)", screenView({ code: code() })),
  screen("s-waiting-demo", "Waiting, demo", screenView({ ...demo, code: code() })),
  screen("s-scanned", "Claimed: the phone shows its number", screenView({ state: "claimed", match: "42", code: null })),
  screen("s-choosing", "Choosing on the phone", screenView({ state: "choosing", match: "42" })),
  screen(
    "s-staged-waiting",
    "Two added files wait for the tap",
    screenView({
      state: "claimed",
      kind: "guest",
      match: "42",
      stagedCount: 2,
    }),
  ),
  // Room screen: a live session's file (Download, Open)
  screen(
    "s-approved",
    "Approved, opening the file",
    screenView({
      state: "approved",
      items: [{ ...DECK, name: "Quarterly Review.pptx" }],
    }),
  ),
  screen(
    "s-opening",
    "Opening in PowerPoint",
    screenView({
      state: "opening",
      openMode: "protocol",
      items: [{ ...DECK, name: "Quarterly Review.pptx" }],
    }),
  ),
  screen(
    "s-open",
    "Open in PowerPoint, with Download",
    screenView({
      state: "open",
      openMode: "protocol",
      ...ends(),
      items: [{ ...DECK, name: "Quarterly Review.pptx" }],
    }),
  ),
  screen(
    "s-open-fallback",
    "PowerPoint didn't open: Download and PDF",
    screenView({
      state: "open",
      openMode: "download",
      ...ends(),
      items: [{ ...DECK, name: "Quarterly Review.pptx" }],
    }),
  ),
  screen(
    "s-pdf-fallback",
    "Showing the deck as a PDF",
    screenView({
      state: "open",
      openMode: "pdf",
      ...ends(),
      items: [{ ...DECK, name: "Quarterly Review.pptx" }],
    }),
  ),
  // Room screen: the viewer, where Download, Present and the video pill follow the media
  viewing("s-view-landscape", "Viewer: a landscape photo (Present, Download)", [HORIZONTAL]),
  viewing("s-view-portrait", "Viewer: a portrait photo (Present, Download)", [VERTICAL]),
  viewing("s-view-deck", "Viewer: a deck page (page count, Present)", [DECK], {
    page: 2,
  }),
  viewing("s-view-video", "Viewer: a landscape video (video pill)", [CLIP]),
  viewing("s-view-video-tall", "Viewer: a portrait video (video pill)", [CLIP_TALL]),
  viewing("s-view-list", "Viewer: several items with the side list", [DECK, HORIZONTAL, VERTICAL, CLIP, LINK]),
  viewing("s-view-presenting", "Viewer: presenting a landscape photo", [HORIZONTAL], { present: true }),
  viewing("s-view-presenting-deck", "Viewer: presenting a deck page", [DECK], {
    present: true,
    page: 3,
  }),
  viewing("s-view-cant-play", "Viewer: a video that can't play", [MISSING]),
  viewing("s-view-card", "Viewer: a link's card", [LINK]),
  // Room screen: the ends and the failures
  screen(
    "s-ended",
    "Session ended, with the QR returning",
    screenView({ state: "ended", endReason: "phone", code: code() }),
  ),
  screen(
    "s-ended-demo",
    "Session ended, demo (waitlist)",
    screenView({ ...demo, state: "ended", endReason: "auto", code: code() }),
  ),
  screen("s-offline", "Offline", screenView(), { create: () => OFFLINE }),
  screen("s-service-down", "Can't reach bloop", screenView(), {
    create: () => refuse("internal", 503),
  }),
  screen("s-rate-limited", "Busy right now", screenView(), {
    create: () => refuse("rate_limited", 429, { retryAfter: 60 }),
  }),
  screen("s-error", "Unable to open the file", screenView({ state: "approved", items: [DECK] }), {
    frames: [{ t: "error", code: "upstream_failed" }],
  }),

  // Phone: loading, the pick and the lists
  phone("p-checking", "Loading", phoneView({}), {
    api: { "GET /api/pair/state": () => HANG },
  }),
  phone(
    "p-pick",
    "Live: pick the screen's number",
    phoneView({ match: null, choices: ["17", "42", "63"], confirmed: false }),
  ),
  phone("p-empty", "No files", phoneView({}), { files: [] }),
  phone("p-approve", "Live: choose and Approve", phoneView({})),
  phone("p-approve-unregistered", "Live: unregistered room", phoneView({ room: { name: null, registered: false } })),
  phone("p-approve-demo", "Demo: all items ticked", phoneView({ ...demo })),
  phone("p-choose-demo", "Demo: nothing ticked", phoneView({ ...demo }), {
    steps: [{ clickAll: "input[name=item]:checked" }],
  }),
  phone("p-approving", "Approving", phoneView({}), {
    api: { "POST /api/approve": () => HANG },
    steps: [{ click: "[data-action=approve]" }],
  }),
  phone("p-guest-add", "Guest: add a file", phoneView({ kind: "guest" })),
  // Phone: a session (Revoke, the remote)
  phone(
    "p-opening",
    "Opening",
    phoneView({
      state: "approved",
      items: [{ ...DECK, name: "Quarterly Review.pptx" }],
    }),
  ),
  phone(
    "p-open",
    "Open, with Revoke",
    phoneView({
      state: "open",
      openMode: "protocol",
      ...ends(),
      items: [{ ...DECK, name: "Quarterly Review.pptx" }],
    }),
  ),
  phone(
    "p-open-fallback",
    "PowerPoint didn't open",
    phoneView({
      state: "open",
      openMode: "download",
      ...ends(),
      items: [{ ...DECK, name: "Quarterly Review.pptx" }],
    }),
  ),
  phone(
    "p-pdf-fallback",
    "Showing as a PDF",
    phoneView({
      state: "open",
      openMode: "pdf",
      ...ends(),
      items: [{ ...DECK, name: "Quarterly Review.pptx" }],
    }),
  ),
  phone(
    "p-remote-deck",
    "Remote: a deck's preview and steps",
    phoneView({
      ...demo,
      state: "open",
      ...ends(),
      items: [DECK, HORIZONTAL, LINK],
      shown: shown(DECK.id, { page: 2 }),
    }),
  ),
  phone(
    "p-remote-builds",
    "Remote: an animated deck on build 2 of 5",
    phoneView({
      ...demo,
      state: "open",
      ...ends(),
      items: [DECK, HORIZONTAL],
      shown: shown(DECK.id, { page: 2, step: 2, steps: 5 }),
    }),
  ),
  phone(
    "p-remote-notes",
    "Remote: presenting with the notes open",
    phoneView({
      ...demo,
      state: "open",
      ...ends(),
      items: [DECK, HORIZONTAL],
      shown: shown(DECK.id, { page: 2, present: true }),
    }),
    { notes: ["", "Open with the problem.", "Three numbers matter here.", ""] },
  ),
  phone(
    "p-remote-photo",
    "Remote: a photo",
    phoneView({
      ...demo,
      state: "open",
      ...ends(),
      items: [VERTICAL, DECK],
      shown: shown(VERTICAL.id),
    }),
  ),
  phone(
    "p-remote-video",
    "Remote: a video's controls",
    phoneView({
      ...demo,
      state: "open",
      ...ends(),
      items: [CLIP],
      shown: shown(CLIP.id),
    }),
  ),
  phone(
    "p-revoke-ask",
    "Revoke's question",
    phoneView({
      state: "open",
      openMode: "protocol",
      ...ends(),
      items: [DECK],
    }),
    {
      steps: [{ click: "[data-action=end]" }],
    },
  ),
  // Phone: the ends and the failures
  phone("p-ended", "Session ended", phoneView({ state: "ended", endReason: "phone" })),
  phone("p-canceled", "Canceled", phoneView({ state: "ended", endReason: "canceled" })),
  phone("p-expired", "The code expired", phoneView({ state: "waiting" })),
  phone("p-no-code", "No code: scan the QR", phoneView({}), {
    api: { "GET /api/pair/state": () => refuse("pairing_invalid", 401) },
  }),
  phone("p-offline", "Offline", phoneView({}), {
    api: { "GET /api/pair/state": () => OFFLINE },
  }),
  claim("p-taken", "The code is taken", refuse("code_taken", 409)),
  claim("p-code-expired", "The code expired (scan)", refuse("code_expired", 410)),
  claim("p-rate-limited", "Too many tries", refuse("rate_limited", 429, { retryAfter: 60 })),
  claim("p-error", "Something went wrong", refuse("upstream_failed", 502)),
  claim("p-service-down", "Can't reach bloop", refuse("internal", 503)),

  // Library
  library("l-loading", "Loading", HANG),
  library(
    "l-empty",
    "Empty: Add a File, Try a Sample",
    listed({
      files: [],
      upNext: [],
      quota: { used: 0, reserved: 0, limit: 5 * GB },
    }),
  ),
  library("l-rows", "Rows and Up Next", listed({})),
  library("l-rows-admin", "Rows, an admin's bar", listed({ account: { state: "active", admin: true } })),
  library("l-rows-trash", "Rows, with a Trash link", listed({ trash: { count: 3, bytes: 12 * MB } })),
  library("l-near-full", "Near the quota", listed({ quota: { used: 4.7 * GB, reserved: 4.7 * GB, limit: 5 * GB } })),
  library(
    "l-preparing",
    "Preparing and failed rows",
    listed({
      files: [
        row("p1", "Preparing Deck.pptx", "pptx", 30 * MB, {
          derived: { state: "preparing", done: 6, total: 20 },
        }),
        row("p2", "Broken Deck.pptx", "pptx", 2 * MB, {
          derived: { state: "failed" },
          refusal: "unreadable",
        }),
        row("p3", "Switched Off.pdf", "pdf", 1 * MB, { disabled: true }),
        ...FILES.slice(2),
      ],
      upNext: [],
    }),
  ),
  library(
    "l-uploading",
    "Upload in progress",
    listed({
      uploads: [
        {
          uploadId: "u1",
          fileId: "up1",
          name: "Incoming Deck.pptx",
          bytes: 80 * MB,
          createdAt: now() - 20_000,
        },
      ],
    }),
  ),
  library("l-menu", "A row's menu open", listed({}), [{ click: "[data-key='all:f3:more']" }]),
  preview(
    "l-preview-pages",
    "Preview of a three-page deck",
    row("f1", "Quarterly Review.pptx", "pptx", 18 * MB, { kind: "deck", derived: { state: "ready", pages: 3 } }),
    BUNDLE,
  ),
  preview(
    "l-preview-doc",
    "Preview of a converted document, by its pages",
    row("d1", "Field Report.docx", "docx", 2 * MB, { kind: "document", derived: { state: "ready", pages: 3 } }),
    BUNDLE,
  ),
  preview(
    "l-preview-preparing",
    "Preview of a document still converting: Preparing, no tick",
    row("d2", "Draft Contract.docx", "docx", 1 * MB, { kind: "document", derived: { state: "none" } }),
    BUNDLE,
  ),
  // The row says 400 KB, so the start-only note shows.
  textPreview("l-preview-text", "Preview of a text file, only its start", "Speaker Notes", "txt", 400 * 1024),
  textPreview("l-preview-csv", "Preview of a csv, its first 500 rows", "Schedule", "csv", 19 * 1024),
  textPreview("l-preview-md", "Preview of a Markdown file, as plain text", "Workshop Plan", "md", 1024),
  library("l-failed", "Couldn't load", OFFLINE),
  ...uploadStates({ library, listed }),
  ...folderStates({ library, listed, row }),
  ...AUTH_STATES,
  ...ACCOUNT_STATES,
  ...REPORT_STATES,
  ...FILES_STATES,
  ...liveStates({ screen, phone, screenView, phoneView, shown, ends, entry }),
  ...addStates({ phone, phoneView, demo, file, ends }),
];
