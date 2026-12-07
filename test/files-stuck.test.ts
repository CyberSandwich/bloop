// When the list's header counts as stuck and when a short list holds whole (library/stuck.js). No page: a stub document,
// window and store. Project `node`.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// core/ui.js listens on the window as it loads.
vi.stubGlobal("addEventListener", () => {});
const { mountStuck } = await import("../public/js/library/stuck.js");

type Scene = {
  layout: string;
  head: boolean;
  headTop: number;
  at: number;
  listHeight: number;
  innerHeight: number;
  scrollY: number;
};

const classes = new Set<string>();
let scene: Scene;
let onScroll: () => void;

const files = {
  offsetHeight: 0,
  classList: { toggle: (c: string, on: boolean) => (on ? classes.add(c) : classes.delete(c)) },
  querySelector: () => (scene.head ? { getBoundingClientRect: () => ({ top: scene.headTop }) } : null),
};

function mount(over: Partial<Scene>) {
  scene = {
    layout: "wide",
    head: true,
    headTop: 18,
    at: 18,
    listHeight: 3000,
    innerHeight: 800,
    scrollY: 400,
    ...over,
  };
  files.offsetHeight = scene.listHeight;
  vi.stubGlobal("innerHeight", scene.innerHeight);
  vi.stubGlobal("scrollY", scene.scrollY);
  mountStuck({ get: () => ({ layout: scene.layout }), on: () => {} } as never);
}

beforeEach(() => {
  classes.clear();
  vi.stubGlobal("document", { getElementById: () => files });
  vi.stubGlobal("getComputedStyle", () => ({ top: `${scene.at}px` }));
  vi.stubGlobal("addEventListener", (_: string, f: () => void) => {
    onScroll = f;
  });
});
afterEach(() => vi.unstubAllGlobals());

describe("stuck header", () => {
  it("is stuck once a tall list's header reaches its place and the page has scrolled", () => {
    mount({});
    expect([...classes]).toEqual(["is-stuck"]);
  });

  it("is not stuck before the page scrolls, or while the header is still below its place", () => {
    mount({ scrollY: 0 });
    expect(classes.has("is-stuck")).toBe(false);
    mount({ headTop: 60 });
    expect(classes.has("is-stuck")).toBe(false);
  });

  it("holds a list that fits the window whole, and never marks it stuck", () => {
    mount({ listHeight: 500 });
    expect([...classes]).toEqual(["is-short"]);
  });

  it("marks nothing on the phone, or when there is no header", () => {
    mount({ layout: "phone" });
    expect([...classes]).toEqual([]);
    mount({ head: false });
    expect([...classes]).toEqual([]);
  });

  it("follows the page's scroll", () => {
    mount({ scrollY: 0 });
    expect(classes.has("is-stuck")).toBe(false);
    scene.scrollY = 200;
    vi.stubGlobal("scrollY", 200);
    onScroll();
    expect(classes.has("is-stuck")).toBe(true);
  });
});
