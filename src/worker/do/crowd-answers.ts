// What a room's audience answered: one row for each round and voter, holding the choice and its number among that phone's
// own, no time and no seat (crowd-rules.ts `voterOf`). Rows go with the session, or when every seat is emptied. Only counts
// leave this file, and to a phone its own answer.
import type { Tally } from "../../../public/js/modules/contract.js";
import { sameSaid } from "../../../public/js/shared/answer.js";
import type { StageAsk } from "./crowd-seam.ts";
import type { RecordKv } from "./records.ts";

const PREFIX = "a:";
/** `seq`: larger with each answer of the same phone, so one that comes late never replaces a newer one. */
export interface Said {
  seq: number;
  choice: number[] | string;
}

/** A round's name in a session: a module names its own, and a session can hold two polls. */
export const roundOf = ({ item, round }: Pick<StageAsk, "item" | "round">): string => `${item}:${round}`;

export class Answers {
  /** The round asked about last, read once since this object woke. */
  private held: { round: string; rows: Map<string, Said> } | null = null;

  constructor(private readonly kv: RecordKv) {}

  private rows(round: string): Map<string, Said> {
    if (this.held?.round !== round) {
      const prefix = `${PREFIX}${round}:`;
      const rows = [...this.kv.list<Said>({ prefix })].map(([key, said]) => [key.slice(prefix.length), said] as const);
      this.held = { round, rows: new Map(rows) };
    }
    return this.held.rows;
  }

  any(round: string): boolean {
    return this.rows(round).size > 0;
  }

  of(round: string, voter: string): Said | null {
    return this.rows(round).get(voter) ?? null;
  }

  /**
   * Over the voter's answer before, so one sent again, or by both ways, is one, and an older one changes nothing (CROWD-11).
   * @returns whether it is another choice
   */
  put(round: string, voter: string, said: Said): boolean {
    const rows = this.rows(round);
    const was = rows.get(voter);
    if (was && (said.seq < was.seq || JSON.stringify(was) === JSON.stringify(said))) return false;
    this.kv.put(`${PREFIX}${round}:${voter}`, said);
    rows.set(voter, said);
    return JSON.stringify(was?.choice) !== JSON.stringify(said.choice);
  }

  tally({ item, round, options }: StageAsk): Tally {
    const rows = this.rows(roundOf({ item, round }));
    const counts = Array.from({ length: options }, () => 0);
    const words = new Map<string, [string, number]>();
    for (const { choice: said } of rows.values()) {
      if (typeof said !== "string") {
        // Never longer than the options: the module would refuse its own state.
        for (const i of said) if (i < options) counts[i] = (counts[i] ?? 0) + 1;
      } else
        words.set(sameSaid(said), [words.get(sameSaid(said))?.[0] ?? said, (words.get(sameSaid(said))?.[1] ?? 0) + 1]);
    }
    return { round, n: rows.size, counts, words: [...words.values()] };
  }

  clear(): void {
    for (const [key] of [...this.kv.list({ prefix: PREFIX })]) this.kv.delete(key);
    this.forget();
  }

  /** Out of memory alone, where the whole storage goes in the same step: each row deleted by itself is billed as a write. */
  forget(): void {
    this.held = null;
  }
}
