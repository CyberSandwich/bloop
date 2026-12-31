// The library a guest's or a demo's phone keeps on its own device (phone/session-library.js), through the page's one
// fetch wrapper: every answer and refusal of it is held to the library's own contract, as the Worker's are
// (harness.ts), and no page but that phone's is ever answered by it. Project `node`.

import { afterEach, describe, expect, it, vi } from "vitest";
import { createApi, here } from "../public/js/core/api.js";
import { keptStore } from "../public/js/core/store.js";
import { feedOf } from "../public/js/phone/feed.js";
import { openSessionLibrary, STATUS } from "../public/js/phone/session-library.js";
import { ERRORS } from "../public/js/shared/errors.js";
import { APP_ERRORS } from "../public/js/shared/errors-app.js";
import { MAX_ITEMS } from "../public/js/shared/session.js";
import { type LibraryTree, libraryEntries } from "../src/shared/contract/library.ts";
import { isRaw, type RouteEntry } from "../src/shared/contract/route.ts";

type Page = Parameters<typeof openSessionLibrary>[0];
type Method = "GET" | "POST" | "PATCH";
// biome-ignore lint/suspicious/noExplicitAny: an answer is read as the contract's schema has judged it
type Any = any;

const NOW = 1_800_000_000_000;
const row = (id: string, name: string, more: object = {}) => ({
  ...{ id, name, type: name.split(".").pop() ?? "", size: 1000, ready: true },
  ...more,
});
const PHOTO = row("photo", "Photo.jpg");
const DECK = row("deck", "Talk.pptx", {
  derived: { slides: true, pdf: true, pages: 3, motion: true },
  extra: { notes: false, fontsMissing: ["Foo"] },
});
const WAITS = row("waits", "Notes.docx");
const HELD = row("held", "Plan.docx", { held: "day" });
const COMING = row("coming", "Film.mp4", { ready: false, size: 500 });

const pageOf = (staged: Any[], more: Partial<Page> = {}): Page => ({
  pid: "ref.one",
  info: { kind: "guest", mode: "live" },
  view: { kind: "guest", mode: "live", state: "claimed", staged, dropMaxBytes: 5000, sessionMaxBytes: 20_000 },
  adds: staged.map((r) => ({ fileId: r.id, thumb: `blob:${r.id}` })),
  ...more,
});

/** sessionStorage as a map. */
function area() {
  const held = new Map<string, string>();
  return {
    getItem: (key: string) => held.get(key) ?? null,
    setItem: (key: string, value: string) => void held.set(key, value),
    removeItem: (key: string) => void held.delete(key),
  };
}

const server = vi.fn(async () => Response.json({ asked: "the server" }, { headers: { "X-Bloop": "1" } }));
vi.stubGlobal("fetch", server);
afterEach(() => {
  here.answer = undefined;
  server.mockClear();
});

const api = createApi();
const ENTRIES: readonly RouteEntry[] = libraryEntries;
const TABLE = ENTRIES.map((entry) => ({
  entry,
  path: new RegExp(`^${entry.path.replace(/:\w+/g, "[^/]+")}$`),
}));

/** One ask of the page's, its body and its answer held to the route's entry. */
async function ask(method: Method, path: string, body?: object): Promise<{ status: number; body: Any }> {
  const at = `${method} ${path}`;
  // As the Worker matches: a path written out before one with a part to fill.
  const found = TABLE.filter((t) => t.entry.methods.includes(method) && t.path.test(path));
  const { entry } = found.find((t) => t.entry.path === path) ?? found[0] ?? {};
  if (!entry) throw new Error(`no entry: ${at}`);
  const reply = await api.call(method, path as "/api/library/tree", { ...(body && { body: body as never }) });
  const status = reply.status ?? 0;
  const said: Any = reply.ok ? reply.value : reply.body;
  const good = entry.answers[status];
  if (good && !isRaw(good) && said.type === undefined) {
    const parsed = good.safeParse(said);
    expect(parsed.error?.message, at).toBeUndefined();
    if (body && reply.ok) expect(entry.body?.safeParse(body).error?.message, at).toBeUndefined();
  } else {
    expect(reply.ok, at).toBe(false);
    const known = entry.errors.map((code) => [code, { ...ERRORS, ...APP_ERRORS }[code].status]);
    if (said.code !== "pairing_invalid") expect(known, at).toContainEqual([said.code, status]);
  }
  return { status, body: said };
}
const tree = async (): Promise<LibraryTree> => (await ask("GET", "/api/library/tree")).body;
const post = (path: string, body: object) => ask("POST", `/api/library/${path}`, body);
const folder = async (name: string, parentId: string | null = null): Promise<string> => {
  const made = await post("folders", { name, parentId });
  expect(made.status).toBe(201);
  return made.body.id;
};
const names = (rows: { name: string }[]) => rows.map((r) => r.name).sort();

const DELETED = { call: vi.fn(async () => ({ ok: true })) };
const open = (page: Page, store = keptStore(area()), stage: Any = DELETED, more: object = {}) =>
  openSessionLibrary(page, { store, api: stage, origin: "https://bloop.test", now: () => NOW, ...more });

describe("answers as the library's contract has it", () => {
  // Break: a field missing, one too many, or a refusal the Library's page does not know.
  it("the whole of it, and each write in its place", async () => {
    const page = pageOf([PHOTO, DECK, WAITS, HELD, COMING]);
    const library = open(page);
    const first = await tree();
    expect(first.files.map((f) => [f.name, f.derived.state, f.derived.code])).toEqual([
      ["Photo.jpg", "ready", undefined],
      ["Talk.pptx", "ready", undefined],
      ["Notes.docx", "preparing", undefined],
      ["Plan.docx", "failed", "daily_limit"],
    ]);
    expect(first.files[1]?.derived).toMatchObject({ pages: 3, motion: true, fontsMissing: ["Foo"] });
    expect(first.quota).toEqual({ used: 4000, reserved: 500, limit: 20_000 });

    const talks = await folder("Talks");
    const inner = await folder("Inner", talks);
    expect((await post("folders", { name: "talks" })).status).toBe(201);
    expect((await post("folders", { name: "a/b" })).body.code).toBe("bad_request");
    expect((await post("folders", { name: "x", parentId: "none" })).body.code).toBe("not_found");
    expect((await post("folders", { name: "x", space: "page" })).body.code).toBe("not_found");
    expect(names((await tree()).folders)).toEqual(["Inner", "Talks", "talks 2"]);

    const link = (await post("links", { url: "www.site.example/a?utm_source=x", folderId: inner })).body;
    expect(link).toMatchObject({ name: "site.example", url: "https://www.site.example/a", folderId: inner });
    for (const url of ["http://site.example/", "https://10.0.0.1/", "https://files.bloop.test/", "javascript:alert(1)"])
      expect((await post("links", { url })).body.code, url).toBe("bad_request");
    // The same address again is the same link, where it was asked for.
    expect((await post("links", { url: "https://www.site.example/a", name: "<Mine>" })).body.code).toBe("bad_request");
    const again = (await post("links", { url: "https://www.site.example/a", name: "Mine", folderId: talks })).body;
    expect([again.id, (await tree()).links.length]).toEqual([link.id, 1]);
    expect(library?.links([link.id, "photo"])).toEqual([{ url: "https://www.site.example/a", name: "Mine" }]);

    expect((await post("move", { files: ["photo", "deck"], folders: [talks], to: inner })).body).toMatchObject({
      ...{ done: ["photo", "deck"], replaced: [] },
      refused: [{ id: talks, code: "bad_request" }],
    });
    expect((await post("move", { files: ["none"], to: null })).status).toBe(404);
    expect((await ask("PATCH", "/api/library/photo", { name: "Me" })).body.name).toBe("Me.jpg");
    expect((await ask("PATCH", `/api/library/links/${link.id}`, { name: "Site" })).body.name).toBe("Site");
    expect((await ask("PATCH", `/api/library/folders/${inner}`, { name: "Deep" })).status).toBe(200);
    expect((await ask("PATCH", "/api/library/none", { name: "x" })).body.code).toBe("not_found");

    // A folder goes with all in it and comes back with it; an Undo holds back one that has grown.
    const grown = await post("trash", { folders: [talks], within: [inner] });
    expect([grown.status, grown.body.code]).toEqual([409, "folder_changed"]);
    expect((await post("trash", { folders: [talks], files: ["photo"] })).body.done).toEqual([talks, "photo"]);
    const trashed = await tree();
    expect([names(trashed.files), trashed.links, trashed.trash.folders]).toMatchObject([
      ["Notes.docx", "Plan.docx"],
      [],
      [{ id: talks, items: 4 }],
    ]);
    const back = await post("restore", { folders: [talks] });
    expect(back.body.within.sort()).toEqual([inner, "photo", "deck", link.id].sort());
    expect((await post("restore", { folders: [talks] })).status).toBe(404);
    expect((await tree()).files.find((f) => f.id === "photo")).toMatchObject({ name: "Me.jpg", folderId: inner });

    for (const [path, body] of [
      ["copy", { files: ["photo"], to: null }],
      ["save", { page: "a", items: ["b"] }],
      ["photo/preview", { asset: "bundle" }],
      ["photo/play", {}],
      ["photo/retry", {}],
    ] as const)
      expect((await post(path, body)).status, path).toBe(503);
    expect(server).not.toHaveBeenCalled();
    for (const [code, status] of Object.entries(STATUS))
      expect({ ...ERRORS, ...APP_ERRORS }[code as keyof typeof ERRORS].status, code).toBe(status);
  });

  it("a name that is taken: both kept, replaced, or the folders made one", async () => {
    open(pageOf([row("a", "A.pdf"), row("b", "A.pdf")]));
    const [one, two] = [await folder("One"), await folder("Two")];
    const [inOne, inTwo] = [await folder("Same", one), await folder("Same", two)];
    await post("move", { files: ["a"], to: inOne });
    await post("move", { files: ["b"], to: inTwo });
    const merged = await post("move", { folders: [inTwo], to: one, onClash: "merge" });
    expect(merged.body).toEqual({ done: [inTwo], refused: [], replaced: [] });
    expect((await tree()).files.map((f) => [f.name, f.folderId])).toEqual([
      ["A.pdf", inOne],
      ["A 2.pdf", inOne],
    ]);
    await ask("PATCH", "/api/library/b", { name: "B" });
    await post("move", { files: ["b"], to: null });
    await ask("PATCH", "/api/library/b", { name: "A" });
    expect((await post("move", { files: ["b"], to: inOne, onClash: "replace" })).body.replaced).toEqual(["a"]);
    const now = await tree();
    expect([now.files.map((f) => f.id), now.trash.files.map((f) => f.id)]).toEqual([["b"], ["a"]]);
  });

  // Break: a file deleted for good stays with the pairing, or one the server still holds is said to be gone.
  it("delete for good asks the pairing for each file, and keeps what was not deleted", async () => {
    const page = pageOf([PHOTO, DECK]);
    const answers = [{ ok: false, error: "service_down" }, { ok: true }, { ok: true }];
    const stage = { call: vi.fn(async (..._: unknown[]) => answers.shift()) };
    open(page, undefined, stage);
    const box = await folder("Box");
    await post("move", { files: ["deck"], to: box });
    await post("trash", { files: ["photo"], folders: [box] });
    const some = await post("trash/delete", { ids: ["photo"], folders: [box] });
    expect(some.body).toEqual({ done: ["photo"], refused: [{ id: box, code: "internal" }], due: 1 });
    expect(stage.call.mock.calls.map(([method, path]) => [method, path])).toEqual([
      ["DELETE", "/api/stage/deck"],
      ["DELETE", "/api/stage/photo"],
    ]);
    // The view that names it still is an old one.
    expect(page.adds.map((a) => a.fileId)).toEqual(["deck"]);
    expect((await tree()).trash).toMatchObject({ files: [], folders: [{ id: box, items: 1 }] });
    expect(await post("trash/delete", { all: true })).toEqual({ status: 202, body: { due: 2 } });
  });

  // Break: a demo's own files are gone beside a folder, come back once deleted, or are asked of the pairing.
  it("a demo's own files are sorted beside what is added, and each comes once", async () => {
    const entries: Any[] = [
      { kind: "file", id: "demo-photo", name: "Photo.jpg", type: "jpg", size: 9, modifiedAt: 1, folderId: "photos" },
      { kind: "link", id: "demo-link", title: "Site", url: "https://www.site.example/" },
    ];
    const view = { mode: "demo" as const, kind: "owner" };
    const folders = [{ id: "photos", name: "Photos", parentId: null }];
    const catalog = () => feedOf({ entries, folders, adds: [], view }, NOW);
    const stage = { call: vi.fn() };
    const kept = area();
    const demo = () => open(pageOf([PHOTO], { info: view }), keptStore(kept), stage, { catalog });
    const library = demo();
    const mine = await folder("Mine");
    await post("move", { files: ["demo-photo"], links: ["demo-link"], to: mine });
    // The server knows its own link by its id.
    expect([library?.links(["demo-link"]), library?.isLink("demo-link")]).toEqual([[], false]);
    await post("trash", { folders: ["photos"], files: ["demo-photo"] });
    await post("trash/delete", { all: true });
    demo();
    const now = await tree();
    expect([names(now.folders), now.files.map((f) => f.id), now.links.map((l) => l.folderId)]).toEqual([
      ["Mine"],
      ["photo"],
      [mine],
    ]);
    expect(stage.call).not.toHaveBeenCalled();
  });

  it("holds as many links and files as a session shows", async () => {
    open(pageOf(Array.from({ length: MAX_ITEMS - 1 }, (_, n) => row(`f${n}`, `${n}.pdf`))));
    expect((await post("links", { url: "https://a.example/" })).status).toBe(201);
    expect((await post("links", { url: "https://b.example/" })).body.code).toBe("library_full");
    expect((await post("links", { url: "https://a.example/" })).status).toBe(201);
  });
});

describe("whose page it answers", () => {
  const MEMBER = { kind: "owner", mode: "live" };

  // Break: a member's own library is hidden by a guest's, or a guest is shown the library of whoever is signed in.
  it("is a guest's and a demo's alone, whichever came first", async () => {
    expect(open(pageOf([PHOTO], { info: MEMBER }))).toBeNull();
    expect(open(pageOf([PHOTO], { info: null }))).toBeNull();
    expect(here.answer).toBeUndefined();
    expect(open(pageOf([PHOTO], { info: { kind: "owner", mode: "demo" } }))).not.toBeNull();
    expect((await tree()).files).toHaveLength(1);

    // A guest's code over a member's page, whose view is still the one before.
    const page = pageOf([PHOTO]);
    const { view } = page;
    page.view = view && { ...view, ...MEMBER };
    open(page);
    expect((await tree()).files).toEqual([]);
    page.view = view;
    expect((await tree()).files).toHaveLength(1);
    // Between two pairings, and on the next one, neither this library nor the server's answers.
    for (const next of [{ pid: null, info: null }, { pid: "ref.two" }]) {
      Object.assign(page, { pid: "ref.one", info: { kind: "guest", mode: "live" } }, next);
      expect((await ask("GET", "/api/library/tree")).body.code).toBe("pairing_invalid");
    }
    expect(server).not.toHaveBeenCalled();
    Object.assign(page, { pid: "ref.three", info: MEMBER });
    expect((await api.get("/api/library/tree")).ok).toBe(true);
    expect([server.mock.calls.length, here.answer]).toEqual([1, undefined]);
  });

  it("leaves every other route to the server", async () => {
    open(pageOf([PHOTO]));
    await api.get("/api/pair/state", "ref.one");
    expect(server).toHaveBeenCalledTimes(1);
  });

  // Break: the next guest at the same phone reads the folders of the one before.
  it("keeps what was made through a reload, for the same pairing only", async () => {
    const kept = area();
    open(pageOf([PHOTO]), keptStore(kept));
    const mine = await folder("Mine");
    await post("move", { files: ["photo"], to: mine });
    await post("links", { url: "https://a.example/" });

    open(pageOf([PHOTO]), keptStore(kept));
    const same = await tree();
    expect([names(same.folders), same.files[0]?.folderId, same.links.length]).toEqual([["Mine"], mine, 1]);
    expect(JSON.stringify(kept.getItem("bloop.library"))).not.toContain("blob:");

    open(pageOf([PHOTO], { pid: "ref.two" }), keptStore(kept));
    const next = await tree();
    expect([next.folders, next.links, next.files[0]?.folderId]).toEqual([[], [], undefined]);
  });

  // Break: a write still on its way as the session ends puts its folders back into the browser, or asks a member's library.
  it("is over with its session", async () => {
    const kept = area();
    const library = open(pageOf([PHOTO]), keptStore(kept));
    await folder("Mine");
    library?.end();
    kept.removeItem("bloop.library");
    expect((await post("folders", { name: "Late" })).body.code).toBe("pairing_invalid");
    expect([kept.getItem("bloop.library"), server.mock.calls.length]).toEqual([null, 0]);
  });

  it.each([
    ["no JSON", "{"],
    ["another shape", JSON.stringify({ pid: "ref.one", w: { folders: [{ id: 1 }] }, held: {} })],
    ["nothing", "null"],
  ])("a store that is broken loses folders, never files: %s", async (_name, stored) => {
    const kept = area();
    kept.setItem("bloop.library", stored);
    open(pageOf([PHOTO]), keptStore(kept));
    const got = await tree();
    expect([got.folders, names(got.files)]).toEqual([[], ["Photo.jpg"]]);
  });

  it("a store that is full keeps working, and an address put into it is judged again", async () => {
    const full = {
      ...area(),
      setItem: () => {
        throw new Error("QuotaExceededError");
      },
    };
    open(pageOf([PHOTO]), keptStore(full));
    await folder("Mine");
    expect(names((await tree()).folders)).toEqual(["Mine"]);

    const kept = area();
    open(pageOf([PHOTO]), keptStore(kept));
    await post("links", { url: "https://a.example/" });
    kept.setItem(
      "bloop.library",
      String(kept.getItem("bloop.library")).replaceAll("https://a.example/", "javascript:1"),
    );
    open(pageOf([PHOTO]), keptStore(kept));
    expect((await tree()).links).toEqual([]);
  });

  // Break: over a session that runs, what is in it is offered again; or its rows there lose their folders.
  it("in a session: what it has is no file here, but keeps its folder there, and what is sent since is one", async () => {
    const page = pageOf([PHOTO]);
    const kept = area();
    open(page, keptStore(kept));
    const [mine, twin] = [await folder("Mine"), await folder("Other")];
    await post("move", { files: ["photo"], to: mine });
    const items = [{ kind: "file", size: PHOTO.size }, { kind: "link" }];
    if (page.view) Object.assign(page.view, { state: "open", staged: [WAITS], items });
    expect(await tree()).toMatchObject({ files: [{ id: "waits" }], quota: { used: PHOTO.size + WAITS.size } });
    expect((await tree()).files).toHaveLength(1);
    const again = open(page, keptStore(kept));
    expect((await tree()).files).toHaveLength(1);
    expect(again?.folderOf("photo")).toBe(mine);
    const inner = await folder("Mine", twin);
    await post("move", { folders: [mine], to: twin, onClash: "merge" });
    expect(again?.folderOf("photo")).toBe(inner);
  });
});
