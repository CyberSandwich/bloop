// Your Page's changes (library/page-confirm.js): public at once, and what waits after all has a bar whose Undo All asks before it
// makes anything public again. No page: the question, the server and the elements are stand-ins. Project `node`.
import { expect, it, vi } from "vitest";

const { ask, call, buttons } = vi.hoisted(() => ({
  ask: vi.fn<(asked: { title: string }) => Promise<string | null>>(),
  call: vi.fn(async () => ({ ok: true, value: { items: [] } })),
  buttons: new Map<string, () => Promise<void>>(),
}));
vi.mock("../public/js/core/ask.js", () => ({ ask }));
vi.mock("../public/js/core/choose.js", () => ({ choose: vi.fn() }));
vi.mock("../public/js/core/ui.js", () => ({
  byId: () => ({ append: () => {} }),
  el: (_tag: string, attrs: { class: string }) => ({
    addEventListener: (_type: string, press: () => Promise<void>) => buttons.set(attrs.class, press),
    remove: () => {},
  }),
}));
vi.mock("../public/js/page/parts.js", () => ({ call, refused: vi.fn(), saves: async () => true, say: vi.fn() }));
vi.mock("../public/js/library/commands.js", () => ({ go: vi.fn(), holdLeaving: vi.fn() }));
vi.mock("../public/js/library/state.js", () => ({ store: { get: () => ({}) } }));
vi.mock("../public/js/library/tree.js", () => ({ atPage: () => false, onPage: () => false, PAGE: "page" }));

/** Every stand-in's answer has been taken in. */
const quiet = () => new Promise((done) => setTimeout(done));
const opened = async (clean = false) => {
  Object.assign(globalThis, {
    document: { activeElement: null, addEventListener: vi.fn() },
    HTMLElement: class {},
    addEventListener: vi.fn(),
  });
  const { pageConfirm } = await import(
    /* @vite-ignore */ `${import.meta.dirname}/../public/js/library/page-confirm.js`
  );
  call.mockClear();
  return pageConfirm({ take: vi.fn(), load: async () => {}, read: async () => {} }, clean);
};
const page = { name: "ada", waits: true, on: true, undoShows: 0 };
const confirmed = (seen: string) => ["POST", "/api/page/confirm", { seen }];

// Break: an old draft goes public by a look at the page, by the next change, or once the page has a name.
it("what an earlier visit left waits with all that is changed on top of it, until it is confirmed or undone", async () => {
  for (const by of ["confirm", "undo"]) {
    const paint = await opened();
    paint({ ...page, name: null, seen: "old" });
    for (const seen of ["old", "new", "newer"]) {
      paint({ ...page, seen });
      await quiet();
    }
    expect(call).not.toHaveBeenCalled();
    // Refused, it still waits.
    call.mockResolvedValueOnce({ ok: false, error: "rate_limited" } as never);
    await buttons.get(`framed fm-page-${by}`)?.();
    await quiet();
    paint({ ...page, seen: "newest" });
    await quiet();
    expect(call.mock.calls).toEqual([["POST", `/api/page/${by}`, { seen: "newer" }]]);
    await buttons.get(`framed fm-page-${by}`)?.();
    await quiet();
    paint({ ...page, waits: false, seen: "done" });
    paint({ ...page, seen: "next" });
    await quiet();
    expect(call.mock.calls.slice(1)).toEqual([["POST", `/api/page/${by}`, { seen: "newest" }], confirmed("next")]);
  }

  // Undo All asks with the count before anything is public again, and Cancel sends nothing.
  const paint = await opened();
  const press = async (undoShows: number) => {
    paint({ name: "ada", seen: "s1", waits: true, on: true, undoShows });
    await buttons.get("framed fm-page-undo")?.();
  };
  ask.mockClear();
  ask.mockResolvedValue(null);
  await press(2);
  expect(ask.mock.calls[0]?.[0].title).toBe("Make 2 Items Public Again?");
  expect(call).not.toHaveBeenCalled();
  ask.mockResolvedValue("Undo All");
  await press(2);
  expect(call.mock.calls).toEqual([["POST", "/api/page/undo", { seen: "s1" }]]);
  // Nothing comes back: there is nothing to ask.
  await press(0);
  expect([ask.mock.calls.length, call.mock.calls.length]).toEqual([2, 2]);

  // A change from elsewhere (a file dropped on Your Page in the sidebar) is confirmed by itself only where nothing waited
  // before it, so that it takes nothing an earlier visit left there along.
  for (const [answer, clean] of [
    [{ ok: true, value: { waits: false } }, true],
    [{ ok: true, value: { waits: true } }, false],
    [{ ok: false, error: "offline" }, false],
  ] as const) {
    const started: unknown[] = [];
    const asked: string[] = [];
    vi.doMock("../public/js/core/api.js", () => ({
      createApi: () => ({ call: async (_method: string, path: string) => asked.push(path) && answer }),
    }));
    vi.doMock("../public/js/core/sheet.js", () => ({ styled: async () => {} }));
    vi.doMock("../public/js/core/toast.js", () => ({ toast: vi.fn() }));
    vi.doMock("../public/js/library/page-space.js", () => ({
      startYourPage: (_state: object, _host: object, is: boolean) => started.push(is),
    }));
    vi.resetModules();
    const { mountYourPage } = await import(
      /* @vite-ignore */ `${import.meta.dirname}/../public/js/library/your-page.js`
    );
    const lying = (...ids: string[]) => ({
      answer: { switches: { public: "on" } },
      tree: { page: { all: ids.map((id) => ({ id })) } },
    });
    let now = lying("a");
    let changed = () => {};
    mountYourPage({ get: () => now, on: (_keys: string[], run: () => void) => (changed = run) }, {});
    // Asked before anything here can change it.
    expect(asked).toEqual(["/api/page"]);
    await quiet();
    expect(started).toEqual([]);
    now = lying("a", "b");
    changed();
    await vi.waitFor(() => expect(started).toEqual([clean]));
    expect(asked).toEqual(["/api/page"]);
  }
});
