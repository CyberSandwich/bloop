// What a guest (a phone with no account) may send, and the month's money that goes with it, in one place: spend/caps.ts,
// the config's defaults, do/directory-rules.ts and convert/start.ts read these, and each use has its own reason beside it.
// One number of the same set is a platform binding and cannot be read from code: a guest's new files per address and
// minute, RL_UPLOAD in wrangler.jsonc, which shared/contract/uploads.ts states beside it.

import { GIB, MIB } from "../../../public/js/shared/units.js";

export const GUEST_LIMITS = {
  /** One added file, a demo's too. */
  fileBytes: 100 * MIB,
  /** One code's files together. */
  sessionBytes: 250 * MIB,
  netBytesDay: 10 * GIB,
  netFilesDay: 400,
  netWritesDay: 3000,
  netDecksDay: 30,
  secondsDay: 7200,
  netSecondsDay: 3600,
  /** Guest and demo conversions at once. */
  atOnce: 3,
  /**
   * Queued or running, of all of them and of one network, where a whole class sends a deck each at once. The last of 40
   * waits some 27 minutes at 2 minutes a deck, inside the 30 a run waits for its turn.
   */
  queue: 40,
  netQueue: 30,
  monthCents: 950,
  netMonthCents: 500,
  budgetMonthUsd: 20,
  containerSecondsMonth: 300_000,
  /** Wrong pairing codes of one network in a window; a member's own count is do/directory-rules.ts. */
  netMisses: 60,
} as const;
