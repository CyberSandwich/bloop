// The Crowd's numbers and pure rules: who gives way in a full room, how often one socket or room may ask, and the seat
// key, which the Crowd can check without keeping it.
import { MINUTE_MS } from "../../../public/js/shared/units.js";
import type { JoinView } from "../../shared/contract/join.ts";
import { hmacHex, newSecret, safeEqual, sha256Hex } from "../ids.ts";

/** Phones connected to one room, and seats taken in it: a hall of 300, its second tabs and its watchers. */
export const MAX_PHONES = 600;
export const MAX_SEATS = 400;
/** Looks through the code in a minute, and in a room's life. */
export const LOOKS_MINUTE = 900;
/** Sockets in a minute, apart from the looks: for every seat the pass's, the key's, one reload and one that failed. */
export const SOCKETS_MINUTE = 4 * MAX_SEATS;
/** Sockets on one key: a phone's second tab and its reload. */
export const MAX_KEY_SOCKETS = 3;
export const OPENINGS_LIFE = 3000;
/** A hidden code still lets in whoever has just scanned it. */
export const CODE_LINGER_MS = MINUTE_MS;
/** A socket says who it is within this. */
export const HELLO_MS = 10_000;
export const MAX_SEAT_FRAME_BYTES = 1024;
/** A player's acts by whatever way, as many as `RL_PLAY` lets through by request. */
const ACTS_MINUTE = 90;
const FRAMES = 20;
const FRAMES_MS = 10_000;
/**
 * Openings are taken from the month's share in lots, so a hall costs the guard a few calls. What is left of one is never
 * given back: a room nobody has joined yet takes a small lot, and one of few seats always does.
 */
export const lotOf = (seats: number, block: number, opened: number): number =>
  Math.max(1, Math.min(block, opened < 1 ? 10 : Math.max(10, seats)));
/** A network's phones in one room before they count on its day: few people behind one address are no crowd. */
export const NET_FREE = 20;

/** The Screen object hears of new answers at most this often, however many come. */
export const COUNT_MS = 500;
/** An answer on its way when the vote closes still counts for this long, unless the result is out. */
export const LATE_MS = 1000;

/** Counts within a fixed window; `hit` answers whether this one is still allowed. */
export class Window {
  private at = 0;
  private n = 0;
  constructor(
    private readonly max: number,
    private readonly ms: number,
  ) {}
  hit(now: number): boolean {
    if (now - this.at >= this.ms) {
      this.at = now;
      this.n = 0;
    }
    this.n += 1;
    return this.n <= this.max;
  }
}
/** One socket's frames, and one seat's answers by whatever way (CROWD-12). */
export const frameWindow = (): Window => new Window(FRAMES, FRAMES_MS);
export const actWindow = (): Window => new Window(ACTS_MINUTE, MINUTE_MS);

/** What a phone is told while joining is switched off, by the Crowd and by the Worker, which then asks no object. */
export const pausedView = (): JoinView => ({ state: "open", paused: true, now: Date.now() });

export type Standing = "watch" | "seat";
export interface PhoneSocket {
  id: string;
  authed: boolean;
  helloBy: number;
  /** Null until its `hello`. */
  as: Standing | null;
  /** Its key's `markOf`, null until then. */
  by: string | null;
}

/**
 * The socket that gives way when the room is full (CROWD-13): of those without a seat, one that never said hello
 * before one that did, then the one silent for longest. Null: every one of them has a seat.
 */
export function quietest<T extends { att: PhoneSocket | null; heardAt: number }>(entries: readonly T[]): T | null {
  const loose = entries.filter((e) => e.att?.as !== "seat");
  if (loose.length === 0) return null;
  return loose.reduce((a, b) => {
    const [x, y] = [a.att?.authed === true, b.att?.authed === true];
    if (x !== y) return x ? b : a;
    return a.heardAt <= b.heardAt ? a : b;
  });
}

// A phone's key is `<crowd ref>.<21 random characters><22 of a MAC over them>`, the shape of a sid and a pid. The Crowd
// holds the MAC's salt, never a key or a list of seats. A new salt empties every seat at once.
const NONCE = 21;
const macOf = async (salt: string, as: Standing, nonce: string, era = 0): Promise<string> =>
  (await hmacHex(salt, `${as}${era || ""}:${nonce}`)).slice(0, 22);

/** What a pass and the seat it becomes are known by: a hash of the random half they share, which opens nothing. */
export const markOf = async (secret: string): Promise<string> => (await sha256Hex(secret.slice(0, NONCE))).slice(0, 22);

/**
 * What an answer lies under, for one round. Made from the key's own random half, which is kept nowhere, and not from its
 * mark: so nothing stored here ties an answer to a seat, or to the same phone's answer in another round.
 */
export const voterOf = async (secret: string, round: string): Promise<string> =>
  (await sha256Hex(`${secret.slice(0, NONCE)}:${round}`)).slice(0, 22);

/** The secret half of a new watcher's pass, good until the room's next `era`. */
export async function newPass(salt: string, era: number): Promise<string> {
  const nonce = newSecret().slice(0, NONCE);
  return nonce + (await macOf(salt, "watch", nonce, era));
}

/** The seat a pass turns into: always the same one, so a tap sent twice is one seat. */
export async function seatOf(salt: string, pass: string): Promise<string> {
  const nonce = pass.slice(0, NONCE);
  return nonce + (await macOf(salt, "seat", nonce));
}

/**
 * What a secret is good for, or null for one this room did not give, or gave before its seats were emptied; a pass counts
 * from the era `since` up to `era`.
 */
export async function standingOf(salt: string, secret: string, era: number, since = era): Promise<Standing | null> {
  const [nonce, mac] = [secret.slice(0, NONCE), secret.slice(NONCE)];
  if (safeEqual(mac, await macOf(salt, "seat", nonce))) return "seat";
  for (let e = era; e >= since; e--) if (safeEqual(mac, await macOf(salt, "watch", nonce, e))) return "watch";
  return null;
}
