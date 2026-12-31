// The file manager's gallery states (dev only): the mockup's library as `GET /api/library/tree` answers it (src/worker/
// routes/library.ts `tree`), and one `l-<mode>` state per mockup mode plus the parity extras. A state with no port yet is
// `missing`: states.js shows a placeholder for it, so a parity run lists what is left; porting a mode lists it in PORTED.
//
// Keynote and zip are here though no upload takes them: the sidebar's Other type needs files of a type the format table
// does not hold. A file's own text and media addresses are left out.
import * as E from "../js/library/edits.js";
import { FORMATS, isFormat } from "../js/shared/formats.js";
import { DAY_MS, GIB, HOUR_MS, KIB } from "../js/shared/units.js";
import { routes as uploadRoutes } from "./fixtures-upload.js";
import { HANG, ok, refuse } from "./stubs.js";

/** The moment every file manager state runs at (stage.js pins the clock to it): the ages below are before it. */
export const NOW = new Date(2026, 11, 2, 10, 40).getTime();
const PORTRAIT = "/dev/fixtures/portrait.jpg";
const IPHONE = {
  camera: "Apple iPhone 15 Pro",
  lens: "Main Camera, 6.8 mm f/1.78",
  fnum: 1.8,
  software: "iOS 18.1",
  colorSpace: "RGB",
  profile: "Display P3",
};
const CLIP = { codec: "H.264", fps: 30, audio: "AAC, stereo, 48 kHz" };

// [id, name, folder, age in hours, size in KB, extra]; a folder has no size
/** @type {[string, string, string | null, number, number, Record<string, any>?][]} */
const SEED = [
  ["w4", "Week 4", null, 1.5, 0, { folder: true }],
  ["w4a", "Lecture 4 - Markets.pptx", "w4", 1.5, 12700, { pages: 3, shown: NOW - 26 * HOUR_MS }],
  ["w4b", "Reading List.pdf", "w4", 27, 420, { failed: "password" }],
  ["w4c", "Seminar Notes.docx", "w4", 72, 88],
  ["w4p", "Photos", "w4", 72, 0, { folder: true }],
  ["w4m", "Seminar Plan.md", "w4", 20, 1],
  ["w4t", "Room Booking.txt", "w4", 50, 1],
  ["ar", "Archive", null, 96, 0, { folder: true }],
  ["ar1", "2025", "ar", 4800, 0, { folder: true }],
  ["ar2", "Spring Term", "ar1", 5000, 0, { folder: true }],
  ["ar3", "Old Lecture.pptx", "ar2", 7200, 6250, { pages: 2 }],
  ["ar4", "Budget 2025.xlsx", "ar2", 7700, 64],
  ["ar5", "Lecture 5 - Trade and Tariffs.pptx", "ar", 720, 11260, { pages: 3 }],
  ["dr", "Drafts", null, 144, 0, { folder: true }],
  ["p1", "Lecture 5 - Trade and Tariffs.pptx", null, 1.15, 14540, { pages: 5, fonts: ["Aptos", "Aptos Display"] }],
  [
    "p2",
    "Quarterly Review for the Economics Department Board 2026.pptx",
    null,
    29,
    10035,
    { pages: 4, shown: NOW - DAY_MS },
  ],
  ["p3", "Guest Talk.pptx", null, 0.2, 8400, { converting: [3, 10] }],
  ["p4", "Seminar 3.pptx", null, 48, 2450, { failed: true }],
  ["o2", "Notes.key", null, 192, 5630],
  ["d1", "Handout.pdf", null, 72, 258, { pages: 9 }],
  ["d2", "Essay Draft.docx", null, 120, 46],
  ["d3", "Budget 2027.xlsx", null, 144, 71],
  [
    "i1",
    "Portrait.jpg",
    null,
    168,
    232,
    { thumb: PORTRAIT, info: { ...IPHONE, w: 3024, h: 4032, taken: "2026-11-24T14:41:00", shutter: "1/120", iso: 64 } },
  ],
  [
    "i2",
    "Horizontal.jpg",
    null,
    168,
    232,
    { thumb: PORTRAIT, info: { ...IPHONE, w: 4032, h: 3024, taken: "2026-11-23T11:05:00", shutter: "1/500", iso: 50 } },
  ],
  [
    "i3",
    "Vertical.jpg",
    null,
    168,
    222,
    {
      thumb: PORTRAIT,
      info: {
        camera: "Google Pixel 8",
        w: 3000,
        h: 4000,
        software: "Adobe Lightroom 9.2",
        colorSpace: "RGB",
        profile: "sRGB IEC61966-2.1",
      },
    },
  ],
  ["v1", "Clip Landscape.mp4", null, 216, 3170, { info: { ...CLIP, w: 1920, h: 1080, durationMs: 12_000 } }],
  ["v2", "Clip Portrait.mp4", null, 216, 2760, { info: { ...CLIP, w: 1080, h: 1920, durationMs: 9000 } }],
  [
    "v3",
    "Interview.mov",
    null,
    264,
    421900,
    { info: { w: 3840, h: 2160, durationMs: 1_120_000, codec: "HEVC", fps: 25, audio: "AAC, stereo, 48 kHz" } },
  ],
  ["o1", "dataset.zip", null, 480, 90100],
];
// Trash: `left` is the days until it goes, for the rows that went in themselves; a trashed folder is its row alone.
/** @type {[string, string, number, number, Record<string, any>][]} */
const TRASHED = [
  ["t1", "Old Draft.pptx", 960, 3070, { left: 28, pages: 1 }],
  ["t2", "compressed.jpeg", 1200, 1130, { left: 12, thumb: PORTRAIT }],
];
const TRASHED_FOLDERS = [{ id: "t3", name: "Week 2", items: 1, purgeAfter: NOW + 3 * DAY_MS, space: null }];

// The links at the top: [id, name, address, age in hours, what its site said]. A stored picture is served from this
// origin, so a fixture image stands in for it on the YouTube and TED links (Play over a picture); the rest keep the tile
// a link with no picture gets. None carries an icon: the gallery cannot reach a site.
const SHOT = "/dev/fixtures/media/i2.jpg";
/** @type {[string, string, string, number, Record<string, string>][]} */
const LINKS = [
  ["l1", "Live Poll", "https://www.vevox.com/", 168, {}],
  [
    "l2",
    "Comparative Advantage - Wikipedia",
    "https://en.wikipedia.org/wiki/Comparative_advantage",
    288,
    { site: "Wikipedia", title: "Comparative advantage" },
  ],
  [
    "l3",
    "Lecture Recording - YouTube",
    "https://www.youtube.com/watch?v=l9oWCVp3L4M",
    300,
    { site: "YouTube", title: "Lecture Recording", pic: SHOT },
  ],
  ["l4", "microsoft/vscode - GitHub", "https://github.com/microsoft/vscode", 320, { site: "GitHub" }],
  ["l5", "vimeo.com", "https://vimeo.com/76979871", 340, {}],
  ["l6", "ted.com", "https://www.ted.com/talks/ken_robinson_do_schools_kill_creativity", 360, { pic: SHOT }],
  ["l7", "comparative advantage - Google Search", "https://www.google.com/search?q=comparative+advantage", 380, {}],
];

/** A link row as the tree route sends it. @param {string} id @param {string} name @param {string} url @param {number} age @param {Record<string, string>} x */
const link = (id, name, url, age, x) => ({
  id,
  name,
  url,
  ...x,
  space: null,
  createdAt: NOW - (age + 4) * HOUR_MS,
  updatedAt: NOW - age * HOUR_MS,
});

/**
 * A file row as `wireRow` sends it.
 * @param {string} id @param {string} name @param {string | null} folder @param {number} age @param {number} kb
 * @param {Record<string, any>} x
 */
function file(id, name, folder, age, kb, x) {
  const ext = /** @type {keyof typeof FORMATS} */ (name.split(".").pop());
  const format = isFormat(ext) ? FORMATS[ext] : null;
  const [done, total] = x.converting ?? [];
  const thumb = x.thumb ?? (x.pages ? PORTRAIT : null);
  return {
    id,
    name,
    ext,
    kind: format?.glyph ?? "document",
    bytes: kb * KIB,
    status: "ready",
    createdAt: NOW - (age + 4) * HOUR_MS,
    updatedAt: NOW - age * HOUR_MS,
    ...(x.shown ? { lastPresentedAt: x.shown } : {}),
    ...(folder ? { folderId: folder } : {}),
    space: null,
    disabled: false,
    ...(x.failed && x.failed !== true ? { refusal: x.failed } : {}),
    derived: {
      // A picture the browser shows as it is has no rendition yet (the server makes none for it today).
      state: x.failed
        ? "failed"
        : x.converting
          ? "preparing"
          : !format || (format.present === "native" && format.kind === "image")
            ? "none"
            : "ready",
      ...(x.pages ? { pages: x.pages } : {}),
      ...(x.fonts ? { fontsMissing: x.fonts } : {}),
      ...(x.info ? { info: x.info } : {}),
      ...(x.converting ? { done, total } : {}),
    },
    ...(thumb ? { thumb } : {}),
    ...(x.module ? { module: x.module } : {}),
  };
}

/** The library as the tree route answers it. */
export function tree(seed = SEED) {
  const live = seed
    .filter(([, , , , , x]) => !x?.folder)
    .map(([id, name, folder, age, kb, x]) => file(id, name, folder, age, kb, x ?? {}));
  const gone = TRASHED.map(([id, name, age, kb, { left, ...x }]) => ({
    ...file(id, name, null, age, kb, x),
    trashedAt: NOW - HOUR_MS,
    purgeAfter: NOW + left * DAY_MS,
  }));
  const trashBytes = gone.reduce((n, f) => n + f.bytes, 0);
  const own = live.reduce((n, f) => n + f.bytes, 0);
  return {
    folders: seed
      .filter(([, , , , , x]) => x?.folder)
      .map(([id, name, parent, age]) => ({
        id,
        parentId: parent,
        name,
        space: null,
        createdAt: NOW - (age + 4) * HOUR_MS,
        updatedAt: NOW - age * HOUR_MS,
      })),
    files: live,
    links: LINKS.map((l) => link(...l)),
    trash: {
      count: gone.length + TRASHED_FOLDERS.length,
      bytes: trashBytes,
      files: gone,
      links: [],
      folders: TRASHED_FOLDERS,
    },
    quota: { used: own + trashBytes + 1.02 * GIB, reserved: 0, limit: 5 * GIB },
    limits: {
      filesPerDay: 50,
      maxFileBytes: 500 * 1024 * KIB,
      folderDepth: 8,
      maxFolders: 500,
      trashDays: 30,
      largeFileChoiceBytes: 30 * 1024 * KIB,
    },
    prefs: { pins: ["w4", "ar"] },
    // As the real account has them, so a state offers what the Library does (New Module).
    switches: { previews: "on", uploads: "on", export: "on", modules: "on" },
    account: { state: "active", admin: true },
  };
}
/** Eight levels of long names below Spring Term: the path strip folds its oldest folders until every name shows whole. */
const DEEPER = /** @type {[string, string, string | null, number, number, Record<string, any>][]} */ (
  [
    ["deep0", "Week 7 - International Trade", "ar2"],
    ["deep1", "Seminar Materials", "deep0"],
    ["deep2", "Group Presentation Drafts", "deep1"],
    ["deep3", "Final Versions for Submission", "deep2"],
    ["deep4", "Speaker Notes", "deep3"],
  ].map(([id, name, parent]) => [id, name, parent, 5000, 0, { folder: true }])
);
const deepestTree = () => tree([...SEED, ...DEEPER]);
/** The deepest folder holding one file, which the state selects. */
const deepestSelectedTree = () =>
  tree([...SEED, ...DEEPER, ["deep5", "Old Lecture.pptx", "deep4", 7200, 6250, { pages: 2 }]]);
/** A deck of one slide, which the large view shows as it does a picture. @type {typeof DEEPER[number]} */
const ONE_SLIDE = ["s1", "Title Slide.pptx", null, 1, 900, { pages: 1 }];
const oneSlideTree = () => tree([...SEED, ONE_SLIDE]);
/** A deck of a hundred, whose thumbnails and pages are drawn only near the ones in sight. @type {typeof DEEPER[number]} */
const HUNDRED = ["h1", "The Whole Course.pptx", null, 1, 90000, { pages: 100 }];
const hundredTree = () => tree([...SEED, HUNDRED]);
/** A game to play, which the large view runs. @type {typeof DEEPER[number]} */
const GAME = ["g1", "Chess.bloop", null, 1, 1, { module: "chess" }];
const moduleTree = () => tree([...SEED, GAME]);
/** What that file holds (js/modules/game.js `writeFile`), three minutes a side. */
const GAME_FILE = { bloop: 1, module: "chess", version: 1, setup: { time: [180, 180], add: [2, 2] }, saved: null };
const GAME_ROUTES = {
  "POST /api/library/g1/preview": () => ok({ base: "/api/library/g1/original", exp: Date.now() + 5 * 60_000 }),
  "GET /api/library/g1/original": () => ok(GAME_FILE),
};
const emptyTree = () => ({
  ...tree(),
  folders: [],
  files: [],
  links: [],
  trash: { count: 0, bytes: 0, files: [], links: [], folders: [] },
  quota: { used: 0, reserved: 0, limit: 5 * GIB },
  prefs: {},
});
// The mockup's clash modes: Archive already holds the Quarterly Review (clash-many), and a second "2025" at the top that
// brings a file Archive's lacks (clash-folder) or nothing new (clash-folder-same).
/** @type {[string, string, string | null, number, number, Record<string, any>][]} */
const SECOND_2025 = [["x2", "2025", null, 4800, 0, { folder: true }]];
const clashManyTree = () =>
  tree([...SEED, ["x1", SEED.find(([id]) => id === "p2")?.[1] ?? "", "ar", 29, 10035, { pages: 4 }]]);
/** What Archive holds under the two names is public. */
const clashPublicTree = () => {
  const t = clashManyTree();
  const names = ["p1", "p2"].map((id) => t.files.find((f) => f.id === id)?.name);
  return {
    ...t,
    files: t.files.map((f) => (f.folderId === "ar" && names.includes(f.name) ? { ...f, public: true } : f)),
    switches: { ...t.switches, public: "on" },
  };
};
const clashFolderTree = () =>
  tree([...SEED, ...SECOND_2025, ["x3", "New Lecture.pptx", "x2", 7200, 6250, { pages: 2 }]]);
const clashFolderSameTree = () => tree([...SEED, ...SECOND_2025]);

/**
 * The write routes over the answer a state's tree route gives, so a write and the read after it agree: each change is the
 * one the page draws while it waits (library/edits.js), the server's own naming aside.
 * @param {{wire: any}} live the state's answer, changed in place @param {string[]} ids every item a rename may reach
 */
function writeRoutes(live, ids) {
  const all = (/** @type {{files?: string[], folders?: string[], links?: string[]}} */ b) => [
    ...(b.files ?? []),
    ...(b.folders ?? []),
    ...(b.links ?? []),
  ];
  /** @param {(w: any, b: any) => any} change @param {(b: any) => object} [answer] */
  const route = (change, answer) => (/** @type {any} */ b) => {
    live.wire = change(live.wire, b);
    return ok(answer?.(b) ?? { done: all(b), refused: [] });
  };
  let made = 0;
  let madeLinks = 0;
  /** @param {string} id @param {"files" | "folders" | "links"} kind */
  const rename = (id, kind) => (/** @type {any} */ b) => {
    if (!live.wire?.[kind].some((/** @type {any} */ row) => row.id === id)) return refuse("not_found", 404);
    live.wire = E.renamed(live.wire, id, { name: E.fullName(live.wire, id, b.name) });
    return ok(kind === "folders" ? {} : live.wire[kind].find((/** @type {any} */ row) => row.id === id));
  };
  return {
    "POST /api/library/trash": route((w, b) => E.trashed(w, all(b), NOW, 30)),
    "POST /api/library/restore": route((w, b) => E.restored(w, all(b))),
    "POST /api/library/trash/delete": route(
      (w, b) => E.purged(w, b.all ? "all" : [...b.ids, ...b.folders, ...(b.links ?? [])]),
      () => ({ due: 1 }),
    ),
    "POST /api/library/move": (/** @type {any} */ b) => {
      const answer = { keep_both: "keep", replace: "replace", merge: "merge" }[
        /** @type {string} */ (b.onClash ?? "keep_both")
      ];
      const w = live.wire;
      const plan = E.plan(w, all(b), b.to, new Map(all(b).map((id) => [id, answer ?? "keep"])));
      live.wire = E.merged(E.moved(E.trashed(w, plan.replaced, NOW, 30), plan.moves), plan.merged, b.to);
      return ok({ done: all(b), refused: [], replaced: plan.replaced });
    },
    "POST /api/library/copy": route(
      (w, b) => E.copied(w, all(b), b.to, (/** @type {string} */ id) => `${id}c`),
      (b) => ({ done: all(b), refused: [], copies: all(b).map((id) => ({ id, copy: `${id}c` })) }),
    ),
    "POST /api/library/folders": (/** @type {any} */ b) => {
      const id = `nf${++made}`;
      const folder = { id, parentId: b.parentId, name: b.name, space: b.space ?? null, createdAt: NOW, updatedAt: NOW };
      live.wire = E.withFolder(live.wire, folder);
      return ok({ id });
    },
    // The server fetches what the site says before it answers; the gallery's site says nothing.
    "POST /api/library/links": (/** @type {any} */ b) => {
      const added = link(`nl${++madeLinks}`, new URL(b.url).hostname.replace(/^www\./, ""), b.url, 0, {});
      const placed = {
        ...added,
        ...(b.folderId ? { folderId: b.folderId } : {}),
        ...(b.space ? { space: b.space } : {}),
      };
      live.wire = E.withLink(live.wire, placed);
      return ok(placed);
    },
    ...Object.fromEntries(LINKS.map(([id]) => [`PATCH /api/library/links/${id}`, rename(id, "links")])),
    ...Object.fromEntries(
      ids.flatMap((id) => [
        [`PATCH /api/library/${id}`, rename(id, "files")],
        [`PATCH /api/library/folders/${id}`, rename(id, "folders")],
      ]),
    ),
  };
}

/**
 * `POST /api/library/<id>/preview`, the link a file's bytes are read through: a deck's pages are the three-page pack
 * repeated (bundle9), a picture or clip is media/<id>.<ext>, a text file is itself.
 * @param {string} id @param {string} name
 */
const mint = (id, name) => {
  const base = /\.(pptx|pdf)$/.test(name)
    ? "/dev/fixtures/bundle9"
    : /\.(md|txt|csv)$/.test(name)
      ? `/dev/fixtures/text/${encodeURIComponent(name)}`
      : `/dev/fixtures/media/${id}.${name.split(".").pop()}`;
  return [`POST /api/library/${id}/preview`, () => ok({ base, exp: Date.now() + 5 * 60_000 })];
};
/** Every item a state's library may hold, and the folders New Folder makes (nf1 on), so a rename reaches each. */
const ITEM_IDS = [
  ...[...SEED, ...TRASHED, ...DEEPER].map(([id]) => id),
  ...["deep5", "x1", "x2", "x3", "t3"],
  ...[1, 2, 3].map((n) => `nf${n}`),
];
const MINTS = Object.fromEntries(
  [...SEED, ...TRASHED, ONE_SLIDE, HUNDRED, ["deep5", "Old Lecture.pptx"]].map(([id, name]) => mint(id, name)),
);

/** A member's library behind the page that chooses from it (/a): its own routes, and the pairing's list of the same files. */
/** @param {() => any} [own] the library it starts from, the page's own files in it too */
export function chosenFrom(own = tree) {
  /** @type {{wire: any}} */
  const live = { wire: null };
  const wire = () => (live.wire ??= own());
  return {
    ...MINTS,
    ...writeRoutes(live, [
      ...new Set([...ITEM_IDS, ...[...own().files, ...own().folders, ...own().links].map((r) => r.id)]),
    ]),
    "PUT /api/me/prefs": (/** @type {any} */ patch) => {
      live.wire = { ...wire(), prefs: { ...wire().prefs, ...patch } };
      return ok({ prefs: patch });
    },
    "GET /api/library/tree": () => ok(wire()),
    "GET /api/me": () => ok({ source: "library", signedIn: true }),
    "GET /api/files": () =>
      ok({
        items: [
          ...wire()
            .files.filter(
              (/** @type {any} */ f) => f.derived?.state !== "failed" && f.status === "ready" && isFormat(f.ext),
            )
            .map((/** @type {any} */ f) => ({
              kind: "file",
              id: `${f.id}:1`,
              name: f.name,
              type: f.ext,
              size: f.bytes,
              modifiedAt: f.updatedAt,
              folderId: f.folderId,
              show: "image",
              derived: null,
            })),
          ...wire().links.map((/** @type {any} */ l) => ({ kind: "link", id: l.id, url: l.url, title: l.name })),
        ],
        folders: wire().folders.map((/** @type {any} */ f) => ({ id: f.id, parentId: f.parentId, name: f.name })),
        modules: "on",
        preselected: (wire().prefs.preselected ?? []).map((/** @type {string} */ id) => `${id}:1`),
      }),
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
  ["clash-public", "Name Clash, Public File"],
  ["clash-folder", "Folder Clash, Merge"],
  ["clash-folder-same", "Folder Clash, Replace"],
  ["undo", "Undo Toast"],
  ["toasts", "Toasts: Tones"],
  ["toasts-info", "Toasts: Plain and Undo"],
  ["toasts-all", "Toasts: All"],
  ["deep", "Deep Folder (Path Fits)"],
  ["deepest", "Deepest Folder (Path Folds)"],
  ["converting", "Preparing"],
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
  ["picked-image", "One picture selected", "list", null, null],
  ["picked-video", "One video selected", "list", null, null],
  ["picked-folder", "One folder selected", "list", null, null],
  ["picked-link", "A YouTube link selected", "list", null, null],
  ["recents-selected", "Recents, one selected", "recents", null, "selected"],
  ["deepest-selected", "Deepest folder, one selected", "deepest", null, "selected"],
  ["info", "A file's details", "list", null, null],
  ["info-failed", "A failed file's details", "failed", null, null],
  ["long", "A long list", "list", null, "long"],
  ["short", "A short window", "list", [1280, 480], null],
  ["large-portrait", "Large view, a portrait picture", "large", null, "portrait"],
  ["large-wide", "Large view, a wide picture", "large", null, "wide"],
  ["large-one", "Large view, a deck of one slide", "large", null, "one"],
  ["large-hundred", "Large view, a deck of a hundred slides", "large", null, "hundred"],
  ["large-doc", "Large view, a document's pages", "large", null, "doc"],
  ["large-film", "Large view, a film", "large", null, "film"],
  ["large-text", "Large view, a text file", "large", null, "text"],
  ["large-module", "Large view, a module", "large", null, "module"],
  ["large-present", "Large view, presenting a picture", "large", null, "present"],
  ["large-text-present", "Large view, presenting a text file", "large", null, "text-present"],
  ["public", "Public pages are on", "list", null, null],
  ["columns-menu", "Columns menu on a column's heading", "list", null, null],
  ["columns-menu-all", "Columns menu off a column", "list", null, null],
  ["new-module", "New Module: the kinds", "list", null, null],
  ["new-module-kind", "New Module: a kind's own presets", "list", null, null],
  ["full", "Folders open, a deck without its fonts selected", "open", null, null],
  ["clash-all", "A file and a folder clash", "clash-many", null, null],
];

const [ROW_P1, PIC, GO_RECENTS, GO_TRASH] = [
  '[data-id="p1"]',
  '[data-act="pic"]',
  { click: '#side [data-arg="recents"]' },
  { click: '#side [data-arg="trash"]' },
];
const PRESENT = '.fm-large [data-act="present"]';
/** The large view of an item, asked once the dock is in: a tap on a row sooner reaches no command. @param {string} id */
const large = (id) => ({ act: "large", arg: id });
/** A row selected where a phone's tap would open it, as the mockup's modes set it. @param {...string} ids */
const sel = (...ids) => ({ sel: ids });
/** Week 4, its empty Photos and Archive opened in place. */
const OPEN = ["w4", "w4p", "ar"].map((id) => ({ click: `[data-id="${id}"] ${PIC}` }));
/** The selection moved into Archive, as a drop of it there does. */
const moveToArchive = (/** @type {string[]} */ ids) => [sel(...ids), { act: "move-to", arg: "ar" }];
/** The name field in its row, or the phone's dialog. */
const NAME_FIELD = "input.fm-rename, .fm-dialog .fm-field";

/** The mockup's upload demo: a deck, a JPEG, a HEIC, a PDF and a spreadsheet, as [name, bytes]. @type {[string, number][]} */
const UPLOADED = [
  ["Lecture 6 - Growth.pptx", 16 * 1024 * KIB],
  ["Campus Map.jpg", Math.round(2.2 * 1024 * KIB)],
  ["Whiteboard.heic", Math.round(3.1 * 1024 * KIB)],
  ["Reading Pack.pdf", 6 * 1024 * KIB],
  ["Marks.xlsx", Math.round(0.4 * 1024 * KIB)],
];

/** The modes the port draws, with what each answers and does: another tree, a read that never finishes, the taps that reach it. */
const PORTED =
  /** @type {Record<string, {tree?: () => object, hang?: boolean, steps?: object[], search?: string, api?: Record<string, (body: any, query: URLSearchParams) => any>, parts?: "ok" | "hang"}>} */ ({
    list: {},
    converting: { steps: [sel("p3")] },
    failed: { steps: [sel("p4")] },
    // The mockup's one file of each pace, pasted onto the page; their bytes never finish, so the rows stay uploading.
    upload: { steps: [{ paste: UPLOADED }], api: uploadRoutes(UPLOADED.length), parts: "hang" },
    open: { steps: OPEN },
    full: { steps: [...OPEN, sel("p1")] },
    empty: { tree: emptyTree },
    public: { tree: () => ({ ...tree(), switches: { ...tree().switches, public: "on" } }) },
    "new-module": { steps: [{ act: "new-module" }] },
    // The fifth row is Clock, a kind with presets of its own.
    "new-module-kind": {
      steps: [{ act: "new-module" }, { click: ":is(.fm-menu, .sheet-menu) .menu-item:nth-of-type(5)" }],
    },
    // Drafts holds nothing: the folder's one Add Files row.
    "empty-folder": { search: "f=dr" },
    trash: { steps: [GO_TRASH] },
    // A trashed row ticked, as a tap on its picture does.
    "trash-selected": { steps: [GO_TRASH, { click: `[data-id="t1"] ${PIC}` }] },
    loading: { hang: true },
    recents: { steps: [GO_RECENTS] },
    // The address names the folder (`?f=`), as a link to it does.
    deep: { search: "f=ar2" },
    deepest: { tree: deepestTree, search: "f=deep4" },
    selected: { steps: [sel("p1")] },
    // A tap on the row: a desktop selects it, the phone opens it in the large view.
    "picked-image": { steps: [{ act: "row", arg: "i1" }] },
    "picked-video": { steps: [{ act: "row", arg: "v1" }] },
    "picked-folder": { steps: [sel("ar")] },
    // The stored picture with Play over it (LINKS: the fixture picture stands in for the site's).
    "picked-link": { steps: [sel("l3")] },
    // The phone's sheet; the pane where there is one.
    info: { steps: [{ act: "info", arg: "p1" }] },
    "info-failed": { steps: [{ act: "info", arg: "p4" }] },
    ticked: { steps: [{ click: `${ROW_P1} ${PIC}` }] },
    multi: { steps: ["p2", "i1", "i2"].map((id) => ({ click: `[data-id="${id}"] ${PIC}` })) },
    // A row, then select mode (the phone's Select button, which a wide window has none of).
    select: { steps: [sel("i1"), { act: "select" }] },
    search: { steps: [{ type: ["#side [data-q]", "lecture"] }] },
    // The row's menu opens where a right-click 260 px along its foot would (the phone has no pointer: its long press opens it).
    menu: { steps: [sel("p1"), { contextmenu: [ROW_P1, 260, -10] }] },
    keys: { steps: [{ act: "help" }] },
    link: { steps: [{ act: "add-link" }] },
    // The header's menu opens where a right-click a little under a heading would.
    "columns-menu": { steps: [{ contextmenu: ['.fm-head [data-c="size"] .fm-hl', 4, 4] }] },
    "columns-menu-all": { steps: [{ contextmenu: [".fm-head-name", 10, 4] }] },
    // Moves into Archive, as a drop of the selection there does: each name Archive already holds asks first.
    dialog: { steps: moveToArchive(["p1"]) },
    "clash-many": { tree: clashManyTree, steps: moveToArchive(["p1", "p2"]) },
    "clash-public": { tree: clashPublicTree, steps: moveToArchive(["p1", "p2"]) },
    "clash-folder": { tree: clashFolderTree, steps: moveToArchive(["x2"]) },
    "clash-folder-same": { tree: clashFolderSameTree, steps: moveToArchive(["x2"]) },
    // The file is asked about first, then the folder.
    "clash-all": { tree: clashFolderTree, steps: moveToArchive(["p1", "x2"]) },
    // Two pictures, Move, then into Archive (the move's own region has to be in first): the move bar waits there with Move Here.
    move: {
      steps: [
        { ...sel("i1", "i2"), act: "move" },
        { wait: ".fm-row.is-moving", click: '[data-id="ar"]' },
      ],
    },
    undo: { steps: [{ act: "trash", arg: "o1" }] },
    toasts: { steps: [{ toasts: "tones" }] },
    "toasts-info": { steps: [{ toasts: "info" }] },
    "toasts-all": { steps: [{ toasts: "all" }] },
    rename: { steps: [{ ...sel("p1"), act: "rename", arg: "p1" }] },
    // A Windows device name, saved: the field (or the phone's dialog) stays, ringed, with the reason in a toast.
    "rename-refused": {
      steps: [
        { ...sel("p1"), act: "rename", arg: "p1" },
        { type: [NAME_FIELD, "CON.pptx"] },
        { key: [NAME_FIELD, "Enter"] },
      ],
    },
    "recents-selected": { steps: [GO_RECENTS, sel("p1")] },
    "deepest-selected": { tree: deepestSelectedTree, search: "f=deep4", steps: [sel("deep5")] },
    // The large view opens as Space does on a selected row (a tap on the phone, which opens it at once).
    large: { steps: [{ ...sel("p1"), ...large("p1") }] },
    "large-portrait": { steps: [large("i1")] },
    "large-wide": { steps: [large("i2")] },
    "large-one": { tree: oneSlideTree, steps: [large("s1")] },
    "large-hundred": { tree: hundredTree, steps: [large("h1")] },
    "large-doc": { steps: [large("d1")] },
    "large-module": { tree: moduleTree, api: GAME_ROUTES, steps: [large("g1")] },
    "large-film": { steps: [large("v1")] },
    "large-text": { steps: [{ click: `[data-id="w4"] ${PIC}` }, large("w4m")] },
    // Presenting by its command's button: a script's click is no user gesture, so full screen is refused and the layout alone shows.
    "large-present": { steps: [large("p1"), { click: PRESENT }] },
    "large-text-present": { steps: [{ click: `[data-id="w4"] ${PIC}` }, large("w4m"), { click: PRESENT }] },
    "wide-side": { steps: [{ style: ["#app", "--side-w", "340px"] }] },
    "wide-pane": { steps: [sel("p1"), { style: ["#app", "--pane-w", "520px"] }] },
    // Every folder open down to Spring Term: more rows than the window holds.
    long: { steps: ["w4", "w4p", "ar", "ar1", "ar2"].map((row) => ({ click: `[data-id="${row}"] ${PIC}` })) },
    short: {},
  });

/** @type {(id: string, title: string, mode: string, size: [number, number] | null, content: string | null, own: () => any, page: Record<string, any>) => object} */
const state = (id, title, mode, size, content, own, page) => {
  const ported = PORTED[id];
  const make = ported?.tree ?? own;
  /** What the tree route answers: made on the first read, then changed by each write. @type {{wire: any}} */
  const live = { wire: null };
  return {
    id: `l-${id}`,
    group: "Library",
    title: `Library: ${title}`,
    surface: "library",
    search: [`mode=${mode}`, ported?.search].filter(Boolean).join("&"),
    mode,
    size,
    content,
    clock: NOW,
    ...(ported ? {} : { missing: true }),
    api: {
      ...page,
      ...MINTS,
      ...writeRoutes(live, ITEM_IDS),
      // The account's saved preferences take every change, so a drag of a column or a pin stays where it was dropped.
      "PUT /api/me/prefs": (/** @type {any} */ patch) => ok({ prefs: patch }),
      "GET /api/library/tree": () => {
        if (ported?.hang) return HANG;
        live.wire ??= make();
        return ok(live.wire, { ETag: '"gallery-tree"' });
      },
      ...ported?.api,
    },
    ...(ported?.parts ? { parts: ported.parts } : {}),
    frames: () => [],
    steps: ported?.steps ?? [],
  };
};

/** @param {() => any} own the library the plain states start from @param {Record<string, any>} page the routes of Your Page in it */
export const filesStates = (own, page) => [
  ...MODES.map(([mode, title]) => state(mode, title, mode, null, null, own, page)),
  ...EXTRAS.map(([id, title, mode, size, content]) => state(id, title, mode, size, content, own, page)),
];
