// The chooser over the phone's page (public/js/phone/choose.js) while a choice is being sent or presented: what becomes of
// the ticks, with the page and what draws the chooser stood in for. Project `node`.
import { afterEach, expect, it, vi } from "vitest";
import { listedRow } from "./module-wire.ts";

/** A browser module, loaded by URL: this project is type-checked without the DOM library. */
// biome-ignore lint/suspicious/noExplicitAny: the page modules are untyped here
const browser = (file: string): Promise<any> =>
  import(/* @vite-ignore */ new URL(`../public/js/${file}`, import.meta.url).href);

class Element {
  children: Element[] = [];
  dataset: Record<string, string> = {};
  classList = { add() {}, toggle() {} };
  hidden = false;
  parentElement: Element | null = null;
  append() {}
  prepend() {}
  before() {}
  remove() {}
  addEventListener() {}
  querySelector() {
    return null;
  }
  focus() {}
  dispatchEvent() {
    return true;
  }
}

afterEach(() => {
  vi.unstubAllGlobals();
  for (const file of ["toast", "menu-sheet", "sheet"]) vi.doUnmock(`../public/js/core/${file}.js`);
});

/** The library's id of the one file listed; its row's id is what a tick holds. */
const WAS = "a".repeat(22);
const A = listedRow(WAS, `${WAS}.bloop`).id;

type Own = { id: string; when(): boolean; run(): void };

/**
 * The page with `ticked` files chosen, and the chooser mounted over it; `sync(on, add)`: a render, with it in front or not.
 * `own`: the page's own commands as last given; `ran`: those asked of the Library.
 */
async function chooser(ticked: string[], page: object = {}) {
  const ran: string[] = [];
  let own: readonly Own[] = [];
  const parts = new Map<string, Element>();
  const part = (id: string) => parts.get(id) ?? (parts.set(id, new Element()).get(id) as Element);
  vi.stubGlobal("Element", Element);
  vi.stubGlobal("HTMLElement", Element);
  vi.stubGlobal("document", {
    getElementById: part,
    querySelector: () => null,
    documentElement: new Element(),
    addEventListener() {},
    removeEventListener() {},
  });
  vi.stubGlobal("CSS", { escape: (id: string) => id });
  vi.stubGlobal("addEventListener", () => {});
  vi.resetModules();
  vi.doMock("../public/js/core/toast.js", () => ({ toast: () => {}, solved: () => {} }));
  // Loaded with the chooser, and each asks the document for its styles.
  vi.doMock("../public/js/core/sheet.js", () => ({ styled: async () => {} }));
  vi.doMock("../public/js/core/menu-sheet.js", () => ({ openFileMenu: () => {} }));
  const { c } = await browser("phone/page.js");
  const { store } = await browser("library/state.js");
  c.pid = "p";
  c.files = [listedRow(WAS, `${WAS}.bloop`)];
  c.selected = [...ticked];
  store.set({ sel: new Set(ticked) });

  const node = () => new Element();
  const quiet = () => {};
  const stubs: Record<string, object> = {
    "core/head": { headOf: node },
    "core/placement": { fit: { add: quiet }, layoutFor: () => "phone" },
    "core/switch": { press: quiet },
    "core/ui": { byId: part, el: node, focusTitle: quiet },
    "library/bar-button": { buttonEl: node, faceOf: () => ({}), fitSteps: quiet },
    "library/columns": { spreadColumns: quiet },
    "library/commands": {
      allowGuests: (_ids: unknown, given: readonly Own[]) => (own = given),
      commandById: quiet,
      page: {},
      perform: (id: string) => ran.push(id),
      register: quiet,
    },
    "library/dispatch": { listen: quiet },
    "library/gesture": { pressOf: quiet },
    "library/glyph": { GLYPHS: {}, glyphsOf: () => node },
    "library/links": { setLinkSource: quiet },
    "library/list": { mountList: quiet, paintUp: quiet },
    "library/list-motion": { mountListMotion: quiet },
    "library/press": { wirePress: quiet },
    "library/pull": { mountPull: quiet },
    "library/regions": { AROUND: [], need: async () => null, warm: quiet },
    "phone/picked": { mountPicked: node },
    "phone/session-list": { mountSession: () => ({ sync: quiet, grow: quiet }) },
    "phone/warnings": { mountWarnings: quiet },
    "library/side": { mountSide: quiet },
    "library/stuck": { mountStuck: quiet },
    "library/dock": { mountDock: quiet },
    "library/storage": { mountStorage: quiet },
  };
  for (const [path, stub] of Object.entries(stubs)) vi.doMock(`../public/js/${path}.js`, () => stub);
  c.info = { kind: "owner", mode: "live" };
  c.view = { state: "choose", items: [], staged: [] };
  Object.assign(c, page);
  const module = await browser("phone/choose.js");
  let sync = (_on: boolean, _add: boolean) => {};
  const render = () => sync(true, true);
  sync = await module.mount({ render, list: { listFiles: quiet, folders: () => [] }, drop: {} });
  render();
  store.flush();
  for (const path of Object.keys(stubs)) vi.doUnmock(`../public/js/${path}.js`);
  const command = (id: string) => own.find((o) => o.id === id);
  return { c, store, sync, command, ran };
}

// Break: a guest at a phone somebody is logged in on sorts that member's files, or saves the order of the list to them.
it.each([
  ["guest", "live"],
  ["owner", "demo"],
])("the folders of a phone with no library (%s, %s) ask nothing of whoever is logged in here", async (kind, mode) => {
  const asked: string[] = [];
  vi.stubGlobal("location", { origin: "https://bloop.test" });
  vi.stubGlobal("fetch", async (path: string) => {
    asked.push(path);
    return Response.json(
      { folders: [], files: [], trash: { folders: [], files: [] } },
      { headers: { "X-Bloop": "1" } },
    );
  });
  const whose = { kind, mode };
  const photo = { id: "photo", name: "Photo.jpg", type: "jpg", size: 9, ready: true };
  const view = { ...whose, state: "claimed", items: [], staged: [photo], dropMaxBytes: 9, sessionMaxBytes: 99 };
  const s = await chooser([], { info: whose, files: [], view });
  expect([s.command("new-folder")?.when(), s.command("add-link")?.when(), s.c.sessionLibrary]).toEqual([
    ...[true, true],
    undefined,
  ]);
  s.command("new-folder")?.run();
  await vi.waitFor(() => expect(s.ran).toEqual(["new-folder"]));
  const { savePrefs } = await browser("library/prefs.js");
  await savePrefs({ sort: { key: "size", dir: 1 } });
  s.store.flush();
  expect([asked, s.store.get().answer.files.map((f: { id: string }) => f.id)]).toEqual([[], ["photo"]]);
  // What was picked before the library came is ticked still.
  expect(s.c.selected).toEqual(["photo"]);

  const member = await chooser([A]);
  expect(member.command("new-folder")?.when()).toBe(false);
});

// Break: Delete, pressed before Present or Add has its answer, trashes a file on its way to the screen; or the ticks stand
// behind the session, and Delete or the next Present still means what is on the screen.
it("no key reaches the ticks while they are being sent", async () => {
  const s = await chooser([A]);
  const away = (sent: object) => {
    Object.assign(s.c, { approving: false, sending: false, ...sent });
    s.sync(true, false);
    return s.store.get().away;
  };
  expect([away({}), away({ approving: true }), away({ sending: true }), away({})]).toEqual([false, true, true, false]);

  // The ticks go once they are presented, and stay while they are only on their way.
  const after = (state: string) => {
    s.c.view = { state, items: [], staged: [] };
    s.sync(false, false);
    s.store.flush();
    return [...s.store.get().sel];
  };
  expect([after("choose"), after("opening")]).toEqual([[A], []]);
});
