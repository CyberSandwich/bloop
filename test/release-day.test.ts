// The day of the release: one place says it, the notices read it there, and nothing ships while it is unset.
import { readdirSync, readFileSync } from "node:fs";
import { load } from "js-yaml";
import { expect, it } from "vitest";

type Tool = { STAND_IN: string; releaseDay(site: string): string | null };
// A glob, not an import: the test project's Worker types cannot check a tool's node code.
type Glob = { glob: (p: string, o: object) => object };
const files = (import.meta as unknown as Glob).glob("../tools/release-day.mjs", { eager: true });
const { STAND_IN, releaseDay } = Object.values(files)[0] as Tool;

/** What only a feature behind a switch that is off by default stores (`modules`, `crowd`): its rows come back with it. */
const OFF = ["bloop.module.", "bloop.saved.", "bloop.seat"];

// Break: a page stores something under a new name, and the notice's table of what Bloop stores does not list it.
it("the privacy notice names every `bloop.` key the pages store, and none of a feature that is off", () => {
  const table = readFileSync("content/privacy.md", "utf8").split("Caption: What Bloop stores")[1]?.split("\n\n9.2")[0];
  const code = readdirSync("public/js", { recursive: true, encoding: "utf8" })
    .filter((file) => file.endsWith(".js") && !file.startsWith("vendor"))
    .map((file) => readFileSync(`public/js/${file}`, "utf8"))
    .join("\n");
  // A whole name in quotes, or what stands before the id in a template string.
  const keys = new Set([...code.matchAll(/"(bloop\.[a-z-]+)"|`(bloop\.[a-z.-]+)\$\{/g)].map((m) => m[1] ?? m[2]));
  expect([...keys]).toEqual(expect.arrayContaining(["bloop.sid", "bloop.module."]));
  expect([...keys].filter((key) => !table?.includes(`\`${key}\``)).sort()).toEqual(OFF);
});

// Break: the deploy step no longer asks first, or a notice carries a date of its own.
it("a release stops while its day is unset, and both notices take their date from it", () => {
  const day = (value?: unknown) => releaseDay(JSON.stringify({ releaseDay: value }));
  const notDays = ["soon", "1 March 2027", "2027-02-31", "2027-13-45", "0001-01-01"];
  for (const unset of [undefined, "", ...notDays, STAND_IN]) expect(day(unset), String(unset)).toBeNull();
  expect(day("2027-03-01")).toBe("2027-03-01");

  const ci = load(readFileSync(".github/workflows/ci.yml", "utf8")) as {
    jobs: {
      deploy: { steps: { run?: string; uses?: string; with?: { path?: string }; "continue-on-error"?: boolean }[] };
    };
  };
  const ships = ci.jobs.deploy.steps.filter((s) => /pinned-wrangler\.mjs/.test(s.run ?? ""));
  // What the check job built arrives in a folder of its own, and only the two built folders leave it.
  const arrived = ci.jobs.deploy.steps.findIndex((s) => s.uses?.startsWith("actions/download-artifact@"));
  expect(ci.jobs.deploy.steps[arrived]?.with?.path).toBe("built");
  expect(ci.jobs.deploy.steps[arrived + 1]?.run).toBe("mv built/dist built/dist-public .");
  // Two Workers, the public pages' first: the app binds it, so its failure ends the job before the database steps.
  expect(ships.map((s) => s.run?.split("\n")[0])).toEqual(Array(2).fill("node tools/release-day.mjs"));
  expect(ships.map((s) => [s.run?.includes("wrangler.mjs public deploy"), s["continue-on-error"] === true])).toEqual([
    [true, false],
    [false, false],
  ]);

  for (const notice of ["privacy", "terms"]) {
    const dates = readFileSync(`content/${notice}.md`, "utf8").match(/^effective: .*$/gm);
    expect(new Set(dates), notice).toEqual(new Set(["effective: {{releaseDay}}"]));
  }
});
