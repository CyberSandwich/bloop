// What a person does with a module file in the Library, with the real clock and scoreboard and a small stand-in for the
// document: the large view and its Save (library/module-view.js). Project `node`.
import { resolve } from "node:path";
import { afterEach, expect, it, vi } from "vitest";

/** As much of an element as the views, the kit and the large view touch. */
class Node {
  kids: (Node | string)[] = [];
  dataset: Record<string, string> = {};
  attrs: Record<string, string> = {};
  value = "";
  disabled = false;
  hidden = false;
  open = false;
  ownerDocument = { activeElement: null };
  style = { setProperty: () => {} };
  classList = {
    add: (...names: string[]) => this.setAttribute("class", [this.attrs.class, ...names].join(" ")),
    remove: () => {},
    toggle: () => {},
  };
  taps: Record<string, () => void> = {};
  set textContent(text: string) {
    this.kids = [text];
  }
  get textContent(): string {
    return this.kids.map((kid) => (typeof kid === "string" ? kid : kid.textContent)).join("");
  }
  setAttribute(name: string, value: string) {
    this.attrs[name] = value;
  }
  getBoundingClientRect() {}
  focus() {}
  removeAttribute(name: string) {
    delete this.attrs[name];
  }
  toggleAttribute() {}
  addEventListener(type: string, run: () => void) {
    this.taps[type] = run;
  }
  append(...kids: (Node | string)[]) {
    this.kids.push(...kids);
  }
  replaceChildren(...kids: (Node | string)[]) {
    this.kids = kids;
  }
  remove() {}
  /** Every element under this one, itself too. */
  all(): Node[] {
    return [this, ...this.kids.flatMap((kid) => (typeof kid === "string" ? [] : kid.all()))];
  }
  byClass(name: string): Node[] {
    return this.all().filter((n) => n.attrs.class?.split(" ").includes(name));
  }
  /** `[data-often]` and its like: all the module view asks for. */
  querySelectorAll(selector: string): Node[] {
    const name = selector.slice("[data-".length, -1);
    return this.all().filter((n) => name in n.dataset);
  }
  press(label: string) {
    const button = this.all().find((n) => n.taps.click && n.textContent === label);
    if (!button?.taps.click) throw new Error(`no button ${label}`);
    button.taps.click();
  }
}

vi.stubGlobal("document", {
  createElement: () => new Node(),
  createElementNS: () => new Node(),
  documentElement: new Node(),
  querySelector: () => null,
});
vi.stubGlobal("CSS", { escape: (text: string) => text });
vi.stubGlobal("addEventListener", () => {});
vi.stubGlobal("matchMedia", () => ({ matches: false }));
vi.stubGlobal("requestAnimationFrame", () => 0);
vi.stubGlobal("cancelAnimationFrame", () => {});
vi.stubGlobal(
  "ResizeObserver",
  class {
    observe() {}
    disconnect() {}
  },
);

const page = vi.hoisted(() => ({
  toasts: [] as string[],
  bodies: [] as string[],
  /** Each toast's `named`: whether it leaves by itself. */
  named: [] as unknown[],
  /** A failed Save had already settled: the server binned the old file. */
  binned: false,
  files: new Map<string, string>(),
  modules: new Map<string, string>(),
  saved: [] as { file: File; old: { id: string } }[],
  /** The live files the server lists. */
  library: [] as { id: string; name: string }[],
  /** For each upload handed to the engine, whether it replaces. */
  replacing: [] as boolean[],
  twice: [] as unknown[],
  /** What the server answers the next Save with: the new file's id, or null. */
  answer: null as string | null,
  state: {} as Record<string, unknown>,
  /** The upload engine as library/upload.js holds it: what it tells the page. */
  tell: (_batch: object) => {},
}));
vi.mock("../public/js/core/upload.js", () => ({
  createUploader: ({ onChange }: { onChange: (batch: object) => void }) => {
    page.tell = onChange;
    let n = 0;
    const add = (_files: File[], _folder?: string, replacing?: Set<File>, twice?: boolean) => {
      page.replacing.push(!!replacing);
      page.twice.push(twice);
      return [++n];
    };
    return { add, snapshot: () => ({ files: [], active: false }) };
  },
}));
vi.mock("../public/js/core/api.js", () => ({
  createApi: () => ({
    call: async () => ({ ok: true, value: { files: [...page.library] } }),
    post: async (path: string) => ({ ok: true, value: { key: path, code: "4K7Q9X" } }),
  }),
}));
vi.mock("../public/js/core/sheet.js", () => ({ styled: async () => {} }));
vi.mock("../public/js/core/toast.js", () => ({
  toast: (t: { title: string; body: string; named?: boolean }) => {
    page.named.push(t.named);
    page.toasts.push(t.title);
    page.bodies.push(t.body);
  },
}));
vi.mock("../public/js/library/adding.js", () => ({
  intake: { take: () => {} },
}));
vi.mock("../public/js/library/links.js", () => ({ linkOf: async (id: string) => ({ base: id }) }));
vi.mock("../public/js/library/regions.js", () => ({
  need: async () => ({
    // As the server settles it: a replace bins whatever holds the name, else the newcomer's name is numbered.
    replace: async (file: File, old: { id: string }, beside: boolean) => {
      page.saved.push({ file, old });
      if (page.binned) page.library = page.library.filter((f) => f.id !== old.id);
      if (page.answer === null) return null;
      const held = page.library.some((f) => f.name === file.name);
      if (!beside) page.library = page.library.filter((f) => f.name !== file.name);
      const name = beside && held ? file.name.replace(".bloop", " 2.bloop") : file.name;
      page.library.push({ id: page.answer, name });
      return page.answer;
    },
  }),
}));
vi.mock("../public/js/library/source.js", () => ({ moduleOf: (id: string) => page.modules.get(id) }));
vi.mock("../public/js/library/state.js", () => {
  const store = {
    get: () => page.state,
    set: (patch: object) => Object.assign(page.state, patch),
    on: () => {},
    flush: () => {},
  };
  return { store, behind: store };
});
// The rest of the page that library/upload.js leads to; replace() asks nothing of it.
vi.mock("../public/js/library/commands.js", () => ({ page: { host: { load() {} } }, register: () => {} }));
vi.mock("../public/js/library/picks.js", () => ({
  select: (ids: string[]) => Object.assign(page.state, { sel: new Set(ids) }),
}));
vi.mock("../public/js/library/dialogs.js", () => ({}));
vi.mock("../public/js/library/edits.js", () => ({}));
vi.mock("../public/js/library/list.js", () => ({ move: { rows: () => {} }, paintUp: () => {} }));
vi.mock("../public/js/library/preflight.js", () => ({}));
// A new row fades in, which reads the page's styles.
vi.mock("../public/js/core/motion.js", () => ({ timing: () => ({}), fade() {}, glide() {}, crossfade() {} }));
vi.stubGlobal("fetch", async (id: string) => new Response(page.files.get(id)));

/** By a computed name: these lead to page code, which this project's types do not know. */
const load = (path: string) => import(resolve(import.meta.dirname, "../public/js", path));
type View = { moduleBox: (item: object) => Node; moduleOn: (id: string) => boolean; stopModule: () => void };
type Entry = { presets: { name: string; setup: unknown }[] };
const viewer = async () => (await load("library/module-view.js")) as View;
const table = async () => (await load("modules/index.js")).MODULES as Record<string, Entry>;

const item = (id: string, name: string) => ({ id, name, status: "ready", parent: null });
const show = (...items: { id: string }[]) => {
  page.state = {
    view: "files",
    folder: null,
    found: null,
    tree: { byId: new Map(items.map((i) => [i.id, i])), kids: new Map() },
  };
};
/** A file of the module `module` in the library, as New makes it from its preset `name`. */
async function fileOf(id: string, module: string, name: string) {
  const { writeFile } = await load("modules/game.js");
  const { RULES } = await load("modules/rules.js");
  const preset = (await table())[module]?.presets.find((p) => p.name === name);
  page.files.set(id, writeFile(RULES[module], preset?.setup));
  page.modules.set(id, module);
  page.library.push({ id, name: `${name}.bloop` });
  return item(id, `${name}.bloop`);
}
/** The large view's box once both views and the buttons stand in it. */
async function standing(file: object) {
  const view = await viewer();
  const box = view.moduleBox(file);
  await vi.waitFor(() => expect(box.byClass("mod-side").length).toBeGreaterThan(0));
  await vi.waitFor(() => expect(box.byClass("score-remote").length + box.byClass("clock-remote").length).toBe(1));
  return { ...view, box };
}
const fields = (box: Node) => box.byClass("score-remote")[0]?.byClass("mod-name") ?? [];
const points = (box: Node) =>
  box
    .byClass("score-stage")[0]
    ?.byClass("mod-figure")
    .map((n) => n.textContent);

afterEach(async () => {
  (await viewer()).stopModule();
  page.toasts.length = page.saved.length = page.library.length = page.replacing.length = 0;
  page.bodies.length = page.twice.length = page.named.length = 0;
  page.binned = false;
});

// Break: two tabs on one file, and the second Save puts the first one's in the Trash.
it("a second tab's Save leaves both files", async () => {
  const file = await fileOf("v", "scoreboard", "Two Teams");
  show(file);
  const one = await standing(file);
  page.answer = "w";
  one.box.press("Save");
  await vi.waitFor(() => expect(page.state.large).toBe("w"));
  one.stopModule();
  // The other tab still has the list, and the file, as they were.
  show(file);
  const two = await standing(file);
  two.box.press("+1");
  page.answer = "x";
  two.box.press("Save");
  await vi.waitFor(() => expect(page.state.large).toBe("x"));
  expect(page.library).toEqual([
    { id: "w", name: "Two Teams.bloop" },
    { id: "x", name: "Two Teams 2.bloop" },
  ]);
  expect(page.toasts).toEqual(["Changed Elsewhere"]);
});

// Break: a saved game stays in the browser for good (on a shared computer, a class's names), or a step made while the
// Save ran is nowhere to be found after a reload.
it("Save leaves no game in the browser, save for steps the file does not hold", async () => {
  const file = await fileOf("k", "scoreboard", "Two Teams");
  show(file);
  const { box } = await standing(file);
  const { device } = await load("library/device.js");
  const kept = (...ids: string[]) => ids.map((id) => device.get(`bloop.module.${id}`) !== null);
  box.press("+1");
  expect(kept("k")).toEqual([true]);
  page.answer = "l";
  box.press("Save");
  await vi.waitFor(() => expect(page.state.large).toBe("l"));
  expect(kept("k", "l")).toEqual([false, false]);
  box.press("+1");
  expect(kept("k", "l")).toEqual([false, true]);
  page.answer = "m";
  box.press("Save");
  box.press("+1");
  await vi.waitFor(() => expect(page.state.large).toBe("m"));
  expect(kept("l", "m")).toEqual([false, true]);
  expect(JSON.parse(device.get("bloop.module.m")).state.teams[0].points).toBe(3);
});

/** A wheel of names in the large view: its field, as it is after the owner pastes `text`. */
async function wheel(file: object) {
  const view = await viewer();
  const box = view.moduleBox(file);
  // The first wheel of the file loads its code: longer than a busy Mac needs, shorter than the test's own limit.
  await vi.waitFor(() => expect(box.byClass("wheel-remote").length + box.byClass("wheel-stage").length).toBe(2), {
    timeout: 20_000,
  });
  await vi.waitFor(() => expect(box.byClass("wheel-name")[0]?.textContent).toBeTruthy());
  const field = box.all().find((n) => n.taps.input) as Node;
  const paste = (text: string) => {
    field.value = text;
    field.taps.input?.();
  };
  return { ...view, box, field, paste };
}

// Break: a list too long to be taken is dropped, and Save writes the file without it as if all were well.
it("a refused list is not saved over in silence: the reason shows, and the text is there when it is opened again", async () => {
  const file = await fileOf("x", "wheel", "Wheel of Names");
  show(file);
  const first = await wheel(file);
  const long = Array.from({ length: 301 }, (_, i) => `N${i}`).join("\n");
  first.paste(long);
  first.box.press("Save");
  await vi.waitFor(() => expect(page.toasts).toEqual(["Couldn't Save"]));
  expect([page.saved.length, first.box.byClass("wheel-wrong")[0]?.textContent]).toEqual([0, "At Most 300 Names"]);
  first.stopModule();
  expect((await wheel(file)).field.value).toBe(long);
});

const SENSE = "Did this make sense?";
/** A poll in the large view, which holds one question already. */
async function poll(file: object) {
  const view = await viewer();
  const box = view.moduleBox(file);
  await vi.waitFor(() => expect(box.byClass("poll-remote")[0]?.byClass("poll-text")[0]?.textContent).toBe(SENSE));
  const field = box.byClass("poll-lines")[0] as Node;
  return { ...view, box, field };
}
const TEA = "Tea?\nYes\nNo";
const asked = (text = "") => JSON.parse(text).saved.list.map((q: { text: string }) => q.text);

// Break: questions are typed, Save is tapped and not Add: "Saved", and they are not in the file; or Close loses them.
it("typed questions are in the poll after Save, Present and Close, without Add", async () => {
  const file = await fileOf("p", "poll", "Poll");
  show(file);
  const first = await poll(file);
  first.box.press("Add Questions");
  first.field.value = TEA;
  page.answer = "q";
  first.box.press("Save");
  await vi.waitFor(() => expect(page.state.large).toBe("q"));
  expect(asked(await page.saved.at(-1)?.file.text())).toEqual([SENSE, "Tea?"]);
  const { device } = await load("library/device.js");
  const kept = () => JSON.parse(device.get("bloop.module.q")).state.list.map((q: { text: string }) => q.text);
  first.box.press("Add Questions");
  first.field.value = "Now?\nYes\nNo";
  (await load("library/module-view.js")).settleModule();
  expect(kept()).toEqual([SENSE, "Tea?", "Now?"]);
  await new Promise((done) => setTimeout(done, 0));
  first.box.press("Add Questions");
  first.field.value = "Later?\nYes\nNo";
  first.stopModule();
  expect(kept()).toEqual([SENSE, "Tea?", "Now?", "Later?"]);
});

// Break: Save writes the wrong game, or the game is lost when the file does not land.
it("Save writes the game into the file in place of itself, and a failed Save says so and loses nothing", async () => {
  const file = await fileOf("v", "scoreboard", "Two Teams");
  show(file);
  const first = await standing(file);
  first.box.press("+1");
  page.answer = null;
  first.box.press("Save");
  await vi.waitFor(() => expect(page.toasts).toEqual(["Couldn't Save"]));
  // It leaves by itself: left standing, it would sit beside a later "Saved".
  expect(page.named).toEqual([true]);
  // Closed and opened again: the game is still this browser's.
  first.stopModule();
  const again = await standing(file);
  expect(points(again.box)).toEqual(["1", "0"]);

  page.answer = "w";
  page.state.sel = new Set(["v"]);
  again.box.press("Save");
  await vi.waitFor(() => expect(page.state.large).toBe("w"));
  // The details beside the list follow: the old file is in the Trash now.
  expect(page.state.sel).toEqual(new Set(["w"]));
  const sent = page.saved.at(-1);
  expect([sent?.old.id, sent?.file.name]).toEqual(["v", "Two Teams.bloop"]);
  expect(JSON.parse((await sent?.file.text()) ?? "").saved.teams[0]).toEqual({ name: "Home", points: 1 });
  // The same box goes on under the new file's id, and its game moved there with its steps back.
  expect(again.moduleOn("w")).toBe(true);
  again.box.press("Undo");
  expect(points(again.box)).toEqual(["0", "0"]);

  // The server binned the old file and refused the new one: the person is told where their file went.
  const lost = await fileOf("v2", "scoreboard", "Two Teams");
  show(lost);
  const refused = await standing(lost);
  page.answer = null;
  page.binned = true;
  page.bodies.length = 0;
  refused.box.press("Save");
  await vi.waitFor(() => expect(page.bodies).toEqual(["The old file is in Trash"]));
  page.binned = false;

  // What this page cannot read back is not sent: the server would refuse it, and bin the old file first.
  const bad = await fileOf("v3", "scoreboard", "Two Teams");
  show(bad);
  const unread = await standing(bad);
  unread.box.press("+1");
  page.toasts.length = page.bodies.length = page.saved.length = 0;
  const rules = (await load("modules/scoreboard/rules.js")).default as { load: unknown };
  const real = rules.load;
  rules.load = () => null;
  try {
    unread.box.press("Save");
    await vi.waitFor(() => expect(page.toasts).toEqual(["Couldn't Save"]));
  } finally {
    rules.load = real;
  }
  expect([page.saved.length, page.bodies]).toEqual([0, ["Two Teams.bloop"]]);
});

// Break: Save takes a file still on its way for a written one, or never hears that it was refused.
it("replace() answers the new id only once the server holds the file, and null when it does not land", async () => {
  const { start } = await load("library/upload.js");
  page.state = {};
  const up = start();
  const told: (string | null)[] = [];
  const send = () =>
    void up.replace(new File(["{}"], "a.bloop"), { id: "v", parent: null }).then((id: string | null) => told.push(id));
  const is = async (id: number, state: string, fileId: string) => {
    const file = { id, state, fileId, name: "a.bloop", size: 2, loaded: 0, fraction: 0 };
    page.tell({ files: [file], active: true });
    await new Promise((done) => setTimeout(done, 0));
  };
  send();
  await is(1, "uploading", "w");
  await is(1, "paused", "w");
  expect(told).toEqual([]);
  await is(1, "saved", "w");
  send();
  await is(2, "refused", "x");
  expect(told).toEqual(["w", null]);
  void up.replace(new File(["{}"], "a.bloop"), { id: "v", parent: null }, true);
  expect(page.replacing).toEqual([true, true, false]);
  expect(page.twice).toEqual([true, true, true]);
});

// Break: a game that a newer page kept is written over by the file's own game at the first tap.
it("leaves a kept game of a newer module version alone and says so", async () => {
  const file = await fileOf("n", "scoreboard", "Two Teams");
  show(file);
  const { device } = await load("library/device.js");
  const kept = JSON.stringify({ version: 99, setup: {}, state: {}, past: [] });
  device.set("bloop.module.n", kept);
  const box = (await viewer()).moduleBox(file);
  await vi.waitFor(() => expect(box.byClass("fm-module-failed")).toHaveLength(1));
  expect([box.byClass("mod-side"), device.get("bloop.module.n")]).toEqual([[], kept]);

  // The same when the newer page keeps its game while the view already stands, at the next tap.
  const other = await fileOf("o", "scoreboard", "Two Teams");
  show(other);
  const open = await standing(other);
  device.set("bloop.module.o", kept);
  open.box.press("+1");
  expect([open.box.byClass("fm-module-failed").length, device.get("bloop.module.o")]).toEqual([1, kept]);
});

// Break: the library offers a friend's game while joining is off, or for a module with no seats; or the owner arrives at
// their own link as a stranger, since the seat was kept under another name.
it("Play on Two Phones opens the owner's own seat", async () => {
  const chess = await fileOf("c", "chess", "Chess, No Clock");
  show(chess);
  page.state.answer = { switches: { crowd: "on" } };
  const box = (await viewer()).moduleBox(chess);
  await vi.waitFor(() => expect(box.byClass("module-bar")).toHaveLength(1));
  const [assign, setItem] = [vi.fn(), vi.fn()];
  vi.stubGlobal("location", { assign });
  vi.stubGlobal("localStorage", { getItem: () => null, setItem });
  box.press("Play on Two Phones");
  await vi.waitFor(() => expect(assign).toHaveBeenCalledWith("/j/4K7Q9X"));
  const { SEAT_KEY } = await load("join/seat.js");
  // `own`: what a log-out takes from the phone, and a friend's seat never.
  const seat = { key: "/api/library/c/play", code: "4K7Q9X", own: true };
  expect(setItem).toHaveBeenCalledWith(SEAT_KEY, JSON.stringify(seat));
});

/** A chess clock in the large view. `fields`: per side minutes, seconds and added, as Own Times holds them. */
async function chessClock(id: string) {
  const file = await fileOf(id, "clock", "Chess Clock 3+2");
  show(file);
  const view = await standing(file);
  const form = view.box.byClass("clock-own")[0] as Node;
  const fields = form.all().filter((n) => n.attrs.type === "number") as [Node, Node, Node, Node, Node, Node];
  /** Each side's time in the file that Save writes. */
  const saved = async () => {
    page.answer = `${id}-saved`;
    view.box.press("Save");
    await vi.waitFor(() => expect(page.state.large).toBe(`${id}-saved`));
    return JSON.parse((await page.saved.at(-1)?.file.text()) ?? "").saved.clock.left;
  };
  return { fields, saved };
}

// Break: a new time is typed, Save says "Saved" and the file holds the old one.
it("a typed time is in the file after Save, without Set Times", async () => {
  const clock = await chessClock("t2");
  clock.fields[3].value = "10";
  expect(await clock.saved()).toEqual([182_000, 602_000]);
});

// Break: a name is still in its field, since a phone keeps the focus there through a tap on a button: Save says "Saved"
// without it.
it("a name still in its field goes with Save", async () => {
  const file = await fileOf("s1", "scoreboard", "Two Teams");
  show(file);
  const { box } = await standing(file);
  const input = fields(box)[0] as Node;
  input.value = "Tigers";
  input.taps.input?.();
  page.answer = "s2";
  box.press("Save");
  await vi.waitFor(() => expect(page.state.large).toBe("s2"));
  expect(JSON.parse((await page.saved.at(-1)?.file.text()) ?? "").saved.teams[0]).toEqual({
    name: "Tigers",
    points: 0,
  });
});
