// Public pages joined to the app: while they are off nothing of them is there and no job works, what turns them on, who
// may frame a preview, and the check of a link that has just been saved.
import { createExecutionContext } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { Inner, PublicEnv } from "../../src/public-worker/cached.ts";
import gateway, { Bytes, Fresh } from "../../src/public-worker/index.ts";
import { ownerEntries } from "../../src/shared/contract/public.ts";
import { atControl, CONTROL_KEY, encode } from "../../src/shared/public/manifest.ts";
import { clearDevMailbox, readDevMailbox } from "../../src/worker/auth/email.ts";
import { configFor, parseConfig } from "../../src/worker/config.ts";
import { checkKey } from "../../src/worker/convert/keys.ts";
import { JOBS } from "../../src/worker/cron-jobs.ts";
import { tellOpened } from "../../src/worker/public/check-files.ts";
import { controlOf, setPages } from "../../src/worker/public/control.ts";
import { missingFor, stepDays } from "../../src/worker/public/gate.ts";
import { openSetup } from "../../src/worker/public/site.ts";
import { admin, api, cookie, d1, member, ORIGIN } from "../harness.ts";
import { libraryFile } from "../library-live.ts";
import { CLEAR, openPublic, PAGES, putOnPage, setSetting, setup } from "../public-live.ts";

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

const link = async (userId: string) => {
  const id = crypto.randomUUID();
  const row =
    "INSERT INTO library_link (id, user_id, url, name, created_at, updated_at) VALUES (?1, ?2, 'https://example.org/a', 'A site', 1, 1)";
  await d1(row, id, userId);
  return id;
};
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
  expect(asks.length).toBeGreaterThan(15);
  const off: [string, string | null, Record<string, unknown>][] = [
    ["the switch", "off", {}],
    ["no row", null, {}],
    ["no bucket", "on", { PUBLIC_PAGES: undefined }],
    ["no address", "on", { PUBLIC_PAGES_ORIGIN: undefined }],
  ];
  for (const [why, value, vars] of off) {
    await setSetting("public", value);
    for (const [method, pattern] of asks) {
      const path = pattern.replace(":id", pattern.includes("/pages/") ? p.page : p.id).replace(":n", "1");
      const body = method === "GET" ? undefined : {};
      const res = await api(path, { method, body, ...cookie(m.sid), vars: vars as Record<string, string> });
      expect([res.status, res.body.code], `${why}: ${method} ${path}`).toEqual([404, "not_found"]);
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

it("the owner of a file that was put back is mailed its address once, when visitors have it", async () => {
  const m = await member();
  await openPublic();
  clearDevMailbox();
  const p = await putOnPage(m.id, "file", (await libraryFile(m.id)).id);
  await d1(
    "INSERT INTO setting (key, value, updated_at) SELECT 'public_put_back:' || id, file_id, 1 FROM public_item WHERE id = ?1",
    p.id,
  );
  await d1("UPDATE public_item SET check_state = 'waiting' WHERE id = ?1", p.id);
  await tellOpened(setup, env as never, config);
  expect(readDevMailbox(m.email)).toEqual([]);
  await d1(`UPDATE public_item SET ${CLEAR} WHERE id = ?1`, p.id);
  for (const _ of [1, 2]) await tellOpened(setup, env as never, config);
  expect(readDevMailbox(m.email).map((mail) => mail.text.includes(`${PAGES}/i/${p.slug}`))).toEqual([true]);
});

it("what is to come down is taken down ahead of the checks", () => {
  expect(jobs.slice(0, 3).map((j) => j.name)).toEqual(["public_sweep", "public_links", "public_files"]);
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
  for (const step of steps) {
    expect(await needs()).toContain(step);
    expect(await put("public", "on"), step).toEqual([409, 404]);
    expect(await put(step, "2999-01-01"), step).toEqual([400, 404]);
    expect(await put(step, "2020-01-01"), step).toEqual([200, 404]);
  }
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
  return { put, sid, vars };
}

it("files open only by a press of their own, and go off with the pages without coming back with them", async () => {
  const { put, sid, vars } = await linksOn();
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

  await setSetting("gate.files.help", null);
  expect(await put("public_files", "on")).toEqual(["gate_incomplete", 200, 404]);
  const { body } = await api("/api/admin/status", { ...cookie(sid), vars });
  expect(body).toMatchObject({ publicNeeds: [], publicFilesNeeds: ["gate.files.help"], publicNoticeDays: 30 });
  // The switch is on, and what visitors get is read from the file itself.
  expect(body.publicTold).toEqual({ state: "on", files: false });
  await bucket.put(CONTROL_KEY, encode(atControl, { state: "busy", files: true }));
  expect((await api("/api/admin/status", { ...cookie(sid), vars })).body.publicTold).toEqual({
    state: "busy",
    files: true,
  });
  expect(body.publicSteps).toEqual({
    ...Object.fromEntries(Object.keys(stepDays({})).map((key) => [key, "2020-01-01"])),
    "gate.files.help": null,
  });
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

it("no step is taken back, or dated too late, while the switch it stands behind is on", async () => {
  const { put } = await linksOn();
  const today = new Date().toISOString().slice(0, 10);
  await put("public_files", "on");
  for (const gate of ["files", "links"]) {
    const [name, shut] = gate === "files" ? ["public_files", [200, 200, 404]] : ["public", [200, 404, 404]];
    const open = gate === "files" ? [200, 200] : [200, 404];
    // The notice about files counts 30 days after its mail, the one about pages from the day it was over.
    const late = [
      ["illegal", "0"],
      ["notice", gate === "files" ? today : "0"],
    ] as const;
    for (const [step, day] of late)
      expect(await put(`gate.${gate}.${step}`, day), step).toEqual(["switch_off_first", ...open]);
    // A day that still counts may be corrected.
    expect(await put(`gate.${gate}.illegal`, today)).toEqual([200, ...open]);
    if (gate === "links") expect(await put("gate.links.notice", today)).toEqual([200, ...open]);
    expect(await put(name as string, "off")).toEqual(shut);
    for (const [step, day] of late) expect((await put(`gate.${gate}.${step}`, day))[0], step).toBe(200);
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

it("their address is https and never the app's own", () => {
  const problems = (vars: object) => {
    const read = parseConfig({ ...env, ...vars } as Record<string, unknown>);
    return read.ok ? [] : read.problems.map((p) => p.split(":")[0]);
  };
  expect(problems({ PUBLIC_PAGES_ORIGIN: PAGES })).toEqual([]);
  expect(problems({ PUBLIC_PAGES_ORIGIN: ORIGIN })).toEqual(["PUBLIC_PAGES_ORIGIN"]);
  expect(problems({ PUBLIC_PAGES_ORIGIN: "http://pages.test" })).toEqual(["PUBLIC_PAGES_ORIGIN"]);
  expect(problems({ PUBLIC_PAGES_ORIGIN: `${PAGES}/a` })).toEqual(["PUBLIC_PAGES_ORIGIN"]);
});

it("a preview runs no script, is stored nowhere, and only the app's own pages may frame it", async () => {
  await openPublic();
  const [m, { sid }] = [await member(), await admin()];
  const p = await putOnPage(m.id, "file", (await libraryFile(m.id)).id);
  const own = await api("/api/page/view", cookie(m.sid));
  expect(own.body).toContain(`/api/page/items/${p.id}/picture`);
  const picture = await api(`/api/page/items/${p.id}/picture`, cookie(m.sid));
  expect([picture.status, picture.headers.get("Content-Type")]).toEqual([200, "image/webp"]);
  for (const res of [own, await api(`/api/admin/public/pages/${p.page}/view`, cookie(sid))]) {
    expect(res.status).toBe(200);
    const policy = res.headers.get("Content-Security-Policy")?.split("; ") ?? [];
    expect(policy).toContain("default-src 'none'");
    expect(policy).toContain("frame-ancestors 'self'");
    expect(policy).toContain("sandbox allow-same-origin");
    expect(policy.filter((d) => d.startsWith("script-src"))).toEqual([]);
    expect([res.headers.get("X-Frame-Options"), res.headers.get("Cache-Control")]).toEqual([null, "no-store"]);
    // Its look comes from a sheet this build holds: a wrong address would show the page bare.
    const sheet = /<link rel="stylesheet" href="([^"]+)">/.exec(String(res.body))?.[1] ?? "";
    expect((await env.ASSETS.fetch(new Request(`${ORIGIN}${sheet}`))).headers.get("Content-Type")).toMatch("text/css");
  }
});

it("admin may frame the app's own preview, and no page beside the editor may", async () => {
  const { sid } = await admin();
  const frames = async (path: string) =>
    (await api(path, cookie(sid))).headers.get("Content-Security-Policy")?.match(/frame-src ([^;]*)/)?.[1];
  expect(await frames("/admin")).toBe("https://challenges.cloudflare.com 'self'");
  for (const path of ["/account", "/signin", "/library"]) expect(await frames(path), path).not.toContain("'self'");
});

it("a saved link is asked about at once, and its owner is told when it is on the list", async () => {
  await openPublic();
  const m = await member();
  await putOnPage(m.id, "link", await link(m.id));
  await d1("UPDATE public_item SET check_key = link_id, checked_at = ?1", Date.now());
  const asked: string[] = [];
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
    asked.push(new URL(String(input)).searchParams.get("uri") ?? "");
    return Response.json({ threat: { threatTypes: ["MALWARE"], expireTime: "2030-01-01T00:00:00Z" } });
  });
  const vars = { WEB_RISK_KEY: "k" };
  const body = { links: [await link(m.id)], visibility: "page", section: null };
  expect((await api("/api/page/items", { body, ...cookie(m.sid), vars })).status).toBe(200);
  await vi.waitFor(async () => {
    const [row] = await d1(
      "SELECT hidden_why, check_key FROM public_item WHERE user_id = ?1 AND check_key IS NOT NULL AND hidden_why IS NOT NULL",
      m.id,
    );
    expect(row?.hidden_why).toBe("link_listed");
  });
  expect(asked).toEqual(["https://example.org/a"]);
  await vi.waitFor(() =>
    expect(readDevMailbox(m.email).map((mail) => mail.subject)).toEqual(["Something of Yours Was Taken Down"]),
  );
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

it("without its providers no file is clear, its hashes are asked for, and the admins are told once; links alone miss none", async () => {
  clearDevMailbox();
  await d1("DELETE FROM setting WHERE key LIKE 'public_%'");
  const m = await member();
  const vars = { ADMIN_EMAILS: ADMINS.join(",") };
  for (const key of missingFor("links", {}, 0)) await setSetting(key, "2020-01-01");
  await setSetting("public", "on");
  await checkFilesNow(vars);
  expect(mailed()).toEqual([[], []]);

  await openPublic();
  const source = (await libraryFile(m.id)).id;
  await putOnPage(m.id, "file", source);
  await d1("UPDATE public_item SET check_state = 'waiting', check_key = NULL WHERE user_id = ?1", m.id);
  for (const _ of [1, 2]) await checkFilesNow(vars);
  const missing = ["Bloop File Check Missing", "Bloop File Check Missing"];
  expect(mailed()).toEqual([missing, missing]);
  expect(await d1("SELECT check_state FROM public_item WHERE user_id = ?1", m.id)).toEqual([
    { check_state: "waiting" },
  ]);
  expect(await d1("SELECT version FROM hash_job WHERE file_id = ?1", source)).toEqual([{ version: 1 }]);
});

it("a file a provider knows is refused, its page off and its copy held; the admins are told and its owner is not", async () => {
  clearDevMailbox();
  await d1("DELETE FROM setting WHERE key LIKE 'public_%'");
  await openPublic();
  const m = await member();
  const source = (await libraryFile(m.id)).id;
  await putOnPage(m.id, "file", source);
  const known = "5a".repeat(32);
  const page = { hash: known, quality: 100, turned: [] };
  const check = { v: 1, pages: [page, page], pictures: { found: 0, hashed: 0, skipped: 0, hashes: [] } };
  await env.LIBRARY.put(checkKey(`u/${m.id}/${source}/v1`), JSON.stringify(check));
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    expect(String(input)).toBe("https://shield.projectarachnid.ca/v1/pdq/");
    const { hashes } = JSON.parse(String(init?.body)) as { hashes: string[] };
    return Response.json({ scanned_hashes: Object.fromEntries(hashes.map((h) => [h, { classification: "csam" }])) });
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
