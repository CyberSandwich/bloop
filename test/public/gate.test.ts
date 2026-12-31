// What opens public pages: a day for each step of the two gates, and the way on from `bloop.here/<username>`. Run by
// vitest.public.config.ts.
import { env } from "cloudflare:workers";
import { expect, it } from "vitest";
import { PUBLIC_KINDS } from "../../src/shared/public/manifest.ts";
import { VARIANTS } from "../../src/worker/page-registry.ts";
import { type PageEnv, servePage } from "../../src/worker/pages.ts";
import { isGateDay, openKinds, refusesOn, stepDays } from "../../src/worker/public/gate.ts";

const NOW = Date.UTC(2027, 2, 31, 12);
const bound = { CF_ANALYTICS_TOKEN: "t", PUBLIC_PAGES: {}, PUBLIC_PAGES_ORIGIN: "https://pages.example" };
/** Every step of both gates, done long enough ago. */
const done: Record<string, string> = {
  ...Object.fromEntries(Object.keys(stepDays({})).map((key) => [key, "2027-03-01"])),
  public: "on",
  public_files: "on",
};
const without = (key: string) => Object.fromEntries(Object.entries(done).filter(([k]) => k !== key));

it("each missing day alone keeps its gate shut, and is named", () => {
  const needs = (env: object, settings = done) => [
    refusesOn(env, "public", settings, NOW),
    refusesOn(env, "public_files", settings, NOW),
  ];
  expect(needs(bound)).toEqual([[], []]);
  expect(openKinds(bound, done, NOW)).toEqual(PUBLIC_KINDS);
  for (const name of Object.keys(bound)) expect(needs({ ...bound, [name]: undefined })).toEqual([[name], []]);
  expect(needs({ ...bound, SWITCH_PUBLIC: "off" })).toEqual([["SWITCH_PUBLIC"], ["public"]]);
  expect(needs({ ...bound, SWITCH_PUBLIC_FILES: "off" })).toEqual([[], ["SWITCH_PUBLIC_FILES"]]);
  expect(needs(bound, without("public"))).toEqual([[], ["public"]]);
  // Every step for files done opens nothing: the switch does.
  expect(openKinds(bound, without("public_files"), NOW)).toEqual(["link"]);
  expect(openKinds({ SWITCH_PUBLIC_FILES: "off" }, done, NOW)).toEqual(["link"]);
  expect(Object.keys(stepDays({}))).toHaveLength(19);
  for (const key of Object.keys(stepDays({}))) {
    const links = key.startsWith("gate.links.");
    expect(needs(bound, without(key)), key).toEqual(links ? [[key], []] : [[], [key]]);
    expect(openKinds(bound, without(key), NOW), key).toEqual(links ? PUBLIC_KINDS : ["link"]);
    expect(isGateDay(key), key).toBe(true);
  }
  expect(isGateDay("gate.legal")).toBe(false);

  const files = (day: string) => refusesOn(bound, "public_files", { ...done, "gate.files.notice": day }, NOW);
  expect(files("2027-03-01")).toEqual([]);
  expect(files("2027-03-02")).toEqual(["gate.files.notice"]);
  // The day the notice about pages was over, not the day of its mail: it counts at once.
  const links = (day: string) => refusesOn(bound, "public", { ...done, "gate.links.notice": day }, NOW);
  expect(links("2027-03-31")).toEqual([]);
  expect(links("2027-04-01")).toEqual(["gate.links.notice"]);
});

const SITE = "https://pages.example";
const APP = "http://localhost:8787";
const get = (path: string, site: string | null, init: RequestInit = {}, over: Partial<PageEnv> = {}) =>
  servePage(
    new Request(`${APP}${path}`, { headers: { Accept: "text/html" }, redirect: "manual", ...init }),
    { ...env, ...over } as unknown as PageEnv,
    VARIANTS,
    async () => site,
  );

it("at the app's own address the public Worker answers, and is told of a visitor only what it needs", async () => {
  // Without the public Worker's binding a free name goes on to the public address, and nothing else of the request does.
  for (const path of ["/ada-lovelace", "/Ada-Lovelace", "/ada-lovelace/?next=//evil.example"]) {
    const on = await get(path, SITE);
    expect([on.status, on.headers.get("Location")], path).toEqual([302, `${SITE}/ada-lovelace`]);
    expect([on.headers.get("Cache-Control"), on.headers.get("X-Frame-Options")]).toEqual(["no-store", "DENY"]);
    expect((await get(path, null)).status, path).toBe(404);
  }
  const asked: { method: string; url: string; headers: Record<string, string> }[] = [];
  const PUBLIC_SITE = {
    fetch: async ({ method, url, headers }: Request) => {
      asked.push({ method, url, headers: Object.fromEntries(headers) });
      return new Response("part", { status: 206, headers: { "Set-Cookie": "a=b", ETag: '"e"' } });
    },
  };
  const passed = { "cf-connecting-ip": "192.0.2.1", "user-agent": "A", range: "bytes=0-3", "if-range": '"e"' };
  const visitor = { ...passed, "if-none-match": '"e"' };
  const kept = { ...visitor, Accept: "text/html", Authorization: "x", Referer: "https://a.example", "X-Other": "1" };
  const send = (path: string, more: Record<string, string> = {}, init: RequestInit = {}, site: string | null = APP) =>
    get(path, site, { ...init, headers: { ...kept, "X-Bloop-Member": "1", ...more } }, { PUBLIC_SITE });

  for (const [path, to] of [
    ["/Ada-Lovelace/?next=x", "/ada-lovelace"],
    ["/i/abc/data.json?x=1", "/i/abc/data.json"],
    ["/assets/visit.css", "/assets/visit.css"],
  ] as const) {
    const answer = await send(path, { Cookie: "other=1; __Host-bloop_sid=short" });
    expect([answer.status, await answer.text(), answer.headers.get("ETag")], path).toEqual([206, "part", '"e"']);
    expect(answer.headers.has("Set-Cookie"), path).toBe(false);
    expect(asked.splice(0), path).toEqual([{ method: "GET", url: `${APP}${to}`, headers: visitor }]);
  }
  await send("/i/abc", { Cookie: `__Host-bloop_sid=${"A".repeat(43)}` }, { method: "HEAD" });
  expect(asked.splice(0)).toEqual([
    { method: "HEAD", url: `${APP}/i/abc`, headers: { ...visitor, "x-bloop-member": "1" } },
  ]);

  // Not a visit, or an address that hides another one in it.
  for (const path of ["/i/abc", "/ada-lovelace"]) await send(path, {}, { method: "POST", body: "x" });
  for (const path of ["/buy%2F..%2Fi/abc", "/i/abc%3Fx", "/buy%2F..%2Fada-lovelace", "/i//abc"])
    expect((await send(path)).status, path).toBe(404);
  for (const path of ["/i/abc", "/assets/visit.css", "/ada-lovelace"])
    expect((await send(path, {}, {}, null)).status, path).toBe(404);
  expect(asked).toEqual([]);
});
