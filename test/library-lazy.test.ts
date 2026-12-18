// The file manager's table of lazy regions (library/regions.js): no region is in the library's first load, and need and warm
// memoize, start only on need, and forgive a failed fetch. No page. Project `node`.
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mountRead } from "../public/js/library/read.js";
import { createStore, initialState } from "../public/js/library/state.js";
import { file } from "./library-fixtures.ts";

const JS = resolve(import.meta.dirname, "../public/js");
const LIBRARY = `${JS}/library`;

/** Each region's module, as the table names it. */
const tables = [`${LIBRARY}/regions.js`];
const regions = tables.flatMap((table) =>
  [...readFileSync(table, "utf8").matchAll(/import\("(\.\/[^"]+)"\)/g)].map((m) => resolve(LIBRARY, m[1] ?? "")),
);

/** Every module a page's entry reaches by static imports and re-exports, the entry included. */
function staticGraph(entry: string): Set<string> {
  const seen = new Set<string>();
  const walk = (file: string) => {
    if (seen.has(file)) return;
    seen.add(file);
    const code = readFileSync(file, "utf8");
    for (const m of code.matchAll(/^(?:import|export)\b[^;]*?\bfrom\s+"(\.[^"]+)"|^import\s+"(\.[^"]+)"/gm))
      walk(resolve(dirname(file), m[1] ?? m[2] ?? ""));
  };
  walk(entry);
  return seen;
}

describe("the first load of /library", () => {
  it("lists every region of the table", () => {
    expect(regions.length).toBeGreaterThan(10);
    expect(regions).toContain(`${LIBRARY}/chrome.js`);
    expect(regions).toContain(`${LIBRARY}/pane.js`);
  });

  it("reaches no region, nor the table, by a static import", () => {
    const graph = staticGraph(`${JS}/library.js`);
    expect(graph.size).toBeGreaterThan(10);
    expect([...graph].filter((f) => regions.includes(f) || tables.includes(f))).toEqual([]);
  });

  it("asks for the library before it fetches the first region", () => {
    const boot = readFileSync(`${JS}/library.js`, "utf8");
    expect(boot.indexOf("mountRead(")).toBeGreaterThan(0);
    expect(boot.indexOf("mountRead(")).toBeLessThan(boot.indexOf('import("./library/'));
  });
});

/** Stands a region's module in: `start` when it has one, and a count of how often it was fetched. Throws its first `failures` fetches. */
const fetches: Record<string, number> = {};
const starts = vi.fn(() => ({ started: true }));
const region =
  (name: string, failures = 0, start = true) =>
  async () => {
    fetches[name] = (fetches[name] ?? 0) + 1;
    if (fetches[name] <= failures) throw new Error(`${name} did not load`);
    return start ? { start: starts } : { plain: true };
  };
const styled = vi.fn(async (_href: string) => {});

vi.mock("../public/js/library/pane.js", () => ({ plain: true }));
vi.mock("../public/js/library/large.js", () => ({ plain: true }));
vi.mock("../public/js/core/lazy.js", () => ({ styled }));
/** A region's file a deploy removed: its import() rejects, as a 404 does. */
vi.mock("../public/js/library/fix.js", () => {
  throw new Error("404");
});
const shown: { title: string; action: { label: string; run: () => void } }[] = [];
vi.mock("../public/js/core/toast.js", () => ({ toast: (t: (typeof shown)[number]) => shown.push(t) }));

describe("createParts", () => {
  afterEach(() => vi.restoreAllMocks());

  it("fetches a region once however it is asked, and starts it only on need", async () => {
    const { createParts } = await import("../public/js/library/regions.js");
    const { need, warm } = createParts({ sort: region("sort") });
    warm("sort");
    warm("sort");
    await vi.waitFor(() => expect(fetches.sort).toBe(1));
    expect(starts).not.toHaveBeenCalled();
    const [a, b] = await Promise.all([need("sort"), need("sort")]);
    expect(a).toBe(b);
    expect(starts).toHaveBeenCalledTimes(1);
    expect(fetches.sort).toBe(1);
  });

  it("forgives a failed warm: the next need fetches again and starts", async () => {
    const { createParts } = await import("../public/js/library/regions.js");
    const { need, warm } = createParts({ trash: region("trash", 1) });
    warm("trash");
    await vi.waitFor(() => expect(fetches.trash).toBe(1));
    await new Promise((r) => setTimeout(r));
    expect(await need("trash")).toEqual({ started: true });
    expect(fetches.trash).toBe(2);
  });

  it("answers null for a failed need, says so once, and tries again on the next", async () => {
    const say = vi.spyOn(console, "error").mockImplementation(() => {});
    const { createParts } = await import("../public/js/library/regions.js");
    const { need } = createParts({ more: region("more", 1) });
    expect(await need("more")).toBeNull();
    expect(say).toHaveBeenCalledTimes(1);
    expect(await need("more")).toEqual({ started: true });
    expect(fetches.more).toBe(2);
  });
});

describe("a region whose file a deploy removed", () => {
  it("shows its Didn't Load toast with a Reload action, and answers null", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const { ready } = await import("../public/js/library/pending.js");
    expect(await ready("fix", "Repair")).toBeNull();
    expect(shown).toHaveLength(1);
    expect(shown[0]).toMatchObject({ title: "Repair Didn't Load", action: { label: "Reload" } });
  });
});

// The first read of the library: asked for at once, again when the network comes back, and a signed-out answer goes to
// sign-in instead of a Try Again stub. A stub api and global.
describe("the library read", () => {
  const listed = (...names: string[]) => ({
    ok: true,
    value: { folders: [], files: names.map((n) => file(n, n)), trash: { files: [], folders: [] }, prefs: {} },
  });
  const shownNames = (store: ReturnType<typeof createStore>) => store.get().tree?.all.map((i) => i.name);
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

  const mount = (...replies: unknown[]) => {
    const call = vi.fn(async () => (replies.length > 1 ? replies.shift() : replies[0]));
    const store = createStore(initialState());
    mountRead({ call } as never, store);
    return { call, store };
  };

  it("is sent before mountRead returns, so nothing the page loads next can delay it", async () => {
    const { call, store } = mount(listed("a.pdf"));
    expect(call).toHaveBeenCalled();
    await vi.waitFor(() => expect(shownNames(store)).toEqual(["a.pdf"]));
  });

  it("reads again when the network comes back, and the list shown stays meanwhile", async () => {
    const { store } = mount(listed("a.pdf"), listed("b.pdf"));
    await vi.waitFor(() => expect(shownNames(store)).toEqual(["a.pdf"]));
    listeners.online?.();
    expect(shownNames(store)).toEqual(["a.pdf"]);
    await vi.waitFor(() => expect(shownNames(store)).toEqual(["b.pdf"]));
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

describe("the /library regions", () => {
  it("draw with their sheets, and a module with no start answers itself", async () => {
    styled.mockClear();
    const { need, warm } = await import("../public/js/library/regions.js");
    warm("large");
    await vi.waitFor(() => expect(styled).toHaveBeenCalledWith("/css/library-large.css"));
    expect(styled).toHaveBeenCalledWith("/css/library-pane.css");
    expect(await need("large")).toEqual({ plain: true });
    expect(await need("pane")).toEqual({ plain: true });
  });
});
