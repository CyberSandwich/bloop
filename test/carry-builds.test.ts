// A release takes the page files of the releases before it along (tools/carry-builds.mjs), read from the live site: here a
// local server over a folder. Project `node`.
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { load } from "js-yaml";
import { afterEach, expect, it } from "vitest";

/** Loaded by URL, as build-assets.mjs is in build-prefix.test.ts: the node types it uses clash with this project's. */
const { carry, LIST } = (await import(
  /* @vite-ignore */ new URL("../tools/carry-builds.mjs", import.meta.url).href
)) as {
  LIST: string;
  carry: (
    dist: string,
    origin: string,
    options?: { now?: number; patience?: number; older?: boolean },
  ) => Promise<{ carried: string[]; warnings: string[] }>;
};

const HOUR = 3_600_000;
const T0 = Date.parse("2027-03-01T09:00:00Z");
const [A, B, C] = ["aaaaaaaaaaaa", "bbbbbbbbbbbb", "cccccccccccc"] as const;

const roots: string[] = [];
const servers: Server[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
  for (const server of servers.splice(0)) {
    server.closeAllConnections();
    server.close();
  }
});

/** A fresh dist/ as the check job hands it over: one build, its maps beside it. */
function release(build: string, files: Record<string, string> = { "js/a.js": `a of ${build}`, "css/x.css": "x" }) {
  const dist = mkdtempSync(join(tmpdir(), "bloop-carry-"));
  roots.push(dist);
  for (const [rel, text] of Object.entries({ ...files, "js/a.js.map": "{}" })) {
    mkdirSync(dirname(join(dist, "v", build, rel)), { recursive: true });
    writeFileSync(join(dist, "v", build, rel), text);
  }
  return dist;
}

type Answer = { body: string };
/** The live site: what `dist` holds, unless `odd` answers a path in its own way. */
async function live(dist: string, odd: (path: string) => Answer | undefined = () => undefined) {
  const asked: string[] = [];
  const server = createServer((req, res) => {
    const path = req.url ?? "";
    asked.push(path);
    const own = odd(path);
    if (own) return void res.writeHead(200).end(own.body);
    const file = join(dist, path);
    if (!existsSync(file)) return void res.writeHead(404).end("<html>");
    res.writeHead(200).end(readFileSync(file));
  });
  servers.push(server);
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  return { origin: `http://127.0.0.1:${(server.address() as { port: number }).port}`, asked };
}
const builds = (dist: string) =>
  readdirSync(join(dist, "v"))
    .filter((name) => !name.includes("."))
    .sort();
const text = (dist: string, rel: string) => readFileSync(join(dist, rel), "utf8");
const listed = (dist: string) =>
  (JSON.parse(text(dist, LIST)) as { builds: { build: string }[] }).builds.map((b) => b.build);

// Break: a page opened before a release asks for a part it never loaded, and a hall has no question on its phones.
it("SITE-11 a page finds its build's files after the next releases, for a day after its own was replaced", async () => {
  const first = release(A);
  const none = await carry(first, (await live(first)).origin, { now: T0 });
  // The first release with this tool finds no list, which is no fault.
  expect([none.warnings, listed(first)]).toEqual([[], [A]]);

  const second = release(B);
  expect((await carry(second, (await live(first)).origin, { now: T0 + 48 * HOUR })).warnings).toEqual([]);
  expect([builds(second), text(second, `v/${A}/js/a.js`)]).toEqual([[A, B], `a of ${A}`]);
  expect(existsSync(join(second, `v/${A}/js/a.js.map`))).toBe(false);

  // Replaced 23 hours ago it still goes along, through a release that never held it itself; past a day it does not.
  const third = release(C);
  await carry(third, (await live(second)).origin, { now: T0 + 71 * HOUR });
  expect([builds(third), listed(third)]).toEqual([
    [A, B, C],
    [C, B, A],
  ]);
  const late = release(C);
  await carry(late, (await live(second)).origin, { now: T0 + 73 * HOUR });
  expect(builds(late)).toEqual([B, C]);
});

// Break: half a build, a changed file or a file from elsewhere goes out with a release; or the release waits or stops.
it("whatever goes wrong with an old build, it stays behind whole, a warning says so, and the release has its own", async () => {
  const first = release(A);
  await carry(first, "http://127.0.0.1:1", { now: T0 });
  const list = JSON.parse(text(first, LIST));
  const file = `/v/${A}/js/a.js`;
  const named = (files: object, build: string = A, left: string | null = null) => ({
    body: JSON.stringify({ builds: [{ build, left, files }] }),
  });
  const hash = list.builds[0].files["js/a.js"];
  const cases: Record<string, (path: string) => Answer | undefined> = {
    "a changed file": (path) => (path === file ? { body: "other" } : undefined),
    "a path out of its folder": (path) =>
      path === `/${LIST}`
        ? named({ "js/../../../s.html": hash })
        : path === "/s.html"
          ? { body: `a of ${A}` }
          : undefined,
    // It would be a page of our own address.
    "a file that is no script, sheet or notice": (path) =>
      path === `/${LIST}`
        ? named({ "js/a.html": hash })
        : path === `/v/${A}/js/a.html`
          ? { body: `a of ${A}` }
          : undefined,
  };
  for (const [what, odd] of Object.entries(cases)) {
    const next = release(B);
    const { warnings } = await carry(next, (await live(first, odd)).origin, { now: T0 + HOUR });
    expect(warnings, what).toHaveLength(1);
    expect([builds(next), listed(next), readdirSync(next)], what).toEqual([[B], [B], ["v"]]);
  }
});

// Break: a release that mends a fault in a page script brings the faulty one along, or the release after it does.
it("a release told to leave the older builds asks for none, and the next one finds it alone", async () => {
  const first = release(A);
  await carry(first, "http://127.0.0.1:1", { now: T0 });
  const site = await live(first);
  const mended = release(B);
  const { warnings } = await carry(mended, site.origin, { now: T0 + HOUR, older: false });
  expect([warnings, site.asked, builds(mended), listed(mended)]).toEqual([[], [], [B], [B]]);
  const next = release(C);
  await carry(next, (await live(mended)).origin, { now: T0 + 2 * HOUR });
  expect(builds(next)).toEqual([B, C]);
});

// Break: the step holds the token, or its failure or a slow answer holds a hotfix.
it("the deploy job takes them along before it ships, without a secret, and goes on whatever becomes of it", () => {
  type Step = { run?: string; env?: object; if?: string; "continue-on-error"?: boolean; "timeout-minutes"?: number };
  const ci = load(readFileSync(".github/workflows/ci.yml", "utf8")) as { jobs: { deploy: { steps: Step[] } } };
  const { steps } = ci.jobs.deploy;
  const at = steps.findIndex((s) => s.run?.includes("carry-builds.mjs"));
  expect(steps[at]).toMatchObject({ "continue-on-error": true, "timeout-minutes": 2 });
  expect([steps[at]?.env, steps[at]?.if]).toEqual([undefined, "steps.tip.outputs.current == 'true'"]);
  expect(at).toBeGreaterThan(steps.findIndex((s) => s.run?.startsWith("mv built/dist")));
  expect(at).toBeLessThan(steps.findIndex((s) => s.run?.includes("pinned-wrangler.mjs")));
});
