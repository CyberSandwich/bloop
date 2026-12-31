// Contract, joining: what the routes and the socket of join.ts parse. No prose here: the Worker takes these at run time,
// so this file ships whole.
import { z } from "zod";
import { FRAME_VERSION } from "../../../public/js/shared/frame.js";
import { itemId, seq } from "./requests.ts";

export const joinOpenBody = z.strictObject({ code: z.string().max(32) });
/**
 * The body of `POST /j/seat`. `name`: the nickname as it was typed; absent, empty or all spaces: the server gives one. The
 * bound only keeps the body small: what a nickname may be is judged with the seat, so a wrong one is `name_refused`.
 */
export const joinSeatBody = z.strictObject({ name: z.string().max(200).optional() });
/** `players`: the sides of a game alone are free again, and a new code comes up; `empty`: every seat of the session. */
export const joinActBody = z.strictObject({ act: z.enum(["show", "hide", "empty", "players"]) });
/** The body of `POST /j/game`: `seq` grows with each act of this seat; `act` is in the module's own words. */
export const seatActBody = z.strictObject({ item: itemId, seq, act: z.unknown() });
export type SeatAct = z.infer<typeof seatActBody>;
/**
 * The body of `POST /j/answer`: `round` from the view; `answer`: the numbers of the options, from 0, or a short text; `seq`:
 * above the view's `asked.seq`, and the same when it is sent again. One below what is stored changes nothing.
 */
export const answerBody = z.strictObject({
  round: z.string().max(64),
  seq: seq.default(1),
  answer: z.union([z.array(z.number().int().min(0).max(99)).max(99), z.string().max(160)]),
});
export type Answer = z.infer<typeof answerBody>;
/**
 * `code`: a new code for a seat that is free; `empty` does the same to one that is taken. `saved`: the game lies in this
 * file now, and the library finds it by that one.
 */
export const duelActBody = z.union([
  z.strictObject({ act: z.enum(["code", "empty", "end"]) }),
  z.strictObject({ act: z.literal("saved"), fileId: z.string().min(1).max(64) }),
]);
export type DuelAct = z.infer<typeof duelActBody>;

const key = z.string().max(128);
const frame = <T extends string>(t: T) => z.strictObject({ v: z.literal(FRAME_VERSION as 1), t: z.literal(t) });
export const seatFrameIn = z.discriminatedUnion("t", [
  /** A pass or a seat key. */
  frame("hello").extend({ key }),
  /** An answer or a player's act (`socketAct`): the key goes with each, since the room keeps none. */
  frame("act").extend({ act: z.record(z.string(), z.unknown()) }),
  frame("ping"),
]);
export type SeatMsgIn = z.infer<typeof seatFrameIn>;
export const socketAct = z.union([answerBody.extend({ key }), seatActBody.extend({ key })]);
