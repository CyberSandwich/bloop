// A game from one phone to another, with no Screen: how long it lives, how many an account may have open, and how the
// member's own object lists it. Its Crowd holds it, by the same host and rules as a Screen object (modules.ts), and judges
// it; which of the two does is fixed when the game is made. Pure.
import { HOUR_MS, MINUTE_MS } from "../../../public/js/shared/units.js";
import { hmacHex } from "../ids.ts";
import { seatOf } from "./crowd-rules.ts";
import type { ModuleStart } from "./modules.ts";

/** The game's own item id: there is one. */
export const GAME = "i1";
/** Games one account may have open at once. */
export const MAX_GAMES = 3;
/** A free seat waits this long, then the game goes with its link. */
export const FREE_MS = 10 * MINUTE_MS;
/** With both in, it goes this long after the last act. */
export const IDLE_MS = 2 * HOUR_MS;
/** No game is older, whoever still moves. */
export const LIFE_MS = 12 * HOUR_MS;

/** What the Crowd keeps beside its seats. The owner's is the first side, White in chess. */
export interface Duel {
  /** What the owner's own key is checked with: another than the seats', so that emptying the other seat leaves it. */
  salt: string;
  fileId: string;
  startedAt: number;
  /** Of two views, the larger is the newer. */
  v: number;
}

/** Read from the library, for its signed-in owner. */
export interface DuelStart extends ModuleStart {
  userId: string;
  bySession: string;
  fileId: string;
  module: string;
}

/** The end as it stands after a change now, `wait` from it. */
export const endOf = ({ startedAt }: Pick<Duel, "startedAt">, now: number, wait: number): number =>
  Math.min(startedAt + LIFE_MS, now + wait);

/** The secret of the owner's own key: always the same one, so that the library opens the game again on any phone of theirs. */
export const ownKey = async (salt: string): Promise<string> => seatOf(salt, await hmacHex(salt, "owner"));

const LISTED = "game:";
/** What the member's list says in place of a Screen (user-library-rules.ts). */
export const listedAs = (ref: string): string => LISTED + ref;
/** The Crowd of a listed game; null: the row is a Screen's. */
export const gameOf = (screenRef: string): string | null =>
  screenRef.startsWith(LISTED) ? screenRef.slice(LISTED.length) : null;
