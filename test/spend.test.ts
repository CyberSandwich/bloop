// Spend: caps and pools exact under concurrency, fail closed, the breaker trip and latch, R2 and range metering, demo
// caps and the lockdown rungs. The guard is a real SpendGuard reached by RPC; a case gets its own instance (a name no
// other case uses) and moves time with fake Date. Project `worker`.
import { createScheduledController, runDurableObjectAlarm, runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { afterEach, describe, expect, it, vi } from "vitest";
import { dbOf } from "../src/worker/auth/db.ts";
import { STAGE_TIMEOUT_S } from "../src/worker/convert/contract.ts";
import { convertDepsFor } from "../src/worker/convert/deps.ts";
import { claimRun, readRun, startAttempt } from "../src/worker/convert/results.ts";
import { startConversion } from "../src/worker/convert/start.ts";
import worker from "../src/worker/index.ts";
import { type Alert, runBreaker, type SwitchStore } from "../src/worker/spend/breaker.ts";
import { CAPS, resolveCaps } from "../src/worker/spend/caps.ts";
import { IsolateCounts, refusal, SpendClient, type SpendRpc } from "../src/worker/spend/client.ts";
import { spendStub } from "../src/worker/spend/guard.ts";
import { Ledger } from "../src/worker/spend/meters.ts";
import type { SwitchName } from "../src/worker/spend/switches.ts";
import { converterStub, type directoryStub } from "../src/worker/stubs.ts";
import table from "../tools/lockdown-rungs.json";
import { d1, fetchLink, logs, member, opened, problemOf } from "./harness.ts";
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

/** A guest of its own, born 20 days before T0 so history counts as established, with the clock left at T0. */
async function fresh(): Promise<SpendRpc> {
  at(T0 - 20 * DAY);
  const g = env.SPEND_GUARD.get(env.SPEND_GUARD.idFromName(`t-${crypto.randomUUID()}`)) as unknown as SpendRpc;
  await g.snapshot();
  at(T0);
  return g;
}

/** The breaker over `g`: switch rows in memory, every alert kept. */
function breaker(g: SpendRpc) {
  const rows = new Map<string, string>();
  const sent: Alert[] = [];
  const store: SwitchStore = {
    get: async (n: SwitchName) => rows.get(n),
    row: async (n: SwitchName) => (rows.has(n) ? { value: rows.get(n) as string, by: null } : undefined),
    set: async (n, value) => void rows.set(n, value),
  };
  const notify = async (m: { kind: string }) => void (m.kind !== "digest" && sent.push(m as Alert));
  const run = () =>
    runBreaker({ guard: g, store, vars: {}, now: Date.now, adminUrl: "https://bloop.example/admin", notify });
  return { rows, sent, run };
}

describe("exact counters and pools", () => {
  it("COST-01 100 concurrent acquires of the account pool get exactly 3; the public pool holds 1 apart; a release frees one", async () => {
    const g = await fresh();
    const out = await many(100, () => g.acquire("convert", 600, "u"));
    expect(oks(out)).toBe(3);
    expect(out.find((r) => !r.ok)).toMatchObject({ ok: false, reason: "busy" });
    const pub = async () => (await g.acquire("convert_public", 600)).ok;
    expect([await pub(), await pub()]).toEqual([true, false]);
    const lease = out.find((r) => r.ok);
    expect(lease?.ok && (await g.release(lease.leaseId))).toBe(true);
    expect((await g.acquire("convert", 600, "u")).ok).toBe(true);
    expect((await g.snapshot()).pools.convert).toEqual({ live: 3 });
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

  it("COST-07 R2 class A and B stop at the monthly cap and reset on the 1st", async () => {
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
    await g.acquire("convert_public", 60);
    at(T0 + 61_000);
    expect((await g.acquire("convert_public", 60)).ok).toBe(false);
    await b.run();
    expect(b.rows.has("convert")).toBe(false);
    at(T0 + 60_000 + 300_000);
    await b.run();
    expect(b.rows.get("convert")).toBe("off");
    expect((await g.snapshot()).leasesDroppedToday).toBe(1);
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
    expect(b.sent.map((a) => [a.kind, a.rule])).toEqual([["warn", "container_seconds_day_warn"]]);
    expect(b.rows.get("convert")).toBeUndefined();
    expect((await g.take("container_seconds", 1)).ok).toBe(false);
    at(T0 + DAY);
    expect((await g.take("container_seconds", 1)).ok).toBe(true);
  });

  // Break: an account runs into its daily conversions and the owner hears of it from the user.
  it("COST-03 one account past 30 conversions in a day warns once; two accounts at 30 do not", async () => {
    const g = await fresh();
    const b = breaker(g);
    await g.take("convert_user", 30, "a");
    await g.take("convert_user", 30, "b");
    await b.run();
    expect(b.sent).toEqual([]);
    await g.take("convert_user", 1, "a");
    await b.run();
    await b.run();
    expect(b.sent).toMatchObject([{ kind: "warn", rule: "account_conversions", readings: { most: 31, cap: 40 } }]);
  });

  it("COST-10 D1 rows written at the day's line trip demo=off, counted by the Worker", async () => {
    const g = await fresh();
    const b = breaker(g);
    await g.record("d1_writes", 33_333);
    await b.run();
    expect(b.rows.get("demo")).toBe("off");
  });

  it("COST-16 demo sessions past the cap trip demo=off once, alert once, and stay latched until reset", async () => {
    const g = await fresh();
    const b = breaker(g);
    expect([(await g.take("demo_session", 2000)).ok, (await g.take("demo_session", 1)).ok]).toEqual([true, false]);
    await b.run();
    await b.run();
    expect(b.rows.get("demo")).toBe("off");
    expect(b.sent.filter((a) => a.kind === "trip")).toHaveLength(1);
    expect((await g.snapshot()).trips).toHaveLength(1);
    expect(await g.resetTrip("demo")).toBe(true);
    expect((await g.snapshot()).trips).toEqual([]);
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

  it.each(["jpg", "jpeg", "png", "webp", "gif", "txt", "csv", "md"])(
    "CONV-08 a library .%s starts a conversion, so its row gets a server thumbnail",
    async (ext) => {
      const { fileId } = await libraryFile(ext);
      const target = { kind: "library", userId: "u" } as const;
      const start = { ownerKind: "library", fileId, version: 1, profile: "full", scope: "u", target } as const;
      expect(await startConversion(convertDepsFor(env), start)).toEqual({ state: "queued" });
    },
  );

  it("CONV-11 a busy pool waits and gives up at 30 minutes with skipped busy and no container started", async () => {
    // The Converter reads `Date.now` once, when it wakes: fake Date goes in first.
    at(Date.now());
    const guard = spendStub(env as never);
    const leases = await Promise.all([1, 2, 3].map(() => guard.acquire("convert", 1800, "blocker")));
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
      await vi.waitFor(step({ status: "skipped", error: "busy", attempts: 0 }), { timeout: 5000, interval: 10 });
    } finally {
      for (const l of leases) if (l.ok) await guard.release(l.leaseId);
    }
  });
});

const month = () => new Date().toISOString().slice(0, 7);
const ops = async (cls: "A" | "B") =>
  Number((await d1("SELECT n FROM r2_ops WHERE month = ? AND class = ?", month(), cls))[0]?.n ?? 0);
const UPSERT_B =
  "INSERT INTO r2_ops (month, class, n) VALUES (?, 'B', ?) ON CONFLICT (month, class) DO UPDATE SET n = ?2";
const setOps = (n: number) => d1(UPSERT_B, month(), n);

describe("R2 caps and range metering", () => {
  it("DROP-10 at the class B cap a /f/ guest read is 502 upstream_failed, and recovers", async () => {
    const { sock, url } = await opened(validPdf(), "Talk.pdf", { mode: "demo" });
    try {
      await setOps(5_000_000);
      const read = await fetchLink(url);
      expect([read.status, (await problemOf(read)).code]).toEqual([502, "upstream_failed"]);
      expect(await ops("B")).toBe(5_000_000);
    } finally {
      await setOps(0);
      sock.close();
    }
    expect((await fetchLink(url)).status).toBe(200);
  });

  it("VID-02 one range is 206 with Content-Range and meters one read; a suffix and an open end work; out of bounds is 416 without an R2 read; multi-range or malformed is 200 whole, HEAD from metadata", async () => {
    const clip = validVideo("isom", 600);
    const n = clip.length;
    const { sock, url } = await opened(clip, "Clip.mp4", { mode: "demo" });
    const get = (range: string) => fetchLink(url, { headers: { Range: range } });
    const before = await ops("B");
    const part = await get("bytes=100-199");
    const headers = ["Content-Range", "Content-Length", "Content-Type", "X-Content-Type-Options"];
    const want = [206, `bytes 100-199/${n}`, "100", "video/mp4", "nosniff"];
    expect([part.status, ...headers.map((h) => part.headers.get(h))]).toEqual(want);
    expect(new Uint8Array(await part.arrayBuffer())).toEqual(clip.slice(100, 200));
    expect(await ops("B")).toBe(before + 1);
    for (const [range, status, body] of [
      ["bytes=-50", 206, clip.slice(-50)],
      [`bytes=${n - 10}-`, 206, clip.slice(-10)],
      ["bytes=0-9,20-29", 200, clip],
      ["bytes=oops", 200, clip],
    ] as const) {
      const res = await get(range);
      expect([range, res.status, new Uint8Array(await res.arrayBuffer())]).toEqual([range, status, body]);
    }
    const mark = await ops("B");
    for (const range of [`bytes=${n}-`, "bytes=-0"]) {
      const res = await get(range);
      expect([range, res.status, res.headers.get("Content-Range")]).toEqual([range, 416, `bytes */${n}`]);
      await res.text();
    }
    expect(await ops("B")).toBe(mark);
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
    for (const w of set.writes)
      expect(rank(w.switch, w.value), w.switch).toBeGreaterThan(rank(w.switch, spec(w.switch).default));
    expect([set.freeze.action, undo.freeze.action]).toEqual(["disable", "enable"]);
    const defaults = set.writes.map((w) => [w.switch, spec(w.switch).default]);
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
  return { fileId };
}
