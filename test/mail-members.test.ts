// The by-hand notice to members and the waitlist (tools/mail-members.mjs), with made-up people and a sender that only
// counts. Project `node`.
import { mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { expect, it } from "vitest";
import { CAPS } from "../src/worker/spend/caps.ts";

type Person = { email_norm: string; status: string };
type Tool = {
  PLATFORM_DAY: number;
  DAY_SHARE: number;
  PEOPLE_SQL: string;
  run(options: object, deps: object): void;
};
// A glob, not an import: the test project's Worker types cannot check a tool's node code.
type Glob = { glob: (p: string, o: object) => object };
const files = (import.meta as unknown as Glob).glob("../tools/mail-members.mjs", { eager: true });
const tool = Object.values(files)[0] as Tool;

const OWNER = "owner@example.test";
const members = (n: number): Person[] =>
  Array.from({ length: n }, (_, i) => ({ email_norm: `m${i}@example.test`, status: "active" }));

/** A notice whose text the owner has tested, the day before, unless `tested` is false. */
function notice(list: Person[], tested = true) {
  const dir = mkdtempSync(join(tmpdir(), "notice-"));
  const file = join(dir, "terms.txt");
  writeFileSync(file, "Subject: A change on 1 March\n\nThe terms change on 1 March.\n");
  const got: string[] = [];
  const said: string[] = [];
  const world = { now: Date.UTC(2027, 0, 10), failAt: "", subject: "", also: undefined as string | undefined };
  const run = (expected?: number, test?: string) =>
    tool.run(
      { file, also: world.also, test, expect: expected, footer: "Footer." },
      {
        people: () => list,
        now: () => world.now,
        say: (line: string) => said.push(line),
        send: ({ to, subject }: { to: string; subject: string }) => {
          if (to === world.failAt) throw new Error(`no answer for ${to}`);
          got.push(to);
          world.subject = subject;
        },
      },
    );
  if (tested) {
    run(undefined, OWNER);
    got.length = 0;
    world.now += 86_400_001;
  }
  const also = (text: string) => {
    world.also = join(dir, "tally.txt");
    writeFileSync(world.also, text);
  };
  return { file, got, said, world, run, also };
}

it("a dry run sends nothing, names no address and leaves out deleted accounts", () => {
  const list = members(4);
  Object.assign(list[1] as Person, { status: "purging" });
  Object.assign(list[2] as Person, { status: "deleting" });
  const n = notice(list);
  n.run();
  const out = n.said.join("\n");
  expect(out).toContain("still to mail: 2, on 1 days");
  expect(out).toContain("being deleted or dismissed: 2");
  expect(out).toContain("The terms change");
  expect(out).not.toContain("@");
  expect(n.got).toEqual([]);
  n.run(2);
  expect(n.got).toEqual(["m0@example.test", "m3@example.test"]);
});

it("a wrong count, or another text under the same record, sends nothing", () => {
  const n = notice(members(3));
  expect(() => n.run(2)).toThrow("would send 3, not 2");
  expect(n.got).toEqual([]);
  n.run(3);
  writeFileSync(n.file, "Subject: Another\n\nAnother text.");
  expect(() => n.run()).toThrow("another text");
});

it("nobody is mailed before the owner had a test of this very text, with the file's own subject", () => {
  const n = notice(members(2), false);
  expect(() => n.run(2)).toThrow("no test of this text");
  n.world.failAt = OWNER;
  expect(() => n.run(undefined, OWNER)).toThrow("no answer for <address>");
  expect(() => n.run(2)).toThrow("no test of this text");
  n.world.failAt = "";
  n.run(undefined, OWNER);
  expect(n.got).toEqual([OWNER]);
  writeFileSync(n.file, "Subject: Better words\n\nThe terms change on 1 March.");
  expect(() => n.run(2)).toThrow("no test of this text");
  n.run(undefined, OWNER);
  n.run(2);
  expect(n.got.slice(2)).toEqual(["m0@example.test", "m1@example.test"]);
  expect(n.world.subject).toBe("Better words");
});

it("a text with no subject line, or with a blank still to fill in, is refused", () => {
  const n = notice(members(1), false);
  for (const [text, why] of [
    ["The terms change.", "Subject:"],
    ["Subject: A change on {day}\n\nThe terms change.", "{day} is still"],
    ["Subject: A change\n\nOn {day} the terms change.", "{day} is still"],
  ] as const) {
    writeFileSync(n.file, text);
    expect(() => n.run()).toThrow(why);
  }
});

it("one address in several lists gets one mail, also when that person joins between two days", () => {
  const list: Person[] = [
    { email_norm: "leaving@example.test", status: "deleting" },
    { email_norm: "w@example.test", status: "waiting" },
    { email_norm: "off@example.test", status: "dismissed" },
  ];
  const n = notice(list);
  n.also("W@example.test\r\n\nnew@example.test\noff@example.test\nleaving@example.test\n");
  n.run(2);
  expect(n.got).toEqual(["w@example.test", "new@example.test"]);
  list.unshift({ email_norm: "new@example.test", status: "active" });
  expect(() => n.run(1)).toThrow("nobody is left");
  n.also("fine@example.test\nName <x@example.test>\n");
  expect(() => n.run()).toThrow("line 2 of");
});

it("stopped half way and started again, each person gets one mail and the unanswered one no second try", () => {
  const n = notice(members(5));
  n.world.failAt = "m2@example.test";
  expect(() => n.run(5)).toThrow(/^stopped at [0-9a-f]{24}; run again for the rest\. no answer for <address>$/);
  n.world.failAt = "";
  n.run(2);
  expect(n.got).toEqual([0, 1, 3, 4].map((i) => `m${i}@example.test`));
  expect(n.said.join("\n")).toMatch(/retry\): [0-9a-f]{24}$/m);
  expect(readFileSync(`${n.file}.sent`, "utf8")).not.toContain("@");
});

it("a day's runs stay inside what sign-in codes leave, and the next day takes the rest", () => {
  expect(tool.DAY_SHARE).toBe(tool.PLATFORM_DAY - CAPS.email_day.default);
  const n = notice(members(tool.DAY_SHARE + 3));
  n.run(tool.DAY_SHARE);
  expect(() => n.run(3)).toThrow("today's share is used up");
  n.world.now += 86_400_001;
  n.run(3);
  expect(new Set(n.got).size).toBe(tool.DAY_SHARE + 3);
  expect(n.got).toHaveLength(tool.DAY_SHARE + 3);
});

it("the read fits the migrated schema: accounts with an address first, then the waitlist", () => {
  const db = new DatabaseSync(":memory:");
  for (const f of readdirSync("migrations").sort()) db.exec(readFileSync(`migrations/${f}`, "utf8"));
  const add = db.prepare(
    "INSERT INTO app_user (id, tid, oid, email_norm, created_at, last_seen_at) VALUES (?, 'email', ?, ?, 0, 0)",
  );
  add.run("a", "a", "z@example.test");
  add.run("b", "b", null);
  const wait = db.prepare(
    "INSERT INTO waitlist (id, email_norm, email, created_at, dismissed_at) VALUES (?1, ?2, ?2, 0, ?3)",
  );
  wait.run("w1", "new@example.test", null);
  wait.run("w2", "off@example.test", 1);
  expect(db.prepare(tool.PEOPLE_SQL).all()).toEqual([
    { list: 0, email_norm: "z@example.test", status: "active" },
    { list: 1, email_norm: "new@example.test", status: "waiting" },
    { list: 1, email_norm: "off@example.test", status: "dismissed" },
  ]);
});
