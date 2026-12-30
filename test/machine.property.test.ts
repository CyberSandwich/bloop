// Session state-machine invariants over random event sequences (fast-check). Project `node`: the machine is pure.
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import type { FileItemRef } from "../src/worker/items.ts";
import {
  createMachine,
  type Effect,
  type Event,
  type FileRef,
  type Machine,
  type MachineConfig,
  nextDeadline,
  transition,
} from "../src/worker/machine.ts";

const CFG: MachineConfig = {
  codeTtlSeconds: 60,
  codeGraceSeconds: 10,
  claimTimeoutSeconds: 300,
  closeAfterSeconds: 600,
  maxCodesPerMinute: 6,
  endedMinSeconds: 3,
};
const MAX_MINUTES = 90;
/** A claim carries the pick's choices; without them it is refused. */
const CHOICES = ["17", "42", "85"];
const T0 = 1_000_000;
const DECK: FileRef = { source: "mock", ref: "deck-1", name: "Deck.pptx", type: "pptx" };
const asItem = (file: FileRef): Omit<FileItemRef, "id"> => ({ kind: "file", ...file });
const claimEvent = (
  now: number,
  code: string,
  sessionId: string,
  o: { guest?: boolean; choices?: string[] | null } = {},
) =>
  ({
    e: "claim",
    now,
    code,
    sessionId,
    secretHash: `h${sessionId}`,
    match: "42",
    kind: o.guest ? "guest" : "owner",
    userId: null,
    passHash: null,
    choices: o.choices === undefined ? CHOICES : o.choices,
  }) as const satisfies Event;

/** Field consistency per state. An empty list means the machine is valid. */
function violations(m: Machine): string[] {
  const out: string[] = [];
  const need = (cond: boolean, msg: string) => {
    if (!cond) out.push(`${m.state}: ${msg}`);
  };
  const live = m.state === "approved" || m.state === "opening" || m.state === "open";
  const paired = ["claimed", "choosing", "uploading", "offered"].includes(m.state) || live;
  need(!paired || m.pairing !== null, "pairing required");
  need(m.state !== "waiting" || (m.pairing === null && m.session === null), "waiting holds no pairing or session");
  need(m.state !== "ended" || (m.endedAt !== null && m.endReason !== null && m.session === null), "ended record");
  need(m.state !== "ended" || m.pairing === null || m.pairing.listed.length === 0, "ended keeps no listed ids");
  need(m.state !== "uploading" || m.uploadAt !== null, "uploadAt required");
  need(m.state !== "offered" || (m.offerAt !== null && m.session?.approvedAt === null), "offer record");
  need(!live || (m.session !== null && m.session.approvedAt !== null && m.session.endsAt !== null), "session required");
  need(m.state !== "opening" || m.session?.openMode != null, "openMode set once opening");
  need(m.state !== "open" || m.session?.firstOpenAt != null, "firstOpenAt set once open");
  need(paired || m.session === null, "no session outside an active state");
  need(m.state !== "closed" || m.closeAt === null, "closed has no deadline");
  need(m.closeAt === null || m.state === "waiting" || m.state === "ended", "closeAt only in waiting and ended");
  need(m.closeAt === null || m.sockets === 0, "closeAt only with no socket open");
  need(m.state !== "claimed" || m.pairing?.listed.length === 0, "claimed lists nothing yet");
  return out;
}

/** An event the script sends as is, stamped with the step's time. */
type Plain = { e: string } & Record<string, unknown>;
type Action =
  | { k: "next" }
  | { k: "claim"; pick: number; guest: boolean }
  | { k: "claimBogus" }
  | { k: "ev"; ev: Plain };
const plain = (weight: number, ev: fc.Arbitrary<Plain> | Plain) => ({
  weight,
  arbitrary: (ev instanceof fc.Arbitrary ? ev : fc.constant(ev)).map((e): Action => ({ k: "ev", ev: e })),
});
const approve = (listed: boolean): Plain => ({
  e: "approve",
  items: [asItem(listed ? DECK : { ...DECK, ref: "unlisted" })],
  minutes: MAX_MINUTES,
});

const action: fc.Arbitrary<Action> = fc.oneof(
  { weight: 4, arbitrary: fc.constant({ k: "next" } as const) },
  { weight: 5, arbitrary: fc.record({ k: fc.constant("claim" as const), pick: fc.nat(), guest: fc.boolean() }) },
  { weight: 1, arbitrary: fc.constant({ k: "claimBogus" } as const) },
  plain(5, { e: "match", choice: "42" }),
  plain(2, { e: "listed", ids: [DECK.ref] }),
  plain(3, fc.boolean().map(approve)),
  plain(2, { e: "open.click", minutes: MAX_MINUTES }),
  plain(2, { e: "launched", mode: "protocol" }),
  plain(2, { e: "fetched" }),
  plain(1, { e: "fallback", mode: "download", item: null, maxMints: 5 }),
  plain(1, { e: "cancel" }),
  plain(1, { e: "restart" }),
  plain(
    1,
    fc.constantFrom("phone", "screen", "system").map((by) => ({ e: "end", by })),
  ),
  plain(
    1,
    fc.integer({ min: 0, max: 2 }).map((open) => ({ e: "socket", open })),
  ),
  plain(
    2,
    fc.integer({ min: 0, max: 1_000_000 }).map((seconds) => ({ e: "length", seconds, maxMinutes: MAX_MINUTES })),
  ),
  plain(3, { e: "timer" }),
);

const dt = fc.oneof(
  { weight: 4, arbitrary: fc.integer({ min: 0, max: 5_000 }) },
  { weight: 4, arbitrary: fc.integer({ min: 0, max: 80_000 }) },
  { weight: 1, arbitrary: fc.integer({ min: 0, max: 120 * 60_000 }) },
  // The edges: a code's ttl and grace, the claim timeout, one millisecond either side.
  {
    weight: 3,
    arbitrary: fc.constantFrom(0, 1, 9_999, 10_000, 59_999, 60_000, 69_999, 70_000, 70_001, 299_999, 300_000),
  },
);

const script = fc.array(fc.record({ dt, a: action }), { maxLength: 80 });
/** A demo script that opens with an approved session, so the properties about one are never vacuous. */
const APPROVED_FIRST: { dt: number; a: Action }[] = [
  { dt: 0, a: { k: "next" } },
  { dt: 0, a: { k: "claim", pick: 0, guest: false } },
  { dt: 0, a: { k: "ev", ev: { e: "match", choice: "42" } } },
  { dt: 0, a: { k: "ev", ev: { e: "listed", ids: [DECK.ref] } } },
  { dt: 0, a: { k: "ev", ev: approve(true) } },
];

interface Trace {
  before: Machine;
  after: Machine;
  event: Event;
  ok: boolean;
  effects: Effect[];
}

/**
 * Runs a script from a fresh machine, calling `observe` after every step.
 */
function run(steps: { dt: number; a: Action }[], observe: (t: Trace) => void, mode: "live" | "demo" = "live"): Machine {
  let m = createMachine(mode, T0, CFG);
  let now = T0;
  let counter = 0;
  const codes: string[] = [];
  const toEvent = (a: Action): Event | null => {
    if (a.k === "next") return { e: "code.next", now, value: `C${counter++}` };
    if (a.k === "claimBogus") return claimEvent(now, "NOPE", `s${counter++}`);
    if (a.k === "ev") return { ...a.ev, now } as Event;
    const code = codes[a.pick % codes.length];
    return code === undefined ? null : claimEvent(now, code, `s${counter++}`, { guest: a.guest });
  };
  for (const { dt: d, a } of steps) {
    now += d;
    const ev = toEvent(a);
    if (!ev) continue;
    const before = structuredClone(m);
    const step = transition(m, ev, CFG);
    if (step.ok) {
      m = step.next;
      if (ev.e === "code.next") codes.push(ev.value);
    } else {
      // Purity: a refusal leaves the input untouched.
      expect(m).toEqual(before);
    }
    observe({ before, after: m, event: ev, ok: step.ok, effects: step.ok ? step.effects : [] });
  }
  return m;
}

const RUNS = { numRuns: 400 };

describe("machine properties", () => {
  it("PAIR-01 a code is never accepted twice", () => {
    let claims = 0;
    fc.assert(
      fc.property(script, (steps) => {
        const accepted = new Map<string, number>();
        run(steps, ({ event, ok }) => {
          if (event.e === "claim" && ok) accepted.set(event.code, (accepted.get(event.code) ?? 0) + 1);
        });
        claims += accepted.size;
        for (const n of accepted.values()) expect(n).toBe(1);
      }),
      RUNS,
    );
    expect(claims, "the scripts claim").toBeGreaterThan(0);
  });

  it("PAIR-05 no code, current or previous, claims a session a phone already holds", () => {
    let locked = 0;
    fc.assert(
      fc.property(
        fc.integer({ min: 0, max: 70_000 }), // second code issued this long after the first
        fc.integer({ min: 0, max: 20_000 }), // first claim this long after the second code
        fc.integer({ min: 0, max: 60_000 }), // second claim this long after the first
        fc.boolean(), // the first phone used the older code
        (gap, firstDelay, secondDelay, firstUsesOld) => {
          let m = createMachine("live", T0, CFG);
          for (const [now, value] of [
            [T0, "OLD"],
            [T0 + gap, "NEW"],
          ] as const) {
            const step = transition(m, { e: "code.next", now, value }, CFG);
            if (step.ok) m = step.next;
          }
          const claimAt = T0 + gap + firstDelay;
          const first = transition(m, claimEvent(claimAt, firstUsesOld ? "OLD" : "NEW", "s"), CFG);
          if (!first.ok) return; // not claimable at that moment: nothing to protect
          m = first.next;
          locked++;
          for (const code of ["OLD", "NEW"])
            expect(transition(m, claimEvent(claimAt + secondDelay, code, "s"), CFG).ok).toBe(false);
        },
      ),
      { numRuns: 500 },
    );
    expect(locked, "a first claim lands").toBeGreaterThan(0);
  });

  // Break: the grace ran from the ask, so a slow Directory left none for a phone that had just scanned.
  it("PAIR-01 the code before keeps its whole grace from the moment the next one shows", () => {
    const claimAfter = (ms: number) => {
      let m = createMachine("live", T0, CFG);
      const swap = T0 + 45_000;
      for (const ev of [
        { e: "code.next", now: T0, value: "OLD" },
        { e: "code.kept", now: T0, value: "OLD" },
        { e: "code.next", now: T0 + 30_000, value: "NEW" },
        { e: "code.kept", now: swap, value: "NEW" },
      ] as const) {
        const step = transition(m, ev, CFG);
        if (!step.ok) throw new Error(step.error);
        m = step.next;
      }
      return transition(m, claimEvent(swap + ms, "OLD", "s"), CFG).ok;
    };
    expect([claimAfter(9_999), claimAfter(10_000)]).toEqual([true, false]);
  });

  // The length changes in the alphabet are what SESS-01 needs: none may move endsAt past approval plus the cap.
  it("PC-04 SESS-01 every approved session ends by its maximum duration, whatever length changes it saw", () => {
    let reached = 0;
    fc.assert(
      fc.property(script, (steps) => {
        const last = run(
          [...APPROVED_FIRST, ...steps],
          ({ after }) => {
            const { session } = after;
            if (["approved", "opening", "open"].includes(after.state)) {
              reached++;
              expect(session?.endsAt).toBeDefined();
              expect((session?.endsAt as number) - (session?.approvedAt as number)).toBeLessThanOrEqual(
                MAX_MINUTES * 60_000,
              );
              // REL-16: the start deadline comes first while nothing has started, never past the end.
              const startBy = session?.startBy ?? null;
              const endsAt = session?.endsAt as number;
              expect(nextDeadline(after, CFG)).toBe(startBy !== null && startBy < endsAt ? startBy : endsAt);
            }
          },
          "demo",
        );
        if (["approved", "opening", "open"].includes(last.state)) {
          const step = transition(last, { e: "timer", now: last.session?.endsAt as number }, CFG);
          expect(step.ok && step.next.state).toBe("ended");
        }
      }),
      RUNS,
    );
    expect(reached, "the scripts reach an approved session").toBeGreaterThan(0);
  });

  it("no transition leaves an invalid state", () => {
    fc.assert(
      fc.property(script, (steps) => {
        for (const mode of ["live", "demo"] as const)
          run(steps, ({ after }) => expect(violations(after)).toEqual([]), mode);
      }),
      { numRuns: 600 },
    );
  });

  // refusalSession (links.ts) reads an unrevoked link with no session id as the current session's: it holds only if
  // no approved session ever gives way to another, or to none, without revoking its links.
  it("a step that ends a pairing tells both sides before anything another service must answer; only the revoke goes first", () => {
    const early = ["revokeLinks", "push"];
    const paired = (o: { match?: boolean; approved?: boolean } = {}) => {
      let m = createMachine("live", T0, CFG);
      const code = "ABC234";
      const events = [
        { e: "code.next", now: T0, value: code },
        claimEvent(T0, code, "s1"),
        ...(o.match ? [{ e: "match", now: T0, choice: "42" }] : []),
        ...(o.approved
          ? [
              { e: "listed", now: T0, ids: [DECK.ref] },
              { ...approve(true), now: T0 },
            ]
          : []),
      ];
      for (const ev of events) {
        const step = transition(m, ev as Event, CFG);
        if (!step.ok) throw new Error(`${ev.e}: ${step.error}`);
        m = step.next;
      }
      return m;
    };
    const ends: [string, Machine, Record<string, unknown>][] = [
      ["Revoke", paired({ match: true, approved: true }), { e: "end", by: "phone" }],
      ["Cancel", paired({ match: true }), { e: "cancel" }],
      ["Start Over", paired({ match: true }), { e: "restart" }],
      ["Wrong Match", paired(), { e: "match", choice: "17" }],
    ];
    for (const [name, m, ev] of ends) {
      const step = transition(m, { ...ev, now: T0 + 1 } as Event, CFG);
      if (!step.ok) throw new Error(`${name}: ${step.error}`);
      const order = step.effects.map((e) => e.fx);
      expect(order, name).toContain("push");
      expect(
        order.slice(0, order.indexOf("push")).filter((fx) => !early.includes(fx)),
        name,
      ).toEqual([]);
    }
  });

  it("OPEN-01 every step that leaves an approved session revokes its links", () => {
    let left = 0;
    fc.assert(
      fc.property(script, (steps) => {
        run(
          [...APPROVED_FIRST, ...steps],
          ({ before, after, effects }) => {
            if (before.session?.approvedAt == null) return;
            if (after.session?.approvedAt != null && after.pairing?.sessionId === before.pairing?.sessionId) return;
            left++;
            expect(effects.map((e) => e.fx)).toContain("revokeLinks");
          },
          "demo",
        );
      }),
      RUNS,
    );
    expect(left, "the scripts leave approved sessions").toBeGreaterThan(0);
  });
});
