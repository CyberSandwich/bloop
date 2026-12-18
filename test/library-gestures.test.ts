// The file manager's pointer work that holds logic: what a press starts, the sizes a resize allows and keeps, the saved
// columns and what a drag or the columns menu does to them, the rows a marquee covers, where a dragged row may drop, and
// that a long press is not also a click. No page: stub elements and listeners. Project `node`.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../public/js/core/toast.js", () => ({ toast: vi.fn() }));

// The browser modules are loaded by a built path: the test project's types have no DOM, which they are written against.
const load = (name: string) => import(/* @vite-ignore */ `${import.meta.dirname}/../public/js/${name}.js`);
const { columnAt, covered, dropsOn, edgeSpeed, gestureOf, paneSize, reorder, sideSize } = await load("library/gesture");
const { COLUMN_CHOICES, moved, movable, placed, savedName, swapped, toggled } = await load("library/col-order");

/** What the page's code takes for an Element, in a page with none. */
class FakeElement {}

/** An element that answers `closest` for the selectors it is inside of. */
const inside = (...selectors: string[]) => {
  const el = Object.assign(new FakeElement(), {
    dataset: { id: "r1" },
    closest: (s: string) =>
      selectors.some((x) =>
        s
          .split(",")
          .map((p) => p.trim())
          .includes(x),
      )
        ? el
        : null,
  });
  return el;
};
const WIDE = { phone: false, trash: false };
const PHONE = { phone: true, trash: false };

describe("what a press starts", () => {
  it.each([
    ["an edge", [".fm-edge"], WIDE, "side"],
    ["the divider", ["#divide"], WIDE, "pane"],
    ["a heading", [".fm-head .fm-cols > [data-c]", ".fm-head", "#files"], WIDE, "head"],
    ["the free room", ["#files"], WIDE, "band"],
    ["a row on the phone", ["#files", ".fm-row"], PHONE, "press"],
    ["a chooser's row on the phone", ["#files", ".fm-row"], { ...PHONE, chooser: true }, "press"],
  ])("%s", (_name, at, on, gesture) => {
    expect(gestureOf(inside(...at), on)).toBe(gesture);
  });

  it.each([
    ["a row on a desk", ["#files", ".fm-row"], WIDE],
    ["a button in a row on the phone", ["#files", ".fm-row", "button"], PHONE],
    ["the header's free room", ["#files", ".fm-head"], WIDE],
    ["a button", ["#files", "button"], WIDE],
    [
      "a heading in Trash, whose columns are fixed",
      [".fm-head .fm-cols > [data-c]", "#files"],
      { phone: false, trash: true },
    ],
    ["a heading on the phone", [".fm-head .fm-cols > [data-c]", "#files"], PHONE],
    ["the free room on the phone, which has no marquee", ["#files"], PHONE],
    ["the top bar", [], WIDE],
    // A chooser's ticks change by a tap alone: a marquee there would replace them, and it keeps no sizes.
    ["a chooser's free room", ["#files"], { ...WIDE, chooser: true }],
    ["a chooser's heading", [".fm-head .fm-cols > [data-c]", ".fm-head", "#files"], { ...WIDE, chooser: true }],
    ["a chooser's divider", ["#divide"], { ...WIDE, chooser: true }],
  ])("%s starts none", (_name, at, on) => {
    expect(gestureOf(inside(...at), on)).toBeNull();
  });
});

describe("resizing", () => {
  it("hides the sidebar dragged under 140 px, and never widens it past 280", () => {
    expect(sideSize(139)).toEqual({ hidden: true, width: 139 });
    expect(sideSize(140).hidden).toBe(false);
    expect(sideSize(900)).toEqual({ hidden: false, width: 280 });
  });

  it("closes the pane dragged under 140 px, and never narrows it past its minimum", () => {
    expect(paneSize(139, 280).off).toBe(true);
    expect(paneSize(200, 280)).toEqual({ off: false, width: 280 });
    expect(paneSize(400, 280)).toEqual({ off: false, width: 400 });
  });
});

describe("the sizes this device keeps", () => {
  const app = {
    props: new Map<string, string>(),
    style: { setProperty: (_k: string, _v: string) => {}, removeProperty: (_k: string) => {} },
  };
  const kept = new Map<string, string>();

  beforeEach(() => {
    vi.resetModules();
    kept.clear();
    app.props.clear();
    app.style.setProperty = (k: string, v: string) => void app.props.set(k, v);
    app.style.removeProperty = (k: string) => void app.props.delete(k);
    vi.stubGlobal("localStorage", {
      getItem: (k: string) => kept.get(k) ?? null,
      setItem: (k: string, v: string) => void kept.set(k, v),
      removeItem: (k: string) => void kept.delete(k),
    });
    vi.stubGlobal("document", { getElementById: () => app });
    vi.stubGlobal("addEventListener", () => {});
  });
  afterEach(() => vi.unstubAllGlobals());

  /** A fresh page: its store and the sizes module over this device's storage. */
  async function page() {
    const state = await load("library/state");
    const sizes = await load("library/sizes");
    return { store: state.createStore(state.initialState()), ...sizes };
  }

  it("keeps a width and puts it back on the next visit, within what a drag allows", async () => {
    const first = await page();
    first.keepWidth("side", 220);
    first.keepWidth("pane", 400);
    expect(app.props.get("--side-w")).toBe("220px");
    app.props.clear();
    const next = await page();
    next.mountSizes(next.store);
    expect(app.props.get("--side-w")).toBe("220px");
    expect(app.props.get("--pane-w")).toBe("400px");
  });

  it("clamps a kept sidebar width, and drops what is not a width", async () => {
    kept.set("fm.sizes", JSON.stringify({ side: 5000, pane: "wide", paneOn: "no" }));
    const { store, mountSizes } = await page();
    mountSizes(store);
    expect(app.props.get("--side-w")).toBe("280px");
    expect(app.props.has("--pane-w")).toBe(false);
    expect(store.get().paneOn).toBe(true);
  });

  it("puts the default back when the width is reset, and keeps that", async () => {
    const { keepWidth, store, mountSizes } = await page();
    keepWidth("side", 200);
    keepWidth("side", null);
    expect(app.props.has("--side-w")).toBe(false);
    mountSizes(store);
    expect(app.props.has("--side-w")).toBe(false);
  });

  it("keeps whether the sidebar and the pane are shown", async () => {
    const first = await page();
    first.mountSizes(first.store);
    first.store.set({ sideHidden: true, paneOn: false });
    first.store.flush();
    const next = await page();
    next.mountSizes(next.store);
    expect(next.store.get().sideHidden).toBe(true);
    expect(next.store.get().paneOn).toBe(false);
  });
});

describe("the columns an account saves", () => {
  it("lists what the account can show, as the server accepts them", () => {
    expect(COLUMN_CHOICES).toEqual(["mod", "created", "presented", "size", "kind", "slides"]);
  });

  it("puts the shown columns in their new order, never the stand-in Recents draws for Modified", () => {
    expect(placed(["mod", "size", "kind"], ["kind", "mod", "size"])).toEqual(["kind", "mod", "size"]);
    expect(placed(["mod", "size"], ["size", "used"])).toEqual(["size", "mod"]);
    expect(savedName("used")).toBe("mod");
  });

  it("keeps a place for a column the view does not show", () => {
    expect(placed(["mod", "size", "kind"], ["kind", "mod"])).toEqual(["kind", "size", "mod"]);
  });

  it("shows a column at the end, hides one in place, and swaps one for another where it stood", () => {
    expect(toggled(["mod", "size"], "kind")).toEqual(["mod", "size", "kind"]);
    expect(toggled(["mod", "size"], "mod")).toEqual(["size"]);
    expect(swapped(["mod", "size"], "mod", "created")).toEqual(["created", "size"]);
  });

  it("moves a column by places, and none past either end", () => {
    expect(moved(["mod", "size", "kind"], "mod", 1)).toEqual(["size", "mod", "kind"]);
    expect(moved(["mod", "size", "kind"], "kind", -1)).toEqual(["mod", "kind", "size"]);
    expect(moved(["mod", "size"], "absent", 1)).toEqual(["mod", "size"]);
  });

  it("fixes Trash's columns, and Recents' Last Used takes Modified's place", () => {
    expect(movable("trash", ["mod"])).toEqual([]);
    expect(movable("recents", ["mod", "size"])).toEqual(["used", "size"]);
  });
});

describe("saving the columns", () => {
  let sent: unknown[];
  let answer: { ok: boolean; status: number };

  beforeEach(() => {
    vi.resetModules();
    sent = [];
    answer = { ok: true, status: 200 };
    vi.stubGlobal("fetch", async (_path: string, init: { body: string }) => {
      sent.push(JSON.parse(init.body));
      return {
        ...answer,
        text: async () => "{}",
        headers: { get: (n: string) => (n === "X-Bloop" ? "1" : null) },
      };
    });
  });
  afterEach(() => vi.unstubAllGlobals());

  it("sends the columns once a drag has them shown, and keeps them", async () => {
    const { store } = await load("library/state");
    const { savePrefs } = await load("library/prefs");
    store.set({ cols: ["size", "mod"] });
    await savePrefs({ cols: ["size", "mod"] }, { cols: ["mod", "size"] });
    expect(sent).toEqual([{ cols: ["size", "mod"] }]);
    expect(store.get().cols).toEqual(["size", "mod"]);
  });

  it("puts the columns the drag began with back when the save is refused", async () => {
    const { store } = await load("library/state");
    const { savePrefs } = await load("library/prefs");
    answer = { ok: false, status: 400 };
    store.set({ cols: ["size", "mod"] });
    await savePrefs({ cols: ["size", "mod"] }, { cols: ["mod", "size"] });
    expect(store.get().cols).toEqual(["mod", "size"]);
  });

  it("puts back what the page held when a change from the menu is refused", async () => {
    const { store } = await load("library/state");
    const { savePrefs } = await load("library/prefs");
    answer = { ok: false, status: 500 };
    store.set({ cols: ["mod", "size"] });
    await savePrefs({ cols: toggled(store.get().cols, "kind") });
    expect(store.get().cols).toEqual(["mod", "size"]);
  });
});

describe("the marquee", () => {
  const rows = [
    { id: "a", rect: { left: 0, right: 300, top: 0, bottom: 40 } },
    { id: "b", rect: { left: 0, right: 300, top: 40, bottom: 80 } },
    { id: "c", rect: { left: 0, right: 300, top: 80, bottom: 120 } },
  ];

  it("covers the rows the band touches, not the ones it only borders", () => {
    expect(covered(rows, [10, 30, 50, 90])).toEqual(["a", "b", "c"]);
    expect(covered(rows, [10, 40, 50, 80])).toEqual(["b"]);
    expect(covered(rows, [400, 0, 500, 120])).toEqual([]);
  });

  it("follows the page as it scrolls under a band that has not moved", () => {
    // The rows were read at scroll 0; the page has since scrolled 40 px, so they are 40 px higher now.
    expect(covered(rows, [10, 0, 50, 30], [0, 40])).toEqual(["b"]);
  });
});

describe("where a dragged row may drop", () => {
  const tree = new Map([
    ["a", { parent: null }],
    ["b", { parent: "a" }],
    ["c", { parent: "b" }],
    ["d", { parent: null }],
  ]);

  it("refuses a folder onto itself and onto its own child", () => {
    expect(dropsOn(tree, ["a"], "a")).toBe(false);
    expect(dropsOn(tree, ["a"], "c")).toBe(false);
    expect(dropsOn(tree, ["d", "a"], "b")).toBe(false);
  });

  it("takes a folder onto another, the top, and a file onto its own folder", () => {
    expect(dropsOn(tree, ["a"], "d")).toBe(true);
    expect(dropsOn(tree, ["c"], "root")).toBe(true);
    expect(dropsOn(tree, ["c"], "a")).toBe(true);
  });

  it("ends a loop in the data rather than the page", () => {
    const loop = new Map([
      ["x", { parent: "y" }],
      ["y", { parent: "x" }],
    ]);
    expect(dropsOn(loop, ["z"], "x")).toBe(true);
  });
});

describe("ordering the sidebar", () => {
  it("moves ids to a place among the shown ones", () => {
    expect(reorder(["a", "b", "c"], ["c"], 0)).toEqual(["c", "a", "b"]);
    expect(reorder(["a", "b", "c"], ["a"], 3)).toEqual(["b", "c", "a"]);
    expect(reorder(["a", "b", "c"], ["a", "b"], 3)).toEqual(["c", "a", "b"]);
  });

  it("adds ids it did not hold, and says nothing moved when they stay", () => {
    expect(reorder(["a"], ["z"], 1)).toEqual(["a", "z"]);
    expect(reorder(["a", "b"], ["a"], 0)).toBeNull();
    expect(reorder(["a", "b"], ["a"], 1)).toBeNull();
  });
});

describe("a dragged column", () => {
  const places = [
    { left: 100, width: 80 },
    { left: 200, width: 80 },
    { left: 300, width: 80 },
  ];

  it("takes a neighbour's place once its leading edge passes that one's middle", () => {
    expect(columnAt(places, 0, 100)).toBe(0);
    expect(columnAt(places, 0, 160)).toBe(0);
    expect(columnAt(places, 0, 170)).toBe(1);
    expect(columnAt(places, 0, 220)).toBe(1);
    expect(columnAt(places, 0, 270)).toBe(2);
    expect(columnAt(places, 2, 300)).toBe(2);
    expect(columnAt(places, 2, 230)).toBe(1);
  });

  it("is passed by its trailing edge going back, so the place just left is not taken back at once", () => {
    // Moved from 0 to 1: its left edge must come back past the middle of the column now at 0 (140).
    expect(columnAt(places, 1, 150)).toBe(1);
    expect(columnAt(places, 1, 130)).toBe(0);
  });
});

describe("a drag near the edge of the page", () => {
  it("scrolls faster the nearer the edge, none in the middle", () => {
    expect(edgeSpeed(400, 100, 800, 64, 18)).toBe(0);
    expect(edgeSpeed(100, 100, 800, 64, 18)).toBe(-18);
    expect(edgeSpeed(132, 100, 800, 64, 18)).toBe(-9);
    expect(edgeSpeed(800, 100, 800, 64, 18)).toBe(18);
  });
});

describe("a long press", () => {
  type Listener = (e: Record<string, unknown>) => void;
  let listeners: { type: string; fn: Listener; signal?: AbortSignal | undefined }[];
  let menu: ReturnType<typeof vi.fn<(press: unknown) => void>>;
  let down: (e: unknown) => void;

  const fire = (type: string, e: Record<string, unknown> = {}) => {
    for (const l of [...listeners]) if (l.type === type && !l.signal?.aborted) l.fn(e);
  };
  const press = () => {
    const target = inside("#files", ".fm-row");
    down({ target, button: 0, pointerType: "mouse", clientX: 5, clientY: 6, timeStamp: performance.now() });
  };
  const click = () => {
    const e = { preventDefault: vi.fn(), stopImmediatePropagation: vi.fn() };
    fire("click", e);
    return e;
  };

  beforeEach(async () => {
    vi.useFakeTimers();
    vi.resetModules();
    vi.stubGlobal("Element", FakeElement);
    listeners = [];
    vi.stubGlobal("addEventListener", (type: string, fn: Listener, opts?: { signal?: AbortSignal }) =>
      listeners.push({ type, fn, signal: opts?.signal }),
    );
    const state = await load("library/state");
    state.store.set({ layout: "phone" });
    // The press runs `row-press`, whatever the page registered for it (the Library's row menu).
    const commands = await load("library/commands");
    menu = vi.fn<(press: unknown) => void>();
    commands.register([
      { id: "row-press", label: "", keys: [], when: () => true, run: (arg: string) => menu(commands.pressOf(arg)) },
    ]);
    const { start } = await load("library/pointer");
    // What the modules listened for as they loaded is not the gestures'.
    listeners.length = 0;
    down = start().down;
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("opens the row's menu once held, and the click that follows the release is not a click", () => {
    press();
    vi.advanceTimersByTime(499);
    expect(menu).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(menu).toHaveBeenCalledWith({ id: "r1", at: { x: 5, y: 6 } });
    fire("pointerup");
    expect(click().preventDefault).toHaveBeenCalled();
    expect(click().preventDefault).not.toHaveBeenCalled();
  });

  it("is no menu, and no swallowed click, when the finger lifts first", () => {
    press();
    vi.advanceTimersByTime(300);
    fire("pointerup");
    vi.advanceTimersByTime(1000);
    expect(menu).not.toHaveBeenCalled();
    expect(click().preventDefault).not.toHaveBeenCalled();
  });

  it("is no menu when the finger slides", () => {
    press();
    fire("pointermove", { clientX: 40, clientY: 6 });
    vi.advanceTimersByTime(1000);
    expect(menu).not.toHaveBeenCalled();
  });

  it("does not take the next, unrelated click when no click followed the menu", () => {
    press();
    vi.advanceTimersByTime(600);
    expect(menu).toHaveBeenCalledTimes(1);
    // The menu took the release: no click came. The next press starts clean.
    fire("pointerdown");
    expect(click().preventDefault).not.toHaveBeenCalled();
  });

  it("leaves the menu to the context menu event that comes with it on Android", () => {
    press();
    vi.advanceTimersByTime(600);
    const c = { preventDefault: vi.fn(), stopImmediatePropagation: vi.fn() };
    fire("contextmenu", c);
    expect(c.preventDefault).toHaveBeenCalled();
    expect(c.stopImmediatePropagation).toHaveBeenCalled();
  });
});
