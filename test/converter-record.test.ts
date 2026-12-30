import { describe, expect, it } from "vitest";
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
