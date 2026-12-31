// The contract (src/shared/contract/) against the code it describes: every command in every session state does what the
// state table says; and today's contract against version 1 (fixtures/contract-v1.json). Project `node`.
//
// The snapshot is one fact a line; a shape the contract exports is written once under `shapes`, and `X = @name` stands
// for it. It is compared written out in full, so a break in a shared shape is named at every route it reaches. While it says `frozen: false` it is rewritten by
// `WRITE_CONTRACT=1 npx vitest run test/contract.test.ts`; frozen, it is never written again. Either way today may only
// add to it, bar an entry or a code it holds as `leaving` (the one mark the writer still adds to a frozen file), and may not require of a request, or answer in a type, what it did not.
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { ERRORS } from "../public/js/shared/errors.js";
import { APP_ERRORS } from "../public/js/shared/errors-app.js";
import { ENTRIES } from "../src/shared/contract/index.ts";
import { phoneFrameOut, screenFrameOut } from "../src/shared/contract/pairing.ts";
import { phoneFrameIn, screenFrameIn } from "../src/shared/contract/requests.ts";
import { isRaw } from "../src/shared/contract/route.ts";
import { COMMAND_NAMES, COMMANDS, type CommandName, SESSION_STATES, STATES } from "../src/shared/contract/states.ts";
import type { SessionState } from "../src/shared/protocol.ts";
import * as contract from "../src/shared/protocol.ts";
import type { ItemDraft } from "../src/worker/items.ts";
import { createMachine, type Event, type Machine, type MachineConfig, transition } from "../src/worker/machine.ts";

const CFG: MachineConfig = {
  codeTtlSeconds: 90,
  codeGraceSeconds: 30,
  claimTimeoutSeconds: 600,
  closeAfterSeconds: 600,
  maxCodesPerMinute: 10,
  endedMinSeconds: 5,
  idleSeconds: 1800,
  apartSeconds: 7200,
  aloneSeconds: 12 * 3600,
  demoMaxSeconds: 7200,
};
const T = 1_800_000_000_000;
/** Past the wait after an end, inside every other limit. */
const LATER = T + 20_000;
const DECK: ItemDraft = { kind: "file", source: "library", ref: "a".repeat(22).concat(":1"), name: "d", type: "pptx" };
const LINK: ItemDraft = { kind: "link", ref: "l1", url: "https://www.vevox.com/", title: "Poll" };
const CLOCK: ItemDraft = { kind: "module", ref: "b".repeat(22).concat(":1"), title: "c", module: "clock" };
const MOCK: ItemDraft = { kind: "file", source: "mock", ref: "m1", name: "d", type: "pptx" };
const ROW = { id: "g1", ref: "g/1", name: "f.pdf", type: "pdf", size: 1, ready: true } as const;

/** Whose session a command is tried on: a signed-in owner (or one with a module too), a guest with a ready file, or a demo holding a link. */
type Flavour = "owner" | "module" | "guest" | "demo";
const FLAVOUR: Partial<Record<CommandName, Flavour>> = {
  module: "module",
  "link.open": "demo",
  "link.opened": "demo",
  "stage.add": "guest",
};

function run(m: Machine, ...events: Event[]): Machine {
  return events.reduce((at, ev) => {
    const step = transition(at, ev, CFG);
    if (!step.ok) throw new Error(`${ev.e} refused: ${step.error}`);
    return step.next;
  }, m);
}

const claimOf = (flavour: Flavour): Event => ({
  e: "claim",
  now: T,
  code: "AAAAAA",
  sessionId: "s",
  secretHash: "h",
  match: "12",
  kind: flavour === "guest" ? "guest" : "owner",
  userId: flavour === "owner" || flavour === "module" ? "u" : null,
  passHash: null,
});

/** A session in `state`, reached by the events that lead there; a state no event reaches is the nearest one renamed. */
function at(state: SessionState, flavour: Flavour): Machine {
  const fresh = createMachine(flavour === "demo" ? "demo" : "live", T, CFG);
  const waiting = run(fresh, { e: "code.next", now: T, value: "AAAAAA" });
  if (state === "waiting") return waiting;
  const claimed = run(waiting, claimOf(flavour));
  const staged = flavour === "guest" ? run(claimed, { e: "stage.add", now: T, row: ROW }) : claimed;
  if (state === "claimed") return staged;
  const items = flavour === "demo" ? [MOCK, LINK] : flavour === "module" ? [DECK, CLOCK] : [DECK];
  const choosing: Machine =
    flavour === "guest"
      ? { ...staged, state: "choosing" }
      : run(staged, { e: "listed", now: T, ids: items.map((i) => (i as { ref: string }).ref) });
  if (state === "choosing") return choosing;
  const approved = run(
    choosing,
    flavour === "guest" ? { e: "approve", now: T, items: [], staged: [ROW.id] } : { e: "approve", now: T, items },
  );
  if (state === "approved") return approved;
  if (state === "opening") return run(approved, { e: "launched", now: T, mode: "protocol" });
  if (state === "open") return run(approved, { e: "fetched", now: T });
  if (state === "ended") return run(approved, { e: "end", now: T, by: "phone" });
  return { ...approved, state: "closed" };
}

const SHOWN = { item: "i1", page: 1, present: false };

/** The event a command sends, and for `link.opened` the ask it answers when the state can hold one. */
function send(name: CommandName, m: Machine, flavour: Flavour): { from: Machine; event: Event } {
  const now = LATER;
  const items = m.session?.items;
  const same = items ? [DECK] : [MOCK];
  const events: Record<Exclude<CommandName, "link.opened">, Event> = {
    claim: { ...claimOf(flavour), now: T } as Event,
    match: { e: "match", now, choice: "12" },
    list: { e: "listed", now, ids: [(DECK as { ref: string }).ref] },
    approve: { e: "approve", now, items: items ? same : [DECK] },
    add: { e: "add", now, items: [CLOCK] },
    remove: { e: "remove", now, items: ["i1"], undo: true },
    "stage.add": { e: "stage.add", now, row: { ...ROW, id: "g2" } },
    control: { e: "control", now, from: "phone", seq: now, shown: SHOWN },
    module: { e: "module", now, item: "i2", seq: now, changed: true, by: "phone" },
    "link.open": { e: "link.open", now, item: "i2" },
    length: { e: "length", now, seconds: 1800 },
    cancel: { e: "cancel", now },
    "end.phone": { e: "end", now, by: "phone" },
    "code.next": { e: "code.next", now, value: "CCCCCC" },
    launched: { e: "launched", now, mode: "protocol" },
    "window.closed": { e: "closed", now },
    "shown.report": { e: "control", now, from: "screen", seq: now, shown: SHOWN, base: m.v },
    seen: { e: "seen", now, base: m.v },
    "link.relaunch": { e: "fallback", now, mode: "protocol", item: null, maxMints: 5 },
    "link.fallback": { e: "fallback", now, mode: "download", item: null, maxMints: 5 },
    restart: { e: "restart", now },
    "end.screen": { e: "end", now, by: "screen" },
  };
  if (name !== "link.opened") return { from: m, event: events[name] };
  const asked = transition(m, events["link.open"], CFG);
  const from = asked.ok ? asked.next : m;
  return { from, event: { e: "link.opened", now, n: from.session?.linkOpen?.n ?? 1, opened: true } };
}

// The phone's ended view says to close the file by it, whenever the launch was told.
it.each<[string, Event[]]>([
  ["approved", []],
  ["opening", [{ e: "launched", now: T, mode: "view" }]],
  ["open", [{ e: "fetched", now: T }]],
])("a launch of PowerPoint told in %s is still known once the session has ended", (state, before) => {
  const from = run(at("approved", "owner"), ...before);
  expect(from.state).toBe(state);
  const ended = run(from, { e: "launched", now: T, mode: "protocol" }, { e: "end", now: T, by: "screen" });
  expect([ended.state, ended.pairing?.launched]).toEqual(["ended", true]);
});

const said = (m: Machine, ev: Event) => {
  const step = transition(m, ev, CFG);
  return step.ok ? "taken" : step.error;
};
const present = (staged: string[], items: ItemDraft[] = []): Event => ({ e: "approve", now: T, items, staged });

// Break: a guest's phone steers or presents before the claim it came by is confirmed.
it("DROP-06 a guest whose pick is still open presents and steers nothing", () => {
  const open = (m: Machine): Machine => ({ ...m, pairing: m.pairing && { ...m.pairing, confirmed: false } });
  const m = at("approved", "guest");
  expect(said(open(m), send("control", m, "guest").event)).toBe("wrong_state");
  expect(said(open(at("claimed", "guest")), present([ROW.id]))).toBe("wrong_state");
});

// Break: a guest's approval takes an id from a library, an id that is not in its own rows, or a file not all there.
it("DROP-06 a guest presents the ready files it added, and nothing else", () => {
  const m = run(at("claimed", "guest"), {
    e: "stage.add",
    now: T,
    row: { ...ROW, id: "g2", ref: "g/2", ready: false },
  });
  expect(said(m, present([], [DECK]))).toBe("file_not_found");
  expect(said(m, present([ROW.id], [DECK]))).toBe("file_not_found");
  expect(said(m, present(["g9"]))).toBe("file_not_found");
  expect(said(m, present(["g2"]))).toBe("wrong_state");
  expect(said(m, present([ROW.id]))).toBe("taken");
  expect(said(at("ended", "guest"), present([ROW.id]))).toBe("session_ended");
});

// Break: a file fills the screen before anyone presses Present; or a PDF, which opens a window of its own, is told to stand on the page.
it("Open puts the first item on stage, if it stands there, and leaves it to a Present: a guest's as a member's", () => {
  const first = (m: Machine) => [m.session?.shown, m.session?.phoneV === m.v];
  const shown = { item: "i1", page: 1, present: false };
  expect(first(at("approved", "owner"))).toEqual([shown, true]);
  const photo = run(at("waiting", "guest"), claimOf("guest"), {
    e: "stage.add",
    now: T,
    row: { ...ROW, name: "p.jpg", type: "jpg" },
  });
  expect(first(run(photo, present([ROW.id])))).toEqual([shown, true]);
  expect(at("approved", "guest").session?.shown ?? null, "a PDF").toBeNull();
});

// Break: what a conversion says before Present is lost, goes to the big screen, or is not the item's afterwards.
it("DROP-17 an added file keeps its conversion's news, told to its phone alone, and hands it to the item", () => {
  const told = (m: Machine, ev: Event) => {
    const step = transition(m, ev, CFG);
    if (!step.ok) throw new Error(step.error);
    return {
      m: step.next,
      row: step.next.pairing?.staged[0],
      pushed: step.effects.map((e) => e.fx === "push" && e.to),
    };
  };
  const [ref, now] = [ROW.ref, T];
  const derived = { slides: true, pdf: true, pages: 3, motion: false };
  const extra = { notes: false, fontsMissing: ["A"] };
  const added = at("claimed", "guest");
  const held = told(added, { e: "derivedHeld", now, ref, held: "day" });
  expect([held.row?.held, held.pushed]).toEqual(["day", ["phone"]]);
  expect(run(held.m, present([ROW.id])).session?.items[0]).toMatchObject({ held: "day" });
  const again = told(held.m, { e: "derivedQueued", now, ref });
  expect([again.row, again.pushed]).toEqual([ROW, ["phone"]]);
  const ready = told(again.m, { e: "derivedReady", now, ref, derived, extra });
  expect([ready.row, ready.pushed]).toEqual([{ ...ROW, derived, extra }, ["phone"]]);
  expect(told(ready.m, { e: "derivedReady", now, ref: "g/9", derived, extra }).pushed, "another's file").toEqual([]);
  const { session } = run(ready.m, present([ROW.id]));
  expect([session?.items[0], session?.extra]).toMatchObject([{ id: "i1", derived }, { i1: extra }]);
  // Added while the session runs: the same, beside the item that is there.
  const late = { ...ROW, id: "g2", ref: "g/2" };
  const waits = run(at("open", "guest"), { e: "stage.add", now, row: late });
  const news = told(waits, { e: "derivedReady", now, ref: late.ref, derived, extra });
  expect([news.m.pairing?.staged, news.pushed]).toEqual([[ROW, { ...late, derived, extra }], ["phone"]]);
  const more = run(news.m, { e: "add", now, items: [], staged: [late.id] }).session;
  expect([more?.items[1], more?.extra?.i2]).toMatchObject([{ id: "i2", derived }, extra]);
});

describe("the state table", () => {
  it.each(COMMAND_NAMES)("%s is taken in the states the table names and refused with its code elsewhere", (name) => {
    const command = COMMANDS[name];
    const flavour = FLAVOUR[name] ?? "owner";
    const got = SESSION_STATES.map((state) => {
      const { from, event } = send(name, at(state, flavour), flavour);
      const step = transition(from, event, CFG);
      return [state, step.ok ? "taken" : step.error];
    });
    const told = SESSION_STATES.map((state) => [
      state,
      command.in.includes(state) ? "taken" : (command.refusedIn?.[state] ?? command.refused),
    ]);
    expect(got).toEqual(told);
  });
});

// ---- Version 1 ------------------------------------------------------------------------------------------------------
type Schema = {
  type?: string;
  const?: unknown;
  enum?: unknown[];
  properties?: Record<string, Schema>;
  required?: string[];
  items?: Schema;
  pattern?: string;
  maxItems?: number;
  minItems?: number;
  maxLength?: number;
  minLength?: number;
  maximum?: number;
  minimum?: number;
  anyOf?: Schema[];
  oneOf?: Schema[];
  /** Set by `.meta()` on a field on its way out. */
  leaving?: boolean;
};

const jsonSchema = (schema: z.ZodType) => z.toJSONSchema(schema, { io: "input", unrepresentable: "any" }) as Schema;

/** The exported shapes with fields of their own, by their JSON: of two alike, the first name. */
const NAMED = new Map<string, string>();
for (const [name, value] of Object.entries(contract).sort(([a], [b]) => (a < b ? -1 : 1))) {
  if (!(value instanceof z.ZodType)) continue;
  const s = jsonSchema(value);
  const key = JSON.stringify({ ...s, $schema: undefined });
  if ((s.properties || s.anyOf || s.oneOf) && !NAMED.has(key)) NAMED.set(key, name);
}

const BOUNDS = ["pattern", "maxItems", "minItems", "maxLength", "minLength", "maximum", "minimum"] as const;

/** A schema as flat facts, one per path, type, value, bound and required field; a named shape is noted in `shapes`. */
function walk(s: Schema, at: string, out: Set<string>, shapes: Shapes): void {
  const name = NAMED.get(JSON.stringify({ ...s, $schema: undefined }));
  if (!name) {
    parts(s, at, out, shapes);
    return;
  }
  out.add(`${at} = @${name}`);
  if (shapes[name]) return;
  const own = new Set<string>();
  parts(s, "", own, shapes);
  shapes[name] = [...own].sort();
}
function parts(s: Schema, at: string, out: Set<string>, shapes: Shapes): void {
  for (const branch of [...(s.anyOf ?? []), ...(s.oneOf ?? [])]) walk(branch, at, out, shapes);
  if (s.type) out.add(`${at} : ${s.type}`);
  if (s.leaving) out.add(`${at} leaving`);
  for (const bound of BOUNDS) {
    const value = s[bound];
    // z.int() states the safe integers, which bound nothing.
    if (value !== undefined && Math.abs(Number(value)) !== Number.MAX_SAFE_INTEGER)
      out.add(`${at} bound ${bound} ${value}`);
  }
  for (const value of s.enum ?? (s.const === undefined ? [] : [s.const])) out.add(`${at} = ${String(value)}`);
  for (const [name, field] of Object.entries(s.properties ?? {})) walk(field, `${at}.${name}`, out, shapes);
  for (const name of s.required ?? []) out.add(`${at}.${name} required`);
  if (s.items) walk(s.items, `${at}[]`, out, shapes);
}

type Shapes = Record<string, string[]>;
interface Snapshot {
  frozen: boolean;
  shapes: Shapes;
  facts: string[];
}

/** The facts with every named shape written out where it stands. */
function full(s: Pick<Snapshot, "shapes" | "facts">): string[] {
  const out = new Set<string>();
  const add = (fact: string, at: string): void => {
    const [, path, name] = /^(.*) = @(\w+)$/.exec(fact) ?? [];
    if (name === undefined) out.add(at + fact);
    else for (const inner of s.shapes[name] as string[]) add(inner, at + path);
  };
  for (const fact of s.facts) add(fact, "");
  return [...out].sort();
}

/** Every entry, frame and state of today. A request is under ` send`, so its rules can differ from an answer's. */
function facts(): Omit<Snapshot, "frozen"> {
  const out = new Set<string>();
  const shapes: Shapes = {};
  const schemaFacts = (schema: z.ZodType, at: string) => walk(jsonSchema(schema), at, out, shapes);
  for (const e of ENTRIES) {
    const key = `${e.methods.join(",")} ${e.path}`;
    out.add(`${key} | entry`);
    out.add(`${key} | status ${e.status}`);
    out.add(`${key} | access ${e.access}`);
    out.add(`${key} | duplicate ${e.duplicate}`);
    for (const code of e.errors) out.add(`${key} | error ${code}`);
    for (const code of e.leaving ?? []) out.add(`${key} | leaving ${code}`);
    if (e.body) schemaFacts(e.body, `${key} | send body`);
    if (e.query) schemaFacts(e.query, `${key} | send query`);
    for (const [status, answer] of Object.entries(e.answers)) {
      if (isRaw(answer)) out.add(`${key} | ${status} ${answer.kind}`);
      else schemaFacts(answer, `${key} | ${status}`);
    }
  }
  schemaFacts(screenFrameIn, "frame screen | send");
  schemaFacts(phoneFrameIn, "frame phone | send");
  schemaFacts(screenFrameOut, "frame screen | get");
  schemaFacts(phoneFrameOut, "frame phone | get");
  for (const state of Object.keys(STATES)) out.add(`state ${state}`);
  for (const [code, { status }] of Object.entries({ ...ERRORS, ...APP_ERRORS }))
    out.add(`code ${code} | status ${status}`);
  for (const [name, c] of Object.entries(COMMANDS)) for (const state of c.in) out.add(`command ${name} in ${state}`);
  const sorted = Object.fromEntries(Object.entries(shapes).sort(([a], [b]) => (a < b ? -1 : 1)));
  return { shapes: sorted, facts: [...out].sort() };
}

const SNAPSHOT = "test/fixtures/contract-v1.json";

/** `path`, kind and value of a request's bound. */
const bound = (fact: string) =>
  /^(.*\| send.*) bound (\w+) (.*)$/.exec(fact)?.slice(1) as [string, string, string] | undefined;

/** What today's contract breaks of `old`. */
function breaks(old: readonly string[], now: readonly string[]): string[] {
  const has = new Set(now);
  const had = new Set(old);
  const keyOf = (fact: string) => fact.split(" | ")[0] as string;
  const known = new Set(old.map(keyOf));
  const leaving = new Set(old.filter((f) => f.endsWith("| status leaving")).map(keyOf));
  const dropped = old.flatMap((f) => (f.includes("| leaving ") ? [f.replace("| leaving ", "| error ")] : []));
  const codes = new Set(now.filter((f) => f.startsWith("code ")).map(keyOf));
  // A marked field goes with everything under it; a marked state with its commands and its place in `state`.
  const fields = old.flatMap((f) => (/ leaving$/.test(f) && !/\| (status )?leaving$/.test(f) ? [f.slice(0, -8)] : []));
  const states = old.flatMap((f) => /^state (\S+) \| leaving$/.exec(f)?.slice(1) ?? []);
  const released = (f: string) =>
    fields.some((at) => [" ", ".", "["].some((next) => f.startsWith(at + next))) ||
    states.some(
      (s) => f === `state ${s}` || (f.startsWith("command ") && f.endsWith(` in ${s}`)) || f.endsWith(`.state = ${s}`),
    );
  // May go: a status on its way, a mark, a bound (looser), a request field no longer required, a code with its table row.
  const free = (f: string) =>
    released(f) ||
    /\| status (used|offered)$|\| leaving |\| send\b.* (required|bound .*)$/.test(f) ||
    dropped.includes(f) ||
    (f.startsWith("code ") && !codes.has(keyOf(f)));
  const gone = old.filter((f) => !has.has(f) && !leaving.has(keyOf(f)) && !free(f));
  const added = now.filter((f) => !had.has(f) && known.has(keyOf(f)));
  const demanded = added.filter((f) => /\| send\b.* required$/.test(f));
  // A field that was answered in one type and now may also be another.
  const typed = new Set(old.filter((f) => f.includes(" : ")).map((f) => f.split(" : ")[0]));
  const widened = added.filter((f) => !f.includes("| send") && f.includes(" : ") && typed.has(f.split(" : ")[0]));
  // A bound on a request field version 1 has: new, or tighter than every one it had.
  const limits = old.map(bound).filter((b) => b !== undefined);
  const tighter = added.filter((f) => {
    const [at, kind, value] = bound(f) ?? [];
    if (!at || !kind || !typed.has(at)) return false;
    const before = limits.filter(([p, k]) => p === at && k === kind).map(([, , v]) => v);
    if (kind === "pattern") return true;
    return !before.some((v) => (kind.startsWith("max") ? Number(value) >= Number(v) : Number(value) <= Number(v)));
  });
  return [
    ...gone.map((f) => `gone: ${f}`),
    ...demanded.map((f) => `newly required: ${f}`),
    ...widened.map((f) => `new type: ${f}`),
    ...tighter.map((f) => `tighter: ${f}`),
  ];
}

/** A frozen snapshot with today's `leaving` marks added, and nothing else changed. */
function marked(old: Snapshot, today: Snapshot): Snapshot {
  const marks = today.facts.filter((f) => / leaving$|\| leaving /.test(f));
  const keys = new Set(marks.filter((f) => f.endsWith("| status leaving")).map((f) => f.split(" | ")[0]));
  const kept = old.facts.filter((f) => !(keys.has(f.split(" | ")[0]) && /\| status (used|offered)$/.test(f)));
  return { ...old, facts: [...new Set([...kept, ...marks])].sort() };
}

it("an entry names the wrangler bindings that count it, with their numbers, and states none in words", () => {
  const config = String(readFileSync("wrangler.jsonc", "utf8"));
  const real = new Map<string, number[]>();
  for (const [, name, limit, period] of config.matchAll(/"name": "(RL_\w+)"[^\n]*"limit": (\d+), "period": (\d+)/g)) {
    real.set(name as string, [...(real.get(name as string) ?? []), (Number(limit) * 60) / Number(period)]);
  }
  expect(real.size).toBeGreaterThan(20);
  const wrong = ENTRIES.flatMap((e) => [
    ...Object.entries(e.rates ?? {})
      .filter(([name, n]) => !real.get(name)?.every((v) => v === n))
      .map(([name, n]) => `${e.path}: ${name} ${n}, wrangler ${real.get(name)}`),
    ...(/a minute/.test(e.limits) ? [`${e.path}: a per-minute number in words`] : []),
  ]);
  expect(wrong).toEqual([]);
});

describe("version 1", () => {
  it("is only added to", () => {
    const today = facts();
    const old = JSON.parse(String(readFileSync(SNAPSHOT, "utf8"))) as Snapshot;
    if (process.env.WRITE_CONTRACT) {
      const next = old.frozen ? marked(old, { frozen: true, ...today }) : { frozen: false, ...today };
      writeFileSync(SNAPSHOT, `${JSON.stringify(next, null, 2)}\n`);
      // One layout, the formatter's, so a rewrite changes only what changed.
      execFileSync("node_modules/.bin/biome", ["format", "--write", SNAPSHOT]);
      return;
    }
    expect(breaks(full(old), full(today))).toEqual([]);
  });
});
