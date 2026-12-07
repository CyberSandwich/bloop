// The phone remote's commands over builds: Next and Prev walk the builds the screen reported, a page or item change
// opens at its start, and no command echoes the screen's `steps` (PAIR-13). No page, no network. Project `node`.
import { describe, expect, it } from "vitest";
import { countLabel } from "../public/js/core/copy-phone.js";
import { createRemote } from "../public/js/core/remote.js";

const deck = (id: string) => ({
  kind: "file",
  id,
  name: `${id}.pptx`,
  type: "pptx",
  derived: { slides: true, pages: 5 },
});
const view = (shown: object) =>
  ({ mode: "live", kind: "owner", v: 1, seq: 0, items: [deck("i1"), deck("i2")], shown }) as never;

/** The one command a tap posts over a view showing `shown`, or undefined when the tap changes nothing. */
async function sent(shown: object, tap: object) {
  const posted: Record<string, unknown>[] = [];
  const remote = createRemote({
    view: () => view(shown),
    post: async (command: Record<string, unknown>) => (posted.push(command), { ok: false, error: "bad_request" }),
    adopt: () => {},
    refused: () => {},
    paint: () => {},
  } as never);
  await remote.tap(tap as never);
  return posted[0];
}

const at = (page: number, extra: object = {}) => ({ item: "i1", page, present: true, ...extra });
const NEXT = { step: 1 };
const PREV = { step: -1 };

describe("remote commands over builds", () => {
  it.each<[string, object, object, object | undefined]>([
    ["next walks a build", at(3, { step: 1, steps: 4 }), NEXT, at(3, { step: 2 })],
    ["next from the first build state", at(3, { step: 0, steps: 4 }), NEXT, at(3, { step: 1 })],
    ["next with no step reported is step 0", at(3, { steps: 4 }), NEXT, at(3, { step: 1 })],
    ["next past the last build turns the page", at(3, { step: 4, steps: 4 }), NEXT, at(4)],
    ["next from END turns the page", at(3, { step: -1, steps: 4 }), NEXT, at(4)],
    ["next on a deck without builds turns the page", at(3, { step: 0, steps: 0 }), NEXT, at(4)],
    ["next with steps unknown turns the page", at(3), NEXT, at(4)],
    ["next on the last page past its builds does nothing", at(5, { step: 2, steps: 2 }), NEXT, undefined],
    ["prev walks a build back", at(3, { step: 2, steps: 4 }), PREV, at(3, { step: 1 })],
    ["prev from the first build opens the page before at END", at(3, { step: 0, steps: 4 }), PREV, at(2, { step: -1 })],
    ["prev with steps unknown opens the page before at END", at(3, { step: 2 }), PREV, at(2, { step: -1 })],
    ["prev on page 1 with builds shown walks back", at(1, { step: 1, steps: 3 }), PREV, at(1, { step: 0 })],
    ["prev on page 1 at its start does nothing", at(1, { step: 0, steps: 3 }), PREV, undefined],
    ["a swipe turns the page at step 0", at(3, { step: 2, steps: 4 }), { slide: 1 }, at(4)],
    ["a swipe back lands at step 0, not END", at(3, { step: 2, steps: 4 }), { slide: -1 }, at(2)],
  ])("%s", async (_name, from, tap, want) => {
    const command = await sent(from, tap);
    if (!want) return expect(command).toBeUndefined();
    expect(command).toMatchObject(want);
    expect(command).not.toHaveProperty("steps");
    if (!("step" in want)) expect(command).not.toHaveProperty("step");
  });

  it.each<[string, object, number]>([
    ["another item", { item: "i2" }, 1],
    ["a swipe", { slide: 1 }, 4],
    ["next past the last build", NEXT, 4],
  ])("%s from END on page 3 starts the new place with no step and no steps", async (_name, tap, page) => {
    const command = await sent(at(3, { step: -1, steps: 4 }), tap);
    expect(command).toMatchObject({ page });
    expect(command).not.toHaveProperty("step");
    expect(command).not.toHaveProperty("steps");
  });

  it.each<[string, object, object]>([
    ["present", { present: true }, { present: false }],
    ["play", { play: true }, { play: false }],
    ["sound", { sound: true }, { sound: "off" }],
  ])("%s keeps the step and never sends steps", async (_name, tap, want) => {
    const command = await sent(at(3, { step: 2, steps: 4 }), tap);
    expect(command).toMatchObject({ page: 3, step: 2, ...want });
    expect(command).not.toHaveProperty("steps");
  });

  it("a second tap while the first is out still walks builds", () => {
    const posted: Record<string, unknown>[] = [];
    const remote = createRemote({
      view: () => view(at(3, { step: 0, steps: 4 })),
      post: (command: Record<string, unknown>) => (posted.push(command), new Promise(() => {})),
      adopt: () => {},
      refused: () => {},
      paint: () => {},
    } as never);
    void remote.tap(NEXT);
    void remote.tap(NEXT);
    expect(posted.map((c) => [c.page, c.step])).toEqual([
      [3, 1],
      [3, 2],
    ]);
  });
});

describe("the count pill", () => {
  it.each([
    ["no builds", { step: 0, steps: 0 }, "4 / 20", "Slide 4 of 20"],
    ["builds", { step: 2, steps: 5 }, "4 of 20 · Build 2 of 5", "Slide 4 of 20, build 2 of 5"],
    ["the first build state", { step: 0, steps: 5 }, "4 of 20 · Build 0 of 5", "Slide 4 of 20, build 0 of 5"],
  ])("%s", (_name, builds, pill, name) => {
    expect(countLabel({ noun: "Slide", page: 4, total: 20, ...builds })).toEqual({ pill, name });
  });
});
