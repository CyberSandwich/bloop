// Public pages joined to the app: while they are off nothing of them is there and no job works, what turns them on, who
// may frame a preview, and the check of a saved file.
import { createExecutionContext } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { Inner, PublicEnv } from "../../src/public-worker/cached.ts";
import gateway, { Bytes, Fresh } from "../../src/public-worker/index.ts";
import { ownerEntries } from "../../src/shared/contract/page.ts";
import { atControl, CONTROL_KEY, encode } from "../../src/shared/public/manifest.ts";
import { clearDevMailbox, readDevMailbox } from "../../src/worker/auth/email.ts";
import { configFor, parseConfig } from "../../src/worker/config.ts";
import { checkKey } from "../../src/worker/convert/keys.ts";
import { JOBS } from "../../src/worker/cron-jobs.ts";
import { controlOf, setPages } from "../../src/worker/public/control.ts";
import { missingFor, stepDays } from "../../src/worker/public/gate.ts";
import { openSetup } from "../../src/worker/public/site.ts";
import { admin, api, cookie, d1, member, ORIGIN } from "../harness.ts";
import { libraryFile } from "../library-live.ts";
import { openPublic, PAGES, putOnPage, setSetting } from "../public-live.ts";

const app = configFor(env);
if (!app.ok) throw new Error("config");
const { config } = app;
const bucket = env.PUBLIC_PAGES as R2Bucket;

beforeEach(async () => {
  await d1("DELETE FROM setting WHERE key LIKE 'gate.%' OR key LIKE 'public%'");
  await setSetting("public", null);
  await bucket.delete(CONTROL_KEY);
});
afterEach(() => vi.restoreAllMocks());

const jobs = Object.values(JOBS)
  .flat()
  .filter((j) => j.name.startsWith("public_"));
const behind = async (userId: string) =>
  (await d1("SELECT rev > projected_rev AS n FROM public_page WHERE user_id = ?1", userId))[0]?.n;

it("while they are off, or have no bucket or address, every route of a member is not found and no job works", async () => {
  const m = await member();
  await openPublic();
  const p = await putOnPage(m.id, "file", (await libraryFile(m.id)).id);
  await d1("UPDATE public_page SET rev = rev + 1 WHERE user_id = ?1", m.id);
  const asks = ownerEntries.flatMap((e) => e.methods.map((method) => [method, e.path] as const));
  expect(asks.length).toBeGreaterThanOrEqual(8);
  const off: [string, string | null, Record<string, unknown>][] = [
    ["the switch", "off", {}],
    ["no row", null, {}],
    ["no bucket", "on", { PUBLIC_PAGES: undefined }],
    ["no address", "on", { PUBLIC_PAGES_ORIGIN: undefined }],
  ];
  for (const [why, value, vars] of off) {
    await setSetting("public", value);
    for (const [method, pattern] of asks) {
      const body = method === "GET" ? undefined : {};
      const res = await api(pattern, { method, body, ...cookie(m.sid), vars: vars as Record<string, string> });
      expect([res.status, res.body.code], `${why}: ${method} ${pattern}`).toEqual([404, "not_found"]);
    }
    const bound = { ...env, ...vars } as typeof env;
    const read = configFor(bound);
    if (!read.ok) throw new Error("config");
    for (const job of jobs) expect(await job.run(bound as never, read.config, 1), job.name).toEqual({ more: false });
    expect(await behind(m.id), why).toBe(1);
    expect((await api(`/${p.name}`, { vars: vars as Record<string, string> })).status, why).toBe(404);
  }

  await setSetting("public", "on");
  expect((await api("/api/page", cookie(m.sid))).status).toBe(200);
  for (const job of jobs.filter((j) => j.name !== "public_opens")) await job.run(env as never, config, 1);
  expect(await behind(m.id)).toBe(0);
  // No figures of what visitors cost is a failed night, not a quiet one.
  await expect(jobs.find((j) => j.name === "public_opens")?.run(env as never, config, 1)).rejects.toThrow("token");
});

/** What a visitor gets, from the public Worker over the app's own bucket. */
async function visit(path: string): Promise<number> {
  const free = { limit: async () => ({ success: true }) } as RateLimit;
  const addresses = { PUBLIC_PAGES_ORIGIN: PAGES, APP_ORIGIN: ORIGIN, FRESH_FROM: "bucket" };
  const worker: PublicEnv = { PUBLIC_PAGES: bucket, RL_PUBLIC: free, RL_PUBLIC_MISS: free, ...addresses };
  const to: Inner = {
    Fresh: { fetch: (request) => new Fresh(createExecutionContext(), worker).fetch(request) },
    Bytes: { fetch: (request) => new Bytes(createExecutionContext(), worker).fetch(request) },
  };
  const ctx = { exports: to } as unknown as ExecutionContext;
  return (await gateway.fetch(new Request(`${PAGES}${path}`), worker, ctx)).status;
}

it("an admin opens them to visitors only when each step for links is done, and shuts them at any time", async () => {
  const [m, { sid }] = [await member(), await admin()];
  await openPublic();
  const { name } = await putOnPage(m.id, "file", (await libraryFile(m.id)).id);
  await setSetting("public", null);
  const token = { CF_ANALYTICS_TOKEN: "t" };
  /** The answer, and what a visitor of the member's page gets after it. */
  const put = async (key: string, value: string, vars: object = {}) => {
    const ask = { method: "PUT", body: { value, reason: "a reason" }, ...cookie(sid), vars: { ...token, ...vars } };
    return [(await api(`/api/admin/settings/${key}`, ask)).status, await visit(`/${name}`)];
  };
  const needs = async () =>
    (await api<{ publicNeeds: string[] }>("/api/admin/status", { ...cookie(sid), vars: token })).body.publicNeeds;
  const steps = missingFor("links", {}, 0);
  const [step, ...others] = steps as [string, ...string[]];
  for (const other of others) await setSetting(other, "2020-01-01");
  expect(await needs()).toEqual([step]);
  expect(await put("public", "on")).toEqual([409, 404]);
  expect(await put(step, "2999-01-01")).toEqual([400, 404]);
  expect(await put(step, "2020-01-01")).toEqual([200, 404]);
  expect(await needs()).toEqual([]);
  expect(await put("public", "on", { CF_ANALYTICS_TOKEN: "" })).toEqual([409, 404]);
  expect(await put("public", "on")).toEqual([200, 200]);
  expect(await put("public", "off")).toEqual([200, 404]);
  // A row that says on already, and a file that says off: the lockdown tool writes only the file.
  await setSetting("public", "on");
  expect(await put("public", "on")).toEqual([200, 200]);
  const stop = await api("/api/admin/stop", { body: { reason: "a reason" }, ...cookie(sid) });
  expect([stop.status, await visit(`/${name}`)]).toEqual([200, 404]);

  expect(await put(steps[0] as string, "0")).toEqual([200, 404]);
  expect(await needs()).toEqual([steps[0]]);
});

/** Public pages on by an admin's press with every step of both gates done, a member's file on a page, files still off. */
async function linksOn() {
  const [m, { sid }] = [await member(), await admin()];
  for (const key of Object.keys(stepDays({}))) await setSetting(key, "2020-01-01");
  const p = await putOnPage(m.id, "file", (await libraryFile(m.id)).id);
  const vars = { CF_ANALYTICS_TOKEN: "t" };
  /** The answer, and what a visitor of the page and of the file on it gets after it. */
  const put = async (key: string, value: string) => {
    const ask = { method: "PUT", body: { value, reason: "a reason" }, ...cookie(sid), vars };
    const res = await api(`/api/admin/settings/${key}`, ask);
    return [res.body.code ?? res.status, await visit(`/${p.name}`), await visit(`/i/${p.slug}`)];
  };
  expect(await put("public", "on")).toEqual([200, 200, 404]);
  return put;
}

it("files open only by a press of their own, and go off with the pages without coming back with them", async () => {
  const put = await linksOn();
  // Every day is there, the notice's time is over, and still nothing of a file is open.
  expect((await openSetup(env))?.kinds).toEqual(["link"]);
  expect(await put("public_files", "on")).toEqual([200, 200, 200]);
  expect(await put("public", "off")).toEqual([200, 404, 404]);
  expect(await put("public_files", "on")).toEqual(["gate_incomplete", 404, 404]);
  expect(await put("public", "on")).toEqual([200, 200, 404]);
  expect((await openSetup(env))?.kinds).toEqual(["link"]);
  expect(await put("public_files", "on")).toEqual([200, 200, 200]);
  // The lockdown tool's full stop writes only the file, so both rows still say on.
  await bucket.put(CONTROL_KEY, encode(atControl, { state: "off" }));
  for (const _ of ["after the stop", "while they are on"]) {
    expect(await put("public", "on")).toEqual([200, 200, 404]);
    expect(await put("public_files", "on")).toEqual([200, 200, 200]);
  }
  expect(await put("public_files", "off")).toEqual([200, 200, 404]);
});

it("an off wins over an on at the same moment, for pages and for files", async () => {
  const pages = controlOf(bucket);
  const yes = async () => true;
  for (const name of ["public", "public_files"] as const) {
    const shut = async () => {
      const told = (await pages?.read())?.told;
      return name === "public" ? told?.state === "off" : !told?.files;
    };
    const start = () => pages?.write({ state: name === "public" ? "off" : "on" });
    // The whole on runs before the off's row is written.
    await start();
    const off = setPages(pages, name, false, () => setPages(pages, name, true, yes));
    expect([await off, await shut()], name).toEqual([true, true]);
    // The whole off runs before the on's row is written.
    await start();
    const on = setPages(pages, name, true, () => setPages(pages, name, false, yes));
    expect([await on, await shut()], name).toEqual([false, true]);
  }
});

it("a change the public Worker was not told is not done, and one that stops half way leaves them shut", async () => {
  const { sid } = await admin();
  for (const key of missingFor("links", {}, 0)) await setSetting(key, "2020-01-01");
  const row = async () => (await d1("SELECT value FROM setting WHERE key = 'public'"))[0]?.value;
  const file = async () => ((await (await bucket.get(CONTROL_KEY))?.json()) as { state: string } | undefined)?.state;
  const put = async (value: string, vars: object = {}) => {
    const given = { CF_ANALYTICS_TOKEN: "t", ...vars } as Record<string, string>;
    const ask = { method: "PUT", body: { value, reason: "a reason" }, ...cookie(sid), vars: given };
    return [(await api("/api/admin/settings/public", ask)).status, await row(), await file()];
  };
  const read = (key: string) => bucket.get(key);
  const refused = { PUBLIC_PAGES: { get: read, put: () => Promise.reject(new Error("refused")) } };
  expect(await put("on", refused)).toEqual([500, "on", undefined]);
  // Another admin's off lands between the row and the file.
  const late: typeof bucket.put = async (...args: Parameters<typeof bucket.put>) => {
    await bucket.put(CONTROL_KEY, "{}");
    return bucket.put(...args);
  };
  expect(await put("on", { PUBLIC_PAGES: { get: read, put: late } })).toEqual([500, "on", undefined]);
  await bucket.delete(CONTROL_KEY);
  // Another admin takes a step back between the check and the write.
  const [step] = missingFor("links", {}, 0) as [string];
  await setSetting("public", "off");
  const undated = async (key: string) => {
    await setSetting(step, null);
    return bucket.get(key);
  };
  expect(await put("on", { PUBLIC_PAGES: { get: undated, put: late } })).toEqual([500, "off", undefined]);
  await setSetting(step, "2020-01-01");
  expect(await put("on")).toEqual([200, "on", "on"]);
  // The switch is off for the app, the spend job shuts the file, and the admin hears that it is not done.
  expect(await put("off", refused)).toEqual([500, "off", "on"]);
  expect(await put("on")).toEqual([200, "on", "on"]);
  await d1("CREATE TRIGGER no_row BEFORE UPDATE ON setting BEGIN SELECT RAISE(ABORT, 'no'); END");
  try {
    expect(await put("off")).toEqual([500, "on", "off"]);
  } finally {
    await d1("DROP TRIGGER no_row");
  }
});

// The app's own address is allowed for `owner` alone: only.test.ts holds that `on` refuses it.
it("their address is https and never the one files are served from", () => {
  const problems = (vars: object) => {
    const read = parseConfig({ ...env, ...vars } as Record<string, unknown>);
    return read.ok ? [] : read.problems.map((p) => p.split(":")[0]);
  };
  expect(problems({ PUBLIC_PAGES_ORIGIN: PAGES })).toEqual([]);
  expect(problems({ PUBLIC_PAGES_ORIGIN: ORIGIN })).toEqual([]);
  expect(problems({ PUBLIC_PAGES_ORIGIN: PAGES, FILE_ORIGIN: PAGES })).toEqual(["PUBLIC_PAGES_ORIGIN"]);
  expect(problems({ PUBLIC_PAGES_ORIGIN: "http://pages.test" })).toEqual(["PUBLIC_PAGES_ORIGIN"]);
  expect(problems({ PUBLIC_PAGES_ORIGIN: `${PAGES}/a` })).toEqual(["PUBLIC_PAGES_ORIGIN"]);
});

it("an admin's preview runs no script, is stored nowhere, and only the app's own pages may frame it", async () => {
  await openPublic();
  const [m, { sid }] = [await member(), await admin()];
  const p = await putOnPage(m.id, "file", (await libraryFile(m.id)).id);
  const res = await api(`/api/admin/public/pages/${p.page}/view`, cookie(sid));
  expect(res.status).toBe(200);
  const policy = res.headers.get("Content-Security-Policy")?.split("; ") ?? [];
  expect(policy).toContain("default-src 'none'");
  expect(policy).toContain("frame-ancestors 'self'");
  expect(policy).toContain("sandbox allow-same-origin");
  expect(policy.filter((d) => d.startsWith("script-src"))).toEqual([]);
  expect([res.headers.get("X-Frame-Options"), res.headers.get("Cache-Control")]).toEqual([null, "no-store"]);
});

/** The file job with these variables, as the cron runs it. */
const checkFilesNow = async (vars: object = {}) => {
  const bound = { ...env, ...vars };
  const read = configFor(bound);
  if (!read.ok) throw new Error("config");
  await jobs.find((j) => j.name === "public_files")?.run(bound as never, read.config, 1);
};
const ADMINS = ["first.admin@example.test", "second.admin@example.test"];
const mailed = () => ADMINS.map((to) => readDevMailbox(to).map((mail) => mail.subject));

it("a file a provider knows is refused, its page off and its copy held; the admins are told and its owner is not", async () => {
  clearDevMailbox();
  await d1("DELETE FROM setting WHERE key LIKE 'public_%'");
  await openPublic();
  const m = await member();
  const source = (await libraryFile(m.id)).id;
  await putOnPage(m.id, "file", source);
  const known = "5a".repeat(32);
  const sent = btoa("\x5a".repeat(32));
  const page = { hash: known, quality: 100, turned: [] };
  const check = { v: 1, pages: [page, page], pictures: { found: 0, hashed: 0, skipped: 0, hashes: [] } };
  await env.LIBRARY.put(checkKey(`u/${m.id}/${source}/v1`), JSON.stringify(check));
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    expect(String(input)).toBe("https://shield.projectarachnid.ca/v1/pdq/");
    const { hashes } = JSON.parse(String(init?.body)) as { hashes: string[] };
    return Response.json({
      scanned_hashes: Object.fromEntries(
        hashes.map((h) => [h, { classification: h === sent ? "csam" : "no-known-match" }]),
      ),
    });
  });
  const login = Object.fromEntries(["SHIELD_USERNAME", "SHIELD_PASSWORD"].map((name) => [name, crypto.randomUUID()]));
  await checkFilesNow({ ...login, SHIELD_TEST_HASH: known, ADMIN_EMAILS: ADMINS.join(",") });
  expect(
    await d1(
      "SELECT check_state, hidden_why, publishing FROM public_item JOIN public_page USING (user_id) WHERE user_id = ?1",
      m.id,
    ),
  ).toEqual([{ check_state: "refused", hidden_why: "hash_abuse", publishing: "off" }]);
  expect(await d1("SELECT count(*) AS n FROM hold WHERE file_id = ?1", source)).toEqual([{ n: 1 }]);
  // Missing is the other provider alone: this one proved itself by its test hash.
  for (const subjects of mailed())
    expect(subjects.toSorted()).toEqual(["Bloop File Check Missing", "Bloop File Matched"]);
  expect(readDevMailbox(m.email)).toEqual([]);
});
