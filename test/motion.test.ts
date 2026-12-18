// core/motion.js, the one owner of movement: what a glide, a fade, a fold and the selection's tint ask the browser for,
// and that reduced motion asks for nothing. No page: stub elements that record `animate`. Project `node`. Also the phone
// row menu (library/menus.js): its row is tinted while the sheet is open, and the selection is empty once it closes.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// The browser modules are loaded by a built path: the test project's types have no DOM, which they are written against.
const load = (name: string) => import(/* @vite-ignore */ `${import.meta.dirname}/../public/js/${name}.js`);
const { fade, fold, glide, slide, timing } = await load("core/motion");

type Call = { frames: Record<string, unknown>; opts: Record<string, unknown> };
/** A Web Animation the test lands by hand (`land`); a cancelled one is no longer the element's. */
type Run = {
  id: unknown;
  playbackRate: number;
  live: boolean;
  finished: Promise<void>;
  land: () => void;
  reverse: () => void;
  cancel: () => void;
};
const TOKENS: Record<string, string> = {
  "--dur-glide": "280ms",
  "--dur-pop": "220ms",
  "--dur-float": "200ms",
  "--space-4": "16px",
  "--dur-out": "200ms",
  "--ease-move": " cubic-bezier(0.25, 1, 0.5, 1)",
  "--ease-out": "cubic-bezier(0.22, 1, 0.36, 1)",
};
let reduce = false;

function stubEl(over: Record<string, unknown> = {}) {
  const calls: Call[] = [];
  const runs: Run[] = [];
  const el = {
    calls,
    runs,
    removed: false,
    hidden: false,
    style: { removeProperty() {}, setProperty() {} },
    parentElement: {},
    offsetHeight: 36,
    offsetWidth: 200,
    animate(frames: Record<string, unknown>, opts: Record<string, unknown>) {
      calls.push({ frames, opts });
      let land = () => {};
      const run: Run = {
        id: opts.id,
        playbackRate: 1,
        live: true,
        finished: new Promise<void>((done) => {
          land = done;
        }),
        land: () => land(),
        reverse() {
          run.playbackRate *= -1;
        },
        cancel() {
          run.live = false;
        },
      };
      // A slide is landed by hand; every other motion lands at once.
      if (opts.id !== "slide") run.land();
      runs.push(run);
      return run;
    },
    getAnimations: () => runs.filter((r) => r.live),
    remove() {
      el.removed = true;
    },
    ...over,
  };
  return el;
}

beforeEach(() => {
  reduce = false;
  vi.stubGlobal("matchMedia", () => ({ matches: reduce }));
  vi.stubGlobal("document", { documentElement: {} });
  vi.stubGlobal("getComputedStyle", (e: { opacity?: string; position?: string }) => ({
    getPropertyValue: (n: string) => TOKENS[n] ?? "",
    opacity: e.opacity ?? "1",
    position: e.position ?? "sticky",
    rowGap: "2px",
    columnGap: "12px",
  }));
});
afterEach(() => vi.unstubAllGlobals());

const rect = (left: number, top: number, width = 300, height = 36) => ({ left, top, width, height });

describe("timing", () => {
  it("reads the clock from the page's tokens", () => {
    expect(timing()).toEqual({ duration: 280, easing: "cubic-bezier(0.25, 1, 0.5, 1)" });
    expect(timing("--dur-out", "--ease-out")).toEqual({ duration: 200, easing: "cubic-bezier(0.22, 1, 0.36, 1)" });
  });
});

describe("glide", () => {
  it("travels from the rect it was in, mid-glide too, to where it is", () => {
    const el = stubEl();
    glide(el, rect(10, 100), rect(10, 160));
    expect(el.calls[0]?.frames).toEqual({ translate: ["0px -60px", "0 0"] });
    expect(el.calls[0]?.opts).toEqual({ duration: 280, easing: "cubic-bezier(0.25, 1, 0.5, 1)" });
    // A glide taken over from a rect the earlier one had reached half way.
    glide(el, rect(10, 130.5), rect(10, 160));
    expect(el.calls[1]?.frames).toEqual({ translate: ["0px -29.5px", "0 0"] });
  });

  it("grows both sides when one changed, as an aspect-ratio box takes the other from it; not at all when nothing moved", () => {
    const el = stubEl();
    glide(el, rect(0, 0, 272, 204), rect(0, 0, 272, 153), true);
    expect(el.calls[0]?.frames).toEqual({ width: ["272px", "272px"], height: ["204px", "153px"] });
    expect(glide(el, rect(0, 0.4), rect(0, 0), true)).toBeNull();
    expect(el.calls).toHaveLength(1);
  });

  it("asks for nothing under reduced motion", () => {
    reduce = true;
    const el = stubEl();
    expect(glide(el, rect(0, 100), rect(0, 0))).toBeNull();
    expect(el.calls).toHaveLength(0);
  });
});

describe("fade", () => {
  it("fades in from nothing", () => {
    const el = stubEl();
    fade(el, false);
    expect(el.calls[0]?.frames).toEqual({ opacity: ["0", "1"] });
  });

  it("fades out from where it stands, then goes", async () => {
    const el = stubEl({ opacity: "0.4" });
    fade(el, true, undefined, 0.85);
    expect(el.calls[0]?.frames).toEqual({ opacity: ["0.4", "0"], scale: [1, 0.85] });
    expect(el.calls[0]?.opts.fill).toBe("forwards");
    await Promise.resolve();
    await Promise.resolve();
    expect(el.removed).toBe(true);
  });

  it("removes a leaver at once under reduced motion", () => {
    reduce = true;
    const el = stubEl();
    fade(el, true);
    expect(el.calls).toHaveLength(0);
    expect(el.removed).toBe(true);
  });
});

describe("fold", () => {
  it("runs each row's height to nothing, reversed on the way closed, held at the end", async () => {
    const rows = [stubEl(), stubEl()];
    const chevron = stubEl();
    await fold(rows, false, chevron);
    for (const r of rows) {
      expect(r.calls[0]?.frames).toEqual({
        height: ["0px", "36px"],
        minHeight: ["0px", "36px"],
        marginTop: ["-2px", "0px"],
        opacity: [0, 1],
      });
      expect(r.calls[0]?.opts).toMatchObject({ duration: 220, direction: "reverse", fill: "forwards" });
    }
    expect(chevron.calls[0]?.frames).toEqual({ rotate: ["0deg", "90deg"] });
  });

  it("opens forward and lets go at the end, and does nothing under reduced motion", async () => {
    const row = stubEl();
    await fold([row], true);
    expect(row.calls[0]?.opts).toMatchObject({ direction: "normal", fill: "none" });
    reduce = true;
    const still = stubEl();
    await fold([still], false);
    expect(still.calls).toHaveLength(0);
  });

  it("cancel drops every animation the fold started (a fill left behind keeps a row at height 0), and is safe under reduced motion", () => {
    const els = [stubEl(), stubEl(), stubEl()];
    const run = fold([els[0], els[1]], false, els[2]);
    expect(els.map((e) => e.getAnimations().length)).toEqual([1, 1, 1]);
    run.cancel();
    expect(els.map((e) => e.getAnimations().length)).toEqual([0, 0, 0]);
    reduce = true;
    fold([stubEl()], false).cancel();
  });
});

describe("slide", () => {
  const settle = async () => {
    for (let i = 0; i < 3; i++) await Promise.resolve();
  };

  it("takes a panel's width and the row's gap away as it leaves, then hides it and holds nothing", async () => {
    const side = stubEl();
    slide(side, true, -1);
    expect(side.calls[0]?.frames).toEqual({
      opacity: [1, 0],
      translate: ["0 0", "-16px 0"],
      marginInlineEnd: ["0px", "-212px"],
    });
    expect(side.hidden).toBe(false);
    side.runs[0]?.land();
    await settle();
    expect(side.hidden).toBe(true);
    expect(side.getAnimations()).toEqual([]);
  });

  it("turns back from where it is on a change of mind, and lands shown", async () => {
    const side = stubEl();
    slide(side, true, -1);
    slide(side, false, -1);
    expect(side.calls).toHaveLength(1);
    side.runs[0]?.land();
    await settle();
    expect(side.hidden).toBe(false);
    expect(side.getAnimations()).toEqual([]);
  });

  it("shows a hidden panel at once and plays its leaving backward; floating, it only fades", () => {
    const pane = stubEl({ hidden: true, position: "fixed" });
    slide(pane, false, 1);
    expect(pane.hidden).toBe(false);
    expect(pane.calls[0]?.frames).toEqual({ opacity: [1, 0] });
    expect(pane.calls[0]?.opts).toMatchObject({ duration: 200 });
    expect(pane.runs[0]?.playbackRate).toBe(-1);
  });

  it("lands at once under reduced motion, and asks for nothing when already there", () => {
    reduce = true;
    const side = stubEl();
    slide(side, true, -1);
    expect(side.hidden).toBe(true);
    slide(side, true, -1);
    expect(side.calls).toHaveLength(0);
  });
});

describe("the phone's row menu", () => {
  it("tints its row while the sheet is open and leaves the selection empty once it closes", async () => {
    let closed: (() => void) | undefined;
    vi.doMock("../public/js/core/menu-sheet.js", () => ({
      openFileMenu: (_phone: boolean, o: { closed?: () => void }) => {
        closed = o.closed;
      },
    }));
    const classes = new Set<string>();
    const row = { classList: { add: (c: string) => classes.add(c), remove: (c: string) => classes.delete(c) } };
    const more = { getBoundingClientRect: () => ({ left: 0, bottom: 0 }) };
    vi.stubGlobal("CSS", { escape: (s: string) => s });
    vi.stubGlobal("document", {
      addEventListener() {},
      querySelector: (q: string) => (q.includes("[data-act") ? more : row),
    });
    vi.stubGlobal("addEventListener", () => {});
    const { initialState, store } = await load("library/state");
    const { build } = await load("library/tree");
    const { perform } = await load("library/commands");
    await load("library/menus");
    const file = { id: "a", name: "a.pdf", ext: "pdf", kind: "document", bytes: 1, status: "ready", updatedAt: 1 };
    const tree = build(
      {
        folders: [],
        trash: { files: [], folders: [] },
        files: [{ ...file, selected: false, disabled: false, derived: { state: "ready" } }],
      },
      Date.now(),
    );
    store.set({ ...initialState(), tree, layout: "phone", loading: false });
    perform("more", "a", { load() {}, ready: Promise.resolve() });
    expect(classes.has("is-menu")).toBe(true);
    expect(store.get().sel.size).toBe(0);
    closed?.();
    expect(classes.has("is-menu")).toBe(false);
    expect(store.get().sel.size).toBe(0);
  });
});
