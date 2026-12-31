// Adding to a session from the phone (public/js/phone/add.js), with the page's elements stood in for. Project `node`.
import { afterEach, expect, it, vi } from "vitest";

/** A browser module, loaded by URL: this project is type-checked without the DOM library. */
// biome-ignore lint/suspicious/noExplicitAny: the page modules are untyped here
const browser = (file: string): Promise<any> =>
  import(/* @vite-ignore */ new URL(`../public/js/${file}`, import.meta.url).href);

class Element {
  children: Element[] = [];
  listeners: ((e: object) => void)[] = [];
  constructor(readonly action = "") {}
  addEventListener(_type: string, run: (e: object) => void) {
    this.listeners.push(run);
  }
  closest() {
    return { getAttribute: () => this.action };
  }
  querySelector() {
    return null;
  }
  focus() {}
  dispatchEvent(_event: Event) {
    return true;
  }
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.doUnmock("../public/js/core/toast.js");
});

/** The list open over a session of one item; `answers`: what each send is told. */
async function adding(answers: object[]) {
  const parts = new Map<string, Element>();
  const part = (id: string) => parts.get(id) ?? (parts.set(id, new Element()).get(id) as Element);
  vi.stubGlobal("Element", Element);
  vi.stubGlobal("HTMLElement", Element);
  vi.stubGlobal("document", {
    getElementById: part,
    querySelector: () => null,
    documentElement: new Element(),
    addEventListener() {},
  });
  vi.stubGlobal("addEventListener", () => {});
  vi.resetModules();
  vi.doMock("../public/js/core/toast.js", () => ({ toast() {} }));
  const { api, c } = await browser("phone/page.js");
  const { mount } = await browser("phone/add.js");
  const posted: unknown[] = [];
  api.post = async (path: string, body: unknown) => {
    posted.push([path, body]);
    return answers.shift();
  };
  c.view = { state: "open", v: 1, items: [{ id: "i1" }], staged: [] };
  const setView = vi.fn((view: object) => (c.view = view));
  const list = {
    listFiles() {
      c.files = [{ id: "a:1" }, { id: "b:1" }];
    },
    holding: () => 0,
  };
  mount({ render() {}, setView }, list, new Element())();
  const press = async (id: string) => {
    for (const run of part("dock-bar").listeners) run({ target: new Element(id) });
    await new Promise((done) => setTimeout(done));
  };
  return { c, posted, setView, press };
}

// Break: a name typed last, and saved by the very press, is not the one the screen shows.
it.each(["Add", "Present"])(
  "%s waits for what is being written, then sends the choice as it is by then",
  async (what) => {
    const s = await adding([{ ok: true, value: { state: "open", v: 2, items: [] } }]);
    const { createActions } = await browser("phone/actions.js");
    const list = { holding: () => 0 };
    if (what === "Present") s.c.view = { state: "choosing", v: 1, items: [], staged: [] };
    createActions({ render() {}, setView: s.setView, fail() {} }, { drop: { stop() {} }, list, letGo() {} });
    let land = () => {};
    s.c.settled = () => new Promise<void>((done) => (land = done));
    s.c.pid = "p";
    const press = () => s.press(what === "Add" ? "add-items" : "approve");
    const busy = () => (what === "Add" ? s.c.sending : s.c.approving);

    // Nothing is left to send.
    s.c.selected = ["a:1"];
    await press();
    expect([busy(), s.posted]).toEqual([true, []]);
    s.c.selected = [];
    land();
    await vi.waitFor(() => expect(busy()).toBe(false));
    expect(s.posted).toEqual([]);

    s.c.selected = ["a:1"];
    await press();
    s.c.selected = ["b:1"];
    land();
    await vi.waitFor(() => expect(busy()).toBe(false));
    expect(s.posted).toEqual([[what === "Add" ? "/api/session/items" : "/api/approve", { ids: ["b:1"] }]]);
  },
);

// Break: a guest's phone sends its file as one of a list it has none of, or shows it again among what can still be added.
it("a guest's files and links go as what they are, and what still uploads stays for the next time", async () => {
  const s = await adding([{ ok: true, value: { state: "open", v: 2, items: [], staged: [{ id: "late" }] } }]);
  s.c.info = { kind: "guest", mode: "live" };
  s.c.view.staged = [{ id: "file" }, { id: "late" }];
  s.c.adds = ["file", "late"].map((fileId) => ({ fileId, thumb: null }));
  const link = { url: "https://site.example/", name: "Site" };
  s.c.sessionLibrary = { isLink: (id: string) => id === "link", links: () => [link] };
  s.c.selected = ["file", "link"];
  await s.press("add-items");
  await vi.waitFor(() => expect(s.setView).toHaveBeenCalled());
  expect(s.posted).toEqual([["/api/session/items", { ids: [], staged: ["file"], links: [link] }]]);
  expect(s.c.adds).toMatchObject([{ fileId: "late" }]);
});
