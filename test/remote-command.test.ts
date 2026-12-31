// The phone remote's commands while the Screen is black: what brings the picture back, and when black goes out at all.
// No page, no network. Project `node`.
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

/** The server's time: this page's own clock may be a day ahead. */
const NOW = 5000;
/** The one command a tap posts over a view showing `shown`, or undefined when the tap changes nothing. */
async function sent(shown: object, tap: object) {
  const posted: Record<string, unknown>[] = [];
  const remote = createRemote({
    view: () => view(shown),
    post: async (command: Record<string, unknown>) => (posted.push(command), { ok: false, error: "bad_request" }),
    adopt: () => {},
    refused: () => {},
    paint: () => {},
    now: () => NOW,
  } as never);
  await remote.tap(tap as never);
  return posted[0];
}

const at = (page: number, extra: object = {}) => ({ item: "i1", page, present: true, ...extra });
const NEXT = { step: 1 };

describe("remote commands while the screen is black", () => {
  // A Next pressed to bring the picture back turned the slide behind the black.
  it.each<[string, object, object]>([
    ["next only brings the picture back", NEXT, at(3, { step: 1 })],
    ["the button again brings it back", { black: true }, at(3, { step: 1 })],
    ["the row on the screen brings it back", { item: "i1" }, at(3, { step: 1 })],
    ["another row shows that file", { item: "i2" }, { ...at(1), item: "i2" }],
    ["stop stops", { present: true }, { ...at(3, { step: 1 }), present: false }],
  ])("while the screen is black, %s", async (_name, tap, want) => {
    const command = await sent(at(3, { step: 1, steps: 4, black: true }), tap);
    expect(command).toMatchObject(want);
    expect(command).not.toHaveProperty("black");
  });

  it("black goes out only while presenting", async () => {
    expect(await sent(at(3), { black: true })).toMatchObject({ page: 3, black: true });
    expect(await sent({ ...at(3), present: false }, { black: true })).toBeUndefined();
  });
});
