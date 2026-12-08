// What the pane, the information sheet and the large view read of an item, the parts that hold logic: what a file shows as,
// whether it opens large or saves, the rows of its information, and when a box's face has its size (the pane holds the old
// face and size until then). No page: a box's face is a stub. Project `node`.
import { describe, expect, it, vi } from "vitest";
import { infoRows } from "../public/js/library/info.js";
import { downloadable, sourceOf, viewable } from "../public/js/library/source.js";
import { build, type Item } from "../public/js/library/tree.js";
import { clock } from "../public/js/shared/duration.js";

// core/ui.js listens on the window as it loads; the module is loaded by a built path (the test types have no DOM).
vi.stubGlobal("addEventListener", () => {});
const { settled } = await import(/* @vite-ignore */ `${import.meta.dirname}/../public/js/library/media.js`);

const NOW = Date.UTC(2026, 11, 2, 10, 40);
const HOUR = 3_600_000;

const wire = (id: string, name: string, extra: Record<string, unknown> = {}) => {
  const ext = name.split(".").pop() as string;
  return {
    id,
    name,
    ext,
    kind: "document",
    bytes: 2048,
    status: "ready",
    createdAt: NOW - 5 * HOUR,
    updatedAt: NOW - HOUR,
    selected: false,
    disabled: false,
    derived: { state: "ready" },
    ...extra,
  };
};

const tree = build(
  {
    folders: [
      { id: "wk", parentId: null, name: "Week 4", createdAt: NOW - 5 * HOUR, updatedAt: NOW - 2 * HOUR },
      { id: "sub", parentId: "wk", name: "Photos", createdAt: NOW - 5 * HOUR, updatedAt: NOW - 2 * HOUR },
    ],
    files: [
      wire("deck", "Lecture.pptx", {
        kind: "deck",
        bytes: 3 * 1024 * 1024,
        folderId: "wk",
        derived: { state: "ready", pages: 3 },
      }),
      wire("deck2", "Other.pptx", { kind: "deck", folderId: "wk", derived: { state: "ready", pages: 1 } }),
      wire("bare", "Unconverted.pptx", { kind: "deck" }),
      wire("md", "Plan.md", { folderId: "wk" }),
      wire("pic", "Photo.jpg", { kind: "image" }),
      wire("film", "Clip.mp4", {
        kind: "video",
        derived: {
          state: "ready",
          info: { w: 1920, h: 1080, durationMs: 72_000, codec: "H.264", fps: 29.97, audio: "AAC, stereo, 48 kHz" },
        },
      }),
      wire("heic", "Phone.heic", {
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
      wire("webm", "Interview.webm", { kind: "video" }),
      wire("bad", "Broken.pptx", { kind: "deck", derived: { state: "failed" } }),
      wire("up", "Going.pdf", { status: "checking" }),
    ],
    trash: { files: [], folders: [] },
  } as never,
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
    expect(r.get("Contents")).toBe("2 Presentations, 1 Folder, 1 Document");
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

  it("tells a picture's size, moment taken, camera and lens, the moment as the camera wrote it", () => {
    const r = rows("heic");
    expect(r.get("Dimensions")).toBe("3024 x 4032 (12 MP)");
    expect(r.get("Date Taken")).toBe("Nov 24, 2026 at 2:41 PM");
    expect(r.get("Camera")).toBe("Apple iPhone 15 Pro");
    expect(r.get("Lens")).toBe("Back Camera");
    expect([...r.keys()].slice(0, 5)).toEqual(["Kind", "Dimensions", "Date Taken", "Camera", "Lens"]);
  });

  it("tells a picture's exposure, editor and colour in the oracle's order, a partial exposure as far as it goes", () => {
    const r = rows("heic");
    expect(r.get("Exposure")).toBe("f/1.8, 1/120 s, ISO 64");
    expect(r.get("Edited With")).toBe("iOS 18.1");
    expect(r.get("Color Space")).toBe("RGB");
    expect(r.get("Color Profile")).toBe("Display P3");
    expect([...r.keys()].slice(5, 9)).toEqual(["Exposure", "Edited With", "Color Space", "Color Profile"]);
    const some = build(
      {
        folders: [],
        files: [wire("x", "A.jpg", { kind: "image", derived: { state: "ready", info: { iso: 200 } } })],
        trash: { files: [], folders: [] },
      } as never,
      NOW,
    );
    expect(new Map(infoRows(some, some.byId.get("x") as Item, NOW)).get("Exposure")).toBe("ISO 200");
  });

  it("tells a video's length and size, without megapixels, and a file nothing was read from has neither", () => {
    expect(rows("film").get("Duration")).toBe("1:12");
    expect(rows("film").get("Dimensions")).toBe("1920 x 1080");
    expect(rows("film").get("Video Codec")).toBe("H.264");
    expect(rows("film").get("Frame Rate")).toBe("29.97 fps");
    expect(rows("film").get("Audio")).toBe("AAC, stereo, 48 kHz");
    for (const label of ["Duration", "Dimensions", "Date Taken", "Camera", "Lens", "Exposure", "Edited With"])
      expect(rows("pic").has(label)).toBe(false);
  });

  it("leaves out a moment that is not one", () => {
    const odd = build(
      {
        folders: [],
        files: [wire("x", "A.jpg", { derived: { state: "ready", info: { taken: "not a date" } } })],
        trash: { files: [], folders: [] },
      } as never,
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
