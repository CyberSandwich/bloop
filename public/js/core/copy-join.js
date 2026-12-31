// What the join page says while all is well (/j). Its dead ends are copy-join-ends.js, which loads beside the first request.
/** @import {Face} from "../types.js" */

/**
 * `go`: the button's words, none without one. `scan`: the way on is another code. `named`: the nickname's field stands with
 * its own Join, under a line that says what one joins (join/stage.js). `long`: the line is a name, of any length.
 * @typedef {{title: string, line: string, go?: string, scan?: boolean, named?: boolean, long?: boolean, face?: Face}} JoinWords
 */

/** @type {JoinWords} */
export const READY = { title: "Join the Session", line: "", named: true };
/** A friend's game with no Screen. @type {JoinWords} */
export const GAME = { title: "Join the Game", line: "", named: true };
/** @type {JoinWords} */
export const SEATED = { title: "You're In", line: "Keep this page open" };
/** In a seat with a nickname. @param {string} name @returns {JoinWords} */
export const playingAs = (name) => ({ ...SEATED, line: `Playing as ${name}`, long: true });
/** Under "You're In" while the network is away. */
export const RECONNECTING = "Connecting again";
/** The server takes no such nickname: a rule or its list of words, which is not said. */
export const NAME_REFUSED = "Pick another nickname";
/** Any dead end until its own words come: true of each, a full session as well as a lost line. @type {JoinWords} */
export const PLAIN_END = { title: "Can't Join Right Now", line: "", go: "Try Again" };
