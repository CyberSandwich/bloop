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
/** A live claim carries the pick's choices; without them it is refused. */
const CHOICES = ["17", "42", "85"];
const T0 = 1_000_000;
const DECK: FileRef = { source: "mock", ref: "deck-1", name: "Deck.pptx", type: "pptx" };
const GUEST_FILE: FileRef = { source: "guest", ref: "g/abc", name: "Guest.pptx", type: "pptx", size: 2048 };
const asItem = (file: FileRef): Omit<FileItemRef, "id"> => ({ kind: "file", ...file });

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

type Action =
  | { k: "next" }
  | { k: "claim"; pick: number; guest: boolean }
  | { k: "claimBogus" }
  | { k: "listed" }
  | { k: "approve"; listed: boolean }
  | { k: "uploadStart" }
  | { k: "uploadDone" }
  | { k: "uploadFailed" }
  | { k: "openClick" }
  | { k: "launched" }
  | { k: "fetched" }
  | { k: "fallback" }
  | { k: "cancel" }
  | { k: "restart" }
  | { k: "end"; by: "phone" | "screen" | "system" }
  | { k: "socket"; open: number }
  | { k: "length"; seconds: number }
  | { k: "timer" };

const action: fc.Arbitrary<Action> = fc.oneof(
  { weight: 4, arbitrary: fc.constant({ k: "next" } as const) },
  { weight: 5, arbitrary: fc.record({ k: fc.constant("claim" as const), pick: fc.nat(), guest: fc.boolean() }) },
  { weight: 1, arbitrary: fc.constant({ k: "claimBogus" } as const) },
  { weight: 2, arbitrary: fc.constant({ k: "listed" } as const) },
  { weight: 3, arbitrary: fc.record({ k: fc.constant("approve" as const), listed: fc.boolean() }) },
  { weight: 2, arbitrary: fc.constant({ k: "uploadStart" } as const) },
  { weight: 2, arbitrary: fc.constant({ k: "uploadDone" } as const) },
  { weight: 1, arbitrary: fc.constant({ k: "uploadFailed" } as const) },
  { weight: 2, arbitrary: fc.constant({ k: "openClick" } as const) },
  { weight: 2, arbitrary: fc.constant({ k: "launched" } as const) },
  { weight: 2, arbitrary: fc.constant({ k: "fetched" } as const) },
  { weight: 1, arbitrary: fc.constant({ k: "fallback" } as const) },
  { weight: 1, arbitrary: fc.constant({ k: "cancel" } as const) },
  { weight: 1, arbitrary: fc.constant({ k: "restart" } as const) },
  {
    weight: 1,
    arbitrary: fc.record({ k: fc.constant("end" as const), by: fc.constantFrom("phone", "screen", "system") }),
  },
  { weight: 1, arbitrary: fc.record({ k: fc.constant("socket" as const), open: fc.integer({ min: 0, max: 2 }) }) },
  {
    weight: 2,
    arbitrary: fc.record({ k: fc.constant("length" as const), seconds: fc.integer({ min: 0, max: 1_000_000 }) }),
  },
  { weight: 3, arbitrary: fc.constant({ k: "timer" } as const) },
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
  { dt: 0, a: { k: "listed" } },
  { dt: 0, a: { k: "approve", listed: true } },
];

interface Trace {
  before: Machine;
  after: Machine;
  event: Event;
  ok: boolean;
  effects: Effect[];
  /** Codes issued so far: value to issue time. */
  issued: Map<string, number>;
}

/**
 * Runs a script from a fresh machine, calling `observe` after every step. A live claim waits on a pick this
 * alphabet never sends, so only a demo script reaches an approved session.
 */
function run(steps: { dt: number; a: Action }[], observe: (t: Trace) => void, mode: "live" | "demo" = "live"): Machine {
  let m = createMachine(mode, T0, CFG);
  let now = T0;
  let counter = 0;
  const issued = new Map<string, number>();
  const codes: string[] = [];
  for (const { dt: d, a } of steps) {
    now += d;
    const ev = toEvent(a);
    if (!ev) continue;
    const before = structuredClone(m);
    const step = transition(m, ev, CFG);
    const effects = step.ok ? step.effects : [];
    if (step.ok) {
      m = step.next;
      if (ev.e === "code.next") {
        issued.set(ev.value, now);
        codes.push(ev.value);
      }
    } else {
      // Purity: a refusal leaves the input untouched.
      expect(m).toEqual(before);
    }
    observe({ before, after: m, event: ev, ok: step.ok, effects, issued });
  }
  return m;

  function toEvent(a: Action): Event | null {
    switch (a.k) {
      case "next":
        return { e: "code.next", now, value: `C${counter++}` };
      case "claim": {
        const code = codes.length ? codes[a.pick % codes.length] : undefined;
        return code === undefined ? null : claimEvent(code, a.guest);
      }
      case "claimBogus":
        return claimEvent("NOPE", false);
      case "listed":
        return { e: "listed", now, ids: [DECK.ref] };
      case "approve":
        return {
          e: "approve",
          now,
          items: [asItem(a.listed ? DECK : { ...DECK, ref: "unlisted" })],
          minutes: MAX_MINUTES,
        };
      case "uploadStart":
        return { e: "upload.start", now, timeoutSeconds: 900 };
      case "uploadDone":
        return { e: "upload.done", now, file: GUEST_FILE };
      case "uploadFailed":
        return { e: "upload.failed", now, error: "bad_structure" };
      case "openClick":
        return { e: "open.click", now, minutes: MAX_MINUTES };
      case "launched":
        return { e: "launched", now, mode: "protocol" };
      case "fetched":
        return { e: "fetched", now };
      case "fallback":
        return { e: "fallback", now, mode: "download", item: null, maxMints: 5 };
      case "cancel":
        return { e: "cancel", now };
      case "restart":
        return { e: "restart", now };
      case "end":
        return { e: "end", now, by: a.by };
      case "socket":
        return { e: "socket", now, open: a.open };
      case "length":
        return { e: "length", now, seconds: a.seconds, maxMinutes: MAX_MINUTES };
      case "timer":
        return { e: "timer", now };
    }
  }

  function claimEvent(code: string, guest: boolean): Event {
    return {
      e: "claim",
      now,
      code,
      sessionId: `s${counter++}`,
      secretHash: `h${counter}`,
      match: "42",
      kind: guest ? "guest" : "owner",
      userId: null,
      passHash: null,
      choices: CHOICES,
    };
  }
}

const RUNS = { numRuns: 400 };
const PAIRED_OR_LIVE = ["claimed", "choosing", "uploading", "offered", "approved", "opening", "open"];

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

  it("PAIR-01 a code is never accepted after its window plus grace", () => {
    let claims = 0;
    fc.assert(
      fc.property(script, (steps) => {
        run(steps, ({ event, ok, issued }) => {
          if (event.e !== "claim" || !ok) return;
          claims++;
          const at = issued.get(event.code);
          expect(at).toBeDefined();
          expect(event.now).toBeLessThan((at as number) + (CFG.codeTtlSeconds + CFG.codeGraceSeconds) * 1000);
        });
      }),
      RUNS,
    );
    expect(claims, "the scripts claim").toBeGreaterThan(0);
  });

  it("PAIR-05 a second phone never takes over a locked session", () => {
    let claims = 0;
    let held = 0;
    fc.assert(
      fc.property(script, (steps) => {
        run(steps, ({ before, after, event, ok }) => {
          // A claim only ever succeeds from waiting.
          if (event.e === "claim" && ok) {
            claims++;
            expect(before.state).toBe("waiting");
          }
          // While a pairing is held, its secret and session never change.
          if (PAIRED_OR_LIVE.includes(before.state) && PAIRED_OR_LIVE.includes(after.state)) {
            held++;
            expect(after.pairing?.secretHash).toBe(before.pairing?.secretHash);
            expect(after.pairing?.sessionId).toBe(before.pairing?.sessionId);
            expect(after.pairing?.match).toBe(before.pairing?.match);
          }
        });
      }),
      RUNS,
    );
    expect(claims, "the scripts claim").toBeGreaterThan(0);
    expect(held, "the scripts hold a pairing").toBeGreaterThan(0);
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
          const issue = (now: number, value: string) => {
            const step = transition(m, { e: "code.next", now, value }, CFG);
            if (step.ok) m = step.next;
          };
          issue(T0, "OLD");
          issue(T0 + gap, "NEW");
          const claimAt = T0 + gap + firstDelay;
          const claimWith = (now: number, code: string) =>
            transition(
              m,
              {
                e: "claim",
                now,
                code,
                sessionId: "s",
                secretHash: "h",
                match: "42",
                kind: "owner",
                userId: null,
                passHash: null,
                choices: CHOICES,
              },
              CFG,
            );
          const first = claimWith(claimAt, firstUsesOld ? "OLD" : "NEW");
          if (!first.ok) return; // not claimable at that moment: nothing to protect
          m = first.next;
          locked++;
          for (const code of ["OLD", "NEW"]) {
            expect(claimWith(claimAt + secondDelay, code).ok).toBe(false);
          }
        },
      ),
      { numRuns: 500 },
    );
    expect(locked, "a first claim lands").toBeGreaterThan(0);
  });

  it("PC-04 every approved session reaches ended by its maximum duration", () => {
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
              // The start deadline comes first while nothing has started (REL-16), never past the end.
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
        for (const mode of ["live", "demo"] as const) {
          run(steps, ({ after }) => expect(violations(after)).toEqual([]), mode);
        }
      }),
      { numRuns: 600 },
    );
  });

  // refusalSession (links.ts) reads an unrevoked link with no session id as the current session's: it holds only if
  // no approved session ever gives way to another, or to none, without revoking its links.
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

  it("SESS-01 no run of length changes puts endsAt past approval plus the mode cap", () => {
    const change = fc.record({
      dt: fc.integer({ min: 0, max: 600_000 }),
      seconds: fc.integer({ min: 0, max: 1_000_000 }),
    });
    fc.assert(
      fc.property(fc.array(change, { maxLength: 30 }), (changes) => {
        let m = createMachine("demo", T0, CFG);
        const apply = (ev: Event) => {
          const step = transition(m, ev, CFG);
          if (!step.ok) throw new Error(`${ev.e} refused: ${step.error}`);
          m = step.next;
        };
        apply({ e: "code.next", now: T0, value: "AAAAAA" });
        apply({
          e: "claim",
          now: T0,
          code: "AAAAAA",
          sessionId: "s1",
          secretHash: "h",
          match: "42",
          kind: "owner",
          userId: null,
          passHash: null,
          choices: null,
        });
        apply({ e: "approve", now: T0, items: [asItem(DECK)], minutes: MAX_MINUTES });
        let now = T0;
        for (const c of changes) {
          now += c.dt;
          const step = transition(m, { e: "length", now, seconds: c.seconds, maxMinutes: MAX_MINUTES }, CFG);
          if (!step.ok) break;
          m = step.next;
          if (m.session?.endsAt != null) expect(m.session.endsAt).toBeLessThanOrEqual(T0 + MAX_MINUTES * 60_000);
        }
      }),
      RUNS,
    );
  });
});
