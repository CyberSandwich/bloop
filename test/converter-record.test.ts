import { describe, expect, it } from "vitest";
import { JobRunner, type RunnerDeps } from "../src/worker/convert/runner.ts";
import { type JobRecord, newRecord, readJob, type Store, writeJob } from "../src/worker/do/converter-schema.ts";

const spec = {
  runId: "r1",
  ownerKind: "guest",
  target: { kind: "guest", screenRef: "s1" },
  fileId: "f1",
  version: 1,
  profile: "full",
  scope: "ip",
  byOwner: true,
  enqueuedAt: 1,
} as const;

const stored = (raw: unknown) => ({ get: async () => raw }) as unknown as Store;

describe("Converter record", () => {
  // Break: a record left in flight by an older build (v 1, with or without byOwner) fails to parse and is destroyed.
  it.each([
    ["a v1 record from before byOwner", { ...newRecord(spec), v: 1, byOwner: undefined }, false],
    ["a v1 record that carries byOwner", { ...newRecord(spec), v: 1 }, true],
  ])("CONV %s is read as v2", async (_, raw, byOwner) => {
    const job = await readJob(stored(raw));
    expect(job).toMatchObject({ v: 2, byOwner });
    // An older build refuses a record that names a ticket it does not know, so none is written while there is none.
    const written: unknown[] = [];
    const store = { put: async (_: string, value: unknown) => written.push(value) } as unknown as Store;
    await writeJob(store, job as JobRecord);
    expect(written[0]).not.toHaveProperty("guestTicket");
  });
});

describe("the seconds a run holds", () => {
  const AT = 1_800_000_000_000;
  /** A run that took 1,000 seconds a hundred seconds ago, and a guard that answers as told. */
  const holding = (change: object, answers: boolean[]) => {
    const kept = new Map<string, unknown>([
      [
        "job",
        {
          ...newRecord(spec),
          ...{ secondsTaken: 1000, takenAt: AT - 100_000 },
          secondsTicket: { id: "all", meter: "container_seconds", n: 1000 },
          guestTicket: { id: "guests", meter: "guest_container_seconds", n: 1000 },
          ...change,
        },
      ],
    ]);
    const alarms: number[] = [];
    const refunds: [string, number][] = [];
    const db = {
      prepare: () => ({ bind: () => ({ run: async () => ({ meta: { changes: 1 } }), first: async () => null }) }),
    };
    const runner = new JobRunner({
      store: {
        get: async (key: string) => kept.get(key),
        put: async (key: string, value: unknown) => void kept.set(key, structuredClone(value)),
        deleteAll: async () => kept.clear(),
        setAlarm: async (at: number) => void alarms.push(at - AT),
      },
      port: { destroy: async () => {}, running: () => false },
      spend: {
        release: async () => {},
        refund: async (ticket: { id: string }, n: number) => {
          refunds.push([ticket.id, n]);
          return answers.shift() ?? true;
        },
      },
      db,
      notify: { terminal: async () => {} },
      now: () => AT,
      log: () => {},
    } as unknown as RunnerDeps);
    return { runner, kept, alarms, refunds };
  };

  // Break: a record that cannot be read is dropped with its hold, which then counts as used until the day ends.
  it("go back when its record can no longer be read", async () => {
    const { runner, kept, refunds } = holding({ phase: "a later build's" }, []);
    await runner.boot();
    expect(refunds).toEqual([
      ["all", 900],
      ["guests", 900],
    ]);
    expect(kept.size).toBe(0);
  });

  // Break: a refund the guard did not answer for is forgotten, or holds up the run's end.
  it("are asked back again after its end while the guard does not answer", async () => {
    const { runner, kept, alarms, refunds } = holding({}, [false, true, false, true]);
    await runner.cancel("r1");
    expect(kept.get("job")).toMatchObject({ phase: "done", secondsTicket: { id: "all", n: 900 } });
    await runner.alarm();
    await runner.alarm();
    expect(refunds.map(([id]) => id)).toEqual(["all", "guests", "all", "all"]);
    expect(refunds.at(-1)).toEqual(["all", 900]);
    expect(alarms).toEqual([60_000, 60_000, 3_600_000]);
    await runner.alarm();
    expect(kept.size).toBe(0);
  });
});
