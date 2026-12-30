// The phone's feed (public/js/phone/feed.js): what the file manager's tree builds from it, so the chooser lists the
// phone's files with no case of its own. Project `node`.
import { describe, expect, it } from "vitest";
import { fontsLine } from "../public/js/core/copy-fonts.js";
import { V } from "../public/js/core/copy-library-pane.js";
import { build } from "../public/js/library/tree.js";
import { feedOf, sentOf } from "../public/js/phone/feed.js";
import { HELD } from "../public/js/shared/errors.js";

const NOW = 1_000_000;
const demo = { mode: "demo", kind: "owner" } as const;
const live = { mode: "live", kind: "owner" } as const;

const photo = (id: string, name: string, folderId?: string) => ({
  kind: "file",
  id,
  name,
  type: "jpg",
  size: null,
  modifiedAt: 0,
  ...(folderId ? { folderId } : {}),
});
const entries = [
  { kind: "file", id: "demo-deck", name: "Deck.pptx", type: "pptx", size: null, modifiedAt: 0 },
  photo("demo-horizontal", "Horizontal.jpg", "folder-photos"),
  photo("demo-vertical", "Vertical.jpg", "folder-photos"),
  { kind: "link", id: "demo-link", url: "https://example.com/talk", title: "A Talk" },
];
const folders = [{ id: "folder-photos", parentId: null, name: "Photos" }];
const add = (over: object) => ({
  key: "k1",
  name: "Quarterly Review.pptx",
  size: 40_000,
  type: "pptx",
  thumb: null,
  state: "uploading",
  fraction: 0.42,
  reason: "",
  retry: false,
  uid: 1,
  fileId: "st1",
  kind: "file",
  ...over,
});
// biome-ignore lint/suspicious/noExplicitAny: the fixtures above are the wire shapes, not the full types
const tree = (from: any) => build(feedOf(from, NOW), NOW);

describe("the phone's feed", () => {
  it("a demo's entries sit in their folder, links shown", () => {
    const t = tree({ entries, folders, adds: [], view: demo });
    expect(t.kids.get(null)?.map((i) => i.id)).toEqual(["folder-photos", "demo-deck", "demo-link"]);
    expect(t.kids.get("folder-photos")?.map((i) => i.id)).toEqual(["demo-horizontal", "demo-vertical"]);
    expect(t.byId.get("folder-photos")).toMatchObject({ isFolder: true, count: 2 });
    expect(t.byId.get("demo-horizontal")).toMatchObject({ thumb: "/img/demo-horizontal-thumb.webp", status: "ready" });
    expect(t.byId.get("demo-link")?.url).toBe("https://example.com/talk");
  });

  it("a deck keeps the fonts its conversion lacked, and the line names a family once", () => {
    const deck = { ...entries[0], fontsMissing: ["Aptos", "Aptos Display"] };
    const fonts = tree({ entries: [deck], adds: [], view: live }).byId.get("demo-deck")?.fonts ?? [];
    expect(fontsLine(fonts)).toBe("Aptos is missing here, so text may move");
    expect(fontsLine([...fonts, "Georgia"])).toBe("Aptos and Georgia are missing here, so text may move");
    expect(fontsLine([...fonts, "Georgia", "Verdana"])).toMatch(/^Aptos and 2 more fonts are/);
    expect(fontsLine([])).toBe("");
  });

  // Break: a deck whose slides are not made yet reads as ready.
  it("a deck still preparing says so", () => {
    const t = tree({ entries: [{ ...entries[0], preparing: true }], adds: [], view: live });
    expect(t.byId.get("demo-deck")?.status).toBe("converting");
  });

  // Break: a deck held to the next day reads as ready, or as on its way.
  it("a deck a daily cap stopped has the code whose words are Can't be prepared today", () => {
    const t = tree({ entries: [{ ...entries[0], held: "day" }], adds: [], view: live });
    const deck = t.byId.get("demo-deck");
    expect([deck?.status, V.heldWhy[deck?.code ?? ""]]).toEqual(["converting", HELD]);
  });

  it("live shows a link by its title, its address kept for the line under it", () => {
    const t = tree({ entries, folders: [], adds: [], view: live });
    expect(t.byId.get("demo-link")).toMatchObject({ name: "A Talk", url: "https://example.com/talk", thumb: null });
    expect(t.byId.get("demo-deck")?.thumb).toBeNull();
  });

  it("a sending add lists as uploading with its fraction in sent", () => {
    const adds = [add({}), add({ key: "k2", fileId: null, state: "preparing", fraction: null })];
    const t = tree({ entries: [], adds, view: demo });
    expect(t.byId.get("st1")?.status).toBe("uploading");
    expect(t.byId.get("k2")?.status).toBe("uploading");
    expect(sentOf(adds as never)).toEqual({ st1: 0.42, k2: 0 });
  });

  it("the ring holds below full and a settled add has none", () => {
    const adds = [add({ fraction: 1 }), add({ key: "k2", fileId: "st2", state: "ready" })];
    expect(sentOf(adds as never)).toEqual({ st1: 0.99 });
  });

  it("a refused add lists as failed with its reason, a ready one as ready", () => {
    const adds = [
      add({ key: "k3", fileId: null, name: "Setup.exe", state: "refused", reason: "type" }),
      add({ key: "k4", fileId: "st4", state: "ready" }),
    ];
    const t = tree({ entries: [], adds, view: live });
    expect(t.byId.get("k3")).toMatchObject({ status: "failed", code: "type" });
    expect(t.byId.get("st4")).toMatchObject({ status: "ready" });
  });
});
