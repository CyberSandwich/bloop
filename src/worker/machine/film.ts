// A film's clock in `shown`, the same for the phone, the big screen and a page that knows nothing of it: a `time` is a
// place to go to; without one the film goes on from where it was.
import { filmAt, MAX_SECONDS, moves } from "../../../public/js/shared/film.js";
import type { Shown } from "../../shared/protocol.ts";

/**
 * Whether the film shown still plays by itself. One at its end does not, though nobody said so: the word may be lost. A
 * link's counts once its player has told a length: before that nothing shows that one is there.
 */
export function playsOn(shown: Shown, link: boolean, now: number): boolean {
  if (!moves(shown)) return false;
  return shown.length === undefined ? !link : (filmAt(shown, now) ?? 0) < shown.length;
}

/** A screen that says about where the clock already has it, in seconds, has told nothing new: no view goes out for it. */
const AGREES = 0.5;

/**
 * `told` with the clock the server keeps. `since` is this moment and no sender's: a sender that has one repeats the view it
 * was given, which may be old, so its `time` says nothing either. `length` is the screen's to say.
 */
export function withClock(told: Shown, was: Shown | null, from: "phone" | "screen", now: number): Shown {
  const { time, since: echoed, length: said, ...rest } = told;
  const held = was?.item === told.item ? was : null;
  const length = (from === "screen" ? said : undefined) ?? held?.length;
  const bare: Shown = { ...rest, ...(length === undefined ? {} : { length }) };
  const end = length ?? MAX_SECONDS;
  const at = held ? filmAt({ ...held, length: end }, now) : undefined;
  /** Whether it goes on as before: its clock then runs on untouched. */
  const same = held !== null && moves(held) === moves(bare);
  const asHeld: Shown = {
    ...bare,
    ...(held?.time === undefined ? {} : { time: Math.min(held.time, end) }),
    ...(held?.since === undefined ? {} : { since: held.since }),
  };
  if (time === undefined || echoed !== undefined) {
    return same || at === undefined ? asHeld : { ...bare, time: at, since: now };
  }
  const to = Math.min(time, end);
  // To where it stands already is nothing new. While it plays, a phone's same second again is a jump back to it.
  const nothingNew = moves(bare)
    ? from === "screen" && held?.since !== undefined && at !== undefined && Math.abs(to - at) < AGREES
    : to === at;
  return same && nothingNew ? asHeld : { ...bare, time: to, since: now };
}
