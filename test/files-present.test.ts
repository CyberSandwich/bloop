// Presenting in the large view (viewer-present.js, library/large.js): the layout is the body's class, so a refused full
// screen still presents; stopping leaves no class and puts focus back. Project `node`.
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const classes = new Set<string>();
const focused: string[] = [];

/** A button that records that it took focus. */
const button = (name: string) => ({
  hidden: false,
  offsetHeight: 44,
  focus: () => focused.push(name),
  addEventListener: vi.fn(),
  querySelector: () => null,
});

beforeEach(() => {
  classes.clear();
  focused.length = 0;
  const present = button("present");
  // core/ui.js listens for keys at import.
  vi.stubGlobal("addEventListener", () => {});
  vi.stubGlobal("document", {
    body: {
      classList: {
        contains: (c: string) => classes.has(c),
        toggle: (c: string, on: boolean) => (on ? classes.add(c) : classes.delete(c)),
      },
    },
    activeElement: present,
    // Full screen is refused, as on iPhone or without a gesture.
    fullscreenEnabled: true,
    fullscreenElement: null,
    addEventListener: () => {},
  });
});
afterEach(() => vi.unstubAllGlobals());

async function stage() {
  const { createPresenter } = await import("../public/js/viewer-present.js");
  const view = {
    ...button("stage"),
    requestFullscreen: () => Promise.reject(new Error("refused")),
    classList: { add() {}, remove() {}, toggle() {} },
    style: { setProperty() {} },
  };
  const frame = { querySelector: () => null };
  const stop = button("stop");
  const ask = vi.fn();
  const presenter = createPresenter({
    view: view as never,
    frame: frame as never,
    stop: stop as never,
    ask,
    parked: () => false,
    hide: () => {},
    dragged: () => false,
  });
  return { presenter, stop };
}

it("presenting on then off restores focus to the opener and leaves no is-presenting", async () => {
  const { presenter, stop } = await stage();
  presenter.present(true);
  expect(classes.has("is-presenting")).toBe(true);
  expect(stop.hidden).toBe(false);
  expect(focused).toEqual(["stop"]);
  presenter.present(false);
  expect(classes.has("is-presenting")).toBe(false);
  expect(stop.hidden).toBe(true);
  expect(focused).toEqual(["stop", "present"]);
});
