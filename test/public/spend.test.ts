// The brakes of the public pages: visitors have a budget of their own, and members' figures hold nothing of theirs. Run
// by vitest.public.config.ts.
import { env } from "cloudflare:workers";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { Inner, PublicEnv } from "../../src/public-worker/cached.ts";
import gateway from "../../src/public-worker/index.ts";
import { atItem, CONTROL_KEY, encode } from "../../src/shared/public/manifest.ts";
import { controlOf } from "../../src/worker/public/control.ts";
import type { Alert } from "../../src/worker/spend/breaker.ts";
import { resolveTrips } from "../../src/worker/spend/caps.ts";
import { runSpendBreaker, spendReportFor } from "../../src/worker/spend/guard.ts";
import { BILLED_PER_COUNTED, type BrakeInput, publicBrake } from "../../src/worker/spend/public.ts";
import { setSetting } from "../public-live.ts";

const NOW = Date.UTC(2026, 10, 18, 12);
const TODAY = "2026-11-18";

const brake = (over: Partial<BrakeInput>) =>
  publicBrake({
    now: NOW,
    use: {},
    read: true,
    blind: false,
    asked: "on",
    lines: resolveTrips({}),
    storageUsdPerGb: 0.0185,
    state: "on",
    ...over,
  }).state;

it("no visit asks for more inner answers than the lines count for it", async () => {
  const [slug, copy] = ["s".repeat(22), "c".repeat(22)];
  const manifest = encode(atItem, {
    ...{ is: "file", kind: "deck", slug, copy, title: "Cells", page: null, search: false },
    ...{
      pages: [{ w: 16, h: 9 }],
      packs: { "480": [[0, 3]] },
      image: [],
      pdf: true,
      pdfBytes: 4,
      text: false,
      about: null,
    },
  });
  const limit = { limit: async () => ({ success: true }) } as RateLimit;
  const address = { PUBLIC_PAGES_ORIGIN: "https://pages.example", APP_ORIGIN: "https://app.example" };
  const env = { RL_PUBLIC: limit, RL_PUBLIC_MISS: limit, FRESH_FROM: "cache", ...address } as PublicEnv;
  /** What one visit is billed: the gateway and each entrypoint it asks. */
  const billed = async (path: string) => {
    let requests = 1;
    const answers = (body: string) => ({
      fetch: async () => {
        requests += 1;
        return new Response(body, { headers: { ETag: '"1"' } });
      },
    });
    const to: Inner = { Fresh: answers(manifest), Bytes: answers("one") };
    const ctx = { exports: to } as unknown as ExecutionContext;
    expect((await gateway.fetch(new Request(`https://pages.example${path}`), env, ctx)).status, path).toBe(200);
    return requests;
  };
  const at = `/i/${slug}/${copy}`;
  const visits = ["/ada", `/i/${slug}`, `${at}/thumb.webp`, `${at}/p/1-480.webp`, `${at}/file.pdf`];
  expect(await Promise.all(visits.map(billed))).toEqual([2, 2, 3, 3, 3]);
  expect(BILLED_PER_COUNTED).toBe(3);
});

it("20 million public reads, or a flood the cache answers, say busy; an ordinary day does not", () => {
  expect(brake({ use: { classB: { [TODAY]: 20e6 } } })).toBe("busy");
  expect(brake({ use: { requests: { [TODAY]: 2e6 } } })).toBe("busy");
  expect(brake({ use: { requests: { [TODAY]: 200_000 }, classB: { [TODAY]: 50_000 }, storedBytes: 20e9 } })).toBe("on");
});

it("the month's budget holds past a day under its line, counts stored copies, and starts again with the month", () => {
  // Six days of $0.80.
  const requests = Object.fromEntries([11, 12, 13, 14, 15, 16].map((d) => [`2026-11-${d}`, 850_000]));
  expect(brake({ use: { requests } })).toBe("on");
  expect(brake({ use: { requests, storedBytes: 20e9 } })).toBe("busy");
  expect(brake({ use: { requests, storedBytes: 20e9 }, state: "busy", now: Date.UTC(2026, 11, 1) })).toBe("on");
});

it("busy lifts the next day, but never on a failed read or by an estimate that dips; off is left alone", () => {
  const use = { requests: { [TODAY]: 2e6 } };
  const tomorrow = NOW + 86_400_000;
  expect(brake({ use, state: "busy", now: tomorrow, read: false })).toBe("busy");
  expect(brake({ use, state: "busy", now: tomorrow })).toBe("on");
  // $0.99 of $1.
  expect(brake({ use: { classB: { [TODAY]: 2.75e6 } }, state: "busy" })).toBe("busy");
  expect(brake({ use, state: "off" })).toBe("off");
  expect(brake({ use: {}, state: "off" })).toBe("off");
});

// ---- Through the real job ----

const pages = (env as unknown as { PUBLIC_PAGES: R2Bucket }).PUBLIC_PAGES;
const control = controlOf(pages);
if (!control) throw new Error("no bucket");
const told = async () => (await control.read())?.told.state;

/** One day's rows as Cloudflare gives them, by Worker and by bucket. */
interface Day {
  workers: Record<string, number>;
  reads: Record<string, number>;
  stored: Record<string, number>;
}
const MEMBERS: Day = {
  workers: { bloop: 40_000 },
  // A name Cloudflare did not give stays with members: it must not hide a member's cost.
  reads: { "eu_bloop-library": 9_000, "eu_bloop-guest-files": 500, undefined: 7 },
  stored: { "eu_bloop-library": 20e9, "eu_bloop-guest-files": 1e9 },
};
const flooded = (bucket: string): Day => ({
  workers: { ...MEMBERS.workers, "bloop-public": 60e6 },
  reads: { ...MEMBERS.reads, [bucket]: 20e6 },
  stored: { ...MEMBERS.stored, [bucket]: 500e9 },
});

/** The breaker's job over a guard of its own, Cloudflare's answers a stand-in; `down` names a dataset that fails. */
function job(over: { CF_ANALYTICS_TOKEN?: string; PUBLIC_PAGES?: unknown; SPEND_GUARD?: unknown; DB?: unknown } = {}) {
  const id = crypto.randomUUID();
  const guard = env.SPEND_GUARD;
  const own = { idFromName: (name: string) => guard.idFromName(`${name}-${id}`), get: guard.get.bind(guard) };
  const given = { CF_ANALYTICS_TOKEN: "t", CF_ACCOUNT_ID: "a", PUBLIC_PAGES: pages, ...over };
  const vars = { ...env, SPEND_GUARD: own, ...given };
  const sent: string[] = [];
  const notify = async (message: { kind: string }) => void sent.push((message as Alert).rule ?? message.kind);
  return {
    sent,
    async run(now: number, day: Day, down = "none") {
      vi.useFakeTimers({ now, toFake: ["Date"] });
      const date = new Date(now).toISOString().slice(0, 10);
      const rows = (of: Record<string, number>, row: (name: string, n: number) => { dimensions: object }) =>
        Object.entries(of).map(([name, n]) => row(name, n));
      const account = {
        w: rows(day.workers, (scriptName, requests) => ({ sum: { requests }, dimensions: { date, scriptName } })),
        ops: rows(day.reads, (bucketName, requests) => ({
          sum: { requests },
          dimensions: { date, bucketName, actionType: "GetObject" },
        })),
        storage: rows(day.stored, (bucketName, payloadSize) => ({
          max: { payloadSize, metadataSize: 0 },
          dimensions: { datetime: new Date(now).toISOString(), bucketName },
        })),
      };
      vi.stubGlobal("fetch", async (_url: string, init: { body: string }) => {
        const { query } = JSON.parse(init.body) as { query: string };
        if (query.includes(down)) return Response.json({ errors: [{ message: "down" }] });
        // Only what was asked for comes back.
        const asked = Object.entries(account).map(([key, list]) => [
          key,
          list.map((r) => ({
            ...r,
            dimensions: Object.fromEntries(Object.entries(r.dimensions).filter(([name]) => query.includes(name))),
          })),
        ]);
        return Response.json({ data: { viewer: { accounts: [Object.fromEntries(asked)] } } });
      });
      const { tripped } = await runSpendBreaker(vars as never, notify);
      const report = await spendReportFor(vars as never);
      if (!report) throw new Error("no report");
      const { visitors, platform, ...members } = report;
      const { results } = await env.DB.prepare("SELECT key, value FROM setting").all();
      return { members: { ...members, tripped, results, month: platform?.monthToDateUsd }, visitors, platform };
    },
  };
}
beforeEach(() => setSetting("public", "on"));
afterEach(async () => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  await pages.delete(CONTROL_KEY);
  await setSetting("public_files", null);
});

it("20 million public reads say busy and leave all that members have as if they had not happened, under either form of the name", async () => {
  await setSetting("public_files", "on");
  await control.write({ state: "on" });
  const quiet = await job().run(NOW, MEMBERS);
  expect(await told()).toBe("on");
  expect(quiet.members.meters.find((m) => m.meter === "r2_class_b")?.today).toBe(9_507);
  expect(quiet.members.gauges[0]?.value).toBe(21e9);
  for (const bucket of ["eu_bloop-public", "bloop-public"]) {
    await control.write({ state: "on", files: true });
    const flood = job();
    const { members, visitors, platform } = await flood.run(NOW, flooded(bucket));
    expect((await control.read())?.told).toEqual({ state: "busy", files: true });
    expect(members).toEqual(quiet.members);
    expect(visitors?.state).toBe("busy");
    expect(flood.sent).toEqual(["public_busy", "public_flood"]);
    // The account's own limit stops the rooms too, so what visitors may cost stays under it.
    expect(platform?.suggestedLimitUsd).toBeGreaterThan(2 * resolveTrips({}).public_budget_month_usd);
  }
});

// Break: the limit suggested for the whole account counts visitors nobody can be while public pages are off.
it("the suggested limit leaves out what visitors may cost while public pages are off", async () => {
  await setSetting("public", "off");
  const { platform } = await job().run(NOW, MEMBERS);
  // The least there is.
  expect(platform?.suggestedLimitUsd).toBe(10);
});

// Break: pages switched off in the middle of a month take what visitors already spent out of the account's limit.
it("what visitors spent this month stays in the suggested limit once public pages are off", async () => {
  await control.write({ state: "on" });
  const site = job();
  await site.run(NOW, flooded("eu_bloop-public"));
  await setSetting("public", "off");
  const { visitors, platform } = await site.run(NOW, flooded("eu_bloop-public"));
  expect(visitors?.monthUsd).toBeGreaterThan(5);
  expect(platform?.suggestedLimitUsd).toBeGreaterThan(2 * (visitors?.monthUsd ?? 0));
});

// Break: with the switch unread, open pages count as off and the suggested limit is too low.
it("the suggested limit counts public pages as on while their switch cannot be read", async () => {
  const db = env.DB;
  const down = (sql: string) => ({
    bind(...args: unknown[]) {
      if (args[0] === "public" && sql.startsWith("SELECT value, updated_by")) throw new Error("D1");
      return db.prepare(sql).bind(...args);
    },
  });
  const DB = new Proxy(db, {
    get(of, key) {
      if (key === "prepare")
        return (sql: string) => (sql.startsWith("SELECT value, updated_by") ? down(sql) : of.prepare(sql));
      if (key === "withSession") return () => DB;
      const own = Reflect.get(of, key);
      return typeof own === "function" ? own.bind(of) : own;
    },
  });
  const { platform } = await job({ DB }).run(NOW, MEMBERS);
  expect(platform?.suggestedLimitUsd).toBeGreaterThan(2 * resolveTrips({}).public_budget_month_usd);
});

it.each(["workersInvocationsAdaptive", "r2OperationsAdaptiveGroups", "r2StorageAdaptiveGroups"])(
  "a failed read of %s changes nothing for members and never lifts busy; the next whole one does",
  async (dataset) => {
    await control.write({ state: "on" });
    const [flood, quiet] = [job(), job()];
    const open = { ...flooded("eu_bloop-public"), stored: { ...MEMBERS.stored, "eu_bloop-public": 1e9 } };
    const { visitors } = await flood.run(NOW, open);
    expect((await flood.run(NOW, open, dataset)).visitors).toEqual(visitors);
    await quiet.run(NOW, MEMBERS);
    const tomorrow = Date.UTC(2026, 11, 1, 12);
    const calm = { ...MEMBERS, stored: open.stored };
    const failed = await flood.run(tomorrow, calm, dataset);
    expect(await told()).toBe("busy");
    expect(failed.members).toEqual((await quiet.run(tomorrow, MEMBERS, dataset)).members);
    await flood.run(tomorrow, calm);
    expect(await told()).toBe("on");
  },
);

it("without figures for three runs, or without a token, the pages say busy; the next whole read opens them", async () => {
  await control.write({ state: "on" });
  const site = job();
  const answers = { ...MEMBERS, stored: { ...MEMBERS.stored, "eu_bloop-public": 1e9 } };
  const states = [];
  for (const down of ["none", "query", "query", "query", "none"]) {
    await site.run(NOW, answers, down);
    states.push(await told());
  }
  expect(states).toEqual(["on", "on", "on", "busy", "on"]);
  // An answer without a row says nothing, so it opens nothing.
  await control.write({ state: "busy" });
  await site.run(NOW, { ...answers, workers: {} });
  await site.run(NOW, { ...answers, reads: {} });
  expect(await told()).toBe("busy");
  await site.run(NOW, answers);
  expect(await told()).toBe("on");
  for (let run = 0; run < 3; run++) await site.run(NOW, { ...answers, workers: {} });
  expect(await told()).toBe("busy");
  // One dataset that is not about visitors fails for long.
  await control.write({ state: "on" });
  for (let run = 0; run < 3; run++) await site.run(NOW, answers, "durableObjectsPeriodicGroups");
  expect(await told()).toBe("on");
  await job({ CF_ANALYTICS_TOKEN: "" }).run(NOW, answers);
  expect(await told()).toBe("busy");
});

it("a flood says busy also while the guard does not answer", async () => {
  await control.write({ state: "on" });
  const silent = new Proxy({}, { get: () => () => Promise.reject(new Error("no guard")) });
  const alone = job({ SPEND_GUARD: { idFromName: () => "", get: () => silent } });
  await expect(alone.run(NOW, flooded("eu_bloop-public"))).rejects.toThrow("no guard");
  expect(await told()).toBe("busy");
});

it("a busy that cannot be written is told, and the limit to set stays the same", async () => {
  await control.write({ state: "on" });
  const day = flooded("eu_bloop-public");
  const whole = await job().run(NOW, day);
  await control.write({ state: "on" });
  const put = () => Promise.reject(new Error("refused"));
  const stuck = job({ PUBLIC_PAGES: { get: (key: string) => pages.get(key), put } });
  const { members, visitors, platform } = await stuck.run(NOW, day);
  expect([stuck.sent, visitors]).toEqual([["public_brake_failed"], undefined]);
  expect([members, platform]).toEqual([whole.members, whole.platform]);
});

it("an off that reached only the switch shuts the pages, busy or not; a switch that cannot be read changes nothing", async () => {
  await setSetting("public", "off");
  for (const state of ["on", "busy"] as const) {
    await control.write({ state });
    await job().run(NOW, MEMBERS);
    expect(await told(), state).toBe("off");
  }
  // The same for files, with the pages on.
  await setSetting("public", "on");
  for (const [row, files] of [
    ["on", true],
    ["off", false],
  ] as const) {
    await setSetting("public_files", row);
    await control.write({ state: "on", files: true });
    await job().run(NOW, MEMBERS);
    expect((await control.read())?.told).toEqual({ state: "on", files });
  }
  expect([brake({ asked: undefined }), brake({ asked: undefined, state: "busy" })]).toEqual(["on", "busy"]);
});

it("a person's off stands: written before the job, while it runs, or never written at all", async () => {
  const flood = flooded("eu_bloop-public");
  expect((await job().run(NOW, flood)).visitors).toBeUndefined();
  expect(await told()).toBeUndefined();
  await control.write({ state: "off" });
  await job().run(NOW, flood);
  expect(await told()).toBe("off");

  await control.write({ state: "on" });
  const read = await control.read();
  await control.write({ state: "off" });
  expect(await control.write({ state: "busy" }, read?.etag)).toBe(false);
  expect(await told()).toBe("off");
});
