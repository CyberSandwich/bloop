// An item taken out of a session that runs, and put back: its place, its id, its count of links and what stands on the
// stage. The machine alone; who may do it is in test/session-use.test.ts. Project `node`.
import { describe, expect, it } from "vitest";
import { createMachine, type Event, type Machine, transition } from "../src/worker/machine.ts";
import { phoneView, screenView } from "../src/worker/views.ts";

const CFG = {
  codeTtlSeconds: 60,
  codeGraceSeconds: 10,
  claimTimeoutSeconds: 300,
  closeAfterSeconds: 600,
  maxCodesPerMinute: 6,
  endedMinSeconds: 3,
  idleSeconds: 1800,
  apartSeconds: 7200,
  aloneSeconds: 12 * 3600,
  demoMaxSeconds: 7200,
};
const T = 1_800_000_000_000;
const ref = (letter: string) => `${letter.repeat(22)}:1`;
const file = (letter: string, type = "pptx") => ({
  ...{ kind: "file", source: "library", ref: ref(letter), name: `${letter}.${type}`, type },
});

function session(items: object[]) {
  let m: Machine = createMachine("live", T, CFG);
  let seq = 0;
  const at = (act: Record<string, unknown> & { e: Event["e"] }) => {
    const step = transition(m, { now: T, ...act } as Event, CFG);
    if (step.ok) m = step.next;
    return step.ok ? "ok" : step.error;
  };
  at({ e: "code.next", value: "AAAAAA" });
  at({
    ...{ e: "claim", code: "AAAAAA", sessionId: "s", secretHash: "h", match: "12", kind: "owner", passHash: null },
    userId: "u",
  });
  at({ e: "listed", ids: items.map((i) => (i as { ref: string }).ref) });
  expect(at({ e: "approve", items })).toBe("ok");
  return {
    at,
    get m() {
      return m;
    },
    get s() {
      return m.session as NonNullable<Machine["session"]>;
    },
    ids: () => m.session?.items.map((i) => i.id).join(" "),
    out: (...items: string[]) => at({ e: "remove", items, undo: false }),
    back: (...items: string[]) => at({ e: "remove", items, undo: true }),
    show: (item: string, more: object = {}) =>
      at({ e: "control", from: "phone", seq: ++seq, shown: { item, page: 1, present: true, ...more } }),
  };
}

describe("an item taken out of a session", () => {
  it("is never the last, and once out or back stays so", () => {
    const s = session([file("a"), file("b")]);
    expect(s.back("i1")).toBe("ok");
    expect(s.out("i1")).toBe("ok");
    const { v } = s.m;
    expect([s.out("i1"), s.m.v]).toEqual(["ok", v]);
    expect([s.out("i2"), s.out("i9"), s.back("i9")]).toEqual(["wrong_state", "file_not_found", "file_not_found"]);
  });

  // Break: a new file takes the id of one that is out: its links, its game and its Undo are then another file's.
  it("keeps its id to itself, and comes back before what was added since", () => {
    const s = session([file("a"), file("b")]);
    s.out("i2");
    s.at({ e: "add", items: [file("c")] });
    expect(s.ids()).toBe("i1 i3");
    s.back("i2");
    expect(s.ids()).toBe("i1 i2 i3");
    s.out("i3");
    expect(s.at({ e: "add", items: [file("c")] })).toBe("ok");
    expect(s.ids()).toBe("i1 i2 i4");
    // The same file twice.
    expect(s.back("i3")).toBe("wrong_state");
  });

  // Break: slides that got ready while the file was out never come, and its card says "Preparing" for good.
  it("hears of its conversion while it is out", () => {
    const s = session([file("a"), file("b")]);
    s.out("i2");
    const derived = { pages: 3, slides: true, pdf: true, motion: false };
    const heard = s.at({ e: "derivedReady", ref: ref("b"), derived, extra: { notes: false, fontsMissing: [] } });
    s.back("i2");
    expect([heard, s.s.items[1]]).toMatchObject(["ok", { id: "i2", derived }]);
  });

  // Break: the counts stay where they were: a spent link opens again, and the item after it opens no more.
  it("takes its count of links along, and gives none anew", () => {
    const s = session([file("a"), file("b"), file("c")]);
    s.at({ e: "fetched" });
    const mint = (item: number) => s.at({ e: "fallback", mode: "download", item, maxMints: 1 });
    expect([mint(1), mint(1), mint(1)]).toEqual(["ok", "ok", "mint_limit"]);
    s.out("i1");
    expect([mint(0), mint(1)]).toEqual(["mint_limit", "ok"]);
  });

  it("is in no view and names no file while it is out", () => {
    const s = session([file("a"), file("b")]);
    s.show("i2");
    s.out("i2");
    const meta = { mode: "live", screenRef: "r", roomId: null } as never;
    const limits = { dropMaxBytes: 1, sessionMaxBytes: 1, maxMinutes: 720, machine: CFG };
    const views = JSON.stringify([
      screenView(meta, s.m, { origin: "", machine: CFG, library: { largeFileChoiceBytes: 1 } }, T),
      phoneView(meta, s.m, T, limits),
    ]);
    expect(views).toContain("a.pptx");
    expect(views).not.toContain("b.pptx");
    expect(views).not.toContain("taken");
  });

  // Break: each move writes an audit row, so a phone that takes out and undoes in a loop writes them without end.
  it("goes out and comes back any number of times, and only the first 50 moves are audited", () => {
    let { m } = session([file("a"), file("b")]);
    let rows = 0;
    for (let i = 0; i < 120; i++) {
      const step = transition(m, { e: "remove", now: T, items: ["i2"], undo: i % 2 === 1 }, CFG);
      if (!step.ok) throw new Error(step.error);
      m = step.next;
      rows += step.effects.filter((fx) => fx.fx === "audit").length;
    }
    expect([rows, m.session?.items.length]).toEqual([50, 2]);
  });

  // Break: an add is audited past the bound, or one made before anything was taken out is not counted in it.
  it("counts an add among them, the first of a session too", () => {
    const s = session([file("a")]);
    let rows = 0;
    for (let i = 0; i < 120; i++) {
      const last = s.s.items.at(-1)?.id as string;
      const act = i % 2 ? { e: "remove", items: [last], undo: false } : { e: "add", items: [file("b")], extra: {} };
      const step = transition(s.m, { now: T, ...act } as Event, CFG);
      if (!step.ok) throw new Error(step.error);
      rows += step.effects.filter((fx) => fx.fx === "audit").length;
      expect(s.at(act as Parameters<typeof s.at>[0])).toBe("ok");
    }
    expect([rows, s.ids()]).toEqual([50, "i1"]);
  });
});

describe("several taken out at once", () => {
  // Break: half of a marked set goes and the phone says that none did; or its one Undo brings back a part.
  it("all go or none does, and one Undo brings all back where they were", () => {
    const s = session([..."abcde"].map((l) => file(l)));
    expect(s.show("i2")).toBe("ok");
    expect([s.out("i1", "i9"), s.out("i1", "i2", "i3", "i4", "i5"), s.ids()]).toEqual([
      "file_not_found",
      "wrong_state",
      "i1 i2 i3 i4 i5",
    ]);
    const { v } = s.m;
    expect([s.out("i4", "i2", "i3"), s.ids(), s.m.v]).toEqual(["ok", "i1 i5", v + 1]);
    // Past those that went with it.
    expect(s.s.shown).toEqual({ item: "i5", page: 1, present: false });
    // One of them is out already.
    expect([s.out("i3", "i1"), s.ids()]).toEqual(["ok", "i5"]);
    expect([s.back("i1", "i2", "i3", "i4"), s.ids()]).toEqual(["ok", "i1 i2 i3 i4 i5"]);
    expect(s.s.items.map((i) => i.ref)).toEqual([..."abcde"].map(ref));
  });
});

describe("the stage, once what stood there is taken out", () => {
  // Break: the next file is on the wall before anyone asked for it; or the screen's late report brings the old one back.
  it("holds the next, not presented", () => {
    const s = session([file("a"), file("b"), file("c")]);
    expect(s.show("i2")).toBe("ok");
    const { v } = s.m;
    expect(s.out("i2")).toBe("ok");
    const want = { item: "i3", page: 1, present: false };
    expect(s.s.shown).toEqual(want);
    s.at({ e: "control", from: "screen", seq: 1, base: v, shown: { item: "i3", page: 1, present: true } });
    expect(s.s.shown).toEqual(want);
    // Undo brings the file back to the list, not to the wall.
    s.back("i2");
    expect(s.s.shown).toEqual(want);
  });
});
