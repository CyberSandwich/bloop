// Between a room and its crowd. The room says what a crowd hangs on (`CrowdRoom`) and draws the code (`JoinShown`); it
// tells the crowd when the code leaves the stage, when the length changes and when the session ends. Each word is tried
// twice, then dropped: the crowd also ends by an alarm of its own, at the last end it heard (CROWD-17).
import type { Ask, Tally } from "../../../public/js/modules/contract.js";
import type { JoinShown, JoinStage, SeatPlay } from "../../shared/contract/join.ts";
import type { SeatAct } from "../../shared/contract/requests-join.ts";
import { type Config, configFor } from "../config.ts";
import { errorName } from "../cron.ts";
import type { Env } from "../env.ts";
import { hmacHex } from "../ids.ts";
import type { Event, Machine } from "../machine.ts";
import type { Result } from "../seams/pairing.ts";
import { crowdStub } from "../stubs.ts";

/** Read from the running session, for the phone that holds its pid: a live one, its owner signed in and confirmed. */
export interface CrowdRoom {
  sessionId: string;
  userId: string;
  endsAt: number;
  /** Seats of the module on stage; 0: it has none, and no code is shown. */
  seats: number;
  /** Each seat is one of the game's own sides, in the order of the taps; else it is one of a crowd's. */
  players: boolean;
  /** Where a player's act goes (`SeatHost`). */
  screenRef: string;
}

/** What the module on the stage asks its audience, and what its rules show them of it (`state`), the same to each. */
export interface StageAsk extends Ask {
  item: string;
  module: string;
  version: number;
  state: object | null;
}
/** The stage as the crowd must know it. `seats` 0: nothing there has any, and those of before stay as they are. */
export interface StageWord extends Pick<CrowdRoom, "seats" | "players"> {
  /** Of two words, the larger `v` is the newer. */
  v: number;
  asked: StageAsk | null;
  /** The module there as every phone may see it; null: none is. */
  stage: JoinStage | null;
}

/** The face of a clock or a poll, which only its name tells: the very words core/module-icons.js draws it by. */
const FACES: Readonly<Record<string, RegExp>> = { clock: /stopwatch|timer/i, poll: /quiz|word/i };
/** What one joins. `printed`: the big screen shows the title now; else no more of it leaves than which face it names. */
export function joinStageOf({ module, title }: { module: string; title: string }, printed: boolean): JoinStage {
  const kind = FACES[module]?.exec(title)?.[0].toLowerCase() as JoinStage["kind"];
  return { module, title: printed ? title : "", ...(kind && { kind }) };
}

/** What the Screen object offers the crowd of its session, object to object; `screen_gone`: that session is not running. */
export interface SeatHost {
  /** The count of a round moved. Answers how the stage stands, should a word of it have been lost. */
  seatCount(sessionId: string, item: string, tally: Tally): Promise<Result<StageWord>>;
  /** How the stage stands now, for a crowd that has no word of it. */
  stageNow(sessionId: string): Promise<Result<StageWord>>;
  seatPlay(sessionId: string, seat: number): Promise<Result<SeatPlay>>;
  /** Judged for `seat` alone, whatever the page showed (CROWD-08); an act its rules refuse changes nothing. */
  seatAct(sessionId: string, seat: number, act: SeatAct): Promise<Result<SeatPlay>>;
}

/** What the Screen object offers the owner's route (routes/join.ts). */
export interface CrowdHost {
  crowdRoom(pid: string): Promise<Result<CrowdRoom>>;
  /**
   * Object to object, for the room as `crowdRoom` gave it; null: no code is up. Another session, or none: `wrong_state`,
   * and nothing changes.
   */
  joinShown(room: Pick<CrowdRoom, "sessionId" | "endsAt">, shown: JoinShown | null): Promise<Result<null>>;
}

/**
 * The crowd's name: random to look at, and found again from the session alone, so neither side keeps the other's. The
 * session's own id never reaches a phone in the audience.
 */
export const crowdRef = async (config: Pick<Config, "hashPepper">, sessionId: string): Promise<string> =>
  (await hmacHex(config.hashPepper, `crowd:${sessionId}`)).slice(0, 22);

type Told = Pick<ReturnType<typeof crowdStub>, "hide" | "moveEnd" | "end" | "play" | "stage" | "invite">;

/** Once more on a failure, by a new stub, since one that threw may stay broken; no more, since the next Show waits for it. */
async function tell(
  env: Env,
  sessionId: string,
  what: string,
  call: (crowd: Told, ref: string) => Promise<unknown>,
): Promise<void> {
  for (const last of [false, true]) {
    try {
      const config = configFor(env);
      if (!config.ok) return;
      const ref = await crowdRef(config.config, sessionId);
      await call(crowdStub(env, ref), ref);
      return;
    } catch (error) {
      if (last) console.error(JSON.stringify({ evt: "crowd_untold", what, error: errorName(error) }));
    }
  }
}

/** The code left the stage. */
export const hideCrowd = (env: Env, sessionId: string) => tell(env, sessionId, "hide", (c) => c.hide());
/** The session's length changed. */
export const moveCrowdEnd = (env: Env, sessionId: string, endsAt: number) =>
  tell(env, sessionId, "end", (c) => c.moveEnd(endsAt));
/** The session is over: the seats, the code and all the crowd holds go now. */
export const endCrowd = (env: Env, sessionId: string) => tell(env, sessionId, "over", (c) => c.end());

/** What a committed step of the room means for its crowd; null: nothing, or no code was ever shown and there is none. */
export function crowdNews(e: Event["e"], was: Machine, next: Machine): ((env: Env) => Promise<void>) | null {
  const id = was.pairing?.sessionId;
  if (!id || was.session?.join === undefined) return null;
  const { session } = next;
  if (!session) return (env) => endCrowd(env, id);
  const { endsAt } = session;
  // One turn may do both. The owner's own Hide and Empty All reach the crowd by their route.
  const moved = endsAt !== null && endsAt !== was.session.endsAt ? endsAt : null;
  const hidden = e !== "join" && !!was.session.join && !session.join;
  if (moved === null && !hidden) return null;
  return async (env) => {
    if (hidden) await hideCrowd(env, id);
    if (moved !== null) await moveCrowdEnd(env, id, moved);
  };
}

/**
 * The game moved, or left the stage: each player's own view of it, in the order of the seats.
 * @returns whether anybody has one of its sides; false also when the crowd did not answer
 */
export async function playCrowd(env: Env, sessionId: string, plays: SeatPlay[]): Promise<boolean> {
  let played = false;
  await tell(env, sessionId, "play", async (c) => {
    played = await c.play(plays);
  });
  return played;
}
/** A vote opened with no code up: `draw` gets the one that comes up, if nobody is in; refused, the crowd has no session. */
export const inviteCrowd = (env: Env, room: CrowdRoom, draw: (shown: JoinShown) => Promise<Result<null>>) =>
  tell(env, room.sessionId, "invite", async (c, ref) => {
    const shown = await c.invite(ref, room);
    if (shown && !(await draw(shown)).ok) await c.end();
  });
/** Another module stands on the stage, or the owner moved the question it asks. */
export const stageCrowd = (env: Env, sessionId: string, word: StageWord) =>
  tell(env, sessionId, "stage", (c) => c.stage(word));
