// The file manager's writes: what each edit of the library answer leaves (trash, Undo, restore, delete, move, merge, copy,
// rename), what a move asks and sends for each clash answer, which names are refused, and the write path's two promises:
// a refused write takes back its own edit alone, and Delete Now and Empty Trash ask before anything is sent. No page:
// the motion, the toast and the dialogs are stand-ins. Project `node`.
import { beforeEach, describe, expect, it, vi } from "vitest";

const { choose, askLink } = vi.hoisted(() => ({ choose: vi.fn(), askLink: vi.fn() }));
vi.mock("../public/js/core/toast.js", () => ({ toast: vi.fn(), dismissToast: vi.fn() }));
vi.mock("../public/js/core/motion.js", () => ({ fade: vi.fn(), fold: () => Promise.resolve(), glide: vi.fn() }));
vi.mock("../public/js/core/choose.js", () => ({ choose }));
vi.mock("../public/js/library/dialogs.js", () => ({ resolveClashes: vi.fn(), askLink }));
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
const { toast, dismissToast } = await load("core/toast");
const E = await load("library/edits");
const { build, listing } = await load("library/tree");
const { store, initialState } = await load("library/state");
const { perform } = await load("library/commands");
await load("library/pending");
const { askName } = await load("library/rename");
const { resolveClashes } = await load("library/dialogs");
const writes = await load("library/writes");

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
/**
 * Copies Archive into Drafts as `tf` (Undo trashes it whole), then a read from before the copy's own (so the Undo stands)
 * that lists `tf` with a folder `inner`, and what `more` adds to it. The toast with that Undo.
 */
async function copiedTf(sent: ReturnType<typeof network>, more?: (w: ReturnType<typeof library>) => void) {
  void writes.moveTo(["ar"], "dr", true, host);
  await tick();
  sent[0]?.answer(200, { done: ["ar"], refused: [], copies: [{ id: "ar", copy: "tf" }] });
  await tick();
  const undo = toast.mock.calls.at(-1)?.[0];
  expect(undo.action).toBeDefined();
  const w = library();
  w.folders.push(folder("tf", "Archive 2", "dr"), folder("inner", "Inner", "tf"));
  more?.(w);
  store.set({ answer: w, tree: build(w, NOW), read: store.get().read });
  store.flush();
  return undo;
}
// The page's own load sends a read, which read.js numbers by raising `reads`.
const host = { load: vi.fn(() => store.set({ reads: store.get().reads + 1 })), ready: Promise.resolve() };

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

  // First in the file: a write an earlier test left unanswered would keep its edit over this one's library.
  it("a half-landed move says so in one toast, even when some of its items were refused", async () => {
    const sent = network();
    resolveClashes.mockResolvedValueOnce(new Map([["talk", "replace"]]));
    toast.mockClear();
    const moving = writes.moveTo(["talk", "notes"], "ar", false, host);
    await tick();
    sent[0]?.answer(200, { done: ["talk"], refused: [{ id: "x", code: "no" }], replaced: [] });
    await tick();
    sent[1]?.answer(503, {});
    await moving;
    expect(toast.mock.calls.map((c: [{ title: string }]) => c[0].title)).toEqual(["1 Item Couldn't Be Changed"]);
    expect(toast.mock.calls.at(-1)?.[0].action).toBeDefined();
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

  // Reads numbered from the write's own (the first read after it is reads + 1); `later` is a file put in the folder since.
  it.each([
    ["Restore", "restore"],
    ["Copy", "copy"],
  ])(
    "a %s's Undo trashes its folder whole, so it ends once a read shows something new inside it",
    async (_what, how) => {
      const w = library();
      w.trash.folders.push({ id: "tf", name: "Old Talks", items: 1, purgeAfter: NOW + DAY } as never);
      store.set({ answer: w, tree: build(w, NOW), view: how === "restore" ? "trash" : "files" });
      store.flush();
      const sent = network();
      if (how === "restore") perform("restore", "tf", host);
      else void writes.moveTo(["ar"], "dr", true, host);
      await tick();
      sent[0]?.answer(200, { done: ["tf"], refused: [], copies: [{ id: "ar", copy: "tf" }] });
      await tick();
      const undo = toast.mock.calls.at(-1)?.[0];
      const read = (n: number, extra: ReturnType<typeof file>[]) => {
        const back = { ...library(), folders: [...library().folders, folder("tf", "Old Talks")] };
        back.files.push(file("inside", "Inside.pptx", "tf"), ...extra);
        store.set({ answer: back, read: reads + n });
        store.flush();
      };
      read(1, []);
      read(2, [file("later", "Later.pptx", "tf")]);
      expect(dismissToast).toHaveBeenCalledWith(undo);
      undo.action.run();
      await tick();
      expect(sent.map((s) => s.url)).toEqual([`/api/library/${how}`]);
    },
  );

  it("New Folder's Undo ends once a read shows something new inside the folder, as Copy's and Restore's do", async () => {
    const sent = network();
    const making = writes.newFolder(host);
    await tick();
    sent[0]?.answer(200, { id: "nf" });
    await making;
    const read = (n: number, files: ReturnType<typeof file>[]) => {
      const back = { ...library(), folders: [...library().folders, folder("nf", "Untitled")] };
      back.files.push(...files);
      store.set({ answer: back, read: reads + n });
      store.flush();
    };
    read(1, []);
    read(2, [file("later", "Later.pptx", "nf")]);
    perform("undo", undefined, host);
    await tick();
    // Cmd+Z may take an older test's step: it is answered so that nothing stays held.
    expect(sent.filter((s) => JSON.stringify(s.body).includes("nf"))).toEqual([]);
    for (const s of sent.slice(1)) s.answer(200, { done: [], refused: [] });
    await tick();
  });

  // The user's own write into the folder lands before the read that would have shown it, so that read could not tell it
  // from what the folder held: the write itself ends the Undo, whether the folder is its destination or above it.
  it.each([
    ["the folder", "tf"],
    ["a folder inside it", "inner"],
  ])(
    "a move into %s that lands before the read after a Copy ends the Copy's Undo and takes its toast",
    async (_what, to) => {
      const sent = network();
      const undo = await copiedTf(sent);
      void writes.moveTo(["draft"], to, false, host);
      await tick();
      sent[1]?.answer(200, { done: ["draft"], refused: [] });
      await tick();
      expect(dismissToast).toHaveBeenCalledWith(undo);
      undo.action.run();
      await tick();
      expect(sent.filter((s) => s.url === "/api/library/trash")).toEqual([]);
    },
  );

  it("a write into an unrelated folder keeps the Copy's Undo", async () => {
    const sent = network();
    const undo = await copiedTf(sent);
    void writes.moveTo(["draft"], "y25", false, host);
    await tick();
    sent[1]?.answer(200, { done: ["draft"], refused: [] });
    await tick();
    expect(dismissToast).not.toHaveBeenCalledWith(undo);
    undo.action.run();
    await tick();
    expect(sent.filter((s) => s.url === "/api/library/trash")).toHaveLength(1);
    for (const s of sent.slice(2)) s.answer(200, { done: ["tf"], refused: [] });
    await tick();
  });

  it("a Restore into the folder ends the Copy's Undo", async () => {
    const sent = network();
    const undo = await copiedTf(sent, (w) =>
      w.trash.files.push({ ...file("back", "Back.pdf", "tf"), purgeAfter: NOW + DAY }),
    );
    store.set({ view: "trash" });
    perform("restore", "back", host);
    await tick();
    sent[1]?.answer(200, { done: ["back"], refused: [] });
    await tick();
    expect(dismissToast).toHaveBeenCalledWith(undo);
  });

  it("a New Folder whose move half landed in the folder ends the Copy's Undo", async () => {
    const sent = network();
    const undo = await copiedTf(sent, (w) => w.files.push(file("in", "In.pdf", "tf")));
    void writes.newFolder(host, ["in"]);
    await tick();
    sent[1]?.answer(200, { id: "nf" });
    await tick();
    sent[2]?.answer(503, {});
    await tick();
    expect(dismissToast).toHaveBeenCalledWith(undo);
  });

  it.each([
    ["the read after it shows nothing new", [1, 2], 1],
    ["that read was overtaken, so what it held is unknown", [2], 0],
  ])("an Undo of a Restore stays when %s", async (_what, readsSeen, trashes) => {
    const w = library();
    w.trash.folders.push({ id: "tf", name: "Old Talks", items: 1, purgeAfter: NOW + DAY } as never);
    store.set({ answer: w, tree: build(w, NOW), view: "trash" });
    store.flush();
    const sent = network();
    perform("restore", "tf", host);
    await tick();
    sent[0]?.answer(200, { done: ["tf"], refused: [] });
    await tick();
    const undo = toast.mock.calls.at(-1)?.[0].action;
    for (const n of readsSeen) {
      const back = { ...library(), folders: [...library().folders, folder("tf", "Old Talks")] };
      back.files.push(file("inside", "Inside.pptx", "tf"));
      store.set({ answer: back, read: reads + n });
      store.flush();
    }
    undo.run();
    await tick();
    expect(sent.filter((s) => s.url === "/api/library/trash")).toHaveLength(trashes);
    for (const s of sent) s.answer(200, { done: ["tf"], refused: [] });
    await tick();
  });

  it("a move that half landed offers Undo for the group that did", async () => {
    const sent = network();
    resolveClashes.mockResolvedValueOnce(new Map([["talk", "replace"]]));
    const moving = writes.moveTo(["talk", "notes"], "ar", false, host);
    await tick();
    sent[0]?.answer(200, { done: ["talk"], refused: [], replaced: ["arTalk"] });
    await tick();
    sent[1]?.answer(503, {});
    expect(await moving).toBe(true);
    // The toast says the rest did not move, and still offers Undo for what did.
    expect(toast.mock.calls.at(-1)?.[0]).toMatchObject({ title: expect.stringContaining("Couldn't"), error: true });
    toast.mock.calls.at(-1)?.[0].action.run();
    await tick();
    expect(sent.slice(2).map((s) => [s.url, s.body])).toEqual([
      ["/api/library/move", { files: ["talk"], folders: [], to: null }],
    ]);
    sent[2]?.answer(200, { done: ["talk"], refused: [] });
    await tick();
    sent[3]?.answer(200, { done: ["arTalk"], refused: [] });
    await tick();
    expect(sent.slice(3).map((s) => [s.url, s.body])).toEqual([
      ["/api/library/restore", { files: ["arTalk"], folders: [] }],
    ]);
  });

  it("Empty Trash ends the Undo of a Replace whose holder the page had not seen in the trash", async () => {
    const sent = network();
    resolveClashes.mockResolvedValueOnce(new Map([["talk", "replace"]]));
    const moving = writes.moveTo(["talk"], "ar", false, host);
    await tick();
    sent[0]?.answer(200, { done: ["talk"], refused: [], replaced: ["arTalk"] });
    await moving;
    const replaced = toast.mock.calls.at(-1)?.[0].action;
    perform("rename", "notes", host);
    askName.mock.calls.at(-1)?.[2]("Memo");
    await tick();
    sent[1]?.answer(200, {});
    await tick();
    const renamed = toast.mock.calls.at(-1)?.[0].action;
    store.set({ view: "trash" });
    choose.mockResolvedValue({ value: "delete", all: false });
    // Delete Now of an unrelated item keeps both steps; Empty Trash keeps the rename and ends the Replace.
    perform("delete-now", "gone", host);
    await tick();
    sent[2]?.answer(202, { due: 1 });
    await tick();
    perform("empty-trash", undefined, host);
    await tick();
    sent[3]?.answer(202, { due: 1 });
    await tick();
    replaced.run();
    renamed.run();
    await tick();
    choose.mockReset();
    expect(sent.map((s) => s.url)).toEqual([
      "/api/library/move",
      "/api/library/notes",
      "/api/library/trash/delete",
      "/api/library/trash/delete",
      "/api/library/notes",
    ]);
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

  it("trash, Undo and Restore carry a link, alone and inside a folder", () => {
    const before = withLinks();
    const gone = E.trashed(before, ["lk", "dr"], NOW, 30);
    expect(gone.links).toEqual([]);
    expect(gone.trash.links.map((l: { id: string }) => l.id)).toEqual(["lk", "tl"]);
    // A trashed folder is its row alone, counting the link and the file it held.
    expect(gone.trash.folders[0].items).toBe(2);
    expect(gone.trash.count).toBe(4);
    expect(
      E.putBack(gone, before, ["lk", "dr"])
        .links.map((l: { id: string }) => l.id)
        .sort(),
    ).toEqual(["ld", "lk"]);
    const back = E.restored(gone, ["lk"]);
    expect(back.links.map((l: { id: string }) => l.id)).toEqual(["lk"]);
    expect(E.purged(back, ["tl"]).trash.links).toEqual([]);
  });

  it("a batch names its links apart, and never more than the route takes in one request", () => {
    const w = withLinks();
    expect(E.itemsOf(w, ["talk", "ar", "lk", "tl", "nope"])).toEqual({
      files: ["talk"],
      folders: ["ar"],
      links: ["lk", "tl"],
    });
    const ids = Array.from({ length: 65 }, (_, i) => `l${i}`);
    const [first, second, third, ...more] = E.batches({ files: ["a"], folders: [], links: ids }, 30);
    expect([first.links.length, second.links.length, third.links.length, more]).toEqual([30, 30, 5, []]);
    expect([first.files, second.files]).toEqual([["a"], []]);
    expect(E.batches({ files: ["a"], folders: [], links: [] }, 30)).toEqual([{ files: ["a"], folders: [] }]);
  });

  it("a link moves, renames and clashes only with links: a file of its name is no clash, a link of its name is", () => {
    const w = withLinks();
    const talk = { ...file("e", "Example", "dr") };
    w.files.push(talk as never);
    expect(E.clashes(w, ["lk"], "dr")).toEqual([{ key: "lk", name: "Example", folder: false, merge: false }]);
    w.links.pop();
    expect(E.clashes(w, ["lk"], "dr")).toEqual([]);
    const moved = E.moved(w, [{ id: "lk", to: "dr", name: "Example 2" }]);
    expect(moved.links[0]).toMatchObject({ folderId: "dr", name: "Example 2" });
    expect(E.renamed(w, "lk", { name: "Notes: a.b" }).links[0].name).toBe("Notes: a.b");
    expect(E.nameProblem(w, "lk", "a?b")?.code).toBe("chars");
  });

  it("a copy takes no link", () => {
    const w = withLinks();
    expect(E.movable(w, ["lk", "talk"], "dr", true)).toEqual(["talk"]);
    expect(E.movable(w, ["lk", "talk"], "dr", false)).toEqual(["lk", "talk"]);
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

  it("Add Link sends the cleaned address to the folder in view, shows the row at once, and Undo trashes it", async () => {
    askLink.mockResolvedValueOnce("example.com/x?utm_source=a");
    const sent = network();
    perform("add-link", undefined, host);
    await tick();
    expect(sent.map((s) => [s.url, s.body])).toEqual([
      ["/api/library/links", { url: "https://example.com/x", folderId: null }],
    ]);
    expect(store.get().tree.all.some((i: { name: string }) => i.name === "example.com")).toBe(true);
    sent[0]?.answer(201, { ...link("nl1", "A Title", "https://example.com/x"), title: "A Title" });
    await tick();
    expect(store.get().tree.byId.get("nl1")).toMatchObject({ name: "A Title", glyph: "link" });
    toast.mock.calls.at(-1)?.[0].action.run();
    await tick();
    expect(sent[1]).toMatchObject({ url: "/api/library/trash", body: { files: [], folders: [], links: ["nl1"] } });
  });

  it("the row an Add Link shows before the server answers cannot be trashed meanwhile", async () => {
    askLink.mockResolvedValueOnce("example.com/y");
    const sent = network();
    perform("add-link", undefined, host);
    await tick();
    const stand = store.get().tree.all.find((i: { name: string }) => i.name === "example.com").id;
    perform("trash", stand, host);
    await tick();
    expect(sent.map((s) => s.url)).toEqual(["/api/library/links"]);
    sent[0]?.answer(201, link("nl2", "B", "https://example.com/y"));
    await tick();
  });

  it("an address that is no link, or a cancelled dialog, sends nothing", async () => {
    const sent = network();
    for (const typed of ["not a link", null]) {
      askLink.mockResolvedValueOnce(typed);
      perform("add-link", undefined, host);
      await tick();
    }
    expect(sent).toEqual([]);
  });

  it("a rename names a link whole, extension or not", async () => {
    const sent = network();
    perform("rename", "lk", host);
    askName.mock.calls.at(-1)?.[2]("example.com");
    await tick();
    expect(sent.map((s) => [s.url, s.body])).toEqual([["/api/library/links/lk", { name: "example.com" }]]);
    sent[0]?.answer(200, {});
    await tick();
  });

  it("Delete Now sends a link's id as links, thirty to a request", async () => {
    const w = withLinks();
    const many = Array.from({ length: 31 }, (_, i) => ({
      ...link(`m${i}`, `Gone ${i}`),
      trashedAt: NOW,
      purgeAfter: NOW + DAY,
    }));
    w.trash.links = many as never;
    store.set({ answer: w, tree: build(w, NOW), view: "trash", sel: new Set(many.map((l) => l.id)) });
    store.flush();
    const sent = network();
    choose.mockResolvedValueOnce({ value: "delete", all: false });
    perform("delete-now", undefined, host);
    await tick();
    expect(sent.map((s) => (s.body as { links: string[] }).links.length)).toEqual([30]);
    sent[0]?.answer(202, { due: 30 });
    await tick();
    expect(sent.map((s) => (s.body as { links: string[] }).links.length)).toEqual([30, 1]);
    expect(sent[1]?.body).toEqual({ ids: [], folders: [], links: ["m30"] });
    sent[1]?.answer(202, { due: 1 });
    await tick();
  });

  it("Delete Now splits a selection past the caps into requests under them, 400 files and 90 folders each", async () => {
    const w = withLinks();
    const many = Array.from({ length: 401 }, (_, i) => ({
      ...file(`d${i}`, `Gone ${i}.pdf`),
      purgeAfter: NOW + DAY,
    }));
    w.trash.files = many as never;
    store.set({ answer: w, tree: build(w, NOW), view: "trash", sel: new Set(many.map((f) => f.id)) });
    store.flush();
    const sent = network();
    choose.mockResolvedValueOnce({ value: "delete", all: false });
    perform("delete-now", undefined, host);
    await tick();
    expect(sent.map((s) => (s.body as { ids: string[] }).ids.length)).toEqual([400]);
    sent[0]?.answer(202, { due: 400 });
    await tick();
    expect(sent.map((s) => (s.body as { ids: string[] }).ids.length)).toEqual([400, 1]);
    sent[1]?.answer(202, { due: 1 });
    await tick();
  });

  it("a copy of a link is refused with a word, and sends nothing", async () => {
    const sent = network();
    expect(await writes.moveTo(["lk"], "dr", true, host)).toBe(false);
    expect(sent).toEqual([]);
    expect(toast).toHaveBeenCalledWith(expect.objectContaining({ title: "Links Can't Be Copied", error: true }));
  });
});
