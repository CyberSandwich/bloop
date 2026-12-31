// The nicknames in a room: one row for each seat, under its mark (crowd-rules.ts `markOf`). What a phone answers lies under
// another name (`voterOf`), so nothing here ties the two. Rows go with the session, with their seats, and with the sides
// that are freed for new players. A nickname leaves this file to its own seat alone.
import { nickname } from "../auth/names.ts";
import { blocked, nameKey } from "./name-words.ts";
import type { RecordKv } from "./records.ts";

const PREFIX = "n:";
/** Together more names than a room has seats (MAX_SEATS), each within a nickname's length. */
const MOODS =
  "Amber Blue Brave Bright Calm Clever Coral Cosmic Eager Gentle Golden Green Happy Jolly Kind Lucky Merry Mighty Proud Purple Quick Silver Sunny Witty".split(
    " ",
  );
const ANIMALS =
  "Badger Bear Dolphin Eagle Falcon Fox Gecko Hedgehog Heron Koala Lion Lynx Moose Otter Owl Panda Penguin Puffin Rabbit Robin Seal Tiger Turtle Zebra".split(
    " ",
  );
const ALL = MOODS.flatMap((mood) => ANIMALS.map((animal) => `${mood} ${animal}`));
/** Shares no factor with how many there are, so steps of it pass each name once, and two of a kind stand far apart. */
const STEP = 241;
/** Far more than a room's seats: some number below it is free. */
const TRIES = 2000;

const graphemes = new Intl.Segmenter("en", { granularity: "grapheme" });

export class Names {
  /** Read once since this object woke: the names by mark, and what they look like. */
  private held: { rows: Map<string, string>; keys: Set<string> } | null = null;

  constructor(private readonly kv: RecordKv) {}

  private get all() {
    if (!this.held) {
      const rows = new Map([...this.kv.list<string>({ prefix: PREFIX })].map(([k, name]) => [k.slice(2), name]));
      this.held = { rows, keys: new Set([...rows.values()].map(nameKey)) };
    }
    return this.held;
  }

  of(mark: string): string | null {
    return this.all.rows.get(mark) ?? null;
  }

  /**
   * The nickname of the seat known by `mark`: the first it got, else the typed one, with a number if the room has one that
   * looks like it, else one of ours. Null: it may not stand, and nothing was written.
   */
  give(mark: string, typed = ""): string | null {
    const first = this.of(mark);
    if (first !== null) return first;
    const own = typed.trim() ? nickname(typed) : this.drawn();
    if (own === null || (typed.trim() && blocked(own))) return null;
    const name = this.taken(own) ? this.numbered(own) : own;
    this.kv.put(PREFIX + mark, name);
    this.all.rows.set(mark, name);
    this.all.keys.add(nameKey(name));
    return name;
  }

  private taken(name: string): boolean {
    return this.all.keys.has(nameKey(name));
  }

  /** A name of ours that nobody has; once all are out, one that somebody has. */
  private drawn(): string {
    const from = Math.floor(Math.random() * ALL.length);
    const at = (i: number) => ALL[(from + i * STEP) % ALL.length] as string;
    for (let i = 0; i < ALL.length; i++) if (!this.taken(at(i))) return at(i);
    return at(0);
  }

  /** `name` with the first free number, cut between whole characters to stay within the rule, and never into a blocked word. */
  private numbered(name: string): string {
    const base = name.replace(/ \p{N}+$/u, "");
    const parts = [...graphemes.segment(base)].map(({ segment }) => segment);
    let keep = parts.length;
    for (let n = 2; n < TRIES && keep > 0; n++) {
      // A longer number may need one more character, never one fewer.
      for (; keep > 0; keep--) {
        const next = `${parts.slice(0, keep).join("").trim()} ${n}`;
        if (this.taken(next)) break;
        if (nickname(next) !== null && !blocked(next)) return next;
      }
    }
    // Of one character too long to stand beside a number.
    const ours = this.drawn();
    return this.taken(ours) ? this.numbered(ours) : ours;
  }

  /** Those seats are free: their names go. */
  drop(marks: readonly string[]): void {
    for (const mark of marks) this.kv.delete(PREFIX + mark);
    this.forget();
  }

  clear(): void {
    for (const [key] of [...this.kv.list({ prefix: PREFIX })]) this.kv.delete(key);
    this.forget();
  }

  /** Out of memory alone, where the whole storage goes in the same step. */
  forget(): void {
    this.held = null;
  }
}
