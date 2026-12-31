// One copy for the Worker and the pages.
/** @import {SessionState, Sound} from "../../../src/shared/protocol.ts" */

/** @type {readonly SessionState[]} */
export const IN_SESSION = ["approved", "opening", "open"];

/** Whether a session shows when it ends, and lets that be changed (core/length.js). Off: it stays open while it is used. @type {boolean} */
export const SHOWS_END_TIME = false;

/** A claim not yet approved. @type {readonly SessionState[]} */
export const LIVE_CLAIM = ["claimed", "choosing"];

/** What today's pages say wherever one speaks for the screen: they can draw modules. A page from before them does not. */
export const DRAWS = "modules=1";
export const SCREEN_STATE = /** @type {"/api/screen/state"} */ (`/api/screen/state?${DRAWS}`);

/** A video's play state when `shown` carries none, and a new item's (VID-05): it waits for Play, and is heard then. */
export const TUNE = Object.freeze({ play: false, sound: /** @type {Sound} */ ("on") });
/** @param {{play?: boolean | undefined, sound?: Sound | undefined} | null | undefined} s */
export const tuneOf = (s) => ({ play: s?.play ?? TUNE.play, sound: s?.sound ?? TUNE.sound });

/** A text file's letters, in steps from the size it opens at (0), each `by` times the last. */
export const ZOOM = Object.freeze({ min: -2, max: 6, by: 1.15 });

/** The most items one session holds: the listed and the added files together (D9). */
export const MAX_ITEMS = 30;

// The pairing is over: its pid opens nothing.
export const PAIRING_OVER = /** @type {readonly SessionState[]} */ (["ended", "waiting", "closed"]);
