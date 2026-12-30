// What opens public pages: a day for each step of the two gates, and the way on from `bloop.here/<username>`. Run by
// vitest.public.config.ts.
import { env } from "cloudflare:workers";
import { expect, it } from "vitest";
import { PUBLIC_KINDS } from "../../src/shared/public/manifest.ts";
import { AUTH_SHELLS, MEMBER_PAGES, VARIANTS } from "../../src/worker/page-registry.ts";
import { type PageEnv, servePage } from "../../src/worker/pages.ts";
import { isGateDay, isPastDay, openKinds, refusesOn, stepDays } from "../../src/worker/public/gate.ts";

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
});

it("a day counts once it has begun, the notice about files 30 days later, and what is no day never", () => {
  expect(isPastDay("2027-03-31", NOW)).toBe(true);
  for (const day of ["2027-04-01", "2027-02-31", "1", "", "2027-3-1"]) expect(isPastDay(day, NOW), day).toBe(false);
  const files = (day: string) => refusesOn(bound, "public_files", { ...done, "gate.files.notice": day }, NOW);
  expect(files("2027-03-01")).toEqual([]);
  expect(files("2027-03-02")).toEqual(["gate.files.notice"]);
  // The day the notice about pages was over, not the day of its mail: it counts at once.
  const links = (day: string) => refusesOn(bound, "public", { ...done, "gate.links.notice": day }, NOW);
  expect(links("2027-03-31")).toEqual([]);
  expect(links("2027-04-01")).toEqual(["gate.links.notice"]);
});

const SITE = "https://pages.example";
const get = (path: string, site: string | null) =>
  servePage(
    new Request(`http://localhost:8787${path}`, { headers: { Accept: "text/html" }, redirect: "manual" }),
    env as unknown as PageEnv,
    VARIANTS,
    async () => site,
  );

it("with pages on, a free name goes on to the public address and nothing else of the request does; off, it is not found", async () => {
  for (const path of ["/ada-lovelace", "/Ada-Lovelace", "/ada-lovelace/?next=//evil.example"]) {
    const on = await get(path, SITE);
    expect([on.status, on.headers.get("Location")], path).toEqual([302, `${SITE}/ada-lovelace`]);
    expect([on.headers.get("Cache-Control"), on.headers.get("X-Frame-Options")]).toEqual(["no-store", "DENY"]);
    expect((await get(path, null)).status, path).toBe(404);
  }
});

it("a member's own page is a missing page while pages are off", async () => {
  const ask = async (path: string, site: string | null) => {
    const res = await get(path, site);
    return [res.status, await res.text()];
  };
  const none = await ask("/no-such.page", null);
  expect(none[0]).toBe(404);
  for (const path of ["/page", "/Page", "/page.html"]) expect(await ask(path, null), path).toEqual(none);
  // On, someone signed out is asked to sign in, as on any member's page.
  expect((await ask("/page", SITE))[0]).toBe(403);
});

type Glob = { glob: (p: string) => Record<string, unknown> };
/** Keys only: what stands at the root, where a name would. */
const files = Object.keys((import.meta as unknown as Glob).glob("../../public/*")).map((file) =>
  file.replace("../../public", ""),
);

it("every page and file of the root answers with pages on as it does with them off, and so does what is no name", async () => {
  const pages = [...VARIANTS.map((v) => v.path), ...AUTH_SHELLS, ...MEMBER_PAGES, "/restricted", "/404", "/open"];
  const other = [
    "/ab",
    "/ada/lovelace",
    "/ada.l",
    "/2024-25",
    "/b1oop",
    "/%61da%2Fx",
    "/dev",
    "/proto",
    "/_launch.json",
  ];
  const said = async (path: string, site: string | null) => {
    const res = await get(path, site);
    await res.body?.cancel();
    return [path, res.status, res.headers.get("Location"), res.headers.get("ETag")];
  };
  expect(files).toContain("/s.html");
  // The member's own page alone is there only with pages on (above).
  const own = ["/page", "/page.html"];
  for (const path of new Set([...pages, ...files, ...files.map((file) => file.replace(/\.html$/, "")), ...other]))
    if (!own.includes(path)) expect(await said(path, SITE)).toEqual(await said(path, null));
});
