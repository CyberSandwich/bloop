// What a file chooser may run while its page shows something else, and a signed-out first read. No page. Project `node`.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mayRun } from "../public/js/library/commands.js";
import { mountRead } from "../public/js/library/read.js";
import { createStore, initialState } from "../public/js/library/state.js";

// Break: with no library behind the list a row's menu offers what only an account can do, and the server refuses it.
describe("a file chooser with no library behind it", () => {
  it("runs nothing while its page shows something else: a key after Present must not trash what is on screen", () => {
    const s = { ...initialState(), chooser: true };
    for (const id of ["trash", "large", "upload"])
      expect([mayRun(s, id), mayRun({ ...s, away: true }, id)]).toEqual([true, false]);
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
