// The one trial every module goes through, as a function that answers what is wrong. It drives the rules through bloop's
// own game.js with the module's examples and presets.
import { isDeepStrictEqual } from "node:util";
import type { AnyRules, Env, Game, Who } from "../../public/js/modules/contract.d.ts";
import { begin, CAPS, readFile, wake, writeFile } from "../../public/js/modules/game.js";
import { readClock } from "../../public/js/modules/kit/clock.js";
import { HOUR_MS } from "../../public/js/shared/units.js";

/** A module's `<id>.json` in test/modules/examples/. An entry is never changed once its version has been live. */
export type Examples = {
  /** At least one of each version there ever was: whole files, as they lie in a library. `saved` null: a new game. */
  files: { bloop: 1; module: string; version: number; setup: unknown; saved: unknown }[];
  /** At least one of each version: states as the server stored them, in the middle of a game. */
  states: { version: number; setup: unknown; state: unknown }[];
};

const T0 = 1_000_000;

/** Equal as JSON, whatever the order of their keys. */
const same = (a: unknown, b: unknown) =>
  isDeepStrictEqual(...([a, b].map((v) => JSON.parse(JSON.stringify(v ?? null))) as [unknown, unknown]));
const must = (ok: boolean, fault: string) => {
  if (!ok) throw new Error(fault);
};
function frozen<T>(value: T): T {
  if (value && typeof value === "object") {
    for (const part of Object.values(value)) frozen(part);
    Object.freeze(value);
  }
  return value;
}

/** Whether a clock of the kit runs anywhere in a value. */
const runs = (value: unknown): boolean => {
  if (!value || typeof value !== "object") return false;
  const { left } = value as { left?: unknown };
  const clock = Array.isArray(left) ? readClock(value, left.length) : null;
  return (clock !== null && clock.on !== null) || Object.values(value).some(runs);
};

/** What is wrong with a module, a line each; an empty list means it holds. `presets`: those of its line in index.js. */
export function faults(
  rules: AnyRules,
  examples: Examples,
  presets: { name: string; setup: unknown }[] = [],
): string[] {
  const out: string[] = [];
  const tried = (name: string, trial: () => void) => {
    try {
      trial();
    } catch (error) {
      out.push(`${name}: ${error instanceof Error ? error.message : error}`);
    }
  };
  const table = { [rules.id]: rules };
  const { version, limits } = rules;
  const env = (now: number): Env => {
    const who: Who = { role: "owner", seat: 0 };
    return frozen({ now, rand: 0.5, who, text: true });
  };
  const versions = Array.from({ length: version }, (_, i) => i + 1);

  /** Save, and what it wrote lies still: opened an hour later and saved again, it is the same game. */
  const saves = (game: Game, now: number) => {
    const text = writeFile(rules, game.setup, { game, env: env(now) });
    const read = text === null ? null : readFile(text, table);
    if (!text || !read?.saved) throw new Error("what Save writes is not read again");
    const { saved } = JSON.parse(text);
    must(!runs(saved), "a clock runs on in the saved game: `save` has to stop it");
    const later = env(now + HOUR_MS);
    const opened = begin(rules, read, later);
    const again = opened && writeFile(rules, opened.setup, { game: opened, env: later });
    must(!!again && same(JSON.parse(again).saved, saved), "a saved game changes while it lies there");
  };

  tried("limits", () => {
    for (const name of ["state", "act", "undo"] as const) {
      const limit = limits[name];
      must(Number.isInteger(limit) && limit >= 0 && limit <= CAPS[name], `${name} ${limit}, the cap is ${CAPS[name]}`);
    }
  });

  tried("examples", () => {
    const missing = (list: { version: number }[]) => versions.filter((v) => !list.some((e) => e.version === v));
    must(!missing(examples.files.filter((f) => f.saved)).length, "a file with a saved game of each version is needed");
    must(!missing(examples.states).length, "a stored state of each version is needed");
  });
  examples.files.forEach((file, i) => {
    tried(`file ${i} (version ${file.version})`, () => {
      const read = readFile(JSON.stringify(file), table);
      if (!read) throw new Error("is not read");
      must(!file.saved || read.saved !== null, "its saved game is lost");
      const game = begin(rules, read, env(T0));
      if (!game) throw new Error("does not start");
      saves(game, T0);
      must(readFile(JSON.stringify({ ...file, version: version + 1 }), table) === null, "a newer version is taken");
      must(
        readFile(JSON.stringify({ ...file, saved: { junk: 1 } }), table) === null,
        "a broken game opens as a new one",
      );
    });
  });
  examples.states.forEach((stored, i) => {
    tried(`state ${i} (version ${stored.version})`, () => must(!!wake(rules, { ...stored, past: [] }), "is not read"));
  });

  for (const { name, setup } of presets) {
    tried(`preset ${name}`, () => {
      const text = writeFile(rules, rules.setup(setup, version));
      const read = text === null ? null : readFile(text, table);
      must(!!read && !!begin(rules, read, env(T0)), "does not start");
    });
  }
  return out;
}
