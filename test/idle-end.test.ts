// When a session ends by itself: 30 minutes after the last act in it (machine/idle.ts). The machine alone, no Screen
// object. Project `node`.
import { describe, expect, it } from "vitest";
import { createMachine, type Event, type Machine, nextDeadline, transition } from "../src/worker/machine.ts";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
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
const REF = (letter: string) => `${letter.repeat(22)}:1`;
type Act = Record<string, unknown> & { e: Event["e"] };

/** A session approved at T, holding a deck, a module and a link. `at` applies an event; `alarms` runs the alarm as it falls due. */
function session() {
  let m: Machine = createMachine("live", T, CFG);
  let writes = 0;
  const at = (ms: number, act: Act) => {
    const step = transition(m, { ...act, now: T + ms } as Event, CFG);
    if (!step.ok) throw new Error(`${act.e}: ${step.error}`);
    if (step.next !== m) writes++;
    m = step.next;
    return step;
  };
  const items = [
    { kind: "file", source: "library", ref: REF("a"), name: "d", type: "pptx" },
    { kind: "module", ref: REF("b"), title: "c", module: "clock" },
    { kind: "link", ref: "l", url: "https://www.vevox.com/", title: "Poll" },
  ];
  at(0, { e: "code.next", value: "AAAAAA" });
  at(0, {
    ...{ e: "claim", code: "AAAAAA", sessionId: "s", secretHash: "h", match: "12", kind: "owner", passHash: null },
    userId: "u",
  });
  at(0, { e: "listed", ids: items.map((i) => i.ref) });
  at(0, { e: "approve", items });
  at(1, { e: "fetched" });
  return {
    at,
    get m() {
      return m;
    },
    get writes() {
      return writes;
    },
    over: () => m.state === "ended",
    /** Minutes from T to the end; null once it has ended. */
    ends: () => (m.session?.endsAt ? (m.session.endsAt - T) / MINUTE : null),
    /** Runs each alarm due by `until`, with a film or a clock that runs or not. */
    alarms(until: number, running = false) {
      for (let due = nextDeadline(m, CFG); due !== null && due - T <= until; due = nextDeadline(m, CFG)) {
        if (m.state === "ended") return;
        at(due - T, { e: "timer", running });
      }
    },
  };
}
const shown = (page: number) => ({ item: "i1", page, present: page > 1 });
const press = (seq: number, page = 1): Act => ({ e: "control", from: "phone", seq, shown: shown(page) });

describe("a session with nobody acting", () => {
  // Break: a room left alone keeps a file on its wall; or an open connection counts as use.
  it("ends 30 minutes after it began, whatever its pages send by themselves", () => {
    const s = session();
    for (let min = 1; min < 30; min++) {
      s.at(min * MINUTE, { e: "socket", open: 1 + (min % 2) });
      s.at(min * MINUTE, { e: "seen", base: s.m.v });
      // The screen's report, first or after a reload: what already stands there.
      s.at(min * MINUTE, { e: "control", from: "screen", seq: min, base: s.m.v, shown: s.m.session?.shown });
    }
    // Nor by an act that changed nothing: votes that change nothing, a game nobody plays.
    s.at(29 * MINUTE, { e: "module", item: "i2", seq: 1, changed: false, by: "room" });
    s.at(29 * MINUTE, { e: "join", shown: null });
    expect(s.ends()).toBe(30);
    s.alarms(30 * MINUTE);
    expect([s.m.state, s.m.endReason]).toEqual(["ended", "auto"]);
  });
});

describe("a session in use", () => {
  // Break: the talk is cut while it is given.
  it("is never cut by the phone's press every 29 minutes, for two days", () => {
    const s = session();
    for (let n = 1; n * 29 < 48 * 60; n++) {
      const now = n * 29 * MINUTE;
      s.alarms(now - 1);
      s.at(now, press(n));
      expect(s.ends()).toBeGreaterThanOrEqual(n * 29 + 30);
      expect(s.ends()).toBeLessThanOrEqual(n * 29 + 33);
    }
    s.alarms(50 * HOUR);
    expect(s.m.state).toBe("ended");
  });

  // Break: what the room does alone counts for nothing; or a stranger's keys or a film nobody stops hold it for ever; or
  // one word of a PDF closed cuts a talk given in PowerPoint, whose window cannot be watched.
  it("goes on by the big screen's keys, a film or a clock, or PowerPoint, and ends 12 hours after the phone's last press", () => {
    const keys = (n: number): Act => ({
      e: "control",
      from: "screen",
      seq: n,
      base: Number.MAX_SAFE_INTEGER,
      shown: { ...shown(1), black: n % 2 > 0 },
    });
    for (const act of [keys, () => null]) {
      const s = session();
      s.at(HOUR / 4, press(1));
      for (let n = 1; n < 100 && !s.over(); n++) {
        const now = HOUR / 4 + n * 20 * MINUTE;
        s.alarms(now, act(n) === null);
        const step = act(n);
        if (!s.over() && step) s.at(now, step);
        if (n * 20 < 11 * 60) expect(s.m.state, `${n}`).not.toBe("ended");
      }
      expect([s.m.state, ((s.m.endedAt ?? 0) - T) / HOUR]).toEqual(["ended", 12.25]);
    }

    const s = session();
    s.at(MINUTE, { e: "apart", item: "i1", app: true });
    s.at(2 * MINUTE, { e: "closed" });
    expect(s.ends()).toBeGreaterThan(120);
    for (let n = 1; !s.over() && n < 20; n++) {
      s.alarms(n * HOUR);
      if (!s.over()) s.at(n * HOUR, keys(n));
    }
    expect(((s.m.endedAt ?? 0) - T) / HOUR).toBe(12);
  });

  // Break: each press of a talk writes an alarm and tells the crowd besides.
  it("moves its end once in three minutes, however many presses", () => {
    const s = session();
    const ends = new Set<number | null>();
    for (let n = 1; n <= 600; n++) {
      s.at(n * 1000, press(n, 1));
      ends.add(s.ends());
    }
    expect(ends.size).toBeLessThanOrEqual(5);
    // One that only counts and moves nothing writes nothing.
    const before = s.writes;
    s.at(601_000, { e: "module", item: "i2", seq: 1, changed: false, by: "room" });
    expect(s.writes).toBe(before);
  });

  // Break: an act that comes late, while the alarm is due, brings back a session that is over.
  it("is not brought back once its end has passed", () => {
    const s = session();
    s.at(31 * MINUTE, press(1));
    expect(s.ends()).toBe(30);
  });
});

describe("a length the phone sets", () => {
  it("stands, and is not pulled back by an act", () => {
    const s = session();
    s.at(MINUTE, { e: "length", seconds: 7200 });
    s.at(2 * MINUTE, press(1));
    expect(s.ends()).toBe(121);
  });
});

describe("a file open in a window or an app of its own", () => {
  const apart = (app = false): Act => ({ e: "apart", item: "i1", app });

  // Break: a lecture paged through in the PDF's own window, or in PowerPoint, is cut at 30 minutes.
  it.each([false, true])("ends the session 120 minutes after the last press (PowerPoint: %s)", (app) => {
    const s = session();
    s.at(MINUTE, apart(app));
    s.at(10 * MINUTE, press(1));
    expect(s.ends()).toBeGreaterThanOrEqual(130);
    s.alarms(129 * MINUTE);
    expect(s.over()).toBe(false);
    s.alarms(133 * MINUTE);
    expect(s.over()).toBe(true);
  });

  // Break: a room left after the talk keeps its file for two hours, though nothing is open outside the page any more.
  it.each<[string, Act]>([
    ["its window is closed", { e: "closed" }],
    ["the file is taken out", { e: "remove", items: ["i1"], undo: false }],
  ])("ends 30 minutes later once %s, also when the usual end is long past", (_name, act) => {
    const s = session();
    s.at(MINUTE, apart());
    s.at(90 * MINUTE, act);
    expect(s.ends()).toBe(123);
    expect(s.over()).toBe(false);
  });
});

// Break: a session approved before this version ends at once, or never.
it("one stored before the phone's presses were kept counts from its approval", () => {
  const s = session();
  delete (s.m.session as { pressedAt?: number }).pressedAt;
  s.at(20 * MINUTE, { e: "module", item: "i2", seq: 1, changed: true, by: "room" });
  expect(s.ends()).toBe(53);
});
