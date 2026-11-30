// Spend: caps and pools exact under concurrency, fail closed, the breaker trip and latch, R2 and range metering, demo
// caps and the lockdown rungs. The guard is a real SpendGuard reached by RPC; a case gets its own instance (a name no
// other case uses) and moves time with fake Date. Project `worker`.
import { createScheduledController, runDurableObjectAlarm, runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { afterEach, describe, expect, it, vi } from "vitest";
import { dbOf } from "../src/worker/auth/db.ts";
import { convertDepsFor } from "../src/worker/convert/deps.ts";
import { claimRun, markFailed, readRun, startAttempt } from "../src/worker/convert/results.ts";
import { startConversion } from "../src/worker/convert/start.ts";
import worker from "../src/worker/index.ts";
import { type Alert, runBreaker, type SwitchStore } from "../src/worker/spend/breaker.ts";
import { resolveCaps } from "../src/worker/spend/caps.ts";
import { IsolateCounts, SpendClient, type SpendRpc } from "../src/worker/spend/client.ts";
import { spendStub } from "../src/worker/spend/guard.ts";
import { Ledger } from "../src/worker/spend/meters.ts";
import type { SwitchName } from "../src/worker/spend/switches.ts";
import { converterStub, type directoryStub, userLibraryStub } from "../src/worker/stubs.ts";
import table from "../tools/lockdown-rungs.json";
import {
  api,
  cookie,
  d1,
  fetchLink,
  type Links,
  logs,
  member,
  pair,
  problemOf,
  putDrop,
  screen,
  screenSocket,
  urlOf,
} from "./harness.ts";
import { validDeck, validVideo } from "./zip-builder.ts";

const PPTX = "application/vnd.openxmlformats-officedocument.presentationml.presentation";

// A glob, not an import: the test project's Worker types cannot check lockdown.mjs's node code.
const lockdown = Object.values(
  (import.meta as unknown as { glob: (p: string, o: object) => object }).glob("../tools/lockdown.mjs", { eager: true }),
)[0] as {
  buildPlan(
    table: unknown,
    opts: { level: string; undo?: boolean; meter?: string | undefined },
  ): { writes: { switch: string; value: string }[]; freeze: { action: string } };
  assertSafeCall(method: string, path: string): void;
};
const { assertSafeCall, buildPlan } = lockdown;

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

/** The ledger on a fresh guard's storage, for the checks that throw (an RPC that throws surfaces as an uncaught error). */
const withLedger = (run: (ledger: Ledger) => void) =>
  runInDurableObject(env.SPEND_GUARD.get(env.SPEND_GUARD.idFromName(`t-${crypto.randomUUID()}`)), async (_i, state) =>
    run(new Ledger(state.storage.sql, Date.now, (fn) => state.storage.transactionSync(fn))),
  );

/** A guest of its own, born 20 days before T0 so history counts as established, with the clock left at T0. */
async function fresh(): Promise<SpendRpc> {
  at(T0 - 20 * DAY);
  const ns = env.SPEND_GUARD;
  const g = ns.get(ns.idFromName(`t-${crypto.randomUUID()}`)) as unknown as SpendRpc;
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
  const run = () =>
    runBreaker({
      guard: g,
      store,
      vars: {},
      now: Date.now,
      adminUrl: "https://bloop.example/admin",
      notify: async (m) => void (m.kind !== "digest" && sent.push(m as Alert)),
    });
  return { rows, sent, run };
}

describe("exact counters and pools", () => {
  it("COST-01 100 concurrent acquires of the account pool get exactly 3; the public pool holds 1 apart; a release frees one", async () => {
    const g = await fresh();
    const out = await Promise.all(Array.from({ length: 100 }, () => g.acquire("convert", 600, "u")));
    const held = out.filter((r) => r.ok);
    expect(held).toHaveLength(3);
    expect(out.find((r) => !r.ok)).toMatchObject({ ok: false, reason: "busy" });
    expect((await g.acquire("convert_public", 600)).ok).toBe(true);
    expect((await g.acquire("convert_public", 600)).ok).toBe(false);
    const lease = held[0];
    expect(lease?.ok && (await g.release(lease.leaseId))).toBe(true);
    expect((await g.acquire("convert", 600, "u")).ok).toBe(true);
    expect((await g.snapshot()).pools.convert).toEqual({ live: 3 });
  });

  it("COST-01 an unreachable guard refuses every costly path (container, part mint, upload, export); a caller bug is an error, not an outage", async () => {
    const broken = (): SpendRpc => {
      throw new Error("namespace unreachable");
    };
    const caps = resolveCaps({});
    const c = new SpendClient(
      { global: broken, public: broken },
      () => caps,
      () => {},
      new IsolateCounts(() => T0),
    );
    const down = { ok: false, reason: "unavailable", retryAfterSeconds: 30 };
    for (const [meter, scope] of [
      ["container_seconds", undefined],
      ["convert_user", "u"],
      ["upload_user", "u"],
      ["upload_user_bytes", "u"],
      ["export_user", "u"],
    ] as const)
      expect(await c.take(meter as never, 1, scope), meter).toEqual(down);
    for (const pool of ["convert", "convert_public", "export"] as const)
      expect(await c.acquire(pool, 60, "u"), pool).toEqual(down);
    expect(await c.charge("A", 1)).toEqual(down);
    expect(await c.charge("B", 64)).toEqual(down);
    // A caller bug throws before any RPC, also on a meter that fails open while the guard is down.
    await expect(c.take("export_user", 1)).rejects.toThrow();
    await expect(c.take("email", 0)).rejects.toThrow();
  });

  it("COST-12 COST-14 500 interleaved callers against the email cap of 60 an hour get exactly 60; the day cap of 180 holds across hours", async () => {
    const g = await fresh();
    const out = await Promise.all(Array.from({ length: 500 }, () => g.take("email", 1)));
    expect(out.filter((r) => r.ok)).toHaveLength(60);
    at(T0 + 1000);
    expect(await g.take("email", 1)).toEqual({
      ok: false,
      reason: "cap_hit",
      meter: "email",
      period: "hour",
      scope: "all",
      retryAfterSeconds: 3599,
    });
    expect((await g.snapshot()).counters.email.hour).toBe(60);
    const day = await fresh();
    let admitted = 0;
    for (let h = 6; h >= 1; h--) {
      at(T0 - h * HOUR);
      admitted += (await Promise.all(Array.from({ length: 70 }, () => day.take("email", 1)))).filter(
        (r) => r.ok,
      ).length;
    }
    expect(admitted).toBe(180);
    at(T0);
    expect(await day.take("email", 1)).toMatchObject({ ok: false, period: "day" });
  });

  it("COST-14 a ticket refunded twice credits once", async () => {
    const g = await fresh();
    const caps = resolveCaps({});
    const c = new SpendClient(
      { global: () => g, public: () => g },
      () => caps,
      () => {},
      new IsolateCounts(() => T0),
    );
    const a = await c.take("container_seconds", 600);
    if (!a.ok) throw new Error("expected a ticket");
    await c.refund(a.ticket, 100);
    await c.refund(a.ticket, 100);
    expect((await g.snapshot()).counters.container_seconds.day).toBe(500);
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
    const out = await Promise.all(Array.from({ length: 200 }, () => g.take("export_user", 1, "racer")));
    expect(out.filter((r) => r.ok)).toHaveLength(3);
    expect(out.find((r) => !r.ok)).toMatchObject({
      reason: "cap_hit",
      meter: "export_user",
      scope: "own",
      period: "day",
    });
    expect((await g.acquire("export", 60, "u1")).ok).toBe(true);
    expect((await g.acquire("export", 60, "u1")).ok).toBe(false);
    for (const u of ["u2", "u3", "u4"]) expect((await g.acquire("export", 60, u)).ok, u).toBe(true);
    expect((await g.acquire("export", 60, "u5")).ok).toBe(false);
    await withLedger((l) => expect(() => l.acquire("export", undefined, 60, resolveCaps({}), T0)).toThrow(RangeError));
  });

  it("LIB-10 a second export while one streams is export_busy", async () => {
    const who = await member();
    await d1("UPDATE phone_session SET reauth_at = ? WHERE user_id = ?", Date.now(), who.id);
    const holder = userLibraryStub(env, who.id);
    expect(await holder.exportBegin("streaming")).toBe(true);
    const res = await api("/api/me/export.zip?k=key-aaaaaaaa", {
      ...cookie(who.sid),
      headers: { "Sec-Fetch-Site": "same-origin", ...cookie(who.sid).headers },
    });
    expect([res.status, (res.body as { code: string }).code]).toEqual([409, "export_busy"]);
    await holder.exportEnd("streaming");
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
    expect((await g.snapshot()).caps.r2_class_b_month).toBe(10);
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

  it("COST-02 a lease released a second after its deadline never latches convert off; a reset trips again only on a new drop", async () => {
    const g = await fresh();
    const b = breaker(g);
    const lease = await g.acquire("convert", 60, "u");
    if (!lease.ok) throw new Error("expected a lease");
    at(T0 + 61_000);
    await b.run();
    expect(await g.release(lease.leaseId)).toBe(true);
    await b.run();
    expect((await g.snapshot()).trips).toEqual([]);
    expect(b.rows.has("convert")).toBe(false);
    await g.acquire("convert_public", 10);
    at(T0 + 61_000 + 310_000);
    await b.run();
    expect(b.rows.get("convert")).toBe("off");
    expect(await g.resetTrip("convert")).toBe(true);
    await b.run();
    expect((await g.snapshot()).trips).toEqual([]);
  });

  it("COST-03 failed conversions trip convert=off only past 20 percent of at least 10", async () => {
    const g = await fresh();
    const b = breaker(g);
    await g.record("conversion_failed", 9);
    await b.run();
    expect(b.rows.has("convert")).toBe(false);
    await g.record("conversion_done", 1);
    await b.run();
    expect(b.rows.get("convert")).toBe("off");
    const ok = breaker(await fresh());
    await ok.run();
    expect(ok.rows.size).toBe(0);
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
    expect((await g.take("demo_session", 2000)).ok).toBe(true);
    expect((await g.take("demo_session", 1)).ok).toBe(false);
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
    expect(await readRun(db, fileId, 1)).toMatchObject({ status: "queued", run_id: runId, attempts: 0 });
    expect(await startAttempt(db, { fileId, version: 1, runId }, 11)).toBe(true);
    expect(await claim("again")).toBe(false);
  });

  it("CONV-08 at most two container starts across every claim, and a final code is never started again", async () => {
    const db = dbOf(env.DB);
    const { fileId } = await libraryFile();
    for (const [i, runId] of ["r1", "r2"].entries()) {
      expect(await claimRun(db, { fileId, version: 1, ownerKind: "library", runId, now: 10 + i }), runId).toBe(true);
      await startAttempt(db, { fileId, version: 1, runId }, 20 + i);
      await markFailed(db, { fileId, version: 1, runId }, "interrupted", 30 + i);
    }
    expect((await readRun(db, fileId, 1))?.attempts).toBe(2);
    expect(await claimRun(db, { fileId, version: 1, ownerKind: "library", runId: "r3", now: 50 })).toBe(false);
    for (const code of ["bomb", "timeout", "output_invalid"]) {
      const other = await libraryFile();
      const key = { fileId: other.fileId, version: 1, runId: code };
      await claimRun(db, { fileId: other.fileId, version: 1, ownerKind: "library", runId: code, now: 1 });
      await startAttempt(db, key, 2);
      await markFailed(db, key, code, 3);
      expect(
        await claimRun(db, { fileId: other.fileId, version: 1, ownerKind: "library", runId: "again", now: 4 }),
        code,
      ).toBe(false);
    }
  });

  it("CONV-11 a busy pool waits and gives up at 30 minutes with skipped busy and no container started", async () => {
    // The Converter reads `Date.now` once, when it wakes: fake Date goes in first.
    at(Date.now());
    const guard = spendStub(env as never);
    const leases = await Promise.all([1, 2, 3].map(() => guard.acquire("convert", 1800, "blocker")));
    try {
      const { fileId } = await libraryFile();
      const result = await startConversion(convertDepsFor(env), {
        ownerKind: "library",
        fileId,
        version: 1,
        profile: "full",
        scope: "u",
        target: { kind: "library", userId: "u" },
      });
      expect(result).toEqual({ state: "queued" });
      const stub = converterStub(env, fileId, 1);
      const row = () => readRun(dbOf(env.DB), fileId, 1);
      for (let i = 0; i < 5 && (await row())?.stage !== "waiting"; i++) await runDurableObjectAlarm(stub);
      expect(await row()).toMatchObject({ status: "queued", stage: "waiting" });
      at(Date.now() + 31 * 60_000);
      for (let i = 0; i < 5 && (await row())?.status === "queued"; i++) await runDurableObjectAlarm(stub);
      expect(await readRun(dbOf(env.DB), fileId, 1)).toMatchObject({ status: "skipped", error: "busy", attempts: 0 });
    } finally {
      for (const l of leases) if (l.ok) await guard.release(l.leaseId);
    }
  });
});

/** A demo screen with `bytes` dropped and opened: the guest file's view link, and what to close. */
async function opened(bytes: Uint8Array, name: string, contentType: string) {
  const scr = await screen("demo");
  const sock = await screenSocket(scr.sid);
  const { pid } = await pair(scr.code);
  const put = await putDrop(pid, bytes, { name, contentType });
  expect(put.status, await put.clone().text()).toBe(200);
  await put.text();
  sock.send({ t: "open.click" });
  const open = await sock.waitFor((f) => f.t === "open");
  const got = open.links as Links;
  return { sock, pid, url: got.view ?? urlOf(got) };
}

const month = () => new Date().toISOString().slice(0, 7);
const ops = async (cls: "A" | "B") =>
  Number((await d1("SELECT n FROM r2_ops WHERE month = ? AND class = ?", month(), cls))[0]?.n ?? 0);
const setOps = (cls: "A" | "B", n: number) =>
  d1(
    "INSERT INTO r2_ops (month, class, n) VALUES (?, ?, ?) ON CONFLICT (month, class) DO UPDATE SET n = excluded.n",
    month(),
    cls,
    n,
  );

describe("R2 caps and range metering", () => {
  it("DROP-10 at the class B cap a /f/ guest read is 502 upstream_failed; at class A a new drop is storage_full; both recover", async () => {
    const { sock, url } = await opened(validDeck(), "Talk.pptx", PPTX);
    const other = await screen("demo");
    const { pid } = await pair(other.code);
    try {
      await setOps("B", 5_000_000);
      const read = await fetchLink(url);
      expect([read.status, (await problemOf(read)).code]).toEqual([502, "upstream_failed"]);
      expect(await ops("B")).toBe(5_000_000);
      await setOps("B", 0);
      await setOps("A", 500_000);
      const refused = await putDrop(pid, validDeck());
      expect([refused.status, (await problemOf(refused)).code]).toEqual([507, "storage_full"]);
      expect(await ops("A")).toBe(500_000);
    } finally {
      await setOps("A", 0);
      await setOps("B", 0);
      sock.close();
    }
    expect((await putDrop(pid, validDeck())).status).toBe(200);
  });

  it("VID-02 one range is 206 with Content-Range and meters one read; a suffix and an open end work; out of bounds is 416 without an R2 read; multi-range or malformed is 200 whole, HEAD from metadata", async () => {
    const clip = validVideo("isom", 600);
    const { sock, url } = await opened(clip, "Clip.mp4", "video/mp4");
    const before = await ops("B");
    const part = await fetchLink(url, { headers: { Range: "bytes=100-199" } });
    expect(part.status).toBe(206);
    expect(part.headers.get("Content-Range")).toBe(`bytes 100-199/${clip.length}`);
    expect(part.headers.get("Content-Length")).toBe("100");
    expect(part.headers.get("Content-Type")).toBe("video/mp4");
    expect(part.headers.get("X-Content-Type-Options")).toBe("nosniff");
    expect(new Uint8Array(await part.arrayBuffer())).toEqual(clip.slice(100, 200));
    expect(await ops("B")).toBe(before + 1);
    const tail = await fetchLink(url, { headers: { Range: "bytes=-50" } });
    expect([tail.status, new Uint8Array(await tail.arrayBuffer())]).toEqual([206, clip.slice(-50)]);
    const rest = await fetchLink(url, { headers: { Range: `bytes=${clip.length - 10}-` } });
    expect(new Uint8Array(await rest.arrayBuffer())).toEqual(clip.slice(-10));
    const mark = await ops("B");
    for (const range of [`bytes=${clip.length}-`, "bytes=-0"]) {
      const res = await fetchLink(url, { headers: { Range: range } });
      expect([range, res.status, res.headers.get("Content-Range")]).toEqual([range, 416, `bytes */${clip.length}`]);
      await res.text();
    }
    expect(await ops("B")).toBe(mark);
    for (const range of ["bytes=0-9,20-29", "bytes=oops"]) {
      const res = await fetchLink(url, { headers: { Range: range } });
      expect([range, res.status, new Uint8Array(await res.arrayBuffer())]).toEqual([range, 200, clip]);
    }
    const head = await fetchLink(url, { method: "HEAD" });
    expect([head.status, head.headers.get("Content-Length")]).toEqual([200, String(clip.length)]);
    sock.close();
  });

  it("VID-02 a view link past ten reads keeps working with one audit row, plus one per foreign address", async () => {
    const { sock, url } = await opened(validVideo("isom", 600), "Clip.mp4", "video/mp4");
    const fetched = async () =>
      Number((await d1("SELECT count(*) AS n FROM audit_event WHERE type = 'link.fetched'"))[0]?.n);
    const before = await fetched();
    const range = { Range: "bytes=0-9" };
    for (let i = 0; i < 15; i++) expect((await fetchLink(url, { headers: range })).status).toBe(206);
    expect(await fetched()).toBe(before + 1);
    expect((await fetchLink(url, { headers: { ...range, "CF-Connecting-IP": "203.0.113.8" } })).status).toBe(206);
    expect(await fetched()).toBe(before + 2);
    sock.close();
  });
});

describe("demo caps", () => {
  it("DEMO-02 demoReserve refuses past the per-IP cap and the global cap, frees on release and on lapse, and a renewal does not count twice", async () => {
    // A Directory of its own, so the global cap counts only this case's holds.
    const ns = env.DIRECTORY;
    const dir = ns.get(ns.idFromName(`t-${crypto.randomUUID()}`)) as unknown as Pick<
      ReturnType<typeof directoryStub>,
      "demoReserve" | "demoRelease"
    >;
    at(T0);
    const reserve = (ref: string, ip: string, cap: number, perIp: number) =>
      dir.demoReserve(ref, ip, 60_000, cap, perIp);
    expect(await reserve("a", "ip1", 1000, 2)).toBe(true);
    expect(await reserve("b", "ip1", 1000, 2)).toBe(true);
    expect(await reserve("c", "ip1", 1000, 2)).toBe(false);
    expect(await reserve("d", "ip2", 1000, 2)).toBe(true);
    // A renewal does not count twice, and a release gives the address its slot back.
    expect(await reserve("a", "ip1", 1000, 2)).toBe(true);
    await dir.demoRelease("a");
    expect(await reserve("c", "ip1", 1000, 2)).toBe(true);
    // The global cap: refused at the cap, free again on release, and a lapsed hold frees its slot without one.
    const cap = (ref: string, ip: string) => reserve(ref, ip, 3, 1000);
    expect(await cap("e", "ip3")).toBe(false);
    await dir.demoRelease("b");
    expect(await cap("e", "ip3")).toBe(true);
    expect(await cap("f", "ip4")).toBe(false);
    at(T0 + 60_000);
    expect(await cap("f", "ip4")).toBe(true);
  });

  it("DEMO-02 demo screen creation is limited per address and another address is unaffected", async () => {
    const make = (ip: string) => api("/api/screens", { body: { mode: "demo" }, ip });
    // The binding counts on the wall clock, which fake Date cannot move: 26 sends cross at most one minute boundary, so
    // at most two windows of 12 are admitted and at least two are refused wherever the burst starts.
    const out: number[] = [];
    for (let i = 0; i < 26; i++) out.push((await make("203.0.113.50")).status);
    expect(out.filter((s) => s === 201).length).toBeGreaterThanOrEqual(12);
    expect(out.filter((s) => s === 429).length).toBeGreaterThanOrEqual(2);
    expect((await make("203.0.113.51")).status).toBe(201);
    expect((await api("/api/screens", { body: { mode: "live" }, ip: "203.0.113.50" })).status).toBe(201);
  });
});

describe("lockdown rungs", () => {
  const levels = ["L1", "L2", "L3", "L4", "L5"];
  const plan = (level: string, undo = false) =>
    buildPlan(table, { level, undo, meter: level === "L1" ? "convert" : undefined });

  it("every rung's write is stricter than its switch default, and every rung has an undo that restores the default", () => {
    for (const level of levels) {
      const set = plan(level);
      const undo = plan(level, true);
      for (const w of set.writes) {
        const spec = table.switches[w.switch as keyof typeof table.switches];
        expect(spec.values.indexOf(w.value), `${level} ${w.switch}`).toBeGreaterThan(spec.values.indexOf(spec.default));
      }
      expect(undo.freeze.action).toBe("enable");
      expect(set.freeze.action).toBe("disable");
      expect(undo.writes.map((w) => w.switch)).toEqual(set.writes.map((w) => w.switch));
      for (const w of undo.writes)
        expect(w.value).toBe(table.switches[w.switch as keyof typeof table.switches].default);
    }
  });

  it("assertSafeCall refuses any delete of a Worker, class, bucket or database and any deploy, and allows reads and the subresources it uses", () => {
    const acct = "/accounts/a1";
    for (const path of [`${acct}/workers/scripts/bloop`, `${acct}/r2/buckets/b`, `${acct}/d1/database/x`])
      expect(() => assertSafeCall("DELETE", path), path).toThrow(/refused/);
    for (const path of [
      `${acct}/workers/scripts/bloop/versions`,
      `${acct}/workers/services/bloop`,
      "/repos/o/r/actions/runs/1/rerun",
    ])
      expect(() => assertSafeCall("PUT", path), path).toThrow(/refused/);
    expect(() => assertSafeCall("GET", `${acct}/workers/scripts/bloop`)).not.toThrow();
    expect(() => assertSafeCall("PUT", `${acct}/workers/scripts/bloop/schedules`)).not.toThrow();
    expect(() => assertSafeCall("POST", "/repos/o/r/actions/runs/123/cancel")).not.toThrow();
  });
});

/** A ready library file of a fresh member with its original in R2: what a conversion starts from. */
async function libraryFile() {
  const owner = await member();
  const fileId = `f${crypto.randomUUID().slice(0, 12)}`;
  const key = `u/${owner.id}/${fileId}/v1/orig`;
  await env.LIBRARY.put(key, "BLOOP-STUB:");
  await d1(
    "INSERT INTO library_file (id, user_id, name, ext, bytes, sha256, version, r2_key, status, created_at, updated_at) VALUES (?, ?, 'deck.pptx', 'pptx', 11, ?, 1, ?, 'ready', 0, 0)",
    fileId,
    owner.id,
    "a".repeat(64),
    key,
  );
  return { fileId, userId: owner.id };
}
