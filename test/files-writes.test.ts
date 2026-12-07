// The file manager's writes: what each edit of the library answer leaves (trash, Undo, restore, delete, move, merge, copy,
// rename), what a move asks and sends for each clash answer, which names are refused, and the write path's two promises:
// a refused write takes back its own edit alone, and Delete Now and Empty Trash ask before anything is sent. No page:
// the motion, the toast and the dialogs are stand-ins. Project `node`.
import { beforeEach, describe, expect, it, vi } from "vitest";

const { choose } = vi.hoisted(() => ({ choose: vi.fn() }));
vi.mock("../public/js/core/toast.js", () => ({ toast: vi.fn() }));
vi.mock("../public/js/core/motion.js", () => ({ fade: vi.fn(), fold: () => Promise.resolve(), glide: vi.fn() }));
vi.mock("../public/js/core/choose.js", () => ({ choose }));
vi.mock("../public/js/library/dialogs.js", () => ({ resolveClashes: vi.fn() }));
vi.mock("../public/js/library/rename.js", () => ({ askName: vi.fn(), mountRename: vi.fn() }));

// The browser modules are loaded by a built path: the test project's types have no DOM, which they are written against.
const load = (name: string) => import(/* @vite-ignore */ `${import.meta.dirname}/../public/js/${name}.js`);
Object.assign(globalThis, {
  document: { querySelector: () => null, querySelectorAll: () => [] },
  CSS: { escape: (s: string) => s },
  history: { pushState: () => {} },
  location: { href: "https://bloop.test/files" },
  scrollTo: () => {},
});
const { toast } = await load("core/toast");
const E = await load("library/edits");
const { build, listing } = await load("library/tree");
const { store, initialState } = await load("library/files-state");
const { perform } = await load("library/commands");
await load("library/pending");
const { askName } = await load("library/rename");
const writes = await load("library/files-writes");

const NOW = new Date(2026, 11, 2, 10, 40).getTime();
const DAY = 86_400_000;

const file = (id: string, name: string, folderId?: string) => ({
  id,
  name,
  ext: name.split(".").pop() ?? "",
  kind: "document",
  bytes: 1000,
  status: "ready",
  updatedAt: NOW,
  ...(folderId ? { folderId } : {}),
  selected: false,
  disabled: false,
  derived: { state: "ready" },
});
const folder = (id: string, name: string, parentId: string | null = null) => ({
  id,
  parentId,
  name,
  createdAt: NOW,
  updatedAt: NOW,
});
/** Archive holds 2025 (which holds Old.pptx) and Talk.pptx; the top holds Talk.pptx, Notes.docx and a second Archive-named file. */
const library = () => ({
  folders: [folder("ar", "Archive"), folder("y25", "2025", "ar"), folder("dr", "Drafts")],
  files: [
    file("old", "Old.pptx", "y25"),
    file("arTalk", "Talk.pptx", "ar"),
    file("talk", "Talk.pptx"),
    file("notes", "Notes.docx"),
    file("draft", "Plan.docx", "dr"),
  ],
  trash: { count: 1, bytes: 1000, files: [{ ...file("gone", "Gone.pdf"), purgeAfter: NOW + 3 * DAY }], folders: [] },
  limits: { trashDays: 30 },
});
const HOW = { sort: { key: "name", dir: 1 }, trashSort: { key: "days", dir: -1 }, open: new Set(["ar", "y25"]) };
/** What the top of All Files lists, open folders included, as names. */
const top = (w: object) =>
  listing(build(w, NOW), { name: "files", folder: null, group: null }, HOW).flatMap(function flat(n: {
    item: { name: string };
    kids: unknown[] | null;
  }): string[] {
    return [n.item.name, ...(n.kids ?? []).flatMap((k) => flat(k as typeof n))];
  });

describe("what each write leaves", () => {
  it("trash takes a folder with everything in it, as one row that counts them", () => {
    const w = E.trashed(library(), ["ar"], NOW, 30);
    expect(top(w)).toEqual(["Drafts", "Notes.docx", "Talk.pptx"]);
    expect(w.trash.folders).toEqual([{ id: "ar", name: "Archive", items: 3, purgeAfter: NOW + 30 * DAY }]);
    expect(w.trash.count).toBe(2);
  });

  it.each([
    ["a folder with what it holds", ["ar"]],
    ["files from two folders", ["old", "notes"]],
    ["a folder and a file", ["dr", "talk"]],
  ])("Undo of a trash puts %s back in its place and order", (_what, ids) => {
    const before = library();
    expect(top(E.putBack(E.trashed(before, ids, NOW, 30), before, ids))).toEqual(top(before));
  });

  it("Restore puts a file back in its folder under a free name, or at the top when its folder is gone", () => {
    const w = library();
    w.trash.files.push(
      { ...file("t2", "Plan.docx", "dr"), purgeAfter: NOW },
      { ...file("t3", "Lost.pdf", "nope"), purgeAfter: NOW },
    );
    const back = E.restored(w, ["t2", "t3"]);
    expect(back.files.find((f: { id: string }) => f.id === "t2")).toMatchObject({
      folderId: "dr",
      name: "Plan 2.docx",
    });
    expect(back.files.find((f: { id: string }) => f.id === "t3")?.folderId).toBeUndefined();
    expect(back.trash.files.map((f: { id: string }) => f.id)).toEqual(["gone"]);
  });

  it.each([
    ["Delete Now", ["gone"], 0],
    ["Empty Trash", "all", 0],
    ["nothing it holds", ["nope"], 1],
  ])("%s leaves the trash with %#", (_what, ids, left) => {
    expect(E.purged(library(), ids).trash.count).toBe(left);
  });

  it("a rename keeps a file's extension, added when it was not typed", () => {
    const w = library();
    expect(E.fullName(w, "talk", "Keynote")).toBe("Keynote.pptx");
    expect(E.fullName(w, "talk", "Keynote.PPTX")).toBe("Keynote.PPTX");
    expect(E.fullName(w, "ar", "Old Stuff")).toBe("Old Stuff");
  });

  it("a merge joins what the incoming folder holds to the folder of its name, keeping both of a name both hold", () => {
    const w = { ...library(), folders: [...library().folders, folder("ar2", "Archive", "dr")] };
    w.files.push(file("x", "Talk.pptx", "ar2"), file("y", "New.pptx", "ar2"));
    const m = E.merged(E.moved(w, [{ id: "ar2", to: null, name: "Archive" }]), ["ar2"], null);
    expect(m.folders.some((f: { id: string }) => f.id === "ar2")).toBe(false);
    expect(
      m.files.filter((f: { folderId?: string }) => f.folderId === "ar").map((f: { name: string }) => f.name),
    ).toEqual(["Talk.pptx", "Talk 2.pptx", "New.pptx"]);
  });

  it("copies are named as the server names them: their own name where it is free, else a copy", () => {
    const w = E.copied(library(), ["talk", "draft"], null, (id: string) => `${id}~`);
    expect(w.files.filter((f: { id: string }) => f.id.endsWith("~")).map((f: { name: string }) => f.name)).toEqual([
      "Talk copy.pptx",
      "Plan.docx",
    ]);
  });
});

describe("what a move acts on and asks", () => {
  it.each([
    ["a folder into itself", ["ar"], "ar", false, []],
    ["a folder into one inside it", ["ar"], "y25", false, []],
    ["what is already there", ["talk", "notes"], null, false, []],
    ["the rest of a mixed pick", ["ar", "notes", "draft"], "y25", false, ["notes", "draft"]],
    ["a copy into its own folder", ["talk"], null, true, ["talk"]],
  ])("leaves out %s", (_what, ids, to, copy, left) => {
    expect(E.movable(library(), ids, to, copy)).toEqual(left);
  });

  it("asks about each name the destination holds, a folder meeting a folder with Merge when it brings something new", () => {
    const w = library();
    w.folders.push(folder("y25b", "2025", "dr"));
    w.files.push(file("n1", "Fresh.pptx", "y25b"));
    expect(E.clashes(w, ["talk", "notes", "y25b"], "ar")).toEqual([
      { key: "talk", name: "Talk.pptx", folder: false, merge: false },
      { key: "y25b", name: "2025", folder: true, merge: true },
    ]);
  });

  it.each([
    ["Keep Both numbers the newcomer", "keep", [["keep_both", ["talk"]]], "Talk 2.pptx", []],
    ["Replace trashes what held the name", "replace", [["replace", ["talk"]]], "Talk.pptx", ["arTalk"]],
    ["Cancel leaves it where it is", "cancel", [], null, []],
  ])("%s", (_what, answer, groups, name, replaced) => {
    const plan = E.plan(library(), ["talk"], "ar", new Map([["talk", answer]]));
    expect(plan.groups).toEqual(groups);
    expect(plan.moves[0]?.name ?? null).toBe(name);
    expect(plan.replaced).toEqual(replaced);
  });

  it("sends one request per answer, an unasked item with Keep Both", () => {
    const w = library();
    w.folders.push(folder("y25b", "2025", "dr"));
    const plan = E.plan(
      w,
      ["talk", "notes", "y25b"],
      "ar",
      new Map([
        ["talk", "replace"],
        ["y25b", "merge"],
      ]),
    );
    expect(plan.groups).toEqual([
      ["replace", ["talk"]],
      ["keep_both", ["notes"]],
      ["merge", ["y25b"]],
    ]);
    expect(plan.merged).toEqual(["y25b"]);
  });

  it("a file and a folder of one name do not clash: neither is asked about nor numbered", () => {
    const w = library();
    w.files.push(file("d", "Drafts"));
    w.folders.push(folder("dr2", "Plan.docx", "ar"));
    // The top holds the folder Drafts and, once moved, a file named so; Archive holds a folder named like Plan.docx.
    expect(E.clashes(w, ["d"], null)).toEqual([]);
    expect(E.clashes(w, ["draft"], "ar")).toEqual([]);
    expect(E.plan(w, ["d"], null, new Map()).moves[0]?.name).toBe("Drafts");
    expect(E.plan(w, ["draft"], "ar", new Map()).moves[0]?.name).toBe("Plan.docx");
  });

  it("Undo of a move names where each was and under what name", () => {
    expect(E.movesBack(library(), ["old", "dr"])).toEqual([
      { id: "old", to: "y25", name: "Old.pptx" },
      { id: "dr", to: null, name: "Drafts" },
    ]);
  });
});

describe("which names a rename refuses", () => {
  it.each([
    ["a name the folder holds, case ignored", "ar", "drafts", "taken"],
    ["a Windows device name", "talk", "CON", "reserved"],
    ["a character Windows cannot write", "talk", "a:b", "chars"],
    ["a leading period", "dr", ".hidden", "period"],
    ["a trailing space or period", "dr", "Drafts.", "end"],
  ])("%s", (_what, id, typed, code) => {
    expect(E.nameProblem(library(), id, typed)?.code).toBe(code);
  });

  it.each([
    ["its own name in another case", "talk", "TALK"],
    ["a name held only in another folder", "talk", "Plan"],
  ])("takes %s", (_what, id, typed) => {
    expect(E.nameProblem(library(), id, typed)).toBeNull();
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
const host = { load: vi.fn(), ready: Promise.resolve() };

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
    sent[0]?.answer(400, { code: "bad_request" });
    await tick();
    const tree = store.get().tree;
    expect(tree.all.map((i: { id: string }) => i.id)).toContain("notes");
    expect(tree.trash.map((i: { id: string }) => i.id)).toContain("talk");
    sent[1]?.answer(200, { done: ["talk"], refused: [] });
    await tick();
    expect(store.get().tree.trash.map((i: { id: string }) => i.id)).toContain("talk");
  });

  it("a toast's Undo takes back its own change, not the latest, and does nothing twice", async () => {
    const sent = network();
    for (const id of ["notes", "talk"]) {
      perform("trash", id, host);
      await tick();
      sent.at(-1)?.answer(200, { done: [id], refused: [] });
      await tick();
    }
    const first = toast.mock.calls.find(([t]: [{ title: string }]) => t.title.includes("Notes"))?.[0];
    first.action.run();
    first.action.run();
    await tick();
    const restores = sent.filter((s) => s.url === "/api/library/restore");
    expect(restores.map((s) => s.body)).toEqual([{ files: ["notes"], folders: [] }]);
    restores[0]?.answer(200, { done: ["notes"], refused: [] });
    await tick();
  });

  it.each([
    ["a 5xx keeps its step for the next tap", 503, 3],
    ["a 4xx drops its step", 400, 2],
  ])("an Undo the server answered with %s", async (_what, status, sends) => {
    const sent = network();
    perform("trash", "notes", host);
    await tick();
    sent[0]?.answer(200, { done: ["notes"], refused: [] });
    await tick();
    const undo = toast.mock.calls.at(-1)?.[0].action;
    undo.run();
    await tick();
    sent[1]?.answer(status, { code: "bad_request" });
    await tick();
    undo.run();
    await tick();
    sent[2]?.answer(200, { done: ["notes"], refused: [] });
    await tick();
    expect(sent.map((s) => s.url)).toEqual(
      ["/api/library/trash", "/api/library/restore", "/api/library/restore"].slice(0, sends),
    );
  });

  it("a write that took, with an Undo of its own or not, ends the Undo of an earlier one on the ids it wrote", async () => {
    const sent = network();
    perform("rename", "talk", host);
    askName.mock.calls.at(-1)?.[2]("Keynote");
    await tick();
    sent[0]?.answer(200, {});
    await tick();
    const renamed = toast.mock.calls.at(-1)?.[0].action;
    // Trash takes both, the server keeps one back: it has no Undo, but "talk" is written.
    store.set({ sel: new Set(["notes", "talk"]) });
    perform("trash", undefined, host);
    await tick();
    sent[1]?.answer(200, { done: ["talk"], refused: [{ id: "notes", code: "bad_request" }] });
    await tick();
    renamed.run();
    await tick();
    expect(sent.map((s) => s.url)).toEqual(["/api/library/talk", "/api/library/trash"]);
  });

  it("a later change to an item ends the Undo of an earlier one", async () => {
    const sent = network();
    perform("trash", "notes", host);
    await tick();
    sent[0]?.answer(200, { done: ["notes"], refused: [] });
    await tick();
    const trashed = toast.mock.calls.find(([t]: [{ title: string }]) => t.title.includes("Notes"))?.[0];
    store.set({ view: "trash" });
    perform("restore", "notes", host);
    await tick();
    sent[1]?.answer(200, { done: ["notes"], refused: [] });
    await tick();
    trashed.action.run();
    await tick();
    expect(sent.map((s) => s.url)).toEqual(["/api/library/trash", "/api/library/restore"]);
  });

  it.each([
    ["Empty Trash", "empty-trash", undefined, { all: true }],
    ["Delete Now", "delete-now", "gone", { ids: ["gone"], folders: [] }],
  ])("%s asks first: Cancel sends nothing, Delete sends it", async (_what, id, arg, body) => {
    store.set({ view: "trash" });
    const sent = network();
    choose.mockResolvedValueOnce({ value: "cancel", all: false });
    perform(id, arg, host);
    await tick();
    expect(sent).toEqual([]);
    expect(store.get().tree.trash.length).toBe(1);
    choose.mockResolvedValueOnce({ value: "delete", all: false });
    perform(id, arg, host);
    await tick();
    expect(sent.map((s) => [s.url, s.body])).toEqual([["/api/library/trash/delete", body]]);
    sent[0]?.answer(202, { due: 1 });
    await tick();
  });

  it("a second Trash of an item still being trashed sends nothing", async () => {
    const sent = network();
    perform("trash", "notes", host);
    perform("trash", "notes", host);
    await tick();
    expect(sent.map((s) => s.body)).toEqual([{ files: ["notes"], folders: [] }]);
    sent[0]?.answer(200, { done: ["notes"], refused: [] });
    await tick();
  });

  it("a read sent before a write finished keeps its edit; the first read sent after it drops it", async () => {
    const sent = network();
    perform("trash", "notes", host);
    await tick();
    store.set({ reads: reads + 1 });
    sent[0]?.answer(200, { done: ["notes"], refused: [] });
    await tick();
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
    perform("restore", "tf", host);
    await tick();
    sent[0]?.answer(200, { done: ["tf"], refused: [] });
    await tick();
    perform("undo", undefined, host);
    await tick();
    expect(sent.map((s) => [s.url, s.body])).toEqual([
      ["/api/library/restore", { files: [], folders: ["tf"] }],
      ["/api/library/trash", { files: [], folders: ["tf"] }],
    ]);
    sent[1]?.answer(200, { done: ["tf"], refused: [] });
    await tick();
  });
});
