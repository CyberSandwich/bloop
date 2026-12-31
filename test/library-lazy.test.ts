// What a file chooser may run while its page shows something else, and a signed-out first read. No page. Project `node`.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mayRun } from "../public/js/library/commands.js";
import { mountRead } from "../public/js/library/read.js";
import { createStore, initialState } from "../public/js/library/state.js";
import { PICTURE_MS } from "../public/js/shared/units.js";

// Break: with no library behind the list a row's menu offers what only an account can do, and the server refuses it.
describe("a file chooser with no library behind it", () => {
  it("runs nothing while its page shows something else: a key after Present must not trash what is on screen", () => {
    const s = { ...initialState(), chooser: true };
    for (const id of ["trash", "large", "upload"])
      expect([mayRun(s, id), mayRun({ ...s, away: true }, id)]).toEqual([true, false]);
  });
});

// The pictures' addresses run out on a page left open. Stubs for the page and for what else the module mounts.
describe("a picture that fails on the member's own library", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  // Break: an old picture stays missing, or one missing for another reason has the library read over and over.
  it("has the library read again once its address is old, and not before", async () => {
    let now = 1_000_000;
    vi.spyOn(Date, "now").mockImplementation(() => now);
    class Img {}
    vi.stubGlobal("HTMLImageElement", Img);
    let failed = (_e: { target: unknown }) => {};
    vi.stubGlobal("document", {
      addEventListener: (_type: string, listener: typeof failed) => {
        failed = listener;
      },
    });
    for (const name of ["adding", "marks"]) vi.doMock(`../public/js/library/${name}.js`, () => ({}));
    vi.doMock("../public/js/library/preselect.js", () => ({ mountPreselect: () => {} }));
    vi.doMock("../public/js/library/your-page.js", () => ({ mountYourPage: () => {} }));
    vi.doMock("../public/js/library/regions.js", () => ({ need: () => {} }));
    vi.doMock("../public/js/library/viewing.js", () => ({ idle: () => {} }));
    // By a built path: the test types have no DOM.
    const { mountOwn } = await import(/* @vite-ignore */ `${import.meta.dirname}/../public/js/library/own.js`);
    let done = () => {};
    const load = vi.fn(async () => done());
    mountOwn(
      {
        on: (_keys: string[], read: () => void) => {
          done = read;
        },
      },
      { load },
    );
    failed({ target: new Img() });
    expect(load, "a fresh picture").toHaveBeenCalledTimes(0);
    now += PICTURE_MS;
    failed({ target: new Img() });
    failed({ target: new Img() });
    expect(load, "an old picture, then one of the new read").toHaveBeenCalledTimes(1);
  });
});

// The first read of the library: a signed-out answer goes to sign-in, not to a Try Again. A stub api and global.
describe("the library read", () => {
  const assign = vi.fn();

  beforeEach(() => {
    vi.stubGlobal("location", { pathname: "/library", search: "", assign });
    vi.stubGlobal("history", { replaceState: vi.fn() });
    vi.stubGlobal("addEventListener", () => {});
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    assign.mockClear();
  });

  const mount = (...replies: unknown[]) => {
    const call = vi.fn(async () => (replies.length > 1 ? replies.shift() : replies[0]));
    const store = createStore(initialState());
    const load = mountRead({ call } as never, store);
    return { call, store, load };
  };

  // Break: a poll that finds nothing new downloads and repaints the whole list, or an edit it should have dropped stays.
  it("an unchanged library keeps the list as drawn, and is drawn again where a write's edit lies over it", async () => {
    const value = { folders: [], files: [], trash: { files: [], folders: [] }, prefs: {} };
    const headers = new Headers({ ETag: '"1"' });
    const { call, store, load } = mount(
      { ok: true, status: 200, value, headers },
      { ok: true, status: 304, value: null, headers },
    );
    // Asked for while the first is on its way: one more read, not two.
    await Promise.resolve();
    await Promise.resolve();
    await Promise.all([load(), load()]);
    expect(call.mock.calls.map(([, , o]: unknown[]) => (o as { headers: object }).headers)).toEqual([
      {},
      { "If-None-Match": '"1"' },
    ]);
    const { tree } = store.get();
    await load();
    expect([store.get().tree === tree, store.get().read]).toEqual([true, 3]);
    store.set({ answer: { ...value, folders: [] } });
    await load();
    expect([store.get().tree === tree, store.get().answer === value]).toEqual([false, true]);
  });

  it("sends a signed-out answer to sign-in, back to /library", async () => {
    const { store } = mount({ ok: false, error: "unauthorized", status: 401 });
    await vi.waitFor(() => expect(assign).toHaveBeenCalledWith("/signin?next=/library"));
    expect(store.get().error).toBeNull();
  });
});
