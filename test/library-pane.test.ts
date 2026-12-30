// What the pane, the information sheet and the large view read of an item, the parts that hold logic: what a file shows as,
// whether it opens large or saves, the rows of its information, and when a box's face has its size (the pane holds the old
// face and size until then). No page: a box's face is a stub. Project `node`.
import { describe, expect, it, vi } from "vitest";
import { W } from "../public/js/core/copy-library-writes.js";
import { infoRows } from "../public/js/library/info.js";
import { downloadable, sourceOf, viewable } from "../public/js/library/source.js";
import { build, fileItem, type Item } from "../public/js/library/tree.js";
import { clock } from "../public/js/shared/duration.js";
import { FORMATS } from "../src/worker/seams/guest-drop/formats.ts";
import { file, folder, NOW, wire } from "./library-fixtures.ts";

// core/ui.js listens on the window as it loads; the modules are loaded by a built path (the test types have no DOM).
vi.stubGlobal("addEventListener", () => {});
const load = (name: string) => import(/* @vite-ignore */ `${import.meta.dirname}/../public/js/library/${name}.js`);
const { ACCEPT, GUEST_ACCEPT, PHONE_ACCEPT, fileProblem, kindOf, mediaOf } = await load("../core/drop");
const { groupByFolder, refusedToast, screen, walk } = await load("preflight");
const { boxMedia, settled } = await load("media");
const { setLinkSource } = await load("links");
const { rowId, serverOwns, serviceToasts, upItem, withRows } = await load("upload");
const { failLine } = await load("detail");
const { supportLink } = await load("fix");

const tree = build(
  wire({
    folders: [folder("wk", "Week 4"), folder("sub", "Photos", "wk")],
    files: [
      file("deck", "Lecture.pptx", {
        kind: "deck",
        bytes: 3 * 1024 * 1024,
        folderId: "wk",
        derived: { state: "ready", pages: 3 },
      }),
      file("deck2", "Other.pptx", { kind: "deck", folderId: "wk", derived: { state: "ready", pages: 1 } }),
      file("bare", "Unconverted.pptx", { kind: "deck" }),
      file("md", "Plan.md", { folderId: "wk" }),
      file("pic", "Photo.jpg", { kind: "image" }),
      file("film", "Clip.mp4", {
        kind: "video",
        derived: {
          state: "ready",
          info: { w: 1920, h: 1080, durationMs: 72_000, codec: "H.264", fps: 29.97, audio: "AAC, stereo, 48 kHz" },
        },
      }),
      file("heic", "Phone.heic", {
        kind: "image",
        derived: {
          state: "ready",
          info: {
            w: 3024,
            h: 4032,
            taken: "2026-11-24T14:41:05",
            camera: "Apple iPhone 15 Pro",
            lens: "Back Camera",
            fnum: 1.8,
            shutter: "1/120",
            iso: 64,
            software: "iOS 18.1",
            colorSpace: "RGB",
            profile: "Display P3",
          },
        },
      }),
      file("webm", "Interview.webm", { kind: "video" }),
      file("bad", "Broken.pptx", { kind: "deck", derived: { state: "failed" } }),
      file("up", "Going.pdf", { status: "checking" }),
    ],
  }),
  NOW,
);
const get = (id: string) => tree.byId.get(id) as Item;

describe("what a file shows as", () => {
  it("shows a converted deck as its pages, read from the rendition", () => {
    expect(sourceOf(get("deck"))).toEqual({ show: "pages", asset: "bundle", rels: [] });
  });

  it("shows text as itself, read from the original", () => {
    expect(sourceOf(get("md"))).toEqual({ show: "text", asset: "original", rels: [""] });
  });

  it("shows a picture or a film a browser plays as itself", () => {
    expect(sourceOf(get("pic"))).toEqual({ show: "image", asset: "bundle", rels: ["i/1920.jpg"] });
    expect(sourceOf(get("film"))).toEqual({ show: "video", asset: "original", rels: [""] });
  });

  it("asks for the 3840 rendition only on a 4K screen and for a picture known to be wider than 1920", () => {
    const wide = { ...get("pic"), info: { w: 4032, h: 3024 } } as Item;
    const narrow = { ...get("pic"), info: { w: 1600, h: 900 } } as Item;
    const rels = (it: Item) => sourceOf(it).rels;
    vi.stubGlobal("screen", { width: 1920 });
    vi.stubGlobal("devicePixelRatio", 2);
    expect(rels(wide)).toEqual(["i/3840.jpg", "i/1920.jpg"]);
    expect(rels(narrow)).toEqual(["i/1920.jpg"]);
    expect(rels({ ...wide, info: null } as Item)).toEqual(["i/1920.jpg"]);
    vi.stubGlobal("devicePixelRatio", 1);
    expect(rels(wide)).toEqual(["i/1920.jpg"]);
    vi.stubGlobal("screen", undefined);
    vi.stubGlobal("devicePixelRatio", undefined);
  });

  it("shows one it does not from its rendition, a film from its smallest first", () => {
    expect(sourceOf(get("heic"))).toEqual({ show: "image", asset: "bundle", rels: ["i/1920.jpg"] });
    expect(sourceOf(get("webm"))).toEqual({ show: "video", asset: "bundle", rels: ["m/0.mp4", "m/720.mp4"] });
  });

  it("shows nothing for a folder, a deck with no pages yet, or a failed file", () => {
    for (const id of ["wk", "bare", "bad"]) expect(sourceOf(get(id)).show).toBe("none");
  });

  it("opens large only what it shows", () => {
    expect(viewable(get("deck"))).toBe(true);
    expect(viewable(get("bare"))).toBe(false);
    expect(viewable(get("wk"))).toBe(false);
  });

  it("saves every file but one still uploading, and no folder", () => {
    expect(downloadable(get("deck"))).toBe(true);
    expect(downloadable(get("bad"))).toBe(true);
    expect(downloadable(get("up"))).toBe(false);
    expect(downloadable(get("wk"))).toBe(false);
  });
});

describe("the one duration clock", () => {
  it("pads the seconds, adds hours only when there are some, and is never negative", () => {
    expect(clock(0)).toBe("0:00");
    expect(clock(65)).toBe("1:05");
    expect(clock(3723)).toBe("1:02:03");
    expect(clock(-5)).toBe("0:00");
  });
});

describe("the information rows", () => {
  const rows = (id: string) => new Map(infoRows(tree, get(id), NOW));

  it("names a folder's items and what they are, and its weight is everything below it", () => {
    const r = rows("wk");
    expect(r.get("Kind")).toBe("Folder");
    expect(r.get("Items")).toBe("4");
    expect(r.get("Contents")).toBe("2 Decks, 1 Folder, 1 Document");
    expect(r.get("Where")).toBe("All Files");
  });

  it("says where a file is, by its folder", () => {
    expect(rows("deck").get("Where")).toBe("Week 4");
    expect(rows("pic").get("Where")).toBe("All Files");
  });

  it("counts a deck's slides and a document's pages, and leaves a row with nothing to say out", () => {
    expect(rows("deck").get("Slides")).toBe("3");
    expect(rows("deck").has("Pages")).toBe(false);
    expect(rows("bare").has("Slides")).toBe(false);
  });

  // What an item tells, as label and value in the order the rows run.
  it.each([
    [
      "a picture's size, moment taken (as the camera wrote it), camera and lens",
      "heic",
      [
        ["Dimensions", "3024 x 4032 (12 MP)"],
        ["Date Taken", "Nov 24, 2026 at 14:41"],
        ["Camera", "Apple iPhone 15 Pro"],
        ["Lens", "Back Camera"],
      ],
    ],
    [
      "a picture's exposure, editor and colour in the oracle's order",
      "heic",
      [
        ["Exposure", "f/1.8, 1/120 s, ISO 64"],
        ["Edited With", "iOS 18.1"],
        ["Color Space", "RGB"],
        ["Color Profile", "Display P3"],
      ],
    ],
    [
      "a video's length and size, without megapixels",
      "film",
      [
        ["Duration", "1:12"],
        ["Dimensions", "1920 x 1080"],
        ["Video Codec", "H.264"],
        ["Frame Rate", "29.97 fps"],
        ["Audio", "AAC, stereo, 48 kHz"],
      ],
    ],
  ] as [string, string, [string, string][]][])("tells %s", (_what, id, told) => {
    const r = rows(id);
    expect(told.map(([label]) => r.get(label))).toEqual(told.map(([, value]) => value));
    const keys = [...r.keys()];
    expect(keys.slice(keys.indexOf(told[0]?.[0] ?? ""), keys.indexOf(told[0]?.[0] ?? "") + told.length)).toEqual(
      told.map(([label]) => label),
    );
  });

  it("tells a partial exposure as far as it goes, and a file nothing was read from has none of these", () => {
    const some = build(
      wire({ files: [file("x", "A.jpg", { kind: "image", derived: { state: "ready", info: { iso: 200 } } })] }),
      NOW,
    );
    expect(new Map(infoRows(some, some.byId.get("x") as Item, NOW)).get("Exposure")).toBe("ISO 200");
    for (const label of ["Duration", "Dimensions", "Date Taken", "Camera", "Lens", "Exposure", "Edited With"])
      expect(rows("pic").has(label)).toBe(false);
  });

  it("leaves out a moment that is not one", () => {
    const odd = build(
      wire({ files: [file("x", "A.jpg", { derived: { state: "ready", info: { taken: "not a date" } } })] }),
      NOW,
    );
    expect(new Map(infoRows(odd, odd.byId.get("x") as Item, NOW)).has("Date Taken")).toBe(false);
  });

  it("tells when a file was made", () => {
    expect(rows("deck").get("Created")).toMatch(/^Today, /);
  });

  it("says Never for a deck, picture or video not yet presented", () => {
    for (const id of ["deck", "pic", "film"]) expect(rows(id).get("Last Presented")).toBe("Never");
  });

  it("has no Last Presented for what is never put on a screen", () => {
    expect(rows("md").has("Last Presented")).toBe(false);
  });
});

describe("when a box's face has its size", () => {
  type Face = Record<string, unknown> & { fire: (type: string, target?: unknown) => void };
  const face = (localName: string, over: Record<string, unknown> = {}): Face => {
    const on: [string, (e: { target: unknown }) => void][] = [];
    return {
      localName,
      matches: (s: string) => s === ".loader" && localName === "div",
      networkState: 2,
      addEventListener: (type: string, f: (e: { target: unknown }) => void) => on.push([type, f]),
      fire: (type: string, target?: unknown) => {
        for (const [t, f] of on) if (t === type) f({ target });
      },
      ...over,
    };
  };
  const boxOf = (first: Face, ar = "") => {
    const box = { firstElementChild: first, style: { getPropertyValue: () => ar } };
    first.parentElement = box;
    return box;
  };
  const mutated: (() => void)[] = [];
  vi.stubGlobal(
    "MutationObserver",
    class {
      constructor(f: () => void) {
        mutated.push(f);
      }
      observe() {}
      disconnect() {}
    },
  );
  vi.stubGlobal("HTMLMediaElement", { NETWORK_NO_SOURCE: 3 });
  const isSettled = async (p: Promise<void>) => {
    let done = false;
    void p.then(() => {
      done = true;
    });
    await new Promise((r) => setTimeout(r, 0));
    return done;
  };

  it("waits while a page's loader stands in, and settles once the page is drawn in its place", async () => {
    const loader = face("div");
    const box = boxOf(loader);
    const p = settled(box);
    expect(await isSettled(p)).toBe(false);
    box.firstElementChild = face("canvas");
    loader.parentElement = null;
    for (const f of mutated) f();
    expect(await isSettled(p)).toBe(true);
  });

  it("settles a video whose every source fails on the last source's error, which never reaches the video", async () => {
    const [first, last] = [{}, {}];
    const video = face("video", { lastElementChild: last });
    const p = settled(boxOf(video));
    video.fire("error", first);
    expect(await isSettled(p)).toBe(false);
    video.fire("error", last);
    expect(await isSettled(p)).toBe(true);
  });

  it("waits for a picture's shape on the box, which a cached picture's `complete` runs ahead of", async () => {
    const img = face("img", { complete: true });
    const p = settled(boxOf(img));
    expect(await isSettled(p)).toBe(false);
    img.fire("load");
    expect(await isSettled(p)).toBe(true);
    expect(await isSettled(settled(boxOf(face("img"), "1.5")))).toBe(true);
  });
});

describe("a box whose link does not come", () => {
  // The phone's chooser has no links: asking again at every redraw froze its page.
  it("shows the file's tile, and a redraw does not ask again", async () => {
    const node = () => ({
      cls: "",
      append() {},
      setAttribute(name: string, value: string) {
        if (name === "class") this.cls = value;
      },
    });
    vi.stubGlobal("document", { createElement: node, createElementNS: node });
    const mint = vi.fn(() => Promise.resolve(null));
    setLinkSource(mint);
    let drawn: ReturnType<typeof node>[] = [];
    let draws = 0;
    // The limit ends the loop this test is about.
    const repaint = () => {
      if (++draws <= 20) drawn = boxMedia(get("pic"), { repaint });
    };
    repaint();
    await new Promise((r) => setTimeout(r, 0));
    expect([draws, mint.mock.calls.length]).toEqual([2, 1]);
    expect(drawn[0]?.cls).toContain("fm-big");
  });
});

const dropped = (name: string, size = 1) => new File([new Uint8Array(size)], name);
// biome-ignore lint/suspicious/noExplicitAny: the browser's entry type is structural
type Entry = any;
const fileEntry = (name: string): Entry => ({ isFile: true, name, file: (ok: (f: File) => void) => ok(dropped(name)) });
/** A folder whose reader gives one batch per call and then nothing, as a browser's does (about 100 a call). */
const dirEntry = (name: string, ...batches: Entry[][]): Entry => ({
  isDirectory: true,
  name,
  createReader() {
    let call = 0;
    return { readEntries: (ok: (e: Entry[]) => void) => ok(batches[call++] ?? []) };
  },
});

it("UP-14 a dropped folder's reader is read until empty, through nested folders, leaving dot files out", async () => {
  const tree = dirEntry(
    "folder",
    [fileEntry("a.pdf"), fileEntry(".DS_Store")],
    [dirEntry("folder", [fileEntry("b.pptx")]), fileEntry("c.png")],
    [fileEntry("d.mp4")],
  );
  const names = (await walk([tree, dropped("loose.pdf")])).map((f: { name: string }) => f.name);
  expect(names).toEqual(["a.pdf", "b.pptx", "c.png", "d.mp4", "loose.pdf"]);
});

describe("LIB-02 the quota is checked before any byte leaves", () => {
  const room = { accept: ".pdf,.pptx,.mp4", free: 100, maxFileBytes: 60 };

  it("hands out the space left in order: the files that fit go, the rest are refused", () => {
    const { take, refused } = screen(
      [dropped("a.pdf", 50), dropped("b.pdf", 40), dropped("c.pdf", 30), dropped("d.pdf", 10)],
      room,
    );
    expect(take.map((f: { name: string }) => f.name)).toEqual(["a.pdf", "b.pdf", "d.pdf"]);
    expect(refused).toEqual([{ name: "c.pdf", code: "quota_exceeded" }]);
  });

  it.each([
    ["a type bloop does not take", dropped("run.exe", 1), "bad_type"],
    ["a file over the size cap", dropped("big.mp4", 61), "too_large"],
    ["the extension in any case", dropped("LOUD.PDF", 1), ""],
    ["a type in the table that the picker's list leaves out", dropped("memo.docx", 1), "bad_type"],
    ["a file with nothing in it", dropped("blank.pdf", 0), "empty"],
  ])("%s", (_name, f, code) => {
    expect(screen([f], room).refused.map((r: { code: string }) => r.code)).toEqual(code ? [code] : []);
  });
});

describe("DROP-02 the phone refuses what the format table does not name, before it sends", () => {
  // The name and size the phone is given, then the problem it finds, what the phone takes it for, and its media.
  it.each([
    ["a type the table has, beyond the picker's old six", "memo.docx", 5, null, "file", null],
    ["a type no table has", "run.exe", 5, "type", null, null],
    ["a name with no extension", "README", 5, "type", null, null],
    ["an empty file", "a.pdf", 0, "empty", "file", null],
    ["a file over the cap", "a.pdf", 101, "large", "file", null],
    ["a file at the cap", "a.pdf", 100, null, "file", null],
    ["a HEIC still, which the phone turns into a JPEG", "IMG_1.HEIC", 5, null, "photo", "image"],
    ["a JPEG", "a.jpeg", 5, null, "photo", "image"],
    ["a film, in any case", "a.MOV", 5, null, "video", "video"],
    ["a deck", "a.pptx", 5, null, "file", null],
  ] as [string, string, number, string | null, string | null, string | null][])(
    "DROP-02 %s is refused or taken whole: the problem, the kind and the media of its name",
    (_what, name, size, why, kind, media) => {
      expect([fileProblem({ name, size }, { maxBytes: 100 }), kindOf(name), mediaOf(name)]).toEqual([why, kind, media]);
    },
  );
});

describe("FX-2 a dropped or picked folder keeps its shape under the open folder, within the depth cap", () => {
  const named = (relative: string) =>
    Object.defineProperty(dropped(relative.split("/").at(-1) ?? ""), "webkitRelativePath", { value: relative });
  const shaped = async (sources: unknown[], room: number) =>
    [...groupByFolder(await walk(sources), room)].map(([key, files]) => [
      key,
      files.map((f: { name: string }) => f.name),
    ]);
  const picked = () => [named("Top/sub/a.pdf"), named("Top/b.pdf"), dropped("loose.pdf")];

  it.each([
    [8, { "Top/sub": ["a.pdf"], Top: ["b.pdf"], "": ["loose.pdf"] }],
    [1, { Top: ["a.pdf", "b.pdf"], "": ["loose.pdf"] }],
    [0, { "": ["a.pdf", "b.pdf", "loose.pdf"] }],
  ])("picked files with paths, room %s", async (room, expected) => {
    expect(await shaped(picked(), room)).toEqual(Object.entries(expected));
  });

  it("a dropped folder gives the same paths as a picked one", async () => {
    const tree = dirEntry("Top", [fileEntry("a.pdf"), dirEntry("sub", [fileEntry("b.pdf")])]);
    expect(await shaped([tree], 8)).toEqual([
      ["Top", ["a.pdf"]],
      ["Top/sub", ["b.pdf"]],
    ]);
  });
});

it("UP-15 what is not added is told once: one file keeps its own toast, several make one counted toast", () => {
  const one = refusedToast([{ name: "run.exe", code: "bad_type" }], 500);
  expect(one).toMatchObject({ title: "Unsupported File Type", body: "run.exe", tone: "error" });
  const refused = [
    { name: "a.zip", code: "bad_type" },
    { name: "b.exe", code: "bad_type" },
    { name: "c.pptx", code: "quota_exceeded" },
  ];
  const many = refusedToast(refused, 500);
  // The count is the title and there is no line; each name and reason stays in the label for a screen reader.
  expect(many.title).toBe("3 Not Added");
  expect(many.body).toBe("");
  expect(many.label).toContain("a.zip, b.exe, c.pptx");
  expect(many.label).toContain("Unsupported File Type, Not Enough Space");
});

// Break: a type is added to the table and one of the pickers greys it out.
it("the pickers offer every format the validators know, the phone's all but HEIC, a guest's what needs no conversion", () => {
  const known = Object.keys(FORMATS).map((t) => `.${t}`);
  expect(ACCEPT.split(",")).toEqual(known);
  expect(PHONE_ACCEPT.split(",")).toEqual(known.filter((t) => t !== ".heic" && t !== ".heif"));
  expect(GUEST_ACCEPT.split(",").sort()).toEqual([".gif", ".jpeg", ".jpg", ".mov", ".mp4", ".pdf", ".png", ".webp"]);
});

it("a JPEG with no rendition yet shows its original", () => {
  const item = fileItem(file("f1", "Photo.jpg", { kind: "image", derived: { state: "none" } }) as never, 0);
  expect(item.status).toBe("ready");
  expect(sourceOf(item).asset).toBe("original");
});

describe("upload rows", () => {
  const row = (id: string, paused = false) =>
    upItem({ id, name: "Lecture 5.pptx", bytes: 50, parent: null, at: 1, paused });
  const served = () =>
    fileItem(file("f1", "Lecture 5.pptx", { kind: "image", derived: { state: "none" } }) as never, 0);
  /** A library of these items, as the upload rows are merged into it. */
  const listOf = (items: object[]) => {
    const all = items as { id: string; parent: string | null }[];
    return { all, kids: new Map([[null, all]]), trash: [], byId: new Map(all.map((i) => [i.id, i])) } as never;
  };

  it("a row is keyed by the server's file id once the create answered, else the engine's own", () => {
    expect([rowId({ id: 3 } as never), rowId({ id: 3, fileId: "f9" } as never)]).toEqual(["up:3", "f9"]);
  });

  it("the library's own row for an id replaces the local one: no second row", () => {
    const server = served();
    const merged = withRows(listOf([server]), [row("f1"), row("up:2")]);
    expect(merged.all.map((i: { id: string }) => i.id)).toEqual(["f1", "up:2"]);
    expect(merged.byId.get("f1")).toBe(server);
  });

  it("a paused row the library also lists is the library's row, still paused, in the list and its folder", () => {
    const server = served();
    const merged = withRows(listOf([server]), [row("f1", true)]);
    expect(merged.all).toHaveLength(1);
    // Only a row no longer waiting for its file is handed to the library for good.
    expect([serverOwns(row("f1"), listOf([server])), serverOwns(row("f1", true), listOf([server]))]).toEqual([
      true,
      false,
    ]);
    expect([merged.byId.get("f1")?.paused, merged.kids.get(null)?.[0]?.paused, merged.byId.get("f1")?.name]).toEqual([
      true,
      true,
      "Lecture 5.pptx",
    ]);
  });

  it("a Replace's newcomer takes the old file's place: the two never stand side by side", () => {
    const merged = withRows(listOf([served()]), [row("up:2")], new Set(["f1"]));
    expect([
      merged.all.map((i: { id: string }) => i.id),
      merged.kids.get(null)?.map((i: { id: string }) => i.id),
    ]).toEqual([["up:2"], ["up:2"]]);
  });

  it("a row whose folder the library does not hold lands at the top", () => {
    const inside = { ...row("up:2"), parent: "gone" };
    expect(withRows(listOf([]), [inside]).all[0]?.parent).toBeNull();
  });
});

describe("a failed file's card", () => {
  // The code the card reads, the line it shows, and the code support is told: the one the user was shown, or internal.
  it.each([
    ["password", "Protected by a password", "convert_password"],
    ["unsupported", "Can't present this type", "convert_unsupported"],
    ["start_failed", "Couldn't prepare it to present here", "convert_start_failed"],
    ["service_down", "Something went wrong at Bloop", "convert_internal"],
    ["", "Something went wrong at Bloop", "convert_internal"],
    ["weird", "Something went wrong at Bloop", "convert_internal"],
  ])(
    "code %s reads as its fix, a converter that failed to start as its own line, any other as ours",
    (code, line, told) => {
      const failed = fileItem(file("f1", "a.pptx", { derived: { state: "failed", code } }) as never, 0);
      expect(failLine(failed)).toContain(line);
      // Get Help's whole mail: its time line once threw, so the button did nothing.
      const mail = decodeURIComponent(supportLink(tree, failed, Date.UTC(2026, 0, 2, 3, 4)));
      expect(mail).toContain(`Error: ${told}\n`);
      expect(mail).toMatch(/Reported: \d+ Jan 2026, \d\d:\d\d \S+/);
    },
  );
});

describe("files the service refused are told once per kind", () => {
  const snap = (id: number, name: string, loaded: number) => ({ id, name, size: 10, loaded }) as never;
  it("sent in full: one counted Couldn't Prepare toast, Try Again asks again for every file", () => {
    const retried: number[] = [];
    const toasts = serviceToasts(
      [snap(1, "a.pdf", 10), snap(2, "b.pdf", 10), snap(3, "c.pdf", 10)],
      (f: { id: number }) => retried.push(f.id),
    );
    expect(toasts).toHaveLength(1);
    expect(toasts[0]).toMatchObject({ title: "Couldn't Prepare 3 Files", body: "", tone: "error" });
    toasts[0]?.action?.run();
    expect(retried).toEqual([1, 2, 3]);
  });
  it("one file is named; bytes not stored is a separate Couldn't Upload toast", () => {
    const toasts = serviceToasts([snap(1, "a.pdf", 10), snap(2, "b.pdf", 4)], () => {});
    expect(toasts.map((t: { title: string; body: string; named: boolean }) => [t.title, t.body, t.named])).toEqual([
      ["Couldn't Prepare", "a.pdf", true],
      ["Couldn't Upload", "b.pdf", true],
    ]);
  });
});

// A write's toast words: one item keeps its name as the line; several put the count in the title.
describe("the words of a write on items", () => {
  const three = ["a", "b", "c"];
  it.each([
    ["one item: the event is the title and its name the line", [W.movedToTrash, ["a.pdf"]], "Moved to Trash", "a.pdf"],
    ["one item moved: the folder is in the title", [W.moved, ["a.pdf"], "Archive"], "Moved to Archive", "a.pdf"],
    ["several: the count is in the title and there is no line", [W.deleted, three], "3 Items Deleted", ""],
    ["several copied: the count and the folder", [W.copied, three, "Archive"], "3 Items Copied to Archive", ""],
    [
      "several into a folder whose name would make a long title: the name is the line",
      [W.moved, three, "Quarterly Planning 2026"],
      "3 Items Moved",
      "Quarterly Planning 2026",
    ],
    [
      "one item into a long folder keeps the folder in the title",
      [W.merged, ["a"], "Quarterly Planning 2026", "into"],
      "Merged into Quarterly Planning 2026",
      undefined,
    ],
  ] as [string, Parameters<typeof W.said>, string, string | undefined][])("%s", (_what, args, title, body) => {
    expect(W.said(...args)).toMatchObject({ title, ...(body === undefined ? {} : { body }) });
  });

  it.each([
    [["not_found", "not_found"], "Moved or deleted elsewhere"],
    [["bad_request"], "Not allowed"],
    [["not_found", "bad_request"], ""],
    [[], ""],
  ])("what a refusal says is named only where every refusal agrees: %j says %j", (codes, said) => {
    expect(W.unchangedWhy(codes)).toBe(said);
  });
});
