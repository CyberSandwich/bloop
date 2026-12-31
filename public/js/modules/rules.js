// The rules of every module, for the Worker, which cannot load code later; pages load one at a time through index.js.
/** @import {AnyRules} from "./contract.js" */
import chess from "./chess/rules.js";
import players from "./chess/seats.js";
import clock from "./clock/rules.js";
import poll from "./poll/rules.js";
import scoreboard from "./scoreboard/rules.js";
import wheel from "./wheel/rules.js";

/** By module id. @type {Readonly<Record<string, AnyRules>>} */
export const RULES = { clock, scoreboard, chess: { ...chess, ...players }, poll, wheel };
