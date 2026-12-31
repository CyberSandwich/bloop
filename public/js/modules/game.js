// What bloop does for every module, on the server and in a page without a session alike: it reads the file, wakes a
// stored game, judges an act, keeps the steps back and holds the limits. Pure. A module that throws is a module that
// said no; it never takes its surroundings with it.
/** @import {AnyRules, Env, Game, Tally, Who} from "./contract.js" */
import { KIB } from "../shared/units.js";

const STATE = 8 * KIB;
/**
 * What a module may name in its `limits` at most, and the bytes of a file and of all steps back together. A setup is held
 * to `state` too, so that a file has room for a setup and a saved game, both at their largest.
 */
export const CAPS = { state: STATE, act: KIB, undo: 20, file: 2 * STATE + KIB, past: 64 * KIB };
/** The module file's own format, beside each module's version. */
const FORMAT = 1;

const encoder = new TextEncoder();
/** @param {string} text */
const bytes = (text) => encoder.encode(text).length;
/** The bytes a value takes as JSON; Infinity for what JSON cannot hold. @param {unknown} value */
const size = (value) => {
  const text = attempt(() => JSON.stringify(value));
  return typeof text === "string" ? bytes(text) : Infinity;
};

/** What `ask` answers, or null when it throws. @template T @param {() => T} ask @returns {T | null} */
function attempt(ask) {
  try {
    return ask() ?? null;
  } catch {
    return null;
  }
}

/** @param {AnyRules} rules */
const maxState = (rules) => Math.min(rules.limits.state, CAPS.state);
/** @param {AnyRules} rules @param {unknown} state */
const fits = (rules, state) => state !== null && size(state) <= maxState(rules);

/** Whether this build can read what `version` wrote. @param {AnyRules} rules @param {unknown} version @returns {version is number} */
const known = (rules, version) =>
  typeof version === "number" && Number.isInteger(version) && version >= 1 && version <= rules.version;

/** For a start that only shows whether it fits. @type {Env} */
const TRYING = { now: 0, rand: 0, who: { role: "owner", seat: 0 } };

/** @param {AnyRules} rules @param {unknown} raw @param {number} from */
function setupOf(rules, raw, from) {
  const setup = attempt(() => rules.setup(raw, from));
  return size(setup) <= CAPS.state ? setup : null;
}

/** @param {AnyRules} rules @param {unknown} setup @param {Env} env */
function started(rules, setup, env) {
  const state = attempt(() => rules.start(setup, env));
  return fits(rules, state) ? state : null;
}

/** @param {AnyRules} rules @param {unknown} raw @param {number} from */
function loaded(rules, raw, from) {
  const state = attempt(() => rules.load(raw, from));
  return fits(rules, state) ? state : null;
}

/**
 * A module file's text as a module and what it holds, or null: junk, too big, an unknown module, a newer version, a
 * setup no game can start from, or a saved game that cannot be read. Null is a refusal and the file stays as it is:
 * opened as an empty game, the next Save would write over the old one.
 * @param {string} text
 * @param {Readonly<Record<string, AnyRules>>} table RULES, or the one module a page loaded
 * @returns {{ module: string, version: number, setup: unknown, saved: unknown } | null} `version` is this build's; `saved` is null for a new game
 */
export function readFile(text, table) {
  if (bytes(text) > CAPS.file) return null;
  const file = /** @type {Record<string, unknown> | null} */ (attempt(() => JSON.parse(text)));
  if (file?.bloop !== FORMAT || typeof file.module !== "string" || !Object.hasOwn(table, file.module)) return null;
  const rules = /** @type {AnyRules} */ (table[file.module]);
  const from = file.version;
  if (!known(rules, from)) return null;
  const setup = setupOf(rules, file.setup, from);
  // Asked at the upload, so that it is not first found out in front of the room.
  if (setup === null || started(rules, setup, TRYING) === null) return null;
  const saved = file.saved ?? null;
  const state = saved === null ? null : loaded(rules, saved, from);
  if (saved !== null && state === null) return null;
  return { module: file.module, version: rules.version, setup, saved: state };
}

/** The text of a module's file: a new one without `game`, else what Save writes; null when it would be too big. @param {AnyRules} rules @param {unknown} setup @param {{game: Game, env: Env}} [kept] */
export function writeFile(rules, setup, kept) {
  const saved = kept ? still(rules, kept.game.state, kept.env) : null;
  if (size(setup) > CAPS.state || (kept && !fits(rules, saved))) return null;
  const text = JSON.stringify({ bloop: FORMAT, module: rules.id, version: rules.version, setup, saved });
  return bytes(text) <= CAPS.file ? text : null;
}

/** The state as it can lie still. @param {AnyRules} rules @param {unknown} state @param {Env} env */
const still = (rules, state, env) => attempt(() => (rules.save ? rules.save(state, env) : state));

/** A game begun from what `readFile` answered; null when the module cannot start. @param {AnyRules} rules @param {{setup: unknown, saved: unknown}} file @param {Env} env @returns {Game | null} */
export function begin(rules, { setup, saved }, env) {
  const state = saved ?? started(rules, setup, env);
  return size(setup) <= CAPS.state && fits(rules, state) ? { version: rules.version, setup, state, past: [] } : null;
}

/**
 * A stored game after a sleep or a new release; null when it cannot be read, and then this module alone starts again.
 * The steps back do not outlive a change of version.
 * @param {AnyRules} rules @param {unknown} stored @returns {Game | null}
 */
export function wake(rules, stored) {
  const { version, setup: rawSetup, state: rawState, past } = /** @type {Partial<Game>} */ (stored ?? {});
  if (!known(rules, version)) return null;
  const setup = setupOf(rules, rawSetup, version);
  const state = loaded(rules, rawState, version);
  if (setup === null || state === null) return null;
  return {
    version: rules.version,
    setup,
    state,
    past: version === rules.version && Array.isArray(past) ? past : [],
  };
}

/** @param {unknown} a @param {unknown} b */
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

/**
 * `game` with `state` in place, the one before it kept as a step back; `game` itself when nothing changed. A pause is no
 * step: lying still, the game before it and after it are one, and an Undo to it would seem to do nothing.
 * @param {AnyRules} rules @param {Game} game @param {unknown} state @param {Env} env @returns {Game | null}
 */
function next(rules, game, state, env) {
  if (!fits(rules, state)) return null;
  if (same(state, game.state)) return game;
  const steps = Math.min(rules.limits.undo, CAPS.undo);
  const before = steps > 0 ? still(rules, game.state, env) : null;
  if (before !== null && same(before, still(rules, state, env))) return { ...game, state };
  const past = before === null ? [] : [...game.past, before].slice(-steps);
  while (size(past) > CAPS.past) past.shift();
  return { ...game, state, past };
}

/** The owner, or a seat the module has. @param {AnyRules} rules @param {Who} who */
const mayAct = (rules, { role, seat }) =>
  role === "owner" || (role === "player" && Number.isInteger(seat) && seat >= 0 && seat < (rules.seats?.max ?? 0));

/**
 * One act off the wire. null: not taken. The same `game` again: taken, and nothing changed, so nothing is stored and
 * nobody else is told. Whoever sent it is answered the state either way (view.d.ts, `Io.act`).
 * @param {AnyRules} rules @param {Game} game @param {unknown} raw @param {Env} env @returns {Game | null}
 */
export function act(rules, game, raw, env) {
  if (!mayAct(rules, env.who) || size(raw) > Math.min(rules.limits.act, CAPS.act)) return null;
  const read = attempt(() => rules.act(raw));
  if (read === null) return null;
  const state = attempt(() => rules.apply(game.state, read, env));
  return next(rules, game, state, env);
}

/** One step back; null when there is none. The owner's alone: the caller asks who it is. @param {AnyRules} rules @param {Game} game @returns {Game | null} */
export function undo(rules, game) {
  if (game.past.length === 0) return null;
  const state = loaded(rules, game.past.at(-1), rules.version);
  return state === null ? null : { ...game, state, past: game.past.slice(0, -1) };
}

/** From the start again, itself a step that can be undone. The owner's alone. @param {AnyRules} rules @param {Game} game @param {Env} env */
export const reset = (rules, game, env) => {
  const state = rules.reset ? attempt(() => rules.reset?.(game.state, env)) : started(rules, game.setup, env);
  return next(rules, game, state, env);
};

/**
 * The game with the audience's answers counted in: no step back. The same `game` when nothing changed.
 * @param {AnyRules} rules @param {Game} game @param {Tally} tally @returns {Game}
 */
export function counted(rules, game, tally) {
  const state = attempt(() => rules.counted?.(game.state, tally));
  return fits(rules, state) && !same(state, game.state) ? { ...game, state } : game;
}

/** What `who` may see of the game; null when the module cannot say. @param {AnyRules} rules @param {Game} game @param {Who} who */
export const seen = (rules, game, who) => attempt(() => (rules.see ? rules.see(game.state, who) : game.state));
