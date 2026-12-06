// The file manager's gallery states (dev only): the mockup's library as `GET /api/library/tree` would answer it, and one
// `fm-<mode>` state per mockup mode plus the parity extras. A state with no port yet is `missing`: states.js shows a
// placeholder for it, so a parity run lists what is left; porting a mode drops its `missing`.
//
// Wire shape of the tree (plan gap G1), times in ms, sizes in bytes:
//   folders[]  {id, parentId|null, name, created, mod}
//   files[]    {id, folderId|null, name, size, status: ready|uploading|converting|failed, failure?, progress?, created, mod,
//               shown, pages?, thumb?, media?, text?, link?, meta?}
//   trash      {folders[], files[]}: each row as above, the ones that went in themselves carry `purge_after`; the rest of a
//              trashed folder's subtree comes without it, since it goes when the folder does
//   quota      {used, reserved, limit, trash}
//   prefs      {pins[]}
import { ok } from "./stubs.js";

const KB = 1024;
const MB = KB * KB;
const GB = KB * MB;
const HR = 3_600_000;
const DAY = 24 * HR;
const NOW = new Date(2026, 11, 2, 10, 40).getTime();

const PLAN = "Workshop Plan";
const PORTRAIT = "/dev/fixtures/portrait.jpg";
const clip = (/** @type {string} */ n) => `/dev/fixtures/clip-${n}.mp4`;
const pages = (/** @type {number} */ n, thumb = PORTRAIT) => ({ pages: n, thumb });

// [id, name, folder, age in hours, size in KB, extra]; a folder has no size
/** @type {[string, string, string | null, number, number, Record<string, any>?][]} */
const SEED = [
  ["w4", "Week 4", null, 1.5, 0, { folder: true }],
  ["w4a", "Lecture 4 - Markets.pptx", "w4", 1.5, 12700, { ...pages(3), shown: NOW - 26 * HR }],
  ["w4b", "Reading List.pdf", "w4", 27, 420, { status: "failed", failure: "password" }],
  ["w4c", "Seminar Notes.docx", "w4", 72, 88],
  ["w4p", "Photos", "w4", 72, 0, { folder: true }],
  ["w4m", `${PLAN}.md`, "w4", 20, 1, { text: `/dev/fixtures/text/${PLAN}.md` }],
  ["w4t", "Speaker Notes.txt", "w4", 50, 1, { text: "/dev/fixtures/text/Speaker Notes.txt" }],
  ["ar", "Archive", null, 96, 0, { folder: true }],
  ["ar1", "2025", "ar", 4800, 0, { folder: true }],
  ["ar2", "Spring Term", "ar1", 5000, 0, { folder: true }],
  ["ar3", "Old Lecture.pptx", "ar2", 7200, 6250, pages(2)],
  ["ar4", "Budget 2025.xlsx", "ar2", 7700, 64],
  ["ar5", "Lecture 5 - Trade and Tariffs.pptx", "ar", 720, 11260, pages(3)],
  ["dr", "Drafts", null, 144, 0, { folder: true }],
  ["p1", "Lecture 5 - Trade and Tariffs.pptx", null, 1.15, 14540, pages(5)],
  [
    "p2",
    "Quarterly Review for the Economics Department Board 2026.pptx",
    null,
    29,
    10035,
    { ...pages(4), shown: NOW - DAY },
  ],
  ["p3", "Guest Talk.pptx", null, 0.2, 8400, { status: "converting", progress: 0.3 }],
  ["p4", "Seminar 3.pptx", null, 48, 2450, { status: "failed" }],
  ["o2", "Notes.key", null, 192, 5630],
  ["d1", "Handout.pdf", null, 72, 258, pages(9)],
  ["d2", "Essay Draft.docx", null, 120, 46],
  ["d3", "Budget 2027.xlsx", null, 144, 71],
  ["i1", "Portrait.jpg", null, 168, 232, { thumb: PORTRAIT, media: PORTRAIT }],
  ["i2", "Horizontal.jpg", null, 168, 232, { thumb: PORTRAIT, media: PORTRAIT }],
  ["i3", "Vertical.jpg", null, 168, 222, { thumb: PORTRAIT, media: PORTRAIT }],
  ["v1", "Clip Landscape.mp4", null, 216, 3170, { media: clip("landscape") }],
  ["v2", "Clip Portrait.mp4", null, 216, 2760, { media: clip("portrait") }],
  ["v3", "Interview.mov", null, 264, 421900],
  ["l1", "Live Poll", null, 168, 0, { link: "https://example.com/poll" }],
  [
    "l2",
    "Comparative Advantage - Encyclopedia",
    null,
    288,
    0,
    { link: "https://example.com/wiki/comparative-advantage" },
  ],
  ["l3", "Lecture Recording - Video Site", null, 300, 0, { link: "https://example.com/watch?v=lecture" }],
  ["l4", "example/editor - Code Host", null, 320, 0, { link: "https://example.com/example/editor" }],
  ["l5", "video.example.com", null, 340, 0, { link: "https://example.com/video/1" }],
  ["l6", "talks.example.com", null, 360, 0, { link: "https://example.com/talks/creativity" }],
  [
    "l7",
    "comparative advantage - Search",
    null,
    380,
    0,
    { link: "https://example.com/search?q=comparative+advantage" },
  ],
  ["o1", "dataset.zip", null, 480, 90100],
];
// Trash: `left` is the days until purge for the ones that went in themselves.
/** @type {[string, string, string | null, number, number, {left?: number} & Record<string, any>][]} */
const TRASHED = [
  ["t1", "Old Draft.pptx", null, 960, 3070, { left: 28, ...pages(1) }],
  ["t2", "compressed.jpeg", null, 1200, 1130, { left: 12, thumb: PORTRAIT, media: PORTRAIT }],
  ["t3", "Week 2", null, 1440, 0, { left: 3, folder: true }],
  ["t3a", "Lecture 2.pptx", "t3", 1440, 7170, {}],
];

// What the server reads from each file at upload; the pane hides any row left out.
const IPHONE = {
  camera: "Phone Pro",
  lens: "Main Camera, 6.8 mm f/1.78",
  software: "OS 18.1",
  colorSpace: "RGB",
  profile: "Display P3",
};
const CLIP = { codec: "H.264", fps: "30 fps", audio: "AAC, stereo, 48 kHz", device: "Phone Pro", encoder: "QuickTime" };
const DECK = {
  author: "Sam Okafor",
  modifiedBy: "Sam Okafor",
  slideSize: "16:9",
  app: "Presentations 16.0",
  company: "Northfield University",
};
const META = {
  i1: { ...IPHONE, dims: "3024 x 4032 (12 MP)", taken: "Nov 24, 2026 at 2:41 PM", exposure: "f/1.8, 1/120 s, ISO 64" },
  i2: { ...IPHONE, dims: "4032 x 3024 (12 MP)", taken: "Nov 23, 2026 at 11:05 AM", exposure: "f/1.8, 1/500 s, ISO 50" },
  i3: {
    dims: "3000 x 4000 (12 MP)",
    camera: "Phone Mini",
    software: "Photo Editor 9.2",
    colorSpace: "RGB",
    profile: "sRGB",
  },
  v1: { ...CLIP, duration: "0:12", dims: "1920 x 1080", recorded: "Nov 22, 2026 at 4:10 PM", bitrate: "8.1 Mbit/s" },
  v2: { ...CLIP, duration: "0:09", dims: "1080 x 1920", recorded: "Nov 22, 2026 at 4:12 PM", bitrate: "7.6 Mbit/s" },
  v3: {
    duration: "18:40",
    dims: "3840 x 2160",
    codec: "HEVC",
    fps: "25 fps",
    audio: "AAC, stereo, 48 kHz",
    bitrate: "2.9 Mbit/s",
    device: "Camera A",
    encoder: "Editor 11.0",
  },
  p1: { ...DECK, title: "Trade and Tariffs", notes: "5 slides", revision: 14 },
  p2: { ...DECK, author: "Priya Shah", modifiedBy: "Tom Reid", notes: "2 slides", revision: 31 },
  w4a: { ...DECK, title: "Markets", revision: 9 },
  ar3: { author: "Sam Okafor", slideSize: "4:3", app: "Presentations 15.0", revision: 3 },
  d1: {
    title: "Week 4 Handout",
    author: "Sam Okafor",
    pageSize: "A4",
    app: "Documents 16.0",
    producer: "PDF Writer",
    pdfVersion: "1.7",
    security: "None",
  },
  d2: {
    pages: 6,
    author: "Sam Okafor",
    words: "2,140",
    pageSize: "A4",
    modifiedBy: "Sam Okafor",
    app: "Documents 16.0",
  },
  d3: { sheets: 3, grid: "240 x 12", author: "Priya Shah", modifiedBy: "Sam Okafor", app: "Sheets 16.0" },
  ar4: { sheets: 1, grid: "86 x 8", author: "Sam Okafor", app: "Sheets 16.0" },
  o1: { format: "application/zip" },
  o2: { slides: 12, author: "Sam Okafor", app: "Slides 14.2" },
};

/**
 * @param {string} id @param {string} name @param {string | null} parent @param {number} age @param {number} kb
 * @param {Record<string, any>} [x]
 */
function row(id, name, parent, age, kb, x = {}) {
  const { folder, ...rest } = x;
  const base = { id, name, created: NOW - age * HR - 4 * HR, mod: NOW - age * HR };
  if (folder) return { ...base, parentId: parent };
  const meta = /** @type {Record<string, any>} */ (META)[id];
  return { ...base, folderId: parent, size: kb * KB, status: "ready", shown: null, ...(meta ? { meta } : {}), ...rest };
}

/** The library as the tree route answers it. */
function tree() {
  const live = SEED.map((s) => ({ folder: !!s[5]?.folder, r: row(...s) }));
  const gone = TRASHED.map(([id, name, parent, age, kb, { left, ...x }]) => ({
    folder: !!x.folder,
    r: { ...row(id, name, parent, age, kb, x), ...(left ? { purge_after: NOW + left * DAY } : {}) },
  }));
  const split = (/** @type {typeof live} */ rows) => ({
    folders: rows.filter((x) => x.folder).map((x) => x.r),
    files: rows.filter((x) => !x.folder).map((x) => x.r),
  });
  const trash = split(gone);
  const trashBytes = trash.files.reduce((n, f) => n + /** @type {any} */ (f).size, 0);
  const own = split(live).files.reduce((n, f) => n + /** @type {any} */ (f).size, 0);
  return {
    ...split(live),
    trash,
    quota: { used: own + trashBytes + 1.02 * GB, reserved: 0, limit: 5 * GB, trash: trashBytes },
    prefs: { pins: ["w4", "ar"] },
  };
}

/** The mockup's `?mode=` list, as `[mode, title]`; the order is the mockup's dev panel. */
const MODES = /** @type {const} */ ([
  ["list", "List"],
  ["open", "Folders Open in Place"],
  ["selected", "One Selected"],
  ["ticked", "One Ticked"],
  ["multi", "Several Ticked"],
  ["rename", "Inline Rename"],
  ["rename-refused", "Rename Refused"],
  ["menu", "Item Menu"],
  ["move", "Move Mode"],
  ["dialog", "Name Clash"],
  ["clash-many", "Name Clash, Several"],
  ["clash-folder", "Folder Clash, Merge"],
  ["clash-folder-same", "Folder Clash, Replace"],
  ["undo", "Undo Toast"],
  ["deep", "Deep Folder (Path Fits)"],
  ["deepest", "Deepest Folder (Path Folds)"],
  ["converting", "Converting"],
  ["failed", "Conversion Failed"],
  ["upload", "Uploading"],
  ["large", "Large View"],
  ["trash", "Trash"],
  ["trash-selected", "Trash, Ticked"],
  ["empty", "Empty Library"],
  ["empty-folder", "Empty Folder"],
  ["recents", "Recents"],
  ["search", "Search"],
  ["loading", "Loading (Skeleton)"],
  ["keys", "Keyboard Shortcuts"],
  ["link", "Add Link"],
  ["select", "Phone Select Mode"],
]);

/**
 * Parity extras: a mode at a window or content the plain mode does not show. `size` is the window [width, height] the
 * state is compared at; `content` names the fixture variation the port's state steps apply.
 * @type {readonly [id: string, title: string, mode: string, size: [number, number] | null, content: string | null][]}
 */
const EXTRAS = [
  ["wide-side", "Wide window, sidebar widened", "list", [1920, 1080], "side-wide"],
  ["wide-pane", "Wide window, pane widened", "selected", [1920, 1080], "pane-wide"],
  ["recents-selected", "Recents, one selected", "recents", null, "selected"],
  ["deepest-selected", "Deepest folder, one selected", "deepest", null, "selected"],
  ["long", "A long list", "list", null, "long"],
  ["short", "A short window", "list", [1280, 480], null],
  ["large-portrait", "Large view, a portrait picture", "large", null, "portrait"],
  ["large-text", "Large view, a text file", "large", null, "text"],
];

const reply = () => ok(tree(), { ETag: '"gallery-tree"' });

/** @type {(id: string, title: string, mode: string, size: [number, number] | null, content: string | null) => object} */
const state = (id, title, mode, size, content) => ({
  id: `fm-${id}`,
  group: "File manager",
  title: `File manager: ${title}`,
  surface: "library",
  search: `mode=${mode}`,
  mode,
  size,
  content,
  missing: true,
  api: { "GET /api/library/tree": reply },
  frames: () => [],
  steps: [],
});

export const FILES_STATES = [
  ...MODES.map(([mode, title]) => state(mode, title, mode, null, null)),
  ...EXTRAS.map(([id, title, mode, size, content]) => state(id, title, mode, size, content)),
];
