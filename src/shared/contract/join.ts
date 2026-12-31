// Contract, joining: an audience phone in a session, from the code on the Screen to its seat. No account; a nickname for the session.
//
// A worked sequence (owner's phone P, screen S, audience phone J; every body is JSON):
//   P POST /api/join {act:"show"}      -> {shown:{code, url}, seats, ...}; S draws the code, and a QR of `url`
//   J opens the page at `url` (/j/<ref><key>), or /j/<code> once typed, which sends nothing by itself but
//   J POST /j/open {code}              -> {pass, view}; the pass watches and is kept nowhere. `code` is what stands after
//                                         /j/: a typed code, or the link's tail, which is never counted as a wrong code
//   J opens /j/ws?ref=<ref>, sends hello {key: pass}   <- state {view}; ref is the pass's part before the dot
//   J (a tap) POST /j/seat {name?}     -> {key, view}; keep the key in localStorage, close the socket and hello with it.
//                                         `view.name` is the nickname it got; `name_refused`: no seat, ask for another
//   P POST /api/join {act:"hide"}      -> the code works a minute more; seats stay
//   ... the session ends               -> J hears state {state:"ended"}: forget the key
//
// A module with seats of its own (chess): the seat is a player's, in the order of the taps, and its views carry `play`.
//   J sends act {key, item, seq, act} on a live socket   <- acted {seq, view}, or {seq, code} for a refusal
//   with none, or no word of it, POST /j/game {item, seq, act}   -> view, whatever came of the act; `seq` as before
//   either way the Screen object judges it for this seat
//   the other player, or P, moves      -> J hears state {view}, or polls GET /j/game
//   the last seat is taken             -> the code comes down by itself
//   P POST /api/join {act:"players"}   -> the sides are free, a new code is up; the two keys and the passes of
//                                         who has no seat open nothing, others stay
//
// A module that asks everybody (a poll): the views of whoever sits carry `asked`, one question for all.
//   P opens the vote                   -> J hears state {view}, or polls GET /j/state
//   J sends act {key, round, seq, answer} on a live socket, else POST /j/answer {round, seq, answer}
//                                      -> view, `asked.mine` and `asked.seq` as stored
//   sent again, or by both ways        -> the same one answer; the one with the largest `seq` before the vote closes counts
//   P shows the result                 -> J hears state {view} with the totals in `asked.state`
//
// A game from one phone to another, with no Screen (chess, from the library); `duel` in the views says so:
//   P POST /api/library/:id/play {}    -> {key, code}: the key of the owner's own seat, the first; the page is /j/<code>
//   J looks and sits as above          -> P hears free: false; the code opens nothing more
//   P POST /j/duel {act:"empty"}       -> the other seat is free again, by a new code; {act:"end"}: the game is over
//
// Every path of the audience is under /j/, apart from /api/. Use core/channel.js for the socket and the poll.
import { z } from "zod";
import { FRAME_VERSION } from "../../../public/js/shared/frame.js";
import { answerBody, duelActBody, joinActBody, joinOpenBody, joinSeatBody, seatActBody } from "./requests-join.ts";
import { PID, type RouteEntry, WRITE } from "./route.ts";

const count = z.number().int().min(0);
/** Epoch ms. */
const time = z.number();

/** What a player sees of the module on the stage: what its rules show this seat (CROWD-09), and nothing of the other's. */
export const seatPlay = z.strictObject({
  /** Of two views, the larger `v` is the newer. */
  v: count,
  /** This player's seat: in chess 0 is White, 1 Black. */
  seat: count,
  /** Null while no module with this seat is on the stage. */
  game: z
    .strictObject({
      item: z.string(),
      module: z.string(),
      /** The module version that wrote `state`. */
      version: z.number().int(),
      state: z.unknown() as z.ZodType<object | null>,
      /** The last act of this seat that changed it (0 before any): the next one's `seq` is above it. */
      seq: count,
    })
    .nullable(),
});
export type SeatPlay = z.infer<typeof seatPlay>;

/** The question everybody who sits is asked: what the module's rules show an audience, the same to each (CROWD-10). */
export const asked = z.strictObject({
  /** Of two views, the larger `v` is the newer. */
  v: count,
  item: z.string(),
  module: z.string(),
  /** The module version that wrote `state`. */
  version: z.number().int(),
  /** The vote; an answer names it. */
  round: z.string(),
  /** Answers count now. */
  open: z.boolean(),
  state: z.unknown() as z.ZodType<object | null>,
  /** Somebody answered in this round before: a page that does not know its own answer asks for it by `GET /j/state`. */
  begun: z.boolean(),
  /** This phone's own answer in this round as it is stored; null: none. Absent, it says nothing: keep what is known. */
  mine: z
    .union([z.array(count), z.string()])
    .nullable()
    .optional(),
  /** Beside `mine`: the number of that answer (0: none). The next one's `seq` is above it. */
  seq: count.optional(),
});
export type AskedView = z.infer<typeof asked>;

/** The code while it stands on the Screen, with the address its QR holds. */
export const joinShown = z.strictObject({ code: z.string(), url: z.string() });
export type JoinShown = z.infer<typeof joinShown>;

/**
 * What one joins: the module that stands on the stage now, or the game of a duel. Never a file, and nothing of an item that
 * waits. The page shows, in one line:
 *   `title` not empty -> the title: the big screen prints it at this moment
 *   `title` empty     -> the module's own word, never a guess at a title: by `kind` "Quiz" (quiz), "Poll" (word), "Stopwatch"
 *                        (stopwatch), "Timer" (timer); with no `kind` the module's `name` in js/modules/index.js ("Poll",
 *                        "Chess"); a module that list does not hold: no line
 * The icon is `moduleIcon(module, title || kind)` (core/module-icons.js) in both cases, and so the same one before and
 * after the title goes. The title comes and goes while people wait (the big screen hides it while it presents): each
 * state of the phone's view says how it is now.
 */
export const joinStage = z.strictObject({
  module: z.string(),
  title: z.string(),
  /** The face of a module that has several, a word of this list and nothing else of the title. */
  kind: z.enum(["quiz", "word", "stopwatch", "timer"]).optional(),
});
export type JoinStage = z.infer<typeof joinStage>;

/** What an audience phone sees of its session. `paused`: joining is off for now, and nothing else is said. */
export const joinView = z.union([
  z.strictObject({
    state: z.literal("open"),
    paused: z.literal(false),
    /** This phone has a seat. */
    seated: z.boolean(),
    /** A seat is free. To a player: the game waits for the other one, and no move counts before. */
    free: z.boolean(),
    /** When the session ends, as it stands now; it can move, so past it a kept key is asked about, and dropped when it is refused. */
    endsAt: time,
    now: time,
    /** To a pass and a seat alike. Absent: no module is on the stage; the page's own icon and no line. */
    stage: joinStage.optional(),
    /** This phone's own nickname, once it sits; nobody else hears it. Absent: it has none (a duel's owner). */
    name: z.string().optional(),
    /** A player's alone. Absent, it says nothing: keep what is drawn. */
    play: seatPlay.optional(),
    /** Whoever sits: the question on the stage. Absent: there is none now. */
    asked: asked.optional(),
    /** Whoever sits: a side of the game on the stage is free too, and `POST /j/seat` with this seat's key takes it. */
    side: z.literal(true).optional(),
    /** A game with no Screen. `host`: this phone is its owner's; `shown`, for that one alone: the code while the seat is free. */
    duel: z.strictObject({ host: z.boolean(), shown: joinShown.nullable() }).optional(),
  }),
  z.strictObject({ state: z.literal("open"), paused: z.literal(true), now: time }),
  z.strictObject({ state: z.literal("ended"), now: time }),
]);
export type JoinView = z.infer<typeof joinView>;

/** The audience as its owner sees it: counts alone. */
export const joinTally = z.strictObject({
  shown: joinShown.nullable(),
  /** Seats of the module on the stage; 0: it has none. */
  seats: count,
  taken: count,
  phones: count,
  /** Joining is on: a code can be shown. */
  open: z.boolean(),
  /** Each seat is one of a game's own sides, and `taken` counts those alone. */
  players: z.boolean(),
});
export type JoinTally = z.infer<typeof joinTally>;

export const joinOpened = z.strictObject({ pass: z.string(), view: joinView });
export const joinSeated = z.strictObject({ key: z.string(), view: joinView });

const frame = <T extends string>(t: T) => z.strictObject({ v: z.literal(FRAME_VERSION as 1), t: z.literal(t) });
/** At most 1 KB a frame from a phone, 20 in 10 s; the hello is due within 10 s. */
export const seatFrameOut = z.discriminatedUnion("t", [
  frame("state").extend({ view: joinView }),
  frame("error").extend({ code: z.string(), now: time }),
  /** What came of the player's act `seq` on this socket: the view, or the code of a refusal. */
  frame("acted").extend({ seq: count, view: joinView.optional(), code: z.string().optional() }),
  frame("pong"),
]);

const KEY =
  "`Authorization: Bearer <key>`; a pass lives in the page alone, a seat's key in localStorage until it is refused.";
const NETWORK = "Per network.";
const RATE = { RL_JOIN: 6000 };
const HELD = ["pairing_invalid", "screen_gone"] as const;
const OWNER = [...WRITE, "unauthorized", "pairing_invalid", "screen_gone", "rate_limited", "wrong_state"] as const;

export const joinEntries = [
  {
    methods: ["POST"],
    path: "/j/open",
    summary: "An audience phone looks at the session behind a join code or link. It takes no seat.",
    access: "public",
    credential: "None: the code on the Screen.",
    before: "The owner shows a join code. A closed, ended or mistyped one is `code_unknown`, each alike.",
    limits:
      "Per network; wrong typed codes per network, then `join_limited`; per room at once and in its life; per owner and network in a day; all rooms in a month.",
    rates: RATE,
    body: joinOpenBody,
    answers: { 200: joinOpened },
    errors: [...WRITE, "rate_limited", "join_limited", "code_unknown", "session_full", "join_paused"],
    duplicate: "makes another",
    status: "used",
  },
  {
    methods: ["POST"],
    path: "/j/seat",
    summary:
      "The person's tap: the pass becomes a seat with a nickname, at most 20 characters. The same pass is always the same seat, with its first nickname.",
    access: "seat",
    credential: KEY,
    before:
      "POST /j/open, and the code still works. Never sent without a tap. With a seat's key: a side of the game on the stage (`view.side`), on the same key.",
    limits: "Per network, then per pass; the seats of the module on stage.",
    rates: { ...RATE, RL_SEAT: 12 },
    body: joinSeatBody,
    answers: { 200: joinSeated },
    errors: [...WRITE, ...HELD, "rate_limited", "code_unknown", "session_full", "join_paused", "name_refused"],
    duplicate: "safe",
    status: "used",
  },
  {
    methods: ["GET"],
    path: "/j/state",
    summary: "The view. With no socket, poll it every 15 s.",
    access: "seat",
    credential: KEY,
    before: "POST /j/open or a kept seat key.",
    limits: "Per network, then per key.",
    rates: { ...RATE, RL_SEAT: 12 },
    answers: { 200: joinView },
    errors: ["internal", ...HELD, "rate_limited"],
    duplicate: "safe",
    status: "used",
  },
  {
    methods: ["GET"],
    path: "/j/game",
    summary: "The view of a player's seat. With no socket, poll it every 3 s.",
    access: "seat",
    credential: KEY,
    before: "A view with `play`. Another phone's key reads its ordinary view here.",
    limits: "Per network, then per key.",
    rates: { ...RATE, RL_PLAY: 90 },
    answers: { 200: joinView },
    errors: ["internal", ...HELD, "rate_limited"],
    duplicate: "safe",
    status: "used",
  },
  {
    methods: ["POST"],
    path: "/j/game",
    summary:
      "A player's act in the module on the stage, where the socket is not live or did not confirm it. One this seat may not do changes nothing: read the view.",
    access: "seat",
    credential: KEY,
    before: "A view with `play`. No player's seat, or another item than the one on the stage: `wrong_state`.",
    limits: "Per network, then per key, with its polls; a seat's acts are counted together by whatever way.",
    rates: { ...RATE, RL_PLAY: 90 },
    body: seatActBody,
    answers: { 200: joinView },
    errors: [...WRITE, ...HELD, "rate_limited", "wrong_state", "join_paused"],
    duplicate: "safe",
    status: "used",
  },
  {
    methods: ["POST"],
    path: "/j/answer",
    summary:
      "An answer, where the socket is not live or did not confirm it. Counted once however often it is sent; the view says what is stored (`asked.mine`), and one that came too late is not in it.",
    access: "seat",
    credential: KEY,
    before: "A view with `asked`. Not an answer to its question: `bad_request`. No seat: `wrong_state`.",
    limits: "Per network, then per key.",
    rates: { ...RATE, RL_PLAY: 90 },
    body: answerBody,
    answers: { 200: joinView },
    errors: [...WRITE, ...HELD, "rate_limited", "wrong_state", "join_paused"],
    duplicate: "safe",
    status: "used",
  },
  {
    methods: ["POST"],
    path: "/j/duel",
    summary: "The owner of a game with no Screen frees the other seat, for a new code, or ends the game.",
    access: "seat",
    credential: KEY,
    before: "POST /api/library/:id/play. Another seat's key: `wrong_state`.",
    limits: "Per network, then per key, with its polls.",
    rates: { ...RATE, RL_PLAY: 90 },
    body: duelActBody,
    answers: { 200: joinView },
    errors: [...WRITE, ...HELD, "rate_limited", "wrong_state", "join_paused", "session_full"],
    duplicate: "makes another",
    status: "used",
  },
  {
    methods: ["GET"],
    path: "/j/duel/file",
    summary: "The game as the text Save writes into the owner's file.",
    access: "seat",
    credential: KEY,
    before: "As POST /j/duel.",
    limits: "Per network, then per key, with its polls.",
    rates: { ...RATE, RL_PLAY: 90 },
    answers: { 200: z.strictObject({ fileId: z.string(), text: z.string() }) },
    errors: ["internal", ...HELD, "rate_limited", "wrong_state", "join_paused"],
    duplicate: "safe",
    status: "used",
  },
  {
    methods: ["GET"],
    path: "/j/ws",
    summary: "The audience phone's live updates.",
    access: "seat",
    credential: "The first frame: hello {key}. The URL carries `?ref=<ref>` only.",
    before: "POST /j/open or a kept seat key.",
    limits: `${NETWORK} A full room gives up its quietest phone without a seat, a key its oldest socket past three: close code 4013, so poll, and try the socket again later.`,
    rates: RATE,
    answers: { 101: { kind: "socket", note: "A WebSocket; see the frames of this file." } },
    errors: [
      "internal",
      "forbidden_origin",
      "bad_request",
      "rate_limited",
      "screen_gone",
      "session_full",
      "join_paused",
    ],
    duplicate: "safe",
    status: "used",
  },
  {
    methods: ["POST"],
    path: "/api/join",
    summary:
      "The owner shows or hides the join code, empties every seat, which also changes a code that stands, or frees the sides of a game for new players.",
    access: "phone",
    credential: PID,
    before: "Approved, live, a signed-in owner's phone, and a module with seats on stage.",
    limits: "Per address, then per pairing.",
    rates: { RL_CONTROL_IP: 1200, RL_CONTROL: 300 },
    body: joinActBody,
    answers: { 200: joinTally },
    errors: [...OWNER, "match_required", "join_paused", "session_full"],
    duplicate: "safe",
    status: "used",
  },
  {
    methods: ["GET"],
    path: "/api/join",
    summary: "The join code and the counts: seats, seats taken, phones connected.",
    access: "phone",
    credential: PID,
    before: "As POST /api/join.",
    limits: "Per address, then per pairing.",
    rates: { RL_CONTROL_IP: 1200, RL_CONTROL: 300 },
    answers: { 200: joinTally },
    errors: [
      "internal",
      "unauthorized",
      "pairing_invalid",
      "screen_gone",
      "rate_limited",
      "wrong_state",
      "match_required",
    ],
    duplicate: "safe",
    status: "used",
  },
] as const satisfies readonly RouteEntry[];
