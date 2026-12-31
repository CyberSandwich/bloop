// The file manager's writes: what each edit of the library answer leaves (trash, Undo, restore, delete, move, merge, copy,
// rename), what a move asks and sends for each clash answer, which names are refused, and the write path's two promises:
// a refused write takes back its own edit alone, and Delete Now and Empty Trash ask before anything is sent. No page:
// the motion, the toast and the dialogs are stand-ins. Project `node`.
import { beforeEach, describe, expect, it, vi } from "vitest";
import { file, folder, NOW } from "./library-fixtures.ts";

const { choose, askLink } = vi.hoisted(() => ({ choose: vi.fn(), askLink: vi.fn() }));
vi.mock("../public/js/core/toast.js", () => ({ solved: vi.fn(), toast: vi.fn() }));
vi.mock("../public/js/core/motion.js", () => ({
  fade: vi.fn(),
  fold: () => ({ done: Promise.resolve(), cancel() {} }),
  glide: vi.fn(),
  timing: () => ({}),
}));
vi.mock("../public/js/core/choose.js", () => ({ choose }));
vi.mock("../public/js/library/dialogs.js", () => ({ resolveClashes: vi.fn() }));
vi.mock("../public/js/library/ask-link.js", () => ({ askLink }));
vi.mock("../public/js/library/rename.js", () => ({ askName: vi.fn(), mountRename: vi.fn() }));

// The browser modules are loaded by a built path: the test project's types have no DOM, which they are written against.
const load = (name: string) => import(/* @vite-ignore */ `${import.meta.dirname}/../public/js/${name}.js`);
Object.assign(globalThis, {
  document: { querySelector: () => null, querySelectorAll: () => [] },
  CSS: { escape: (s: string) => s },
  history: { pushState: () => {} },
  location: { href: "https://bloop.test/files" },
  scrollTo: () => {},
  addEventListener: () => {},
});
const { toast } = await load("core/toast");
const E = await load("library/edits");
const { build } = await load("library/tree");
const { store, initialState } = await load("library/state");
const { perform } = await load("library/commands");
await load("library/pending");
const { askName } = await load("library/rename");
const { resolveClashes } = await load("library/dialogs");
const writes = await load("library/writes");
await load("library/fix");

const DAY = 86_400_000;

/** Archive holds 2025 (which holds Old.pptx) and Talk.pptx; the top holds Talk.pptx, Notes.docx and a second Archive-named file. */
const library = () => ({
  folders: [folder("ar", "Archive"), folder("y25", "2025", "ar"), folder("dr", "Drafts")],
  files: [
    file("old", "Old.pptx", { folderId: "y25" }),
    file("arTalk", "Talk.pptx", { folderId: "ar" }),
    file("talk", "Talk.pptx"),
    file("notes", "Notes.docx"),
    file("draft", "Plan.docx", { folderId: "dr" }),
  ],
  trash: { count: 1, bytes: 1000, files: [{ ...file("gone", "Gone.pdf"), purgeAfter: NOW + 3 * DAY }], folders: [] },
  limits: { trashDays: 30 },
});
describe("what a move acts on and asks", () => {
  it.each([
    ["Keep Both numbers the newcomer", "keep", [["keep_both", ["talk"]]], "Talk 2.pptx", []],
    ["Replace trashes what held the name", "replace", [["replace", ["talk"]]], "Talk.pptx", ["arTalk"]],
    ["Cancel leaves it where it is", "cancel", [], null, []],
  ])("%s", (_what, answer, groups, name, replaced) => {
    const plan = E.plan(library(), ["talk"], "ar", new Map([["talk", answer]]));
    expect(plan.groups).toEqual(groups);
    expect(plan.moves[0]?.name ?? null).toBe(name);
    expect(plan.replaced).toEqual(replaced);
    // One request per answer, and an unasked item goes with Keep Both.
    const two = E.plan(library(), ["talk", "notes"], "ar", new Map([["talk", "replace"]]));
    expect(two.groups).toEqual([
      ["replace", ["talk"]],
      ["keep_both", ["notes"]],
    ]);
  });
});

/** A fetch whose answers the test hands out one by one, each request kept. */
function network() {
  const sent: { url: string; body: unknown; answer: (status: number, body: object) => void }[] = [];
  globalThis.fetch = vi.fn(
    (url: string, init: { body?: string }) =>
      new Promise((resolve) =>
        sent.push({
          url,
          body: init.body ? JSON.parse(init.body) : undefined,
          answer: (status, body) =>
            resolve(
              new Response(JSON.stringify(body), {
                status,
                headers: { "Content-Type": "application/json", "X-Bloop": "1" },
              }),
            ),
        }),
      ),
  ) as unknown as typeof fetch;
  return sent;
}
const tick = () => new Promise((r) => setTimeout(r, 0));
// The page's own load sends a read, which read.js numbers by raising `reads`.
const host = { load: vi.fn(() => store.set({ reads: store.get().reads + 1 })), ready: Promise.resolve() };
/** The next read of the page answers `w`. */
const readsNext = (w: object) =>
  host.load.mockImplementationOnce(() => {
    const read = store.get().reads + 1;
    store.set({ reads: read, read, answer: w, tree: build(w, NOW) });
  });

type Sent = ReturnType<typeof network>;
/** Runs a command and lets the requests it starts go out. */
const act = async (id: string, arg?: string) => {
  perform(id, arg, host);
  await tick();
};
/** Answers one request (the last, or the one at `at`) and lets the page settle. */
const reply = async (sent: Sent, status: number, body: object, at = sent.length - 1) => {
  sent[at]?.answer(status, body);
  await tick();
};
/** The write took, and wrote `ids`. */
const took = (sent: Sent, ids: string[], at?: number) => reply(sent, 200, { done: ids, refused: [] }, at);

describe("the write path", () => {
  writes.start();
  let reads = 0;
  beforeEach(() => {
    const w = library();
    // Each test starts from a read sent after the last test's writes finished.
    reads += 10;
    store.set({ ...initialState(), answer: w, tree: build(w, NOW), now: NOW, loading: false, reads, read: reads });
    store.flush();
  });

  it("a refused write takes back its own edit, never one still in flight", async () => {
    const sent = network();
    perform("trash", "notes", host);
    perform("trash", "talk", host);
    await tick();
    expect(sent.map((s) => s.body)).toEqual([
      { files: ["notes"], folders: [] },
      { files: ["talk"], folders: [] },
    ]);
    await reply(sent, 400, { code: "bad_request" }, 0);
    const tree = store.get().tree;
    expect(tree.all.map((i: { id: string }) => i.id)).toContain("notes");
    expect(tree.trash.map((i: { id: string }) => i.id)).toContain("talk");
    await took(sent, ["talk"], 1);
    expect(store.get().tree.trash.map((i: { id: string }) => i.id)).toContain("talk");
  });

  it("a later change to an item ends the Undo of an earlier one, and a toast's Undo takes back its own alone", async () => {
    const sent = network();
    const last = () => toast.mock.calls.at(-1)?.[0].action;
    // A toast's Undo takes back its own change, not the latest, and does nothing twice.
    await act("trash", "draft");
    await took(sent, ["draft"]);
    const first = last();
    await act("trash", "old");
    await took(sent, ["old"]);
    first.run();
    first.run();
    await tick();
    expect(sent.slice(2).map((s) => [s.url, s.body])).toEqual([
      ["/api/library/restore", { files: ["draft"], folders: [], undo: true }],
    ]);
    await took(sent, ["draft"]);
    // A write with an Undo of its own or not ends the Undo of an earlier one on the ids it wrote.
    perform("rename", "talk", host);
    askName.mock.calls.at(-1)?.[2]("Keynote");
    await tick();
    await reply(sent, 200, {});
    const renamed = last();
    // Trash takes both, the server keeps one back: it has no Undo, but "talk" is written.
    store.set({ sel: new Set(["notes", "talk"]) });
    await act("trash");
    await reply(sent, 200, { done: ["talk"], refused: [{ id: "notes", code: "bad_request" }] });
    renamed.run();
    await tick();
    expect(sent.slice(3).map((s) => s.url)).toEqual(["/api/library/talk", "/api/library/trash"]);
    // A later change to an item ends the Undo of an earlier one.
    await act("trash", "arTalk");
    await took(sent, ["arTalk"]);
    const trashed = last();
    store.set({ view: "trash" });
    await act("restore", "arTalk");
    await took(sent, ["arTalk"]);
    trashed.run();
    await tick();
    expect(sent.slice(5).map((s) => s.url)).toEqual(["/api/library/trash", "/api/library/restore"]);
  });

  it("a sort picked is saved to the account, in the list and in Trash", async () => {
    const sent = network();
    await act("sort", "size");
    await vi.waitFor(() => expect(sent).toHaveLength(1));
    expect([sent[0]?.url, sent[0]?.body]).toEqual(["/api/me/prefs", { sort: { key: "size", dir: 1 } }]);
    await reply(sent, 200, {});
    store.set({ view: "trash" });
    await act("sort", "name");
    await vi.waitFor(() => expect(sent).toHaveLength(2));
    expect(sent[1]?.body).toEqual({ trashSort: { key: "name", dir: 1 } });
    await reply(sent, 200, {});
  });

  it("the Undo of a rename leaves a name given since in another tab", async () => {
    const sent = network();
    perform("rename", "notes", host);
    askName.mock.calls.at(-1)?.[2]("Memo");
    await tick();
    await reply(sent, 200, {});
    readsNext(E.renamed(library(), "notes", { name: "Minutes.docx" }));
    toast.mock.calls.at(-1)?.[0].action.run();
    await tick();
    expect(sent.map((s) => s.url)).toEqual(["/api/library/notes"]);
    expect(store.get().tree.byId.get("notes").name).toBe("Minutes.docx");
    expect(toast.mock.calls.at(-1)?.[0]).toMatchObject({ title: "Name Not Changed" });
  });

  it.each([
    ["the number Keep Both gave", "Talk 2.pptx", ["/api/library/move", "/api/library/talk"]],
    ["a name given since in another tab", "Keynote.pptx", ["/api/library/move"]],
  ])("the Undo of a move, over %s", async (_, name, urls) => {
    const sent = network();
    resolveClashes.mockResolvedValueOnce(new Map([["talk", "keep"]]));
    store.set({ folder: "ar", moving: { ids: ["talk"] } });
    await act("move-here");
    await took(sent, ["talk"]);
    readsNext(E.renamed(library(), "talk", { name }));
    toast.mock.calls.at(-1)?.[0].action.run();
    await tick();
    await took(sent, ["talk"]);
    await reply(sent, 200, {});
    expect(sent.slice(1).map((s) => s.url)).toEqual(urls);
  });

  it.each([
    ["Empty Trash", "empty-trash", undefined, { all: true }],
    ["Delete Now", "delete-now", "gone", { ids: ["gone"], folders: [] }],
  ])("%s asks first: Cancel sends nothing, Delete sends it", async (_what, id, arg, body) => {
    store.set({ view: "trash" });
    const sent = network();
    choose.mockResolvedValueOnce({ value: "cancel", all: false });
    await act(id, arg);
    expect(sent).toEqual([]);
    expect(store.get().tree.trash.length).toBe(1);
    choose.mockResolvedValueOnce({ value: "delete", all: false });
    await act(id, arg);
    expect(sent.map((s) => [s.url, s.body])).toEqual([["/api/library/trash/delete", body]]);
    await reply(sent, 202, { due: 1 }, 0);
  });

  it("a read sent before a write finished keeps its edit; the first read sent after it drops it", async () => {
    const sent = network();
    await act("trash", "notes");
    store.set({ reads: reads + 1 });
    await took(sent, ["notes"], 0);
    const inTrash = () => store.get().tree.trash.map((i: { id: string }) => i.id);
    store.set({ answer: library(), read: reads + 1 });
    store.flush();
    expect(inTrash()).toContain("notes");
    store.set({ reads: reads + 2 });
    store.set({ answer: library(), tree: build(library(), NOW), read: reads + 2 });
    store.flush();
    expect(inTrash()).not.toContain("notes");
  });

  it("Undo of a folder's Restore trashes that folder, which the library does not list until the next read", async () => {
    const w = library();
    w.trash.folders.push({ id: "tf", name: "Old Talks", items: 2, purgeAfter: NOW + DAY } as never);
    store.set({ answer: w, tree: build(w, NOW), view: "trash" });
    store.flush();
    const sent = network();
    await act("restore", "tf");
    await reply(sent, 200, { done: ["tf"], refused: [], within: ["t1", "t2"] }, 0);
    await act("undo");
    expect(sent.map((s) => [s.url, s.body])).toEqual([
      ["/api/library/restore", { files: [], folders: ["tf"] }],
      ["/api/library/trash", { files: [], folders: ["tf"], within: ["t1", "t2"] }],
    ]);
    await took(sent, ["tf"], 1);
  });

  it("a Replace of what is public says so first, and no Apply to All goes over it unsaid", async () => {
    const w = library();
    const [talk] = w.files.filter((f) => f.id === "arTalk");
    Object.assign(talk as object, { public: true });
    w.files.push(file("arNotes", "Notes.docx", { folderId: "ar" }));
    w.folders.push(folder("ar2", "Archive", "dr"));
    // A folder of the same name is public by what lies in it.
    expect(E.clashes(w, ["ar2"], null).map((c: { shown: string }) => c.shown)).toEqual(["folder"]);
    const asked = E.clashes(w, ["notes", "talk"], "ar");
    expect(asked.map((c: { shown: string }) => c.shown)).toEqual(["", "file"]);

    const { resolveClashes: ask } = await vi.importActual<{ resolveClashes: typeof resolveClashes }>(
      "../public/js/library/dialogs.js",
    );
    choose.mockReset().mockResolvedValueOnce({ value: "replace", all: true });
    expect(await ask(asked, "Archive")).toEqual(
      new Map([
        ["talk", "replace"],
        ["notes", "replace"],
      ]),
    );
    expect(choose.mock.calls.map(([o]) => o.line)).toEqual([expect.stringContaining("visitors keep the old one")]);
  });
});

const link = (id: string, name: string, url = "https://example.com/a", folderId?: string) => ({
  id,
  name,
  url,
  createdAt: NOW,
  updatedAt: NOW,
  ...(folderId ? { folderId } : {}),
});
/** The library with two links of one name (one in Drafts) and two trashed ones. */
const withLinks = () => ({
  ...library(),
  links: [link("lk", "Example"), link("ld", "Example", "https://example.com/d", "dr")],
  trash: {
    ...library().trash,
    links: [{ ...link("tl", "Old Link"), trashedAt: NOW, purgeAfter: NOW + 3 * DAY }],
  },
});

describe("LINK-06 links in the library answer", () => {
  it("a link row is its address: group Links, the stored picture, and no address unless it is http(s)", () => {
    const w = withLinks();
    w.links.push(
      { ...link("js", "Bad", "javascript:alert(1)"), pic: "https://f.example.test/p/t/pic" } as never,
      { ...link("da", "Data", "data:text/html,x"), icon: "https://f.example.test/p/t/icon" } as never,
    );
    const { byId, trash } = build(w, NOW);
    expect(byId.get("lk")).toMatchObject({
      glyph: "link",
      group: "links",
      label: "Link",
      bytes: 0,
      url: "https://example.com/a",
    });
    expect(byId.get("js")).toMatchObject({ url: "", pic: "https://f.example.test/p/t/pic", thumb: null });
    expect(byId.get("da")).toMatchObject({ url: "", thumb: "https://f.example.test/p/t/icon", pic: null });
    expect(trash.map((i: { id: string }) => i.id)).toEqual(["gone", "tl"]);
  });
});

describe("LINK-06 the write path for links", () => {
  writes.start();
  let reads = 5000;
  beforeEach(() => {
    const w = withLinks();
    reads += 10;
    store.set({ ...initialState(), answer: w, tree: build(w, NOW), now: NOW, loading: false, reads, read: reads });
    store.flush();
    toast.mockClear();
  });

  // Break: a write whose answer was lost had landed, and the list goes on showing the file as it was.
  it("a write with no sure answer has the library read again, a refused one does not", async () => {
    const sent = network();
    for (const [i, status, reads] of [
      [0, 503, 1],
      [1, 429, 0],
    ] as const) {
      host.load.mockClear();
      perform("trash", "lk", host);
      await tick();
      sent[i]?.answer(status, {});
      await vi.waitFor(() => expect(store.get().tree.byId.has("lk")).toBe(true));
      await tick();
      expect(host.load).toHaveBeenCalledTimes(reads);
    }
  });
});

describe("a change sent after the session ended", () => {
  it.each([
    ["Trash", "trash", "/api/library/trash", "/library"],
    // Break: where files are chosen to be shown, it came back to the Library, and the claim was lost.
    ["Trash while choosing", "trash", "/api/library/trash", "/a"],
  ])("%s goes to Log In and back, and says nothing else", async (_what, command, url, pathname) => {
    const w = library();
    Object.assign(w.files.find((f) => f.id === "talk") ?? {}, { status: "failed", derived: { state: "failed" } });
    store.set({ ...initialState(), answer: w, tree: build(w, NOW), now: NOW, loading: false, sel: new Set(["talk"]) });
    store.flush();
    const assign = vi.fn();
    Object.assign(globalThis, { location: { href: "https://bloop.test/files", pathname, search: "", assign } });
    toast.mockClear();
    const sent = network();
    await act(command);
    expect(sent.map((s) => s.url)).toEqual([url]);
    await reply(sent, 401, { code: "unauthorized" });
    await vi.waitFor(() => expect(assign).toHaveBeenCalledWith(`/signin?next=${pathname}`));
    await tick();
    expect(toast.mock.calls.map(([t]: [{ title: string }]) => t.title)).not.toContain("Not Saved");
  });
});
