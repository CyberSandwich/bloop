// What a module's rules.js is. No page types here: the Worker imports the rules too. The page's half is view.d.ts.
// A module is a folder: rules.js, stage.js, remote.js, module.css, one line each in rules.js and index.js beside it. One
// with seats for people on their own phones adds player.js, and what a seat may do in seats.js, for the Worker alone. One
// that asks a whole audience adds audience.js instead.

/**
 * Who asks: the owner's phone, the Screen, or a seat of the module's own. Named by the core, never by the module.
 * An owner who has sat down acts as `player` with that seat; undo and reset stay the owner's. On one device without a
 * session whoever taps is the owner, on the big view too, and moves every side. An `audience` never acts: it answers what
 * `collect` asks, and all of it sees the same, so its seat is always 0.
 */
export type Who = { role: "owner" | "screen" | "player" | "audience"; seat: number };

/**
 * All a rule may know of the world, drawn by the core: the time in ms and a number from 0 up to 1. `text`: an audience
 * may be asked for words of its own now, and they may be shown; absent: not.
 */
export type Env = { now: number; rand: number; who: Who; text?: boolean };

/**
 * A question to the audience. The core takes one answer from each seat, the last one sent while it is `open`, and counts;
 * who answered what reaches no module. `round` is new for each vote. `options`: how many there are to choose from, one or,
 * with `many`, several; 0: a short text (shared/answer.js). `shown`: its result is out, so none on its way counts any more.
 */
export type Ask = { round: string; open: boolean; shown: boolean; options: number; many: boolean };
/** The answers of a round so far: how many people, and for each option or each word how many of them. */
export type Tally = { round: string; n: number; counts: number[]; words: [word: string, n: number][] };

/**
 * rules.js, pure: no page, clock, chance or network of its own. Setup, State and Act are plain JSON. A state is never
 * changed in place: `apply` answers a new one. Every `raw` comes from outside and may be anything.
 */
export interface Rules<Setup, State, Act> {
  id: string;
  /** Of setup, state and saved game; one more with each change of shape. What a newer version wrote is refused. */
  version: number;
  /** Bytes of a state and of an act, and steps back; game.js caps them (CAPS). */
  limits: { state: number; act: number; undo: number };
  /**
   * Absent: the owner alone acts. game.js refuses the Screen and any other seat before `apply` is asked.
   * With `player` seats the core acts too, as the owner, so `act` and `apply` take `{do}` of three: "go" (the sides are
   * filled: run the clock of a game begun before), "empty" (a side is free: stop the clock, drop what a player offered),
   * "pause" (the stage shows something else: stop the clock). Nothing to do: the same state; null: the game takes no more.
   */
  seats?: { max: number; role: "player" | "audience" };
  /** The settings version `from` wrote, as this version has them; null: not taken. At most CAPS.state bytes. */
  setup(raw: unknown, from: number): Setup | null;
  /** A running state or a saved game version `from` wrote; null: it cannot be read, and is never replaced by a new game. */
  load(raw: unknown, from: number): State | null;
  /** One act off the wire; null: not taken. */
  act(raw: unknown): Act | null;
  /** `apply` never sees the setup: what it needs of it goes into the state. A file whose start is too big is refused. */
  start(setup: Setup, env: Env): State;
  /** null: not allowed now. The same state again: nothing happened. */
  apply(state: State, act: Act, env: Env): State | null;
  /**
   * The game as it can lie still, its clock stopped, for `load` to read: what Save writes and Undo returns to. Absent:
   * the state. Undo so sets a clock in the state back and stops it: right for chess, wrong for a match clock, which is
   * why the first scoreboard has none.
   */
  save?(state: State, env: Env): unknown;
  /** What Reset makes of a running game, for one that holds what no setup does. Absent: a new start from the setup. */
  reset?(state: State, env: Env): State;
  /** What this person may see. Absent: all of it. */
  see?(state: State, who: Who): unknown;

  // For a module that asks an audience: `seats` of that role, `see`, `collect` and `counted`; `said` if it shows words.
  /** What the audience is asked now, or was asked last; null: nothing. */
  collect?(state: State): Ask | null;
  /**
   * The state with the core's count of a round in it, asked each time the count moved; it is no step back. Until the
   * owner shows a result, `see` tells nobody more of it than how many answered, the owner included (CROWD-10).
   */
  counted?(state: State, tally: Tally): unknown;
  /** The audience's own words that stand on the big screen now, for a report (CROWD-16). */
  said?(state: State): string[];
}

/** A table of modules cannot name each one's own types; the core hands a module only what it answered itself. */
// biome-ignore lint/suspicious/noExplicitAny: see above
export type AnyRules = Rules<any, any, any>;

/** A running module, stored as JSON under one key. `past`: earlier states as `save` keeps them, the latest last. */
export type Game = { version: number; setup: unknown; state: unknown; past: unknown[] };
