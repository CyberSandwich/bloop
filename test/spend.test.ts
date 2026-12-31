// Spend: caps and pools exact under concurrency, fail closed, the breaker trip and latch, R2 and range metering, demo
// caps and the lockdown rungs. The guard is a real SpendGuard reached by RPC; a case gets its own instance (a name no
// other case uses) and moves time with fake Date. Project `worker`.
import { createScheduledController, runDurableObjectAlarm, runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { afterEach, describe, expect, it, vi } from "vitest";
import { dbOf } from "../src/worker/auth/db.ts";
import { clearDevMailbox, mailerFor, readDevMailbox } from "../src/worker/auth/email.ts";
import { configFor } from "../src/worker/config.ts";
import { STAGE_TIMEOUT_S } from "../src/worker/convert/contract.ts";
import { convertDepsFor } from "../src/worker/convert/deps.ts";
import { hashShare } from "../src/worker/convert/hash-share.ts";
import { claimRun, readRun, startAttempt } from "../src/worker/convert/results.ts";
import { startConversion } from "../src/worker/convert/start.ts";
import { spendBreakerJob } from "../src/worker/cron-jobs.ts";
import type { Env } from "../src/worker/env.ts";
import worker from "../src/worker/index.ts";
import { missingFor } from "../src/worker/public/gate.ts";
import { keepSetup } from "../src/worker/public/site.ts";
import { bucketOf, R2GuestDrop } from "../src/worker/seams/guest-drop/r2.ts";
import { readAnalytics } from "../src/worker/spend/analytics.ts";
import { type Alert, d1SwitchStore, runBreaker, type SwitchStore } from "../src/worker/spend/breaker.ts";
import {
  CAPS,
  isScoped,
  METERS,
  type MeterName,
  PRICED,
  r2StorageUsdPerGb,
  resolveCaps,
  resolveTrips,
  TRIPS,
} from "../src/worker/spend/caps.ts";
import { IsolateCounts, Reserves, refusal, SpendClient, type SpendRpc, shared } from "../src/worker/spend/client.ts";
import { spendStub } from "../src/worker/spend/guard.ts";
import { Ledger } from "../src/worker/spend/meters.ts";
import { SWITCHES, type SwitchName } from "../src/worker/spend/switches.ts";
import { converterStub, type directoryStub } from "../src/worker/stubs.ts";
import { todaysStartAlerts, weeklyReport } from "../src/worker/weekly.ts";
import table from "../tools/lockdown-rungs.json";
import { poll, seated, stage } from "./crowd-live.ts";
import {
  admin,
  api,
  claim,
  cookie,
  d1,
  fetchLink,
  logs,
  member,
  ORIGIN,
  opened,
  pair,
  problemOf,
  screen,
} from "./harness.ts";
import { validPdf, validVideo } from "./zip-builder.ts";

// A glob, not an import: the test project's Worker types cannot check lockdown.mjs's node code.
type Glob = { glob: (p: string, o: object) => object };
type Plan = { writes: { switch: string; value: string }[]; freeze: { action: string } };
type Lockdown = {
  buildPlan(table: unknown, opts: { level: string; undo?: boolean; meter?: string | undefined }): Plan;
  assertSafeCall(method: string, path: string): void;
};
const lockdown = Object.values((import.meta as unknown as Glob).glob("../tools/lockdown.mjs", { eager: true }))[0];
const { assertSafeCall, buildPlan } = lockdown as Lockdown;

const T0 = Date.UTC(2026, 10, 25, 12);
const HOUR = 3_600_000;
const DAY = 86_400_000;

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const at = (ms: number) => {
  if (!vi.isFakeTimers()) vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(ms);
};
const many = <T>(n: number, fn: () => Promise<T>) => Promise.all(Array.from({ length: n }, fn));
const oks = (out: { ok: boolean }[]) => out.filter((r) => r.ok).length;

/** The ledger on a fresh guard's storage, for the checks that throw (an RPC that throws surfaces as an uncaught error). */
const withLedger = (run: (ledger: Ledger) => void) =>
  runInDurableObject(env.SPEND_GUARD.get(env.SPEND_GUARD.idFromName(`t-${crypto.randomUUID()}`)), async (_i, state) =>
    run(new Ledger(state.storage.sql, Date.now, (fn) => state.storage.transactionSync(fn))),
  );

/** Every scope the guard's storage names, in its counters and its takes; '' is a meter's total. */
const scopesOf = (sql: SqlStorage) =>
  sql
    .exec(
      "SELECT DISTINCT meter || ':' || scope AS s FROM (SELECT meter, scope FROM counter UNION SELECT meter, scope FROM taken) ORDER BY s",
    )
    .toArray()
    .map((r) => String(r.s));

/** A guest of its own, born 20 days before T0 so history counts as established, with the clock left at T0. */
async function fresh(): Promise<SpendRpc> {
  at(T0 - 20 * DAY);
  const g = env.SPEND_GUARD.get(env.SPEND_GUARD.idFromName(`t-${crypto.randomUUID()}`)) as unknown as SpendRpc;
  await g.snapshot();
  at(T0);
  return g;
}

/** The breaker over `g`: switch rows in memory, every alert kept. `stored`: the bytes analytics says R2 holds. */
function breaker(
  g: SpendRpc,
  stored?: () => number | undefined,
  vars: Record<string, string> = {},
  extra: Partial<Parameters<typeof runBreaker>[0]> = {},
) {
  const rows = new Map<string, string>();
  const by = new Map<string, string>();
  const sent: Alert[] = [];
  const store: SwitchStore = {
    get: async (n: SwitchName) => rows.get(n),
    row: async (n: SwitchName) => (rows.has(n) ? { value: rows.get(n) as string, by: by.get(n) ?? null } : undefined),
    set: async (n, value, actor) => {
      rows.set(n, value);
      by.set(n, actor);
    },
  };
  const notify = async (m: { kind: string }) => void (m.kind !== "digest" && sent.push(m as Alert));
  const analytics =
    stored &&
    (async () => {
      const bytes = stored();
      return bytes === undefined
        ? { daily: {}, unknown: [], failed: [{ dataset: "r2Storage", error: "down" }] }
        : { daily: {}, unknown: [], failed: [], r2StorageBytes: bytes };
    });
  const run = () =>
    runBreaker({
      guard: g,
      store,
      vars: { GUEST_STORAGE_BUDGET_BYTES: String(GUEST_SPACE), ...vars },
      now: Date.now,
      adminUrl: "https://bloop.example/admin",
      notify,
      ...(analytics ? { analytics } : {}),
      ...extra,
    });
  /** The owner's own write, as /admin makes it. */
  const owner = (n: SwitchName, value: string) => store.set(n, value, "admin-1", "test");
  return { rows, sent, run, owner };
}
const GUEST_SPACE = 50 * 1024 ** 3;

describe("exact counters and pools", () => {
  it("COST-01 100 concurrent acquires of the account pool get exactly 6; the public pool holds its own apart; a release frees one", async () => {
    const g = await fresh();
    const out = await many(100, () => g.acquire("convert", 600, "u"));
    expect(oks(out)).toBe(6);
    // Not the lease's ten minutes: a release frees a place, and whoever waits has to come back for it.
    expect(out.find((r) => !r.ok)).toMatchObject({ ok: false, reason: "busy", retryAfterSeconds: 15 });
    const pub = async () => (await g.acquire("convert_public", 600)).ok;
    expect([await pub(), await pub(), await pub(), await pub()]).toEqual([true, true, true, false]);
    const lease = out.find((r) => r.ok);
    expect(lease?.ok && (await g.release(lease.leaseId))).toBe(true);
    expect((await g.acquire("convert", 600, "u")).ok).toBe(true);
    expect((await g.snapshot()).pools.convert).toEqual({ live: 6 });
  });

  it("COST-01 an unreachable guard refuses every costly path (container, part mint, upload, export); a caller bug is an error, not an outage", async () => {
    const broken = (): SpendRpc => {
      throw new Error("namespace unreachable");
    };
    const caps = resolveCaps({});
    const [routes, counts] = [{ global: broken, public: broken }, new IsolateCounts(() => T0)];
    const c = new SpendClient(
      routes,
      () => caps,
      () => {},
      counts,
    );
    const down = { ok: false, reason: "unavailable", retryAfterSeconds: 30 };
    expect(await c.take("container_seconds", 1)).toEqual(down);
    for (const meter of ["convert_user", "upload_user", "upload_user_bytes", "export_user"] as const)
      expect(await c.take(meter as never, 1, "u"), meter).toEqual(down);
    for (const pool of ["convert", "convert_public", "export"] as const)
      expect(await c.acquire(pool, 60, "u"), pool).toEqual(down);
    expect([await c.charge("A", 1), await c.charge("B", 64)]).toEqual([down, down]);
    // Every caller answers through refusal: unreachable is a 503, never a pass.
    expect(refusal(down as never)).toEqual({ status: 503, code: "service_busy", retryAfterSeconds: 30 });
    // A caller bug throws before any RPC, also on a meter that fails open while the guard is down.
    await expect(c.take("export_user", 1)).rejects.toThrow();
    await expect(c.take("email", 0)).rejects.toThrow();
  });

  it("COST-12 COST-14 500 interleaved callers against the email cap of 60 an hour get exactly 60; the day cap of 180 holds across hours", async () => {
    const g = await fresh();
    expect(oks(await many(500, () => g.take("email", 1)))).toBe(60);
    at(T0 + 1000);
    const hourCap = { ok: false, period: "hour", scope: "all", retryAfterSeconds: 3599 };
    expect(await g.take("email", 1)).toMatchObject(hourCap);
    expect((await g.snapshot()).counters.email.hour).toBe(60);
    const day = await fresh();
    let admitted = 0;
    for (let h = 6; h >= 1; h--) {
      at(T0 - h * HOUR);
      admitted += oks(await many(70, () => day.take("email", 1)));
    }
    expect(admitted).toBe(180);
    at(T0);
    expect(await day.take("email", 1)).toMatchObject({ ok: false, period: "day" });
  });

  // Break: a reader of a caller's count of a past day is added, or a caller's count outlives the period the notice gives.
  it("a caller's count goes once its day is over and no refund can reach it, and no read changes by it", async () => {
    const caps = resolveCaps({});
    const scoped = (Object.keys(METERS) as MeterName[]).filter(isScoped);
    expect(scoped).toEqual(expect.arrayContaining(["email_code", "upload_user"]));
    const late = Date.UTC(2026, 10, 25, 23, 59);
    const next = late + HOUR;
    await runInDurableObject(
      env.SPEND_GUARD.get(env.SPEND_GUARD.idFromName(`t-${crypto.randomUUID()}`)),
      async (_i, { storage: { sql } }) => {
        const l = new Ledger(sql, () => T0);
        for (const m of scoped) l.take(m, 1, "caller", caps, T0);
        const old = l.take("upload_user", 1, "caller", caps, T0);
        const last = l.take("upload_user", 1, "caller", caps, late);
        l.prune(late + 5 * 60_000, caps);
        expect(last.ok && last.id && l.refund(last.id, 1, late + 6 * 60_000, caps)).toBe(true);
        l.take("convert_user", 1, "caller", caps, next);
        const reads = () => ({ snapshot: l.snapshot(next, caps), history: l.history(next, 14) });
        const before = reads();
        expect(old.ok && old.id && l.refund(old.id, 1, next, caps)).toBe(false);
        expect(scopesOf(sql)).toContain("upload_user:caller");
        l.prune(next, caps);
        // A count by the month is kept to the month's end: it bounds what one network may cost in it, and one account's joins.
        const kept = [...scoped.map((m) => `${m}:`), "convert_user:caller"];
        expect(scopesOf(sql)).toEqual([...kept, "joined:caller", "stranger_spend:caller"].sort());
        expect(reads()).toEqual(before);
        l.prune(Date.UTC(2026, 11, 3), caps);
        expect(scopesOf(sql).filter((s) => !s.endsWith(":"))).toEqual([]);
      },
    );
  });

  it("COST-11 the per-user upload cap is per scope, a scoped meter without a scope throws, and a refund never erases another caller's counts", async () => {
    const g = await fresh();
    for (let i = 0; i < 50; i++) expect((await g.take("upload_user", 1, "u1")).ok).toBe(true);
    expect(await g.take("upload_user", 1, "u1")).toMatchObject({ ok: false, scope: "own", period: "day" });
    expect((await g.take("upload_user", 1, "u2")).ok).toBe(true);
    expect((await g.snapshot()).counters.upload_user.day).toBe(51);
    await withLedger((l) => expect(() => l.take("export_user", 1, undefined, resolveCaps({}), T0)).toThrow(RangeError));
    const one = await g.take("upload_user_bytes", 100, "u1");
    await g.take("upload_user_bytes", 100, "u2");
    if (!one.ok || !one.id) throw new Error("expected an id");
    expect(await g.refund(one.id, 150)).toBeUndefined();
    expect((await g.snapshot()).counters.upload_user_bytes.day).toBe(100);
  });

  it("COST-13 LIB-10 200 concurrent exports for one user get exactly 3 a day; one export at a time per user and 4 in all", async () => {
    const g = await fresh();
    const out = await many(200, () => g.take("export_user", 1, "racer"));
    expect(oks(out)).toBe(3);
    expect(out.find((r) => !r.ok)).toMatchObject({ reason: "cap_hit", meter: "export_user", period: "day" });
    const exporting = async (u: string) => (await g.acquire("export", 60, u)).ok;
    expect([await exporting("u1"), await exporting("u1")]).toEqual([true, false]);
    for (const u of ["u2", "u3", "u4"]) expect(await exporting(u), u).toBe(true);
    expect(await exporting("u5")).toBe(false);
    await withLedger((l) => expect(() => l.acquire("export", undefined, 60, resolveCaps({}), T0)).toThrow(RangeError));
  });

  it("DROP-10 COST-07 R2 class A and B stop at the monthly cap and reset on the 1st", async () => {
    const g = await fresh();
    await g.setOverrides({ r2_class_a_month: 10, r2_class_b_month: 10 });
    for (const meter of ["r2_class_a", "r2_class_b"] as const) {
      expect((await g.take(meter, 10)).ok, meter).toBe(true);
      at(T0 + DAY);
      expect(await g.take(meter, 1), meter).toMatchObject({ ok: false, period: "month" });
      at(Date.UTC(2026, 11, 1));
      expect((await g.take(meter, 1)).ok, meter).toBe(true);
      at(T0);
    }
  });
});

describe("pools, leases and the breaker", () => {
  it("COST-02 CONV-02 a leaked lease keeps its slot through the deadline and grace, then is dropped, counted and trips convert=off", async () => {
    const g = await fresh();
    const b = breaker(g);
    for (let i = 0; i < CAPS.pool_convert_public.default; i++) await g.acquire("convert_public", 60);
    at(T0 + 61_000);
    expect((await g.acquire("convert_public", 60)).ok).toBe(false);
    await b.run();
    expect(b.rows.has("convert")).toBe(false);
    at(T0 + 60_000 + 300_000);
    await b.run();
    expect(b.rows.get("convert")).toBe("off");
    expect((await g.snapshot()).leasesDroppedToday).toBe(CAPS.pool_convert_public.default);
    expect(b.sent.map((a) => `${a.kind}:${a.rule}`)).toContain("trip:leases_overdue");
  });

  it("COST-02 the longest conversion chain (inspect, video, 300 s of transfers) fits the default conversion lease and its floor", () => {
    const chain = STAGE_TIMEOUT_S.inspect + STAGE_TIMEOUT_S.video + 300;
    expect(chain).toBeLessThanOrEqual(CAPS.lease_max_convert_seconds.default);
    // The floor itself, read from its owner: a lower one would let a lease expire under a running job.
    expect(chain).toBeLessThanOrEqual(CAPS.lease_max_convert_seconds.min);
  });

  // Break: a few people's damaged files turn conversion off for everyone.
  it("COST-03 bloop's own failures trip convert=off only past 20 percent of at least 10; failures from the files only warn", async () => {
    const g = await fresh();
    const b = breaker(g);
    await g.record("conversion_failed", 9);
    await g.record("conversion_fault", 2);
    await b.run();
    expect(b.sent).toEqual([]);
    await g.record("conversion_done", 1);
    await b.run();
    expect(b.rows.has("convert")).toBe(false);
    expect(b.sent.map((a) => [a.kind, a.rule])).toEqual([["warn", "convert_failed_files"]]);
    await g.record("conversion_fault", 1);
    await b.run();
    expect(b.rows.get("convert")).toBe("off");
    // On a quiet day, under the count the percent needs, three own failures warn.
    {
      const g = await fresh();
      const b = breaker(g);
      await g.record("conversion_failed", 3);
      await g.record("conversion_fault", 3);
      await b.run();
      expect(b.sent.map((a) => [a.kind, a.rule])).toEqual([["warn", "convert_none_done"]]);
      expect(b.rows.has("convert")).toBe(false);
      const other = await fresh();
      const quiet = breaker(other);
      await other.record("conversion_failed", 3);
      await other.record("conversion_fault", 3);
      await other.record("conversion_done", 1);
      await quiet.run();
      expect(quiet.sent).toEqual([]);
    }
  });

  // Break: the time held by a few running conversions counts as a day's spend, and everyone's conversions stay off until
  // a reset.
  it("COST-03 container seconds at the daily cap refuse and warn once, never latch convert=off, and reopen the next day", async () => {
    const g = await fresh();
    const b = breaker(g);
    const cap = CAPS.container_seconds_day.default;
    expect((await g.take("container_seconds", 5546)).ok).toBe(true);
    await b.run();
    expect(b.sent).toEqual([]);
    expect((await g.take("container_seconds", cap - 5546)).ok).toBe(true);
    await b.run();
    await b.run();
    expect(b.sent.map((a) => [a.kind, a.rule])).toEqual([["warn", "container_seconds_day_full"]]);
    expect(b.rows.get("convert")).toBeUndefined();
    expect((await g.take("container_seconds", 1)).ok).toBe(false);
    at(T0 + DAY);
    expect((await g.take("container_seconds", 1)).ok).toBe(true);
  });

  // Break: an account's runs give their unused time back to the day alone, and a few files' reserves fill the month of all.
  it("COST-03 what an account's run gives back leaves the day and the month, its own count and everyone's", async () => {
    const g = await fresh();
    const taken = await g.take("container_seconds", 1192, "u1");
    await g.refund(taken.ok ? (taken.id as string) : "", 1072);
    expect((await g.snapshot()).counters.container_seconds).toMatchObject({ day: 120, month: 120 });
    expect((await g.take("container_seconds", CAPS.container_seconds_user_day.default - 121, "u1")).ok).toBe(true);
    expect((await g.take("container_seconds", 1, "u1")).ok).toBe(true);
    expect((await g.take("container_seconds", 1, "u1")).ok).toBe(false);
  });

  // Break: a few busy accounts reach the line that turns uploads off for everyone, until the owner resets it.
  it("COST-16 accounts together wait at their day's R2 operations, and no line trips; the next day they go on", async () => {
    const g = await fresh();
    const b = breaker(g);
    const client = new SpendClient(
      { global: () => g, public: () => g },
      () => resolveCaps({}),
      vi.fn(),
      new IsolateCounts(),
      Date.now,
      new Reserves(),
    );
    const { accounts_r2_a_day: all, account_r2_a_day: own, guest_r2_a_day: guests } = CAPS;
    for (let i = 0; i < all.default / own.default; i++)
      expect((await shared(client, `u${i}`).charge("A", own.default)).ok).toBe(true);
    expect(await shared(client, "next").charge("A", 1)).toMatchObject({ reason: "cap_hit", scope: "all" });
    expect((await shared(client, null, "n").charge("A", 1)).ok).toBe(true);
    await g.record("guest_r2_a", guests.default - 1, "n");
    await g.record("r2_class_a", guests.default - 1);
    await b.run();
    const rules = b.sent.map((a) => a.rule);
    expect(rules).toContain("account_r2_a_full");
    expect(rules).not.toContain("r2_class_a_day");
    expect(b.rows.get("uploads")).toBeUndefined();
    at(T0 + DAY);
    expect((await shared(client, "next").charge("A", 1)).ok).toBe(true);
  });

  // Break: a mail cap reached on one day still refuses the next day, or is reached without the admin being told.
  it("COST-03 mail at the daily cap refuses and warns once, never latches email=admin_only, and reopens the next day", async () => {
    const g = await fresh();
    const b = breaker(g);
    const cap = CAPS.email_day.default;
    const hourly = CAPS.email_hour.default;
    let sent = 0;
    for (let hour = 0; sent < cap; hour++) {
      at(T0 + hour * HOUR);
      const n = Math.min(hourly, cap - sent);
      expect((await g.take("email", n)).ok).toBe(true);
      sent += n;
      await b.run();
      await b.run();
    }
    expect(b.sent.map((a) => [a.kind, a.rule])).toEqual([
      ["warn", "email_day_warn"],
      ["warn", "email_day_full"],
    ]);
    expect(b.sent[1]?.readings).toMatchObject({ today: cap, line: cap });
    expect(b.rows.get("email")).toBeUndefined();
    at(Date.now() + HOUR);
    expect(await g.take("email", 1)).toMatchObject({ ok: false, period: "day" });
    at(T0 + DAY);
    expect((await g.take("email", 1)).ok).toBe(true);
  });

  // Break: a full day of guest or demo use leaves a feature off until someone resets it.
  it("COST-16 guest and demo caps reached turn nothing off and tell the admin once", async () => {
    const g = await fresh();
    const b = breaker(g);
    await g.record("convert_demo", 200, "net");
    await g.record("convert_guest", 100, "net");
    await g.record("guest_r2_a", CAPS.guest_r2_a_day.default, "net");
    await g.record("hash_container_seconds", CAPS.hash_container_seconds_day.default);
    await g.record("stranger_mail", CAPS.email_stranger_day.default);
    await g.record("guest_drop", 3000, "net");
    await g.record("d1_writes", 66_667);
    expect([(await g.take("demo_session", 2000)).ok, (await g.take("demo_session", 1)).ok]).toEqual([true, false]);
    await b.run();
    await b.run();
    expect(b.sent.map((a) => a.rule).sort()).toEqual([
      ...[
        "convert_demo_full",
        "convert_guest_full",
        "d1_writes_day_full",
        "demo_session_full",
        "guest_r2_a_full",
        "hash_container_seconds_full",
        "stranger_mail_full",
      ],
    ]);
    expect([[...b.rows], (await g.snapshot()).trips]).toEqual([[], []]);
    at(T0 + DAY);
    expect((await g.take("demo_session", 1)).ok).toBe(true);
  });

  it("COST-16 the breaker still runs on the */5 trigger with an invalid config, and names the var, never its value", async () => {
    const seen = logs();
    const bad = { ...env, CAP_POOL_CONVERT: "typo-not-a-number" };
    await worker.scheduled(createScheduledController({ cron: "*/5 * * * *", scheduledTime: Date.now() }), bad);
    const line = seen.lines.find((l) => l.includes('"evt":"breaker"') && l.includes("config_invalid"));
    expect(line).toContain("CAP_POOL_CONVERT");
    expect(seen.text()).not.toContain("typo-not-a-number");
  });
});

describe("guest files and the R2 counter", () => {
  const drop = (spend: unknown) => new R2GuestDrop(bucketOf(env.GUEST_FILES), dbOf(env.DB), Date.now, spend as never);

  // Break: a guard that does not answer takes the file off the screen in the middle of a lecture.
  it("COST-16 a guard that does not answer refuses no read", async () => {
    await env.GUEST_FILES.put("g/read-probe", "bytes");
    const down = { charge: async () => ({ ok: false, reason: "unavailable", retryAfterSeconds: 5 }) };
    const got = await drop(down).read("g/read-probe");
    expect(got).toBeTruthy();
  });
});

describe("what people with no account may use in a month", () => {
  // Break: strangers at every day's cap for a month leave members almost nothing before the monthly stop.
  it("COST-16 the month's share spent, guests and demo wait until the 1st, a file in a room keeps showing, and members go on", async () => {
    const g = await fresh();
    await g.setOverrides({ strangers_month_cents: 0 });
    for (const meter of ["guest_r2_a", "guest_container_seconds", "stranger_mail"] as const) {
      expect(await g.take(meter, 1, "n"), meter).toMatchObject({ ok: false, meter: "stranger_spend", period: "month" });
    }
    // A guest's file already in a room is read on.
    expect((await g.take("guest_r2_b", 1, "n")).ok).toBe(true);
    expect((await g.take("account_r2_a", 1, "u")).ok).toBe(true);
    expect((await g.take("container_seconds", 1)).ok).toBe(true);
    expect((await g.take("email", 1)).ok).toBe(true);
    await g.setOverrides({});
    at(Date.UTC(2027, 0, 1));
    expect((await g.take("guest_r2_a", 1, "n")).ok).toBe(true);
    // The share counts money, and takes back what a run did not use.
    {
      const g = await fresh();
      const spent = async () => (await g.snapshot()).counters.stranger_spend.month;
      const taken = await g.take("guest_container_seconds", 1000, "n");
      // Hundredths of a millionth of a dollar.
      const perSecond = Math.round(PRICED.container_seconds.unitUsd * 1e8);
      expect(await spent()).toBe(1000 * perSecond);
      await g.refund(taken.ok ? (taken.id as string) : "", 900);
      expect(await spent()).toBe(100 * perSecond);
      await g.record("guest_r2_a", 10, "n");
      expect(await spent()).toBe(100 * perSecond + 10 * Math.round(PRICED.r2_class_a.unitUsd * 1e8));
    }
  });

  // Break: phones that join by code use up what guests may cost, or the month's number is reached and nobody was told.
  it("CROWD-19 phones that join count on a share of their own, and the owner hears at 80 percent of it", async () => {
    const g = await fresh();
    const { run, sent } = breaker(g);
    await g.record("joined", CAPS.join_month.default * 0.8 - 1, "u");
    await run();
    expect(sent.map((a) => a.rule)).not.toContain("joined_month");
    await g.record("joined", 1, "u");
    await run();
    expect(sent.map((a) => a.rule)).toContain("joined_month");
  });

  // Break: how many phones an owner's sessions had is kept under their account number for longer than the notice says.
  it("CROWD-19 an owner's phones are counted under their name for the day and the month, and not once those are over", async () => {
    await runInDurableObject(
      env.SPEND_GUARD.get(env.SPEND_GUARD.idFromName(`t-${crypto.randomUUID()}`)),
      async (_i, { storage }) => {
        const ledger = new Ledger(storage.sql, Date.now, (fn) => storage.transactionSync(fn));
        expect(ledger.take("joined", 1, "owner", resolveCaps({}), T0).ok).toBe(true);
        const periods = () =>
          storage.sql
            .exec("SELECT period FROM counter WHERE meter = 'joined' AND scope = 'owner' ORDER BY period")
            .toArray()
            .map((r) => String(r.period).slice(0, 1));
        expect(periods()).toEqual(["d", "m"]);
        // A lot is counted whole on every row, the account's and everyone's, and one that is refused on none.
        const rows = () =>
          storage.sql
            .exec("SELECT n FROM counter WHERE meter = 'joined'")
            .toArray()
            .map((r) => Number(r.n));
        ledger.take("joined", 10, "owner", resolveCaps({}), T0);
        expect(ledger.take("joined", 10, "owner", resolveCaps({}, { join_owner_month: 20 }), T0).ok).toBe(false);
        expect(rows()).toEqual([11, 11, 11, 11]);
        ledger.prune(T0 + 2 * DAY, resolveCaps({}));
        expect(periods()).toEqual(["m"]);
        ledger.prune(Date.UTC(2026, 11, 2), resolveCaps({}));
        expect(periods()).toEqual([]);
      },
    );
  });

  // Break: a stranger's sign-up codes go on after the share is spent, or a member's code stops with them.
  it("COST-16 the month's share spent, a stranger's code is not sent and a member's is", async () => {
    const parsed = configFor(env);
    if (!parsed.ok) throw new Error("config");
    const guard = spendStub(env as never);
    await guard.setOverrides({ strangers_month_cents: 0 });
    try {
      const mailer = await mailerFor(env, parsed.config, { waitUntil: () => {} });
      const mail = { to: "someone@example.test", subject: "s", text: "t", html: "h" };
      expect([await mailer({ ...mail, stranger: true }), await mailer(mail)]).toEqual([false, true]);
    } finally {
      await guard.setOverrides({});
    }
  });

  // Break: codes to addresses nobody knows use up what the members behind the same address may be mailed.
  it("COST-16 one address's code mails: new addresses and everyone else count apart", async () => {
    const parsed = configFor(env);
    if (!parsed.ok) throw new Error("config");
    at(Date.now() + 6 * DAY);
    // Sign-in code mails are counted on the public guard.
    const guard = spendStub(env as never, "public");
    await guard.setOverrides({ email_code_ip_day: 1 });
    try {
      const mailer = await mailerFor(env, parsed.config, { waitUntil: () => {} });
      const mail = { to: "someone@example.test", subject: "s", text: "t", html: "h", codeScope: "one-network" };
      const got = [];
      for (const stranger of [true, true, false, false]) got.push(await mailer({ ...mail, stranger }));
      expect(got).toEqual([true, false, true, false]);
      // To an address somebody typed into the report form, however it is spelled.
      const thanks = [];
      for (const to of ["a", "A", "a", "a", "b"])
        thanks.push(await mailer({ to: `${to}@example.test`, subject: "s", text: "t", html: "h", thanks: true }));
      expect(thanks).toEqual([true, true, true, false, true]);
    } finally {
      await guard.setOverrides({});
    }
  });

  // Break: a stranger's reports to new addresses use up what members' sign-in codes are mailed from.
  it("COST-16 report thanks have an hour's and a day's cap for all addresses together, taken before the members' count", async () => {
    const parsed = configFor(env);
    if (!parsed.ok) throw new Error("config");
    at(T0 + 90 * DAY);
    const guard = spendStub(env as never);
    await guard.setOverrides({ email_report_thanks_all_hour: 2, email_report_thanks_all_day: 3, email_member_hour: 3 });
    try {
      const mailer = await mailerFor(env, parsed.config, { waitUntil: () => {} });
      const mail = (to: string, thanks = false) =>
        mailer({ to: `${to}@example.test`, subject: "s", text: "t", html: "h", ...(thanks && { thanks }) });
      const got = [];
      for (const to of ["t1", "t2", "t3", "t4"]) got.push(await mail(to, true));
      expect(got).toEqual([true, true, false, false]);
      expect([await mail("member1"), await mail("member2")]).toEqual([true, false]);
      at(T0 + 90 * DAY + 3_600_000);
      expect([await mail("t5", true), await mail("t6", true)]).toEqual([true, false]);
    } finally {
      await guard.setOverrides({});
    }
  });

  /** Report mails to one admin past an allowance of one a day, on a day of its own: what was sent, by subject. */
  const heldReports = async (
    days: number,
    run: (send: (text: string, about?: "child_safety") => Promise<unknown>) => Promise<void>,
  ) => {
    const parsed = configFor(env);
    if (!parsed.ok) throw new Error("config");
    // Noon, far from the other cases: the hour added below stays in its day.
    at(T0 + (100 + days) * DAY);
    const guard = spendStub(env as never);
    await guard.setOverrides({ email_report_day: 1 });
    const sending: Promise<unknown>[] = [];
    try {
      const mailer = await mailerFor(env, parsed.config, { waitUntil: (p) => void sending.push(p) });
      const mail = { to: "admin@example.test", subject: "s", html: "h" };
      clearDevMailbox();
      await run((text, about) => mailer({ ...mail, text, about: about ?? "report" }));
      await Promise.all(sending);
      return readDevMailbox(mail.to).map((m) => m.subject.replace(/:.*/, ""));
    } finally {
      await guard.setOverrides({});
    }
  };

  // Break: a child-safety report is held back and no mail says so until the next hour.
  it("OSA-06 the first held child-safety mail is announced at once, after an ordinary announcement too", async () => {
    const sent = await heldReports(8, async (send) => {
      for (const text of ["within", "held"]) await send(text);
      await send("child", "child_safety");
      await send("child again", "child_safety");
    });
    expect(sent).toEqual(["s", "Bloop Reports Open", "Bloop Reports Open"]);
  });

  // Break: one account's own mails, or everyone's together, leave an admin without a code or a report's mail.
  it("COST-14 one address has twenty mails a day, and past everyone's share an admin's code and report still leave", async () => {
    const parsed = configFor(env);
    if (!parsed.ok) throw new Error("config");
    // Days of their own: the counters outlive a case.
    at(T0 + 120 * DAY);
    const guard = spendStub(env as never);
    const mailer = await mailerFor(env, parsed.config, { waitUntil: () => {} });
    const mail = { to: "one@example.test", subject: "s", text: "t", html: "h" };
    const sent = [];
    for (let i = 0; i < 21; i++) sent.push(await mailer(mail));
    expect([sent.filter(Boolean).length, sent.at(-1)]).toEqual([20, false]);
    expect(await mailer({ ...mail, to: "two@example.test" })).toBe(true);
    for (const period of ["hour", "day"]) {
      at(Date.now() + DAY);
      await guard.setOverrides({ [`email_member_${period}`]: 1 });
      try {
        const admin = { ...mail, to: "admin@example.test" };
        const got = [];
        for (const m of [
          { ...mail, to: "three@example.test" },
          { ...mail, to: "four@example.test" },
          { ...admin, codeScope: "net" },
          { ...admin, about: "report" as const },
        ])
          got.push(await mailer(m));
        expect([period, ...got]).toEqual([period, true, false, true, true]);
      } finally {
        await guard.setOverrides({});
      }
    }
  });

  // Break: one kind of mail uses up the hour or the day that sign-in codes need.
  it.each(["day"])(
    "COST-16 mail allowances by the %s: new addresses and report mails each stop at their own, other mail leaves",
    async (period) => {
      const parsed = configFor(env);
      if (!parsed.ok) throw new Error("config");
      // A day of its own: the counters outlive a case.
      at(Date.now() + (period === "hour" ? 2 : 4) * DAY);
      const guard = spendStub(env as never);
      await guard.setOverrides({ [`email_stranger_${period}`]: 1, [`email_report_${period}`]: 1 });
      try {
        const mailer = await mailerFor(env, parsed.config, { waitUntil: () => {} });
        const mail = { to: "admin@example.test", subject: "s", text: "t", html: "h" };
        const stranger = { ...mail, to: `${period}@example.test`, stranger: true };
        const report = { ...mail, about: "report" as const };
        const got = [];
        for (const m of [stranger, stranger, report, report, mail]) got.push(await mailer(m));
        expect(got).toEqual([true, false, true, false, true]);
      } finally {
        await guard.setOverrides({});
      }
    },
  );
});

describe("guests' share of the containers' day", () => {
  // Break: a run is admitted only if its whole hold fits, and a day holds six short decks.
  it("COST-16 a guest run is admitted while the time used is under the share, and the day passes it by at most one hold", async () => {
    const g = await fresh();
    const share = CAPS.guest_container_seconds_day.default;
    let runs = 0;
    for (;;) {
      const held = await g.take("guest_container_seconds", 1200, `net${runs % 3}`);
      if (!held.ok) break;
      // Each run takes 120 s of the 1,200 it held.
      await g.refund(held.id as string, 1080);
      runs++;
    }
    expect(runs).toBe(share / 120);
    expect((await g.snapshot()).counters.guest_container_seconds.day).toBe(share);
  });
});

describe("guests' conversions at once", () => {
  // Break: the holds of the runs at once fill a share, and the next guest reads that the day is over.
  it("COST-16 three guests' decks held at once do not end the day", async () => {
    const g = await fresh();
    for (let i = 0; i < CAPS.pool_convert_public.default; i++) {
      expect(await g.acquire("convert_public", 1800), `run ${i}`).toMatchObject({ ok: true });
    }
    // What a deck holds until it ends, about ten times what it uses.
    const take = () => g.take("guest_container_seconds", 1215, "n");
    const held = [];
    for (let i = 0; i < CAPS.pool_convert_public.default; i++) held.push(await take());
    expect(held.map((h) => h.ok)).toEqual([true, true, true]);
    expect(await take()).toMatchObject({ ok: false, held: true });
    for (const h of held) if (h.ok) await g.refund(h.id as string, 1095);
    expect(await take()).toMatchObject({ ok: true });
  });
});

describe("the month's money", () => {
  // Break: a raised number takes the month past what bloop may cost.
  it("COST-10 the sum of the month stays under 50 dollars", () => {
    // Set at Cloudflare or billed by it, so not in the config: the plan, its limits on Workers and on Durable Objects,
    // and room for what is counted late.
    const outside = 5 + 8 + 8 + 3;
    const { budget_month_usd, public_budget_month_usd } = resolveTrips({});
    expect(outside + budget_month_usd + public_budget_month_usd).toBeLessThan(50);
    expect(CAPS.strangers_month_cents.default / 100).toBeLessThan(budget_month_usd);
  });
});

describe("what hashing a public file may take", () => {
  const METERED = ["hash_user", "hash_container_seconds", "container_seconds"] as const;
  const over = (guard: () => SpendRpc) => {
    const caps = () => resolveCaps({});
    return hashShare(new SpendClient({ global: guard, public: guard }, caps, vi.fn()));
  };
  /** The job's share over a guard of its own, and what that guard counts: the three meters, then live slots. */
  async function share() {
    const g = await fresh();
    const counted = async () => {
      const { counters, pools } = await g.snapshot();
      return [...METERED.map((m) => counters[m].day), pools.hash.live, pools.convert.live];
    };
    return { g, counted, ...over(() => g) };
  }

  it("COST-16 one job at a time in a slot of its own; it gives back the seconds it did not use, and all of it when no container started", async () => {
    const { g, hold, giveBack, counted } = await share();
    const first = await hold("a", 500);
    if (!first.ok) throw new Error("refused");
    expect(await counted()).toEqual([1, 500, 500, 1, 0]);
    expect(await hold("b", 500)).toEqual({ ok: false, until: "soon" });
    await giveBack(first.held, 120);
    await giveBack(first.held, 130);
    expect(await counted()).toEqual([1, 120, 120, 0, 0]);
    const second = await hold("a", 500);
    if (!second.ok) throw new Error("refused");
    await giveBack(second.held, 0);
    expect(await counted()).toEqual([1, 120, 120, 0, 0]);
    // A refused job holds neither the slot nor a part of the day, and waits for the next one.
    await g.record("container_seconds", CAPS.container_seconds_day.default - 400, "a");
    const before = await counted();
    expect(await hold("a", 500)).toEqual({ ok: false, until: "tomorrow" });
    expect(await counted()).toEqual(before);
    at(T0 + DAY);
    expect((await hold("a", 500)).ok).toBe(true);
    // A guard that does not answer starts no job.
    {
      const { hold } = over(() => {
        throw new Error("down");
      });
      expect(await hold("a", 500)).toEqual({ ok: false, until: "soon" });
    }
  });
});

describe("no shared allowance one network can empty", () => {
  /** Takes `n` at a time for `scope` until refused: how many units it got. */
  const drain = async (g: SpendRpc, meter: MeterName, n: number, scope: string) => {
    let got = 0;
    while (got < 1e6 && (await g.take(meter, n, scope)).ok) got += n;
    return got;
  };

  // Break: one visitor reads one file until the guests' day is spent, and every guest's file leaves every screen.
  it("COST-16 guests' reads have no shared limit: past the day's number another network's file still opens", async () => {
    const g = await fresh();
    await g.record("guest_r2_b", CAPS.guest_r2_b_day.default, "a");
    expect((await g.take("guest_r2_b", 1, "b")).ok).toBe(true);
    expect(await drain(g, "guest_r2_b", 1000, "c")).toBe(CAPS.guest_r2_b_net_day.default);
    expect((await g.take("guest_r2_b", 1, "b")).ok).toBe(true);
  });

  // Break: one network uses up what guests together have for a day.
  it.each([
    ["guest_r2_a", 100, "guest_r2_a_net_day", "guest_r2_a_day"],
    ["guest_container_seconds", 120, "guest_container_seconds_net_day", "guest_container_seconds_day"],
  ] as const)("COST-16 one network's %s stops below what all guests have", async (meter, n, own, all) => {
    const g = await fresh();
    expect(await drain(g, meter, n, "a")).toBe(CAPS[own].default);
    expect(CAPS[own].default).toBeLessThan(CAPS[all].default);
    expect((await g.take(meter, n, "b")).ok).toBe(true);
  });

  // Break: each count is under its own limit, and together one network's month is everybody's share of the money.
  it("COST-16 one network cannot spend the month's share that all networks have", async () => {
    const g = await fresh();
    await g.setOverrides({ strangers_net_month_cents: 1 });
    // A cent is 500 claims.
    expect(await drain(g, "guest_claim", 100, "a")).toBe(500);
    expect(await g.take("guest_r2_a", 1, "a")).toMatchObject({ ok: false, meter: "stranger_spend", scope: "own" });
    expect((await g.take("guest_claim", 1, "b")).ok).toBe(true);
    await g.setOverrides({});
    expect(CAPS.strangers_net_month_cents.default).toBeLessThan(CAPS.strangers_month_cents.default);
    // Guest claims are counted per network and charged to the share, exactly.
    {
      const g = await fresh();
      expect((await g.take("guest_claim", 1, "a")).ok).toBe(true);
      // 20 D1 rows at a dollar a million, in hundredths of a millionth of a dollar.
      expect((await g.snapshot()).counters.stranger_spend.month).toBe(2000);
      expect(await drain(g, "guest_claim", 1, "a")).toBe(CAPS.guest_claim_net_hour.default - 1);
      expect((await g.take("guest_claim", 1, "b")).ok).toBe(true);
      // One network's full day, every day of a month, stays under the share.
      expect(CAPS.guest_claim_net_day.default * 31 * 2000).toBeLessThan(CAPS.strangers_month_cents.default * 1e6);
    }
  });
});

describe("what Cloudflare's analytics are asked", () => {
  type Sent = { query: string; variables: Record<string, string> };
  const now = Date.UTC(2027, 0, 31, 23, 59);
  /** Each query answered in the shape its dataset's page shows; `broken` names a dataset that errors. */
  const reads = async (broken = "", action = "PutObject") => {
    const sent: Sent[] = [];
    const answer = async (_url: string, init: { body: string }) => {
      const body = JSON.parse(init.body) as Sent;
      sent.push(body);
      if (broken && body.query.includes(broken)) return Response.json({ errors: [{ message: "unknown field" }] });
      const day = { date: "2027-01-31" };
      const rows = {
        w: [{ sum: { requests: 1 }, dimensions: day }],
        req: [{ sum: { requests: 2 }, dimensions: day }],
        active: [{ sum: { activeTime: 8_000_000 }, dimensions: day }],
        ops: [{ sum: { requests: 3 }, dimensions: { ...day, actionType: action } }],
        storage: ["eu_bloop-guest-files", "eu_bloop-library"].map((bucketName) => ({
          max: { payloadSize: 5, metadataSize: 0 },
          dimensions: { bucketName, datetime: "2027-01-31T23:00:00Z" },
        })),
        d1: [{ sum: { rowsWritten: 4 }, dimensions: day }],
      };
      return Response.json({ data: { viewer: { accounts: [rows] } } });
    };
    const got = await readAnalytics({ token: "t", accountId: "a", now, fetch: answer as never });
    return { got, sent, about: (dataset: string) => sent.filter((s) => s.query.includes(dataset)) };
  };

  it("COST-10 one query to a dataset, so one wrong field blinds only its own", async () => {
    const { got, sent } = await reads("durableObjectsPeriodicGroups");
    expect(sent).toHaveLength(6);
    expect(got.failed.map((f) => f.dataset)).toEqual(["doDuration"]);
    expect(got.daily.doRequests).toEqual({ "2027-01-31": 2 });
    expect(got.daily.d1RowsWritten).toEqual({ "2027-01-31": 4 });
  });

  // Break: an operation in neither price class vanishes from the count without a word.
  it("COST-10 an R2 operation of no known class is named; a free one is not", async () => {
    expect((await reads("", "SomeNewOperation")).got.unknown).toEqual(["SomeNewOperation"]);
    expect((await reads("", "DeleteObject")).got.unknown).toEqual([]);
  });
});

describe("stored files", () => {
  /** Bytes stored at which new uploads stop, at `at`: the storage money in that day's price, plus the guest space. */
  const line = (at: number) => (TRIPS.storage_month_usd.default / r2StorageUsdPerGb(at)) * 1e9 + GUEST_SPACE;

  it("COST-10 R2 storage is priced by date", () => {
    const change = Date.UTC(2027, 2, 15);
    expect([r2StorageUsdPerGb(change - 1), r2StorageUsdPerGb(change)]).toEqual([0.015, 0.0185]);
  });

  // Break: stored files sit in the monthly stop, which no new month clears, and switch every costly feature off.
  it("COST-10 past the storage line only new uploads stop, and freeing space lifts it", async () => {
    const g = await fresh();
    let bytes = line(T0);
    const b = breaker(g, () => bytes);
    await b.run();
    await b.run();
    expect([...b.rows]).toEqual([["uploads", "readonly"]]);
    expect((await g.snapshot()).trips).toEqual([]);
    expect(b.sent.map((a) => [a.kind, a.rule])).toContainEqual(["warn", "r2_storage_full"]);
    // A reading that moves around the line does not open and close uploads every five minutes.
    bytes = line(T0) * 0.99;
    await b.run();
    expect(b.rows.get("uploads")).toBe("readonly");
    bytes = line(T0) * 0.9;
    await b.run();
    expect(b.rows.get("uploads")).toBe("on");
  });

  // Break: the storage line comes on top of the month's stop, so a month can cost more than its budget.
  it("COST-10 stored files and the monthly stop share one budget", async () => {
    const g = await fresh();
    let bytes = 0;
    const b = breaker(g, () => bytes);
    // The most bytes that leave uploads open, found from outside: the line the breaker holds.
    let [open, shut] = [0, 2000e9];
    while (shut - open > 1e8) {
      bytes = (open + shut) / 2;
      await b.run();
      if (b.rows.get("uploads") === "readonly") shut = bytes;
      else open = bytes;
    }
    bytes = open;
    // Then the month's own spend: nineteen dollars of writes is past what is left of twenty.
    await g.record("d1_writes", 19_000_000);
    await b.run();
    const stop = b.sent.find((a) => a.rule === "month_budget")?.readings.budgetUsd ?? Number.NaN;
    expect(stop).toBeGreaterThan(0);
    expect(stop + (open / 1e9) * r2StorageUsdPerGb(T0)).toBeLessThanOrEqual(TRIPS.budget_month_usd.default);
    // With little stored, the month's stop gives up only what is stored.
    {
      const g = await fresh();
      const b = breaker(g, () => 1e9);
      await g.record("d1_writes", 19_000_000);
      await b.run();
      expect([...b.rows.keys()]).not.toContain("convert");
      await g.record("d1_writes", 1_000_000);
      await b.run();
      const stop = b.sent.find((a) => a.rule === "month_budget")?.readings.budgetUsd ?? 0;
      expect(stop).toBeGreaterThan(19.9);
      expect(stop).toBeLessThan(20);
    }
  });

  // Break: a reading that failed lifts a stop, or sets one from figures that may be hours old.
  it("COST-10 a failed storage reading neither lifts nor sets the stop, and the admin hears after three", async () => {
    const g = await fresh();
    let bytes: number | undefined = line(T0);
    const b = breaker(g, () => bytes);
    await b.run();
    bytes = undefined;
    await b.run();
    expect(b.rows.get("uploads")).toBe("readonly");
    b.rows.delete("uploads");
    await b.run();
    expect([...b.rows]).toEqual([]);
    await b.run();
    expect(b.sent.map((a) => a.rule)).toContain("analytics_down");
  });

  // Break: an answer with no sample in it reads as an empty store.
  it.each([
    ["no rows", []],
    ["one bucket only", [["eu_bloop-library", 5]]],
  ] as [string, [string, number][]][])("COST-10 a storage answer with %s is a failed reading", async (_n, buckets) => {
    const storage = buckets.map(([bucketName, payloadSize]) => ({
      max: { payloadSize, metadataSize: 0 },
      dimensions: { bucketName, datetime: new Date(T0).toISOString() },
    }));
    const answer = async () => Response.json({ data: { viewer: { accounts: [{ storage }] } } });
    const got = await readAnalytics({ token: "t", accountId: "a", now: T0, fetch: answer as never });
    expect([got.r2StorageBytes, got.failed.map((f) => f.dataset)]).toEqual([undefined, ["r2Storage"]]);
  });

  // Break: the names Cloudflare gives a bucket with a jurisdiction match none, so storage is never read.
  it.each(["eu_"])("COST-10 buckets named with the prefix '%s' are read", async (prefix) => {
    const storage = ["bloop-guest-files", "bloop-library"].map((name) => ({
      max: { payloadSize: 5, metadataSize: 1 },
      dimensions: { bucketName: `${prefix}${name}`, datetime: new Date(T0).toISOString() },
    }));
    const answer = async () => Response.json({ data: { viewer: { accounts: [{ storage }] } } });
    const got = await readAnalytics({ token: "t", accountId: "a", now: T0, fetch: answer as never });
    expect(got.r2StorageBytes).toBe(12);
  });

  // Break: more than the 31 days R2 metrics answer for is asked, and the operations are never read.
  it("COST-10 the R2 reads stay inside 31 days and still cover a whole month", async () => {
    const now = Date.UTC(2027, 0, 31, 23, 59);
    const from: number[] = [];
    const answer = async (_url: string, init: { body: string }) => {
      const { query, variables } = JSON.parse(init.body) as { query: string; variables: { from: string } };
      if (query.includes("r2")) from.push(Date.parse(variables.from));
      return Response.json({ data: { viewer: { accounts: [{}] } } });
    };
    await readAnalytics({ token: "t", accountId: "a", now, fetch: answer as never });
    expect(from).toHaveLength(2);
    for (const at of from) expect(now - at).toBeLessThanOrEqual(31 * 86_400_000);
    expect(Math.min(...from)).toBe(Date.UTC(2027, 0, 1));
  });

  it("COST-10 storage warns at 80 percent of its line and stops nothing", async () => {
    const g = await fresh();
    const b = breaker(g, () => ((0.8 * TRIPS.storage_month_usd.default) / r2StorageUsdPerGb(T0)) * 1e9);
    await b.run();
    expect([b.rows.size, b.sent.map((a) => a.rule)]).toEqual([0, ["r2_storage_bytes_warn"]]);
  });

  // Break: the lift opens what the owner closed.
  it("COST-10 the storage lift leaves a switch the owner set", async () => {
    const g = await fresh();
    let bytes = line(T0);
    const b = breaker(g, () => bytes);
    await b.run();
    await b.owner("uploads", "readonly");
    bytes = 0;
    await b.run();
    expect(b.rows.get("uploads")).toBe("readonly");
  });
});

describe("conversion starts", () => {
  it("CONV-08 one run per version: one winner among concurrent claims, a live or done version is never claimed again", async () => {
    const db = dbOf(env.DB);
    const { fileId } = await libraryFile();
    const claim = (runId: string) => claimRun(db, { fileId, version: 1, ownerKind: "library", runId, now: 10 });
    const results = await Promise.all(Array.from({ length: 8 }, (_, i) => claim(`r${i}`)));
    expect(results.filter(Boolean)).toHaveLength(1);
    const runId = `r${results.indexOf(true)}`;
    expect(await readRun(db, fileId, 1, "library")).toMatchObject({ status: "queued", run_id: runId, attempts: 0 });
    expect(await startAttempt(db, { fileId, version: 1, runId }, 11)).toBe(true);
    expect(await claim("again")).toBe(false);
  });

  it("CONV-11 with the pool full, the seventh conversion waits and gives up at 30 minutes with skipped busy and no container started", async () => {
    // The Converter reads `Date.now` once, when it wakes: fake Date goes in first.
    at(Date.now());
    const guard = spendStub(env as never);
    const leases = await Promise.all(
      Array.from({ length: CAPS.pool_convert.default }, () => guard.acquire("convert", 1800, "blocker")),
    );
    try {
      const { fileId } = await libraryFile();
      const target = { kind: "library", userId: "u" } as const;
      const start = { ownerKind: "library", fileId, version: 1, profile: "full", scope: "u", target } as const;
      expect(await startConversion(convertDepsFor(env), start)).toEqual({ state: "queued" });
      const stub = converterStub(env, fileId, 1);
      // Each wait runs the Converter's alarm until its run row matches, within a real-time deadline.
      const step = (want: object) => async () => {
        await runDurableObjectAlarm(stub);
        expect(await readRun(dbOf(env.DB), fileId, 1, "library")).toMatchObject(want);
      };
      await vi.waitFor(step({ status: "queued", stage: "waiting" }), { timeout: 5000, interval: 10 });
      at(Date.now() + 31 * 60_000);
      await vi.waitFor(step({ status: "skipped", error: "busy", attempts: 0 }), { timeout: 20_000, interval: 10 });
    } finally {
      for (const l of leases) if (l.ok) await guard.release(l.leaseId);
    }
  });
});

/** Every R2 charge the Worker asks of the guard's client from here on; `refuse` answers them as a spent cap. */
const charges = (refuse = false) => {
  const spy = vi.spyOn(SpendClient.prototype, "charge");
  if (refuse) {
    const spent = { ok: false, reason: "cap_hit", meter: "r2_class_b", period: "month", scope: "all" } as const;
    spy.mockResolvedValue({ ...spent, retryAfterSeconds: 60 });
  }
  return { of: (cls: "A" | "B") => spy.mock.calls.filter((c) => c[0] === cls).length, stop: () => spy.mockRestore() };
};

describe("R2 caps and range metering", () => {
  it("DROP-10 at the class B cap a /f/ guest read is 502 upstream_failed, and recovers", async () => {
    const { sock, url } = await opened(validPdf(), "Talk.pdf", { mode: "demo" });
    const spent = charges(true);
    try {
      const read = await fetchLink(url);
      expect([read.status, (await problemOf(read)).code]).toEqual([502, "upstream_failed"]);
    } finally {
      spent.stop();
      sock.close();
    }
    expect((await fetchLink(url)).status).toBe(200);
  });

  it("VID-02 one range is 206 with Content-Range and meters one read; a suffix and an open end work; out of bounds is 416 without an R2 read; multi-range or malformed is 200 whole, HEAD from metadata", async () => {
    const clip = validVideo("isom", 600);
    const n = clip.length;
    const { sock, url } = await opened(clip, "Clip.mp4", { mode: "demo" });
    const get = (range: string) => fetchLink(url, { headers: { Range: range } });
    const counted = charges();
    const part = await get("bytes=100-199");
    const headers = ["Content-Range", "Content-Length", "Content-Type", "X-Content-Type-Options"];
    const want = [206, `bytes 100-199/${n}`, "100", "video/mp4", "nosniff"];
    expect([part.status, ...headers.map((h) => part.headers.get(h))]).toEqual(want);
    expect(new Uint8Array(await part.arrayBuffer())).toEqual(clip.slice(100, 200));
    expect(counted.of("B")).toBe(1);
    for (const [range, status, body] of [
      ["bytes=-50", 206, clip.slice(-50)],
      [`bytes=${n - 10}-`, 206, clip.slice(-10)],
      ["bytes=0-9,20-29", 200, clip],
      ["bytes=oops", 200, clip],
    ] as const) {
      const res = await get(range);
      expect([range, res.status, new Uint8Array(await res.arrayBuffer())]).toEqual([range, status, body]);
    }
    const mark = counted.of("B");
    for (const range of [`bytes=${n}-`, "bytes=-0"]) {
      const res = await get(range);
      expect([range, res.status, res.headers.get("Content-Range")]).toEqual([range, 416, `bytes */${n}`]);
      await res.text();
    }
    expect(counted.of("B")).toBe(mark);
    counted.stop();
    const head = await fetchLink(url, { method: "HEAD" });
    expect([head.status, head.headers.get("Content-Length")]).toEqual([200, String(n)]);
    sock.close();
  });
});

describe("demo caps", () => {
  it("DEMO-02 demoReserve refuses past the per-IP cap and the global cap, frees on release and on lapse, and a renewal does not count twice", async () => {
    // A Directory of its own, so the global cap counts only this case's holds.
    const ns = env.DIRECTORY;
    type Dir = Pick<ReturnType<typeof directoryStub>, "demoReserve" | "demoRelease">;
    const dir = ns.get(ns.idFromName(`t-${crypto.randomUUID()}`)) as unknown as Dir;
    at(T0);
    const perIp = (ref: string, ip: string) => dir.demoReserve(ref, ip, 60_000, 1000, 2);
    const global = (ref: string, ip: string) => dir.demoReserve(ref, ip, 60_000, 3, 1000);
    expect([await perIp("a", "ip1"), await perIp("b", "ip1"), await perIp("c", "ip1")]).toEqual([true, true, false]);
    expect(await perIp("d", "ip2")).toBe(true);
    // A renewal does not count twice, and a release gives the address its slot back.
    expect(await perIp("a", "ip1")).toBe(true);
    await dir.demoRelease("a");
    expect(await perIp("c", "ip1")).toBe(true);
    // The global cap: refused at the cap, free again on release, and a lapsed hold frees its slot without one.
    expect(await global("e", "ip3")).toBe(false);
    await dir.demoRelease("b");
    expect([await global("e", "ip3"), await global("f", "ip4")]).toEqual([true, false]);
    at(T0 + 60_000);
    expect(await global("f", "ip4")).toBe(true);
  });
});

describe("lockdown rungs", () => {
  const plan = (level: string, undo = false) =>
    buildPlan(table, { level, undo, meter: level === "L1" ? "convert" : undefined });
  const spec = (name: string) => table.switches[name as keyof typeof table.switches];
  const rank = (name: string, value: string) => spec(name).values.indexOf(value);

  const LEVELS = ["L1", "L2", "L3", "L4", "L5"];
  it.each(LEVELS)("%s writes are stricter than the switch defaults; its undo restores them", (level) => {
    const [set, undo] = [plan(level), plan(level, true)];
    // Public pages and joining by code are off by default, and no undo turns them on again.
    const pages = (w: { switch: string }) => table.byHandOnly.includes(w.switch);
    expect(set.writes.filter(pages).map((w) => `${w.switch} ${w.value}`)).toEqual(
      ["L2", "L3"].includes(level) ? table.byHandOnly.map((name) => `${name} off`) : [],
    );
    const members = set.writes.filter((w) => !pages(w));
    for (const w of members)
      expect(rank(w.switch, w.value), w.switch).toBeGreaterThan(rank(w.switch, spec(w.switch).default));
    expect([set.freeze.action, undo.freeze.action]).toEqual(["disable", "enable"]);
    const defaults = members.map((w) => [w.switch, spec(w.switch).default]);
    expect(undo.writes.map((w) => [w.switch, w.value])).toEqual(defaults);
  });

  it("the lockdown workflow's meter options are exactly the rung table's switches", () => {
    // Called in place, its options a literal, so Vite sees the glob at build time.
    const ymls = (import.meta as unknown as Glob).glob("../.github/workflows/lockdown.yml", {
      query: "?raw",
      import: "default",
      eager: true,
    });
    const yml = Object.values(ymls)[0] as string;
    const options = /^ {6}meter:\n(?: {8}.*\n)*? {8}options:\n((?: {10}- \S+\n)+)/m.exec(yml)?.[1] ?? "";
    const meters = [...options.matchAll(/- (\S+)/g)].map((m) => m[1]).filter((m) => m !== "none");
    expect(meters.sort()).toEqual(Object.keys(table.switches).sort());
  });

  it("assertSafeCall refuses any delete of a Worker, class, bucket or database and any deploy, and allows reads and the subresources it uses", () => {
    const acct = "/accounts/a1";
    for (const [method, path] of [
      ["DELETE", `${acct}/workers/scripts/bloop`],
      ["DELETE", `${acct}/r2/buckets/b`],
      ["DELETE", `${acct}/d1/database/x`],
      ["PUT", `${acct}/workers/scripts/bloop/versions`],
      ["PUT", `${acct}/workers/services/bloop`],
      ["PUT", "/repos/o/r/actions/runs/1/rerun"],
    ] as const)
      expect(() => assertSafeCall(method, path), path).toThrow(/refused/);
    expect(() => assertSafeCall("GET", `${acct}/workers/scripts/bloop`)).not.toThrow();
    expect(() => assertSafeCall("PUT", `${acct}/workers/scripts/bloop/schedules`)).not.toThrow();
    expect(() => assertSafeCall("POST", "/repos/o/r/actions/runs/123/cancel")).not.toThrow();
  });
});

/**
 * Per switch, a real decision it governs: the setup under no row, then the act whose answer the row must change. A new
 * switch without an entry fails the first case; one no feature reads fails its own.
 */
const DECISIONS: Record<string, () => Promise<() => Promise<unknown>>> = {
  guest_files: async () => stageFrom("live", "guest"),
  guest_drop: async () => {
    const { code } = await screen("live");
    return () => answer(claim(code, "guest"));
  },
  demo: async () => () => answer(api("/api/screens", { body: { mode: "demo" } })),
  demo_drop: async () => stageFrom("demo", "owner"),
  // A new library file: a phone's file for the room goes on under `readonly`.
  uploads: async () => {
    const { sid } = await member();
    const body = { name: "a.pdf", bytes: 20, fingerprint: "a".repeat(64) };
    return () => answer(api("/api/uploads", { body, ...cookie(sid) }));
  },
  // A module file of the admin's own: `admin_only` takes it, the default does not.
  modules: async () => {
    const { sid } = await admin();
    const body = { name: "a.bloop", bytes: 20, fingerprint: crypto.randomUUID().replaceAll("-", "").repeat(2) };
    return () => answer(api("/api/uploads", { body, ...cookie(sid) }));
  },
  // Off stops an account's file; on, past the account_only default, also lets a guest's deck in.
  convert: async () => {
    const [start, guest] = [await starting("pptx"), await stageFrom("live", "guest", "d.pptx")];
    return async () => [await start(), await guest()];
  },
  convert_video: async () => starting("mp4"),
  email: async () => {
    const parsed = configFor(env);
    if (!parsed.ok) throw new Error("config");
    const to = (address: string) => ({ to: address, subject: "s", text: "t", html: "h" });
    return async () => {
      const mailer = await mailerFor(env, parsed.config, { waitUntil: () => {} });
      return [await mailer(to("someone@example.test")), await mailer(to("admin@example.test"))];
    };
  },
  signup: async () => async () => (await api("/api/auth/config")).body.signup,
  export: async () => {
    const { sid } = await member();
    const headers = { ...cookie(sid).headers, "Sec-Fetch-Site": "same-origin" };
    return () => answer(api(`/api/me/export.zip?k=key-${crypto.randomUUID()}`, { headers }));
  },
  previews: async () => {
    const { fileId, owner } = await libraryFile("mp4");
    return () => answer(api(`/api/library/${fileId}/preview`, { body: { asset: "original" }, ...cookie(owner.sid) }));
  },
  // A code nobody shows: off refuses to look at all.
  crowd: async () => () => answer(api("/j/open", { body: { code: "222222" } })),
  // A question answered in words is asked of the audience only with the switch on.
  crowd_text: async () => {
    await setRow("crowd", "on");
    await setRow("modules", "on");
    const s = await stage(undefined, {}, false, [{ text: "Where from?", options: [], right: [], many: false }]);
    await s.turn("i3");
    const key = await seated((await s.act("show")).body.shown?.code as string);
    return async () => {
      const body = { item: "i3", seq: Date.now(), do: "act", act: { do: "open" } };
      await api("/api/control/module", { auth: s.pid, body });
      return ((await poll(key)).body.asked as { open?: boolean } | undefined)?.open ?? false;
    };
  },
  // Where a name typed after the app's own address leads.
  public: async () => async () => (await fetchLink(`${ORIGIN}/somename`)).status,
  // With each step for files done, which kinds may be shown.
  public_files: async () => {
    for (const step of missingFor("files", {}, 0)) await setRow(step, "2020-01-01");
    return async () => (await keepSetup(env))?.kinds;
  },
  breaker: async () => {
    const g = await fresh();
    await g.record("r2_class_b", 500_000);
    return async () => {
      await tripWith(g);
      return (await g.snapshot()).trips.length;
    };
  },
};

const answer = async (reply: Promise<{ status: number; body: unknown }>) => {
  const { status, body } = await reply;
  return [status, (body as { code?: string }).code];
};
/** A phone paired on a screen, ready to start an upload. */
async function stageFrom(mode: "demo" | "live", kind: "owner" | "guest", name = "a.pdf") {
  const { pid } = await pair((await screen(mode)).code, kind);
  return () => answer(api("/api/stage", { body: { name, bytes: 20, fingerprint: "a".repeat(64) }, auth: pid }));
}
/** A library file's conversion start, its Converter answering at once so no run holds a slot for a later case. */
async function starting(ext: string) {
  const { fileId } = await libraryFile(ext);
  const deps = { ...convertDepsFor(env), converter: () => ({ enqueue: async () => "queued" }) } as never;
  const target = { kind: "library", userId: "u" } as const;
  return () => startConversion(deps, { ownerKind: "library", fileId, version: 1, profile: "full", scope: "u", target });
}
/** The breaker as the cron runs it, over the real `setting` rows. */
const tripWith = (guard: SpendRpc, vars: Record<string, unknown> = {}) =>
  runBreaker({
    guard,
    store: d1SwitchStore(dbOf(env.DB), Date.now),
    vars,
    now: Date.now,
    adminUrl: "https://bloop.example/admin",
    notify: async () => {},
  });

const setRow = (key: string, value: string) =>
  d1("INSERT OR REPLACE INTO setting (key, value, updated_at) VALUES (?, ?, 0)", key, value);
const clearRows = () => d1("DELETE FROM setting");
/** What the switch's decision is with this row alone, or with none. */
async function decide(name: string, value: string | null) {
  await clearRows();
  const act = await (DECISIONS[name] as (typeof DECISIONS)[string])();
  if (value !== null) await setRow(name, value);
  try {
    return await act();
  } finally {
    await clearRows();
    vi.useRealTimers();
  }
}

describe("every switch and every trip changes a real decision", () => {
  // Break: a switch is saved and shown and no feature reads it.
  it.each(
    Object.entries(SWITCHES).flatMap(([name, s]) => s.values.filter((v) => v !== s.default).map((v) => [name, v])),
  )("COST-01 %s=%s changes what the feature answers", async (name, value) => {
    expect(await decide(name as string, value as string)).not.toEqual(await decide(name as string, null));
  });

  const stopAll = async () => {
    const { sid } = await admin();
    expect((await api("/api/admin/stop", { body: { reason: "test" }, ...cookie(sid) })).status).toBe(200);
  };
  const trip = (drive: (g: SpendRpc) => Promise<unknown>, vars?: Record<string, unknown>) => async () => {
    const g = await fresh();
    await drive(g);
    await tripWith(g, vars);
    vi.useRealTimers();
  };
  // Break: a trip mails an alert and writes a row that stops nothing.
  it.each<[string, () => Promise<void>, string[]]>([
    [
      "Stop All",
      stopAll,
      [
        "convert",
        "convert_video",
        "crowd",
        "crowd_text",
        "demo",
        "demo_drop",
        "export",
        "guest_drop",
        "guest_files",
        "previews",
        "public",
        "public_files",
        "signup",
        "uploads",
      ],
    ],
    [
      "the month's budget",
      async () => {
        await setRow("crowd", "on"); // off by default, so only one that somebody opened is there to be stopped
        await trip((g) => g.record("d1_writes", 20_000_000))();
      },
      ["convert", "crowd", "demo_drop", "export", "guest_drop", "previews", "uploads"],
    ],
    ["R2 class A", trip((g) => g.record("r2_class_a", 100_000)), ["uploads"]],
    ["R2 class B", trip((g) => g.record("r2_class_b", 500_000)), ["previews"]],
    [
      "failed conversions",
      trip((g) => g.record("conversion_failed", 10).then(() => g.record("conversion_fault", 10))),
      ["convert"],
    ],
    ["live leases", trip((g) => many(5, () => g.acquire("convert", 600, "u")), { CAP_POOL_CONVERT: "1" }), ["convert"]],
  ])("COST-16 %s stops what it names", async (_rule, act, names) => {
    await clearRows();
    await act();
    const rows = await d1("SELECT key, value FROM setting ORDER BY key");
    expect(rows.map((r) => r.key)).toEqual(names);
    for (const { key, value } of rows as { key: string; value: string }[]) {
      if (["signup", "public", "public_files", "crowd", "crowd_text"].includes(key)) continue; // off is their default: Stop All closes what someone opened
      expect(await decide(key, value), key).not.toEqual(await decide(key, null));
    }
  });
});

/** A ready library file of a fresh member with its original in R2: what a conversion starts from. */
async function libraryFile(ext = "pptx") {
  const owner = await member();
  const fileId = `f${crypto.randomUUID().slice(0, 12)}`;
  const key = `u/${owner.id}/${fileId}/v1/orig`;
  await env.LIBRARY.put(key, "BLOOP-STUB:");
  await d1(
    "INSERT INTO library_file (id, user_id, name, ext, bytes, sha256, version, r2_key, status, created_at, updated_at) VALUES (?, ?, ?, ?, 11, ?, 1, ?, 'ready', 0, 0)",
    ...[fileId, owner.id, `deck.${ext}`, ext, "a".repeat(64), key],
  );
  return { fileId, owner };
}

describe("what the owner is told about faults", () => {
  /** A Monday, 09:00 UTC, in a week no other test mails a digest for. */
  const MONDAY = Date.UTC(2027, 2, 1, 9);
  /** A claimed session, and its `start.failed` row when it has a cause. */
  const session = async (
    ref: string,
    at: number,
    cause: string | null,
    { mode = "live", approved = true, opened = false } = {},
  ) => {
    await d1(
      "INSERT INTO session (id, screen_ref, mode, kind, claimed_at, approved_at, first_open_at) VALUES (?, ?, ?, 'owner', ?, ?, ?)",
      ref,
      ref,
      mode,
      at,
      approved ? at : null,
      opened ? at : null,
    );
    if (cause)
      await d1(
        "INSERT INTO audit_event (session_id, at, actor, type, detail) VALUES (?, ?, 'system', 'start.failed', ?)",
        ref,
        at,
        JSON.stringify({ cause }),
      );
  };

  // Break: a failed start goes untold, is mailed at every run, or a demo's or a late open's mails.
  it("mails a day's first failed start of each cause once, and puts the week's lines in the Monday mail", async () => {
    const g = await fresh();
    at(MONDAY);
    // Old enough that several runs were missed since it could first be told.
    const hour = MONDAY - (3 * HOUR) / 4;
    await session("f-first", hour, "timeout");
    await session("f-second", hour + 1, "timeout");
    await session("f-demo", hour, "fo_fallback", { mode: "demo" });
    await session("f-opened", hour, "fetch_refused", { opened: true });
    await session("f-unapproved", hour, null, { approved: false });
    const b = breaker(g, undefined, {}, { startAlerts: (now) => todaysStartAlerts(dbOf(env.DB), now) });
    await b.run();
    await b.run();
    expect(b.sent.map((a) => a.rule)).toEqual(["start_failed_timeout"]);

    const out = logs();
    await spendBreakerJob().run(env as unknown as Env, undefined, 1);
    const digest = out.lines.find((line) => line.includes('"kind":"digest"'));
    expect(out.text()).toContain('"rule":"start_failed_timeout"');
    expect(digest).toContain("bloop spend, week of 2027-03-01");
    expect(digest).toContain("Faults, 4 live sessions:");
    expect(digest).toContain("Failed start (timeout): 2 (last week 0), for example f-second");
    expect(digest).toContain("Paired but never approved: 1 (last week 0), for example f-unapproved");
    expect(digest).toContain("Not counted: jobs, mail");
  });

  // Break: a person's report that waits, or a conversion bloop failed, is in no mail; or a bad file counts as bloop's.
  it("puts late reports and bloop's own failed conversions in the week's lines", async () => {
    const now = MONDAY + 7 * DAY;
    const failed = (id: string, error: string) =>
      d1(
        "INSERT INTO derived (file_id, version, owner_kind, status, error, attempts, created_at, updated_at) VALUES (?, 1, 'library', 'failed', ?, 1, ?, ?)",
        id,
        error,
        now - DAY,
        now - DAY,
      );
    await failed("c-ours", "store_failed");
    await failed("c-file", "bad_archive");
    await d1(
      "INSERT INTO report (id, created_at, channel, category, detail, reporter_email) VALUES ('r-late', ?, 'site', 'other', 'what they wrote', 'someone@example.test')",
      now - 2 * DAY,
    );
    const text = (await weeklyReport(dbOf(env.DB), now)).join("\n");
    expect(text).toContain("Reports open over 24 hours: 1 (last week 0), for example r-late");
    expect(text).toContain("Conversions bloop failed: 1 (last week 0), for example c-ours");
    expect(text).toContain("Not counted: jobs, mail, code limits.");
    expect(text).not.toMatch(/someone|what they wrote/);
  });

  // Break: one read that fails takes the other kinds out of the mail with it.
  it("keeps the other lines when one read fails, and names that one", async () => {
    logs();
    const db = dbOf(env.DB);
    const partly = {
      prepare: (sql: string) => {
        if (sql.includes("FROM report")) throw new Error("down");
        return db.prepare(sql);
      },
    } as unknown as typeof db;
    const text = (await weeklyReport(partly, MONDAY)).join("\n");
    expect(text).toMatch(/^Faults, \d+ live sessions:/);
    expect(text).toContain("Not counted: reports, jobs, mail, code limits.");
  });

  // Break: a read of the fault rows that hangs holds back a switch the breaker has to flip.
  it("flips a due switch while the failed-start read has not answered", async () => {
    const g = await fresh();
    await g.record("conversion_failed", 10);
    await g.record("conversion_fault", 3);
    let answer = () => {};
    const slow = new Promise<[]>((done) => {
      answer = () => done([]);
    });
    const b = breaker(g, undefined, {}, { startAlerts: () => slow });
    const run = b.run();
    await vi.waitFor(() => expect(b.rows.get("convert")).toBe("off"));
    answer();
    await run;
  });
});
