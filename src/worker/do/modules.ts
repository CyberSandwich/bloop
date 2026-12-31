// The running games (seam: modules), by item id, in whatever object holds them: begun from a file, moved one act at a
// time, stepped back, and read again after a sleep or a release. It knows no Screen, no pairing and no session: whoever
// holds it says who acts and when it is over. Each game lies under a key of its own, so nothing else that is written
// carries it.

import type { AnyRules, Env, Game, Tally, Who } from "../../../public/js/modules/contract.js";
import { act, begin, counted, readFile, reset, seen, undo, wake, writeFile } from "../../../public/js/modules/game.js";
import { type Clock, leftOf } from "../../../public/js/modules/kit/clock.js";
import { RULES } from "../../../public/js/modules/rules.js";
import type { GameView, ModuleCommand, SeatPlay } from "../../shared/protocol.ts";
import type { StageAsk } from "./crowd-seam.ts";
import type { RecordKv } from "./records.ts";
import { MODULE_KEYS, modulePurge } from "./schema.ts";

/** What a game starts from: the settings, and the game saved with them if there is one. */
export interface ModuleStart {
  setup: unknown;
  saved: unknown;
}

interface Held {
  module: string;
  game: Game;
  /** The last act that changed it, by who sent it: a repeat, or an older one that comes late, changes nothing. */
  seqs: Record<string, number>;
  /** When it last changed, each time later than before; absent: as it was begun. */
  changed?: number;
  /**
   * The audience's own words that have stood on the big screen, the latest last, for a report: hidden, undone or passed by,
   * a word stays here until the session ends (CROWD-16).
   */
  said?: string[];
}
/** As many as a report has room for; those that stand there now are kept however many they are. */
const SAID = 60;

export const OWNER: Who = { role: "owner", seat: 0 };
const senderOf = ({ role, seat }: Who): string => `${role}:${seat}`;
const rulesOf = (module: unknown): AnyRules | null =>
  typeof module === "string" && Object.hasOwn(RULES, module) ? (RULES[module] ?? null) : null;

/** The seats a module has for an audience; 0: none. `players`: each seat is one of the game's own sides. */
export function seatsOf(module: string): { seats: number; players: boolean } {
  const { max = 0, role } = rulesOf(module)?.seats ?? {};
  return { seats: max, players: role === "player" };
}

/** The audience's own words that the big screen shows of this game. */
const wordsOf = ({ module, game }: Held): string[] => rulesOf(module)?.said?.(game.state) ?? [];
const changedNow = ({ changed = 0 }: Held): number => Math.max(Date.now(), changed + 1);

/** The world as a module may know it, now. `text`: the audience may be asked for words of its own. */
const world = (who: Who, text = false): Env => ({
  now: Date.now(),
  rand: (crypto.getRandomValues(new Uint32Array(1))[0] ?? 0) / 2 ** 32,
  who,
  text,
});

export class ModuleHost {
  /** What was read from storage since this object woke: a chess game replays its moves once, not at each view. */
  private readonly read = new Map<string, Held>();

  constructor(private readonly kv: RecordKv) {}

  /** Begins the game of item `id`. One that cannot begin holds nothing, and its item is a card. */
  open(id: string, module: string, start: ModuleStart): void {
    const rules = rulesOf(module);
    const game = rules && begin(rules, start, world(OWNER));
    if (game) this.keep(id, { module, game, seqs: {} });
  }

  /** One act, Undo or Reset off the wire. @returns whether it changed the game; if not, nothing was written */
  take(id: string, { seq, do: step, act: raw }: Omit<ModuleCommand, "item">, who: Who, text = false): boolean {
    const held = this.held(id);
    const rules = rulesOf(held?.module);
    if (!held || !rules || seq <= (held.seqs[senderOf(who)] ?? 0)) return false;
    const { game } = held;
    if (step !== "act" && who.role !== "owner") return false;
    const next =
      step === "act"
        ? act(rules, game, raw, world(who, text))
        : step === "undo"
          ? undo(rules, game)
          : reset(rules, game, world(who));
    if (!next || next === game) return false;
    this.keep(id, { ...held, game: next, changed: changedNow(held), seqs: { ...held.seqs, [senderOf(who)]: seq } });
    return true;
  }

  /**
   * For a game nobody looks after from outside (duel.ts): its clock runs, or stands since a seat is free. @returns
   * whether it still takes an act: one that is over takes none
   */
  clock(id: string, on: boolean): boolean {
    const held = this.held(id);
    const rules = rulesOf(held?.module);
    const next = held && rules && act(rules, held.game, { do: on ? "go" : "empty" }, world(OWNER));
    if (next && next !== held.game) this.keep(id, { ...held, game: next });
    return !!next;
  }

  /** What `who` may see of the game; null when none runs. */
  view(id: string, who: Who): GameView | null {
    const held = this.held(id);
    const rules = rulesOf(held?.module);
    if (!held || !rules) return null;
    const { game, seqs } = held;
    return {
      item: id,
      version: game.version,
      state: seen(rules, game, who) as object | null,
      undo: game.past.length > 0,
      seq: seqs[senderOf(who)] ?? 0,
      ...(held.said?.length ? { said: true as const } : {}),
    };
  }

  /** What the module asks its audience, as they may see it; null: nothing, or it asks none. */
  asked(id: string): StageAsk | null {
    const held = this.held(id);
    const rules = rulesOf(held?.module);
    const ask = held && rules?.collect?.(held.game.state);
    if (!held || !rules || !ask) return null;
    const state = seen(rules, held.game, { role: "audience", seat: 0 }) as object | null;
    return { ...ask, item: id, module: held.module, version: held.game.version, state };
  }

  /** The audience's answers, counted into the game. @returns whether that changed it */
  count(id: string, tally: Tally): boolean {
    const held = this.held(id);
    const rules = rulesOf(held?.module);
    const game = held && rules && counted(rules, held.game, tally);
    if (!held || !game || game === held.game) return false;
    this.keep(id, { ...held, game, changed: changedNow(held) });
    return true;
  }

  /**
   * The question on the big screen as the room reads it there, for a report; null: this module asks none, or none stands
   * there. A module with `collect` shows the Screen its question as `text` and its answers to choose from as `options`.
   */
  question(id: string): string | null {
    const held = this.held(id);
    const rules = rulesOf(held?.module);
    if (!held || !rules?.collect) return null;
    const { text, options } = (seen(rules, held.game, { role: "screen", seat: 0 }) ?? {}) as Record<string, unknown>;
    if (typeof text !== "string") return null;
    const answers = Array.isArray(options) && options.length ? ` Answers: ${options.join(" / ")}` : "";
    return `The question: ${text}${answers}`;
  }

  /** The words of the audience in this item: `now` on the big screen if the item is, and those that stood there before. */
  said(id: string): { now: string[]; before: string[] } {
    const held = this.held(id);
    const now = held ? wordsOf(held) : [];
    return { now, before: (held?.said ?? []).filter((word) => !now.includes(word)) };
  }

  /** The same for a player's phone: not its title, a name the owner gave, nor whether there is a step back, the owner's. */
  seat(id: string, seat: number): SeatPlay["game"] {
    const seen = this.view(id, { role: "player", seat });
    if (!seen) return null;
    const { item, version, state, seq } = seen;
    return { item, module: this.module(id) ?? "", version, state, seq };
  }

  /** Which module runs as item `id`; null: none. */
  module(id: string): string | null {
    return this.held(id)?.module ?? null;
  }

  /** The text Save writes into the owner's file; null when none runs or it would be too big. */
  file(id: string): string | null {
    const held = this.held(id);
    const rules = rulesOf(held?.module);
    return held && rules ? writeFile(rules, held.game.setup, { game: held.game, env: world(OWNER) }) : null;
  }

  /** When the game last changed; undefined: not since it was begun. */
  changed(id: string): number | undefined {
    return this.held(id)?.changed;
  }

  /**
   * Whether a clock runs in the game (kit/clock.js, the state's `clock`): a timer or a side's until its time is over, a
   * stopwatch until it is stopped.
   */
  runs(id: string, now: number): boolean {
    const { clock, face } = (this.held(id)?.game.state ?? {}) as { clock?: Clock | null; face?: string };
    if (!clock || clock.on === null) return false;
    return face === "stopwatch" || leftOf(clock, clock.on, now) > 0;
  }

  /** Every game is over: item ids repeat, so the next session's item would find it. */
  purge(): void {
    this.read.clear();
    modulePurge(this.kv);
  }

  private keep(id: string, next: Held): void {
    const words = wordsOf(next);
    const before = (next.said ?? []).filter((word) => !words.includes(word));
    const held = words.length ? { ...next, said: [...before, ...words].slice(-Math.max(SAID, words.length)) } : next;
    this.read.set(id, held);
    this.kv.put(MODULE_KEYS + id, held);
  }

  /** The game as stored, read once by this build's rules; one it cannot read starts again, and it alone. */
  private held(id: string): Held | null {
    const known = this.read.get(id);
    if (known) return known;
    const stored = this.kv.get<Partial<Held>>(MODULE_KEYS + id);
    const rules = rulesOf(stored?.module);
    if (!stored || !rules) return null;
    const module = rules.id;
    const woken = wake(rules, stored.game);
    const game = woken ?? startAgain(rules, stored.game);
    if (!game) return null;
    const held: Held = { module, game, seqs: stored.seqs ?? {}, ...(stored.said && { said: stored.said }) };
    // One that starts again holds nothing a Save should put over the file.
    if (woken && stored.changed) held.changed = stored.changed;
    if (woken && woken.version === stored.game?.version) this.read.set(id, held);
    else this.keep(id, held);
    return held;
  }
}

/** A new game from the settings of one that cannot be read; settings of a later version are tried as this one's. */
function startAgain(rules: AnyRules, stored: Partial<Game> | undefined): Game | null {
  const { setup, version } = stored ?? {};
  for (const from of [version, rules.version]) {
    const file = readFile(JSON.stringify({ bloop: 1, module: rules.id, version: from, setup }), RULES);
    if (file) return begin(rules, { setup: file.setup, saved: null }, world(OWNER));
  }
  return null;
}
