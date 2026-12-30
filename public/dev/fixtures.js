// Every state the gallery renders: the data a page would be given for it (views, lists, refusals) and the steps a person
// would take to reach it. The pages themselves are never copied; states.js loads the real one and stubs.js answers it.
import { CODE_TTL_MS } from "../js/core/timing.js";
import { ACCOUNT_STATES } from "./fixtures-account.js";
import { ACCOUNT_MORE_STATES } from "./fixtures-account-more.js";
import { addStates } from "./fixtures-add.js";
import { AUTH_STATES } from "./fixtures-auth.js";
import { FILES_STATES } from "./fixtures-files.js";
import { gapStates } from "./fixtures-gaps.js";
import { liveStates } from "./fixtures-live.js";
import { PAGE_STATES } from "./fixtures-page.js";
import { PUBLIC_STATES } from "./fixtures-public.js";
import { REPORT_STATES } from "./fixtures-report.js";
import { HANG, OFFLINE, ok, refuse } from "./stubs.js";

const MIN = 60_000;
const MB = 1024 * 1024;
const now = () => Date.now();
const abs = (/** @type {string} */ path) => new URL(path, location.href).href;
/** A link answer's set: every mode named, null where none was minted. */
const linkSet = (/** @type {object} */ set = {}) => ({ protocol: null, download: null, pdf: null, view: null, ...set });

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
const ROOM = { registered: true };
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
  // A link is minted only for an approved session, so a photo or a video needs it to show.
  approvedAt: ["approved", "opening", "open"].includes(/** @type {any} */ (o)?.state) ? now() : null,
  latestEnd: null,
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
      "POST /api/screens": o.create ?? (() => ok({ sid: "gallery.screen-secret", room: ROOM, view: make(), fo: null })),
      "POST /api/screen/link": (/** @type {any} */ body) => {
        const at = body?.item ?? view.items.findIndex((/** @type {any} */ i) => i.kind === "file");
        const media = /** @type {Record<string, string>} */ (MEDIA)[view.items[at]?.id ?? ""];
        // A file with no media here mints nothing, so no window opens and no download starts by itself.
        if (!media) return ok({ item: at, links: linkSet() });
        const url = abs(media);
        return ok({
          item: at,
          links: linkSet(body?.purpose === "download" ? { download: url } : { view: url }),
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
  size: Math.round(bytes),
  modifiedAt: now() - ago,
});
const OWN_FILES = [
  entry({ ...DECK, id: "e1", name: "Quarterly Review.pptx", fontsMissing: ["Aptos", "Aptos Display"] }, 4.2 * MB),
  entry({ ...PDF, id: "e2", name: "Budget.pdf" }, 1.1 * MB, 26 * 60 * MIN),
  entry({ ...HORIZONTAL, id: "e3", name: "Site Photo.jpg" }, 3 * MB, 5 * 24 * 60 * MIN),
];
/** The demo's one folder, as GET /api/files answers it (src/shared/demo-catalog.ts DEMO_FOLDER): it holds the two photos. */
const DEMO_FOLDER = { id: "folder-photos", parentId: null, name: "Photos" };
/** The demo files' sizes as the server lists them (its bundled files' bytes, src/worker/seams/file-source/mock.ts); a link has neither size nor time. */
const DEMO_SIZES = new Map([
  [DECK, 263_748],
  [HORIZONTAL, 237_233],
  [VERTICAL, 227_225],
  [CLIP, Math.round(3.1 * MB)],
]);
const DEMO_FILES = [DECK, HORIZONTAL, VERTICAL, CLIP, LINK].map((i) => ({
  ...i,
  ...(i === LINK ? {} : { size: DEMO_SIZES.get(i) ?? null, modifiedAt: 0 }),
  ...(i === HORIZONTAL || i === VERTICAL ? { folderId: DEMO_FOLDER.id } : {}),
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
      "GET /api/files": () => ok({ items: files, ...(view.mode === "demo" ? { folders: [DEMO_FOLDER] } : {}) }),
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

/** The page each surface's states open on. */
export const PATHS = {
  s: "/s",
  a: "/a",
  code: "/code",
  library: "/library",
  signin: "/signin",
  invite: "/invite#t=gallery",
  restricted: "/restricted",
  admin: "/admin",
  account: "/account",
  report: "/report",
  page: "/page",
};

/** @type {ReturnType<typeof screen>[]} */
export const STATES = [
  // Room screen: the QR and the claim
  screen("s-waiting", "Waiting, with the QR (room-sized windows only)", screenView({ code: code() })),
  screen("s-waiting-demo", "Waiting, demo", screenView({ ...demo, code: code() })),
  screen("s-scanned", "Claimed: the phone shows its number", screenView({ state: "claimed", match: "42", code: null })),
  screen(
    "s-scanned-demo",
    "Claimed, demo: the screen's number",
    screenView({ ...demo, state: "claimed", match: "42", code: null }),
  ),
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
      shown: shown(DECK.id, { via: "app" }),
    }),
  ),
  screen(
    "s-opening",
    "Opening in PowerPoint",
    screenView({
      state: "opening",
      openMode: "protocol",
      items: [{ ...DECK, name: "Quarterly Review.pptx" }],
      shown: shown(DECK.id, { via: "app" }),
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
      shown: shown(DECK.id, { via: "app" }),
    }),
  ),
  screen(
    "s-open-guest",
    "A guest's file with a long name open in PowerPoint, with when its copy goes",
    screenView({
      state: "open",
      kind: "guest",
      openMode: "protocol",
      ...ends(),
      items: [{ ...DECK, name: "Cell biology, revision seminar with the worked answers.pptx" }],
      shown: shown(DECK.id, { via: "app" }),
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
      shown: shown(DECK.id, { via: "app" }),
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
      shown: shown(DECK.id, { via: "app" }),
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
  screen("s-rate-limited", "Bloop is busy", screenView(), {
    create: () => refuse("rate_limited", 429, { retryAfter: 60 }),
  }),
  screen("s-error", "Couldn't open the file", screenView({ state: "approved", items: [DECK] }), {
    frames: [{ t: "error", code: "upstream_failed", now: now() }],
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
  phone("p-choose-preparing", "Live: a deck and a document being prepared, and one of each not today", phoneView({}), {
    files: [
      { ...OWN_FILES[0], preparing: true },
      { ...entry(file("e4", "Handout.docx", "docx"), 0.4 * MB), preparing: true },
      { ...entry(file("e5", "Tomorrow.pptx", "pptx"), 0.4 * MB), held: "day" },
      { ...entry(file("e6", "Agenda.docx", "docx"), 0.4 * MB), preparing: true, held: "day" },
      ...OWN_FILES.slice(1),
    ],
  }),
  phone("p-approve-unregistered", "Live: unregistered room", phoneView({ room: { registered: false } })),
  phone("p-approve-demo", "Demo: the deck ticked", phoneView({ ...demo })),
  phone("p-choose-demo", "Demo: nothing ticked", phoneView({ ...demo }), {
    steps: [{ clickAll: "#list .fm-row.is-sel > .fm-pic" }],
  }),
  // The folder opens by a tap on a phone, by the arrow at its row's end wider; then one of its two photos is ticked.
  phone("p-choose-some", "Demo: a folder with some of its files ticked", phoneView({ ...demo }), {
    steps: [
      { click: `[data-id="${DEMO_FOLDER.id}"]` },
      // Open already: a tap on the page, which does nothing.
      {
        click: `body:has([data-id="${DEMO_FOLDER.id}"][aria-expanded="true"]), .fm-act[data-act="toggle-open"][data-id="${DEMO_FOLDER.id}"]`,
      },
      { click: `[data-kids="${DEMO_FOLDER.id}"] .fm-pic` },
    ],
  }),
  // The demo, so the deck is ticked and Approve has something to send.
  phone("p-approving", "Approving", phoneView({ ...demo }), {
    api: { "POST /api/approve": () => HANG },
    steps: [{ click: "[data-action=approve]:enabled" }],
  }),
  phone("p-guest-add", "Guest: add a file", phoneView({ kind: "guest" })),
  // Phone: a session (End, the remote)
  phone(
    "p-opening",
    "Opening",
    phoneView({
      state: "approved",
      items: [{ ...DECK, name: "Quarterly Review.pptx" }],
      shown: shown(DECK.id, { via: "app" }),
    }),
  ),
  phone(
    "p-open",
    "Open, with End",
    phoneView({
      state: "open",
      openMode: "protocol",
      ...ends(),
      items: [{ ...DECK, name: "Quarterly Review.pptx" }],
      shown: shown(DECK.id, { via: "app" }),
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
      shown: shown(DECK.id, { via: "app" }),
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
      shown: shown(DECK.id, { via: "app" }),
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
    "End's question",
    phoneView({
      ...demo,
      state: "open",
      ...ends(),
      items: [DECK, HORIZONTAL, LINK],
      shown: shown(DECK.id, { page: 2 }),
    }),
    {
      steps: [{ click: "[data-action=end]" }],
    },
  ),
  // Phone: the ends and the failures
  {
    ...phone("p-ended", "Session ended", phoneView({ state: "open", ...ends(), items: [DECK] })),
    frames: () => [
      { t: "state", view: phoneView({ state: "open", ...ends(), items: [DECK] }) },
      { t: "state", view: phoneView({ state: "ended", endReason: "phone", v: 2 }) },
    ],
  },
  phone("p-ended-unseen", "Session ended, never seen approved", phoneView({ state: "ended", endReason: "phone" })),
  phone("p-canceled", "Canceled", phoneView({ state: "ended", endReason: "canceled" })),
  phone("p-expired", "The code expired", phoneView({ state: "waiting" })),
  { ...phone("p-no-code", "No code: scan the QR", phoneView({})), local: {} },
  phone("p-reloaded", "Reopened after its session was over", phoneView({}), {
    api: { "GET /api/pair/state": () => refuse("pairing_invalid", 401) },
  }),
  phone("p-offline", "Offline", phoneView({}), {
    api: { "GET /api/pair/state": () => OFFLINE },
  }),
  claim("p-taken", "The code is taken", refuse("code_taken", 409)),
  claim("p-code-expired", "The code expired (scan)", refuse("code_expired", 410)),
  {
    ...claim("p-early", "Early access: a live code, signed out, in open mode", null),
    api: {
      "POST /api/claim": () => refuse("auth_required", 401),
      "GET /api/me": () => ok({ source: "library", signedIn: false, launchMode: "open" }),
    },
  },
  {
    ...claim("p-logged-out", "Not logged in: a live code, signed out, in preview", null),
    api: {
      "POST /api/claim": () => refuse("auth_required", 401),
      "GET /api/me": () => ok({ source: "library", signedIn: false, launchMode: "preview" }),
    },
  },
  // Kept across a sign-in, and never too old for whatever moment the gallery is pinned to.
  {
    ...claim("p-scan-again", "The code went while its owner logged in", refuse("code_expired", 410)),
    search: "",
    session: { "bloop.resume": JSON.stringify({ code: "482915", key: "k1", at: Number.MAX_SAFE_INTEGER }) },
  },
  claim("p-rate-limited", "Too many tries", refuse("rate_limited", 429, { retryAfter: 60 })),
  claim("p-error", "Something went wrong", refuse("bad_request", 400)),
  claim("p-service-down", "Can't reach bloop", refuse("internal", 503)),

  ...AUTH_STATES,
  ...ACCOUNT_STATES,
  ...ACCOUNT_MORE_STATES,
  ...REPORT_STATES,
  ...FILES_STATES,
  ...PAGE_STATES,
  ...PUBLIC_STATES,
  ...liveStates({ screen, phone, screenView, phoneView, shown, ends, entry, linkSet }),
  ...addStates({ phone, phoneView, demo, file, ends }),
  ...gapStates({
    screen,
    phone,
    claim,
    screenView,
    phoneView,
    demo,
    ends,
    shown,
    items: { DECK, HORIZONTAL, VERTICAL, CLIP, LINK, PDF },
  }),
];
