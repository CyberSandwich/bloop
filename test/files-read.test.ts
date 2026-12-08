// The first read of the library's library: asked for at once, again when the network comes back, and a signed-out answer goes to
// sign-in instead of a Try Again stub. No page: a stub api and global. Project `node`.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createStore, initialState } from "../public/js/library/files-state.js";
import { mountRead } from "../public/js/library/read.js";

const library = { ok: true, value: { folders: [], files: [], trash: { files: [], folders: [] }, prefs: {} } };
const assign = vi.fn();
const listeners: Record<string, () => void> = {};

beforeEach(() => {
  vi.stubGlobal("location", { search: "", assign });
  vi.stubGlobal("history", { replaceState: vi.fn() });
  vi.stubGlobal("addEventListener", (name: string, run: () => void) => {
    listeners[name] = run;
  });
});
afterEach(() => {
  vi.unstubAllGlobals();
  assign.mockClear();
});

const mount = (reply: unknown) => {
  const call = vi.fn(async () => reply);
  const store = createStore(initialState());
  mountRead({ call } as never, store);
  return { call, store };
};

describe("the library read", () => {
  it("is sent before mountRead returns, so nothing the page loads next can delay it", () => {
    const { call } = mount(library);
    expect(call).toHaveBeenCalledTimes(1);
  });

  it("reads again when the network comes back, and the list shown stays meanwhile", async () => {
    const { call, store } = mount(library);
    await vi.waitFor(() => expect(store.get().tree).not.toBeNull());
    listeners.online?.();
    expect(call).toHaveBeenCalledTimes(2);
    expect(store.get().tree).not.toBeNull();
  });

  it("sends a signed-out answer to sign-in, back to /library", async () => {
    const { store } = mount({ ok: false, error: "unauthorized", status: 401 });
    await vi.waitFor(() => expect(assign).toHaveBeenCalledWith("/signin?next=/library"));
    expect(store.get().error).toBeNull();
  });

  it("shows any other failure as the list's error", async () => {
    const { store } = mount({ ok: false, error: "service_down", status: 503 });
    await vi.waitFor(() => expect(store.get().error).toBe("service_down"));
    expect(assign).not.toHaveBeenCalled();
  });
});
