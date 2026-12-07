// The phone remote's commands over builds: a page or item change opens at its start, and no command echoes the
// screen's `steps` (PAIR-13). No page, no network. Project `node`.
import { describe, expect, it } from "vitest";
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

/** The one command a tap posts over a view showing `shown`. */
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

const AT = { item: "i1", page: 3, present: true, step: -1, steps: 4 };

describe("remote commands over builds", () => {
  it.each<[string, object, object | null]>([
    ["next page", { step: 1 }, { item: "i1", page: 4, present: true }],
    ["previous page", { step: -1 }, { item: "i1", page: 2, present: true }],
    ["another item", { item: "i2" }, { item: "i2", page: 1, present: true, play: true, sound: "on" }],
    ["present", { present: true }, { item: "i1", page: 3, present: false, step: -1 }],
    ["play", { play: true }, { item: "i1", page: 3, present: true, step: -1, play: false }],
    ["sound", { sound: true }, { item: "i1", page: 3, present: true, step: -1, sound: "off" }],
  ])("%s from END on page 3 sends no steps, and a page or item change no step", async (_name, tap, want) => {
    const command = await sent(AT, tap);
    expect(command).toMatchObject(want as object);
    expect(command).not.toHaveProperty("steps");
    if (!("present" in tap) && !("play" in tap) && !("sound" in tap)) expect(command).not.toHaveProperty("step");
  });
});
