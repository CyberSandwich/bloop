// One Crowd object per session that lets people join (seam: an audience): the code on the Screen, the seats behind it and
// the phones' sockets. Apart from the Screen object, so no crowd delays a slide turn; named by crowd-seam.ts `crowdRef`.
// It holds no key and no address: a count, the salt that checks a key, and a mark for each tap whose phone has not come
// back with its seat yet, gone once it has. Two exceptions keep a mark for as long as its seat stands: a game's own sides,
// and each seat's nickname (crowd-names.ts), which goes, here in memory too, with the session, with Empty All and Empty Seat,
// and a side's with New Players; only its own phone hears it, and no answer leads to it.
// What the players do is judged by the Screen object, which holds the game (`SeatHost`); by this one for a game from one
// phone to another, which has no Screen (duel.ts). What an audience answers stays here (crowd-answers.ts): the Screen
// object says what is asked and hears the count, each phone hears its own answer.
// Every await comes before the check it could spoil: a check and its write never straddle one.
import { DurableObject } from "cloudflare:workers";
import { answerOf } from "../../../public/js/shared/answer.js";
import { CODE_LENGTH, JOIN_FIRST } from "../../../public/js/shared/codes.js";
import { encodeFrame, PING, PONG } from "../../../public/js/shared/frame.js";
import { joinLink, joinPath } from "../../../public/js/shared/join.js";
import { MINUTE_MS } from "../../../public/js/shared/units.js";
import type { AskedView, JoinShown, JoinStage, JoinTally, JoinView, SeatPlay } from "../../shared/contract/join.ts";
import {
  type Answer,
  type DuelAct,
  type SeatAct,
  seatFrameIn,
  socketAct,
} from "../../shared/contract/requests-join.ts";
import { dbOf } from "../auth/db.ts";
import { type Config, configFor } from "../config.ts";
import type { Env } from "../env.ts";
import { fail as refuse } from "../http.ts";
import { drawCode, drawLinkKey, newRef, newSecret, parseCredential, safeEqual, utf8 } from "../ids.ts";
import { modulesOpen } from "../library/modules.ts";
import { tooFar } from "../machine/control.ts";
import { admitted, launchState } from "../mode.ts";
import type { Result } from "../seams/pairing.ts";
import { LOST_READ_MS, readSettings, SLOW_READ_MS, SWITCH_REACH_MS, switchesNow } from "../settings.ts";
import { capOverridesOf, resolveCaps } from "../spend/caps.ts";
import { spendWithSettings } from "../spend/guard.ts";
import { directoryStub, screenStub, userLibraryStub } from "../stubs.ts";
import { Answers, roundOf, type Said } from "./crowd-answers.ts";
import { Names } from "./crowd-names.ts";
import {
  actWindow,
  CODE_LINGER_MS,
  COUNT_MS,
  frameWindow,
  HELLO_MS,
  LATE_MS,
  LOOKS_MINUTE,
  lotOf,
  MAX_KEY_SOCKETS,
  MAX_PHONES,
  MAX_SEAT_FRAME_BYTES,
  MAX_SEATS,
  markOf,
  NET_FREE,
  newPass,
  OPENINGS_LIFE,
  type PhoneSocket,
  pausedView,
  quietest,
  SOCKETS_MINUTE,
  type Standing,
  seatOf,
  standingOf,
  voterOf,
  Window,
} from "./crowd-rules.ts";
import { type CrowdRoom, joinStageOf, type SeatHost, type StageAsk, type StageWord } from "./crowd-seam.ts";
import { type Duel, type DuelStart, endOf, FREE_MS, GAME, IDLE_MS, listedAs, ownKey } from "./duel.ts";
import { attempt } from "./effects.ts";
import { ModuleHost, OWNER, seatsOf } from "./modules.ts";
import { closeLateHellos, OPEN, safeSend } from "./sockets.ts";
import type { ScreenRow } from "./user-library-rules.ts";

const KEY = "crowd";
const ASKED = "asked";
const STAGE = "stage";
const MAX_CODE_DRAWS = 3;
/** While the database is slow the owner counts as last read for this long, so a suspended one keeps no room for longer. */
const OWNER_LAST_MS = MINUTE_MS;
/** The close code that tells a page to poll for a while (core/channel.js); nobody else on the way sends it. */
const FULL = 4013;

interface Kept extends CrowdRoom {
  ref: string;
  /** `markOf` the phone on each side of a game, in the order of the taps. A phone that comes back finds its own. */
  sides: string[];
  /** How many sit, those with a side among them, and nothing of who. */
  taken: number;
  /** `markOf` each tap whose seat was not heard from yet, so its repeat is the same seat. Each was counted: never over `MAX_SEATS`. */
  unanswered: string[];
  /** `markOf` each player the owner put out (`newPlayers`): refused under this salt. Each cost an opening, so few. */
  freed?: string[];
  /** What a key is checked with (crowd-rules.ts). A new one refuses every key given before. */
  salt: string;
  /** Counts `newPlayers`: a pass that took no seat before the last one opens nothing. */
  era: number;
  /** The typed code, the key of the link, and when both stop working: null while they stand on the Screen. */
  door: { code: string; key: string; closesAt: number | null } | null;
  /** Openings so far, and those already taken from the month's share and not yet used. */
  opened: number;
  lot: number;
  /** A game with no Screen, held here: set when it is made, and never after. */
  duel?: Duel;
  /** The owner as last read: an object that slept has it at hand when the next read is slow. */
  owner?: Owned;
}
const seatless = (): Pick<Kept, "sides" | "taken" | "unanswered" | "salt" | "era" | "door" | "opened" | "lot"> => ({
  ...{ sides: [], taken: 0, unanswered: [], salt: newSecret(), era: 0, door: null },
  ...{ opened: 0, lot: 0 },
});

/** `v`: the word it came with. `closedAt`: when a vote that was open here closed. */
interface Asked {
  v: number;
  ask: StageAsk;
  closedAt: number | null;
}
/** What one joins, with the word it came with; `is` null: nothing stands there. */
interface Stage {
  v: number;
  is: JoinStage | null;
}
/** What one phone's view holds beside the room's: which phone it is, its side of a game, and its answer in `round`. */
interface Own {
  mark?: string | null;
  play?: SeatPlay | undefined;
  mine?: { round: string; said: Said | null } | null | undefined;
}

interface Attachment extends PhoneSocket {
  /** When it was accepted: heard from then on, or from its last answered ping. */
  at: number;
}

/** The way of a duel's owner into it. */
type Opened = { key: string; code: string };

/** `gone`: suspended, being deleted or no member any more, which also ends the room. `out`: may not open it to anyone now. */
type Owner = "in" | "out" | "gone";
/** `at`: when the read began. */
interface Owned {
  at: number;
  is: Owner;
  admin: boolean;
}

const fail = <const E extends string>(error: E): { ok: false; error: E } => ({ ok: false, error });

const takenOf = (k: Kept): number => (k.players ? k.sides.length : k.taken);
const full = (k: Kept): boolean => takenOf(k) >= k.seats;
const isOut = (k: Kept, mark: string): boolean => k.freed?.includes(mark) === true;
/**
 * The game waits for a player: a side is free and its code stands. With the code hidden, whoever sits plays the owner; with
 * no Screen the owner is the one who sits, and always waits.
 */
const waits = (k: Kept): boolean => k.players && !full(k) && (!!k.duel || k.door?.closesAt === null);

export class Crowd extends DurableObject<Env> {
  private k: Kept | null;
  private readonly looks = new Window(LOOKS_MINUTE, MINUTE_MS);
  private readonly sockets = new Window(SOCKETS_MINUTE, MINUTE_MS);
  /** In memory alone: a phone's network is never stored, and one that is forgotten only counts anew. */
  private readonly nets = new Map<string, { seen: number; lot: number }>();
  private readonly filling = new Map<string, Promise<number>>();
  /** Marks no longer in `unanswered`, for a repeat that arrives after its seat was heard from. Never stored. */
  private readonly answeredLately = new Set<string>();
  private readonly frames = new Map<string, Window>();
  /** How fast each seat answers, by its mark: a socket's own window starts anew with the next socket. */
  private readonly pace = new Map<string, Window>();
  /** The same for a player's acts. */
  private readonly acts = new Map<string, Window>();
  /** Typed answers are on, as the switches last said. */
  private typed = false;
  private owned: Owned | null = null;
  /** The read of the owner under way, and the wait after which it counts as slow. */
  private asking: { read: Promise<Owner>; slow: Promise<null> } | null = null;
  private asked: Asked | null;
  private readonly answers: Answers;
  private readonly names: Names;
  /** Null: no word of it is here, and the Screen object is asked before the next view (`stageKnown`). */
  private stands: Stage | null;
  private finding: Promise<void> | null = null;
  /** The newest word of the stage. */
  private heard: number;
  /** Counts go to the Screen object one after another, so none lands after a newer one; `due`: rounds that wait for it. */
  private counting: Promise<void> = Promise.resolve();
  private readonly due = new Set<string>();
  /** The game of a duel; it holds none for a session, whose Screen object has it. */
  private readonly games: ModuleHost;
  /** The start of a duel while it runs: who asks for the game, or ends it, waits for it. */
  private starting: Promise<unknown> | null = null;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    this.games = new ModuleHost(ctx.storage.kv);
    const kept = ctx.storage.kv.get<Kept>(KEY);
    // One stored before `era` was kept is in its first, or past it if it had new players.
    this.k = kept ? { ...kept, era: kept.era ?? (kept.freed?.length ? 1 : 0) } : null;
    this.asked = ctx.storage.kv.get<Asked>(ASKED) ?? null;
    this.answers = new Answers(ctx.storage.kv);
    this.names = new Names(ctx.storage.kv);
    this.stands = ctx.storage.kv.get<Stage>(STAGE) ?? null;
    this.heard = this.asked?.v ?? 0;
    ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair(PING, PONG));
  }

  // ---- The room's side (crowd-seam.ts, routes/join.ts) ---------------------------------------------------------------

  /** The code for the Screen: the one that stands, else a new one. Refused before anything shows when nobody could join. */
  async show(ref: string, room: CrowdRoom): Promise<Result<JoinShown>> {
    if (Date.now() >= room.endsAt || room.seats < 1) return fail("wrong_state");
    if ((await this.owner(room.userId)) !== "in") return fail("join_paused");
    const held = this.k ?? { ref, ...seatless() };
    const { sessionId, userId, screenRef, endsAt, players } = room;
    const seats = Math.min(room.seats, MAX_SEATS);
    const owner = this.owned ? { owner: this.owned } : {};
    this.save({ ...held, sessionId, userId, screenRef, endsAt, players, seats, ...owner });
    await this.rearm();
    if (!(await this.stocked())) return fail("join_paused");
    const drawn = await this.draw();
    if (this.k && waits(this.k)) await this.tell();
    if (!this.k?.players || !full(this.k)) return drawn;
    // A code for no seat, though the last one be taken while it was drawn: the owner empties them first.
    await this.hide();
    return fail("session_full");
  }

  /**
   * A vote opens: the code for the Screen if nobody could answer it but the players of a game before, null if somebody
   * else sits or no code may come up.
   */
  async invite(ref: string, room: CrowdRoom): Promise<JoinShown | null> {
    const others = () => (this.k ? this.k.taken - this.k.sides.length : 0);
    if (others() > 0 || (await this.switches()).crowd !== "on") return null;
    const shown = await this.show(ref, room);
    if (!shown.ok) return null;
    if (others() < 1) return shown.value;
    // Somebody who had just scanned the one before sat down meanwhile.
    await this.hide();
    return null;
  }

  /** The code left the Screen: it works for a minute more, and never again (CROWD-06). */
  async hide(): Promise<void> {
    const door = this.k?.door;
    if (!this.k || door?.closesAt !== null) return;
    this.save({ ...this.k, door: { ...door, closesAt: Date.now() + CODE_LINGER_MS } });
    await this.route();
    if (this.k?.players) await this.tell();
  }

  /** Every seat is free again and every key given so far opens nothing; a code that stands is replaced (CROWD-05). */
  async empty(): Promise<Result<JoinShown | null>> {
    if (!this.k) return fail("wrong_state");
    const { door: old, duel } = this.k;
    // Of a duel the owner's own seat stays, and its socket.
    const sides = duel ? this.k.sides.slice(0, 1) : [];
    this.save({ ...this.k, salt: newSecret(), sides, taken: 0, unanswered: [], freed: [], door: null });
    this.answeredLately.clear();
    this.pace.clear();
    this.acts.clear();
    this.answers.clear();
    this.names.clear();
    this.stands = null;
    this.ctx.storage.kv.delete(STAGE);
    this.count();
    // A socket that has not said hello is nobody's yet, and is judged by the new salt.
    this.putOut((by) => sides.length === 0 || (!!by && by !== sides[0]));
    if (old) await this.unroute(old.code);
    return duel || old?.closesAt === null ? this.draw() : { ok: true, value: null };
  }

  /**
   * Both sides of the game are free, and a new code comes up for them. Who had one is out: neither its key nor the pass
   * before it opens anything again (CROWD-05), and whoever had only looked needs the new code. Everybody else keeps the
   * seat, and where no code may come up now the players keep theirs too.
   */
  async newPlayers(ref: string, room: CrowdRoom): Promise<Result<JoinShown>> {
    if (!this.k || this.k.duel) return fail("wrong_state");
    if ((await this.owner(room.userId)) !== "in" || !(await this.stocked())) return fail("join_paused");
    // The new code first: without one nobody leaves.
    const code = await this.reserve();
    if (!code) return fail("internal");
    const { k } = this;
    if (!k) {
      await this.unroute(code);
      return fail("screen_gone");
    }
    const { sides, door } = k;
    const unanswered = k.unanswered.filter((mark) => !sides.includes(mark));
    const freed = [...(k.freed ?? []), ...sides];
    const taken = Math.max(0, k.taken - sides.length);
    const next = { code, key: drawLinkKey(), closesAt: null };
    this.save({ ...k, sides: [], taken, unanswered, freed, era: k.era + 1, door: next });
    this.names.drop(sides);
    this.putOut((by, as) => !!by && (sides.includes(by) || (as === "watch" && !this.tapped(by))));
    if (door) await this.unroute(door.code);
    const shown = await this.show(ref, room);
    // `show` tells whoever sits that a side is free, unless it is refused.
    if (!shown.ok) await this.tell();
    return shown;
  }

  /** For the owner's phone: counts, never who. */
  async tally(): Promise<Pick<JoinTally, "shown" | "taken" | "phones">> {
    const { k } = this;
    const shown = k?.door?.closesAt === null ? this.shown(k.ref, k.door) : null;
    return { shown, taken: k ? takenOf(k) : 0, phones: this.open().length };
  }

  /** The Screen object's word that the game moved: what each side sees now. @returns whether anybody has a side */
  async play(plays: readonly SeatPlay[]): Promise<boolean> {
    await this.tell(plays);
    return (this.live()?.sides.length ?? 0) > 0;
  }

  /**
   * What each phone sees now, to the sides alone where only the game moved (`plays`); without it to everybody who sits:
   * what is asked, whether the game waits or whether a side is free has changed. `all`: to those who only look, too, since
   * the stage is theirs as well.
   */
  private async tell(plays?: readonly SeatPlay[], all = false): Promise<void> {
    await this.stageKnown();
    const on = await this.switches();
    const k = this.live();
    if (!k || on.crowd !== "on") return;
    // Of a duel this object knows them all, as they are now.
    const now = k.duel ? k.sides.map((_, seat) => this.duelPlay(seat)) : plays;
    for (const { ws, att } of this.open()) {
      if (all && att?.as === "watch") this.say(ws, { t: "state", view: this.view(k, "watch", { mark: att.by }) });
      if (att?.as !== "seat" || !att.by) continue;
      const seat = k.sides.indexOf(att.by);
      if (plays && seat < 0) continue;
      const own = { mark: att.by, play: now?.[seat] };
      this.say(ws, { t: "state", view: this.view(k, "seat", own) });
    }
  }

  /** The Screen object's word of what stands on the stage now, and what it asks. */
  async stage(word: StageWord): Promise<void> {
    const moved = this.follow(word);
    // The word may tell of a vote whose count was lost, or that another audience answered. A closed one that nobody here
    // answered keeps the count it came with.
    const ask = this.asked?.ask;
    if (ask && (ask.open || this.answers.any(roundOf(ask)))) this.count();
    if (moved) await this.tell(undefined, moved === "all");
  }

  /** Takes what stands on the stage from `word`, unless a newer one was heard. @returns whether that changed it */
  private stood({ v, stage }: StageWord): boolean {
    const was = this.stands;
    // A Screen object of the release before says nothing of it.
    if (stage === undefined || (was && (v < was.v || JSON.stringify(was.is) === JSON.stringify(stage)))) return false;
    this.stands = { v, is: stage };
    this.ctx.storage.kv.put(STAGE, this.stands);
    return true;
  }

  /**
   * Asks the Screen object what stands there where no word of it is here: after Empty All, or when this room was stored
   * before one was kept. However many wait for it, it is asked once; one that failed is asked again by the next.
   */
  private async stageKnown(): Promise<void> {
    if (!this.k || this.k.duel || this.stands) return;
    const { screenRef, sessionId } = this.k;
    this.finding ??= attempt("stage.now", async () => {
      const got = await screenStub(this.env, screenRef).stageNow(sessionId);
      // Over while it was asked: what is stored now would never be cleared.
      if (this.k?.sessionId !== sessionId) return;
      // Only this of it: what else it says is for the word that is on its way to everybody.
      if (got.ok) this.stood(got.value);
      this.stands ??= { v: 0, is: null };
    }).then(() => {
      this.finding = null;
    });
    await this.finding;
  }

  /** @returns whom anything they see may have changed for: whoever sits, or those who only look too; null: nobody */
  private follow(word: StageWord): "seats" | "all" | null {
    if (!this.k || word.v < this.heard) return null;
    const stood = this.stood(word);
    const moved = this.followAsk(word);
    return stood ? "all" : moved ? "seats" : null;
  }

  private followAsk({ v, seats, players, asked: ask }: StageWord): boolean {
    const { k, asked: was } = this;
    if (!k) return false;
    this.heard = v;
    const most = Math.min(seats, MAX_SEATS);
    const other = seats > 0 && (k.seats !== most || k.players !== players);
    if (other) this.save({ ...k, seats: most, players });
    if (JSON.stringify(ask) === JSON.stringify(was?.ask ?? null)) return other;
    const again = ask && was && roundOf(ask) === roundOf(was.ask) ? was : null;
    const closedAt = !again || ask?.open ? null : again.ask.open ? Date.now() : again.closedAt;
    this.asked = ask && { v, ask, closedAt };
    if (this.asked) this.ctx.storage.kv.put(ASKED, this.asked);
    else this.ctx.storage.kv.delete(ASKED);
    return true;
  }

  /**
   * The round's count goes to the Screen object after `wait`; what is answered until then goes with it, and it goes too
   * when the owner has moved on meanwhile.
   */
  private count(wait = 0): void {
    const ask = this.asked?.ask;
    if (!ask || this.due.has(roundOf(ask))) return;
    this.due.add(roundOf(ask));
    this.counting = this.counting.then(async () => {
      if (wait) await new Promise((done) => setTimeout(done, wait));
      this.due.delete(roundOf(ask));
      const tell = () => this.host((screen, id) => screen.seatCount(id, ask.item, this.answers.tally(ask)));
      const got = (await tell()) ?? (await tell());
      const moved = got?.ok ? this.follow(got.value) : null;
      if (moved) await this.tell(undefined, moved === "all");
    });
    this.ctx.waitUntil(this.counting);
  }

  async moveEnd(endsAt: number): Promise<void> {
    if (!this.k) return;
    this.save({ ...this.k, endsAt });
    await this.rearm();
    await this.route();
  }

  /** The session is over: every phone hears it, then nothing is left here. */
  async end(): Promise<void> {
    const { k } = this;
    if (!k) return;
    this.k = null;
    this.asked = null;
    this.stands = null;
    this.answers.forget();
    this.names.forget();
    this.games.purge();
    this.closeAll(encodeFrame({ t: "state", view: { state: "ended", now: Date.now() } satisfies JoinView }), "ended");
    await this.clear();
    if (k.door) await this.unroute(k.door.code);
    if (k.duel) await attempt("duel.ended", () => userLibraryStub(this.env, k.userId).screenEnded(k.sessionId));
  }

  // ---- A game from one phone to another (duel.ts) ----------------------------------------------------------------------

  /** Starts the game of the owner's file under `ref`, a new name; `held`: the file has a game already, under another. */
  duel(ref: string, start: DuelStart): Promise<Result<Opened | { held: ScreenRow }>> {
    const run = this.beginDuel(ref, start).finally(() => {
      this.starting = null;
    });
    this.starting = run;
    return run;
  }

  /** The game that runs here, for its owner. A code that a failed call left undrawn is drawn now. */
  async opened(): Promise<Result<Opened>> {
    await this.starting?.catch(() => null);
    const k = this.live();
    if (k?.duel && waits(k) && !k.door) {
      const drawn = await this.draw();
      if (!drawn.ok) return drawn;
      await this.tell();
    }
    return this.ownWay();
  }

  /** The key of the owner's seat, and the code. */
  private async ownWay(): Promise<Result<Opened>> {
    const { k } = this;
    if (!k?.duel) return fail("screen_gone");
    // It runs: "gone" would strike it off the owner's list.
    if (!k.door) return fail("wrong_state");
    return { ok: true, value: { key: `${k.ref}.${await ownKey(k.duel.salt)}`, code: k.door.code } };
  }

  private async beginDuel(ref: string, start: DuelStart): Promise<Result<Opened | { held: ScreenRow }>> {
    const { userId, bySession, fileId, module } = start;
    const now = Date.now();
    const [sessionId, salt] = [crypto.randomUUID(), newSecret()];
    const room: CrowdRoom = { sessionId, userId, endsAt: now + FREE_MS, screenRef: "", ...seatsOf(module) };
    const sides = [await markOf(await ownKey(salt))];
    // In the list before anybody can play, so that every end of the owner's reaches it (CROWD-18).
    const row = { sessionId, screenRef: listedAs(ref), bySession, label: "Two Phones", fileIds: [fileId] };
    const stands = await userLibraryStub(this.env, userId).gameStarted({ ...row, startedAt: now });
    if (!stands) return fail("session_full");
    if (stands.sessionId !== sessionId) return { ok: true, value: { held: stands } };
    this.save({ ...room, ref, ...seatless(), sides, duel: { salt, fileId, startedAt: now, v: 1 } });
    this.games.open(GAME, module, start);
    // A saved game that is over is no game to play.
    if (!this.games.clock(GAME, false)) this.games.open(GAME, module, { ...start, saved: null });
    // Read anew after the row stands, not by a read that began before it: a suspension meanwhile finds the one or the other.
    await this.asking?.read;
    this.owned = null;
    const shown = this.games.view(GAME, OWNER) ? await this.show(ref, room) : fail("wrong_state");
    if (shown.ok) return this.ownWay();
    await this.end();
    return shown;
  }

  /** The owner's own phone frees the other seat, for a new code, or ends the game: with joining switched off too. */
  async duelAct(secret: string, asked: DuelAct): Promise<Result<JoinView>> {
    const { act } = asked;
    const own = await this.ownDuel(secret);
    if (!own.ok) return own;
    if (act === "end") {
      await this.end();
      return { ok: true, value: { state: "ended", now: Date.now() } };
    }
    if (act === "saved") {
      const { k } = this;
      // One that is over stays with its old file: the new one is for the next game.
      if (k?.duel && this.games.clock(GAME, !waits(k))) {
        this.save({ ...k, duel: { ...k.duel, fileId: asked.fileId } });
        await userLibraryStub(this.env, k.userId).gameSaved(k.sessionId, asked.fileId);
      }
      return this.seen(secret);
    }
    const stop = await this.stop();
    if (stop) return fail(stop);
    // Tapped while nobody was in, and somebody has sat down since.
    if (act === "code" && this.k && full(this.k)) return fail("session_full");
    // The clock stands until somebody sits.
    this.games.clock(GAME, false);
    this.moved(FREE_MS);
    const drawn = await this.empty();
    await this.rearm();
    await this.tell();
    return drawn.ok ? this.seen(secret) : drawn;
  }

  /** The text Save writes into the file the game began with. */
  async duelFile(secret: string): Promise<Result<{ fileId: string; text: string }>> {
    const own = await this.ownDuel(secret);
    if (!own.ok) return own;
    const text = this.games.file(GAME);
    return text === null ? fail("wrong_state") : { ok: true, value: { fileId: own.value.fileId, text } };
  }

  /** The member's own object ends it, as it ends a Screen's session (`Screen.endFromOwner`). */
  async endFromOwner(userId: string, sessionId: string): Promise<Result<null>> {
    await this.starting?.catch(() => null);
    const { k } = this;
    if (k?.duel && k.userId === userId && k.sessionId === sessionId) await this.end();
    return { ok: true, value: null };
  }

  private async ownDuel(secret: string): Promise<Result<Duel>> {
    const found = await this.standing(secret);
    if (!found.ok) return found;
    const duel = this.k?.duel;
    return duel?.salt === found.salt ? { ok: true, value: duel } : fail("wrong_state");
  }

  /** Something of the game changed: it is a newer view, and lives `wait` from now. The alarm asks for the end as it stands. */
  private moved(wait: number): void {
    const { k } = this;
    if (!k?.duel) return;
    this.save({ ...k, endsAt: endOf(k.duel, Date.now(), wait), duel: { ...k.duel, v: k.duel.v + 1 } });
  }

  private duelPlay(seat: number): SeatPlay {
    return { v: this.k?.duel?.v ?? 0, seat, game: this.games.seat(GAME, seat) };
  }

  /** This object as the judge of its own game: judged and written in one step, as the Screen object does it. */
  private readonly own: SeatHost = {
    // No audience, and no stage: only a Screen has one.
    seatCount: async () => fail("wrong_state"),
    stageNow: async () => fail("wrong_state"),
    seatPlay: async (_id, seat) => ({ ok: true, value: this.duelPlay(seat) }),
    seatAct: async (_id, seat, { item, seq, act }) => {
      if (item !== GAME) return fail("wrong_state");
      if (tooFar({ seq, now: Date.now() })) return fail("bad_request");
      if (this.games.take(GAME, { seq, do: "act", act }, { role: "player", seat })) {
        this.moved(IDLE_MS);
        await this.tell();
      }
      return { ok: true, value: this.duelPlay(seat) };
    },
  };

  // ---- The audience's side -------------------------------------------------------------------------------------------

  /**
   * A phone looks: it gets a pass to watch with and takes no seat (CROWD-07). An unknown, a closed and an ended code read
   * the same (CROWD-01). `given` is a typed code or a link's tail, and each is compared with its own kind alone.
   */
  async look(given: string, net: string): Promise<Result<{ pass: string; view: JoinView }>> {
    const link = joinLink(given);
    const stands = () => {
      const k = this.live();
      const held = link ? k?.door?.key : k?.door?.code;
      return k && held && safeEqual(held, link ? link.slice(22) : given) && this.admits(k) ? k : null;
    };
    const first = stands();
    if (!first) return fail("code_unknown");
    if (!this.looks.hit(Date.now())) return fail("rate_limited");
    if (first.opened >= OPENINGS_LIFE) return fail("session_full");
    if ((await this.owner(first.userId)) !== "in") return fail("code_unknown");
    await this.stageKnown();
    const secret = await newPass(first.salt, first.era);
    // The room's own share first, so a room that has none keeps no count of the networks that knock.
    if (!(await this.stocked()) || !(await this.netStocked(net))) return fail("join_paused");
    // Many phones wait for one lot, and those ahead may have used it up.
    while (this.k && this.k.lot < 1) if (!(await this.stocked())) return fail("join_paused");
    const k = stands();
    if (!k || k.salt !== first.salt || k.era !== first.era) return fail("code_unknown");
    if (k.opened >= OPENINGS_LIFE) return fail("session_full");
    this.save({ ...k, opened: k.opened + 1, lot: k.lot - 1 });
    return { ok: true, value: { pass: `${k.ref}.${secret}`, view: this.view(k, "watch") } };
  }

  /**
   * The tap. A pass becomes a seat while the code still works; the same pass always becomes the same seat. One who sits
   * already and taps takes a side of the game on the stage, if one is free. `name`: the nickname as typed, for a new seat
   * alone; one that may not stand takes none.
   */
  async sit(secret: string, name?: string): Promise<Result<{ key: string; view: JoinView }>> {
    const found = await this.standing(secret);
    if (!found.ok) return found;
    const key = await seatOf(found.salt, secret);
    const tap = await markOf(secret);
    const stop = await this.stop();
    if (stop) return fail(stop);
    const k = this.live();
    if (!k) return fail("screen_gone");
    const known = this.tapped(tap);
    const late = found.as === "watch" && !known && found.era !== k.era;
    if (k.salt !== found.salt || late || isOut(k, tap)) return fail("pairing_invalid");
    if (found.as === "watch" && !known) {
      if (!this.admits(k)) return fail("code_unknown");
      if (full(k)) return fail("session_full");
      if (this.names.give(tap, name) === null) return fail("name_refused");
      const sat = { ...k, taken: k.taken + 1 };
      this.save(k.players ? { ...sat, sides: [...k.sides, tap] } : { ...sat, unanswered: [...k.unanswered, tap] });
      if (k.duel && this.k && full(this.k)) {
        // Nobody here has Resume: a game that was begun before goes on now that both are in.
        this.games.clock(GAME, true);
        this.moved(IDLE_MS);
      }
    } else if (found.as === "seat" && this.sideFor(k, tap)) this.save({ ...k, sides: [...k.sides, tap] });
    if (this.k?.players && full(this.k)) {
      // The others offer a side no more: `hide` tells them where the code still stood.
      if (this.k !== k && k.door?.closesAt !== null) await this.tell();
      // On a tap sent again too: the word that takes the code down may have been lost.
      await this.close();
    }
    const own = { mark: tap, play: await this.playFor(tap), mine: await this.mine(secret) };
    return { ok: true, value: { key: `${k.ref}.${key}`, view: this.view(this.k ?? k, "seat", own) } };
  }

  /** Whether the phone known by `mark`, which has a seat, may take a side of the game on the stage with one more tap. */
  private sideFor(k: Kept, mark: string): boolean {
    return k.players && !k.sides.includes(mark) && !full(k) && this.admits(k);
  }

  /** The game is complete: its code leaves the Screen by itself. Tried twice, unless the seats were emptied meanwhile. */
  private async close(): Promise<void> {
    await this.hide();
    for (let tries = 0; tries < 2; tries++) {
      const { k } = this;
      // A duel's code stands on the owner's phone alone, which `hide` has told.
      if (!k || k.duel || !full(k)) return;
      const { sessionId, endsAt, screenRef } = k;
      const lost = await attempt("join.close", () =>
        screenStub(this.env, screenRef).joinShown({ sessionId, endsAt }, null),
      );
      if (!lost) return;
    }
  }

  /** What the player known by `mark` sees of the game. Undefined: no player, or the Screen object did not answer. */
  private async playFor(mark: string): Promise<SeatPlay | undefined> {
    const seat = this.k?.sides.indexOf(mark) ?? -1;
    if (seat < 0) return undefined;
    const got = await this.host((screen, id) => screen.seatPlay(id, seat));
    return got?.ok ? got.value : undefined;
  }

  /**
   * Asks who holds the game: the Screen object, or this one for a duel, as it was when the game was made. Null: no answer.
   * A session it runs no more ends here too, had its word been lost.
   */
  private async host<T>(ask: (screen: SeatHost, sessionId: string) => Promise<Result<T>>): Promise<Result<T> | null> {
    const { k } = this;
    if (!k) return null;
    let got: Result<T> | null = null;
    await attempt("seat.host", async () => {
      got = await ask(k.duel ? this.own : screenStub(this.env, k.screenRef), k.sessionId);
    });
    const answer = got as Result<T> | null;
    if (answer?.ok === false && answer.error === "screen_gone") await this.end();
    return answer;
  }

  /**
   * A player's act, by socket or by request alike (CROWD-08): which side it is for comes from the key alone, and the Screen
   * object judges it.
   */
  async act(secret: string, act: SeatAct): Promise<Result<JoinView>> {
    const found = await this.standing(secret);
    if (!found.ok) return found;
    // A pass and the seat it became share a mark.
    if (found.as !== "seat") return fail("wrong_state");
    const mark = await markOf(secret);
    if (!this.within(this.acts, mark, actWindow)) return fail("rate_limited");
    const stop = await this.stop();
    if (stop) return fail(stop);
    const shut = await this.shut();
    const k = this.live();
    if (!k) return fail("screen_gone");
    // Emptied meanwhile, it has none.
    const seat = k.sides.indexOf(mark);
    if (seat < 0 || shut) return fail(shut ?? "wrong_state");
    // Else White starts Black's clock while Black is still scanning.
    const done = await this.host((screen, id) =>
      waits(k) ? screen.seatPlay(id, seat) : screen.seatAct(id, seat, act),
    );
    if (!done) return fail("internal");
    return done.ok ? { ok: true, value: this.view(this.k ?? k, "seat", { mark, play: done.value }) } : done;
  }

  /** Counts one more for the seat known by `mark`, whose key was checked. @returns whether it is still allowed */
  private within(counts: Map<string, Window>, mark: string, made: () => Window): boolean {
    const window = counts.get(mark) ?? made();
    counts.set(mark, window);
    return window.hit(Date.now());
  }

  /**
   * An answer, by socket or by request alike (CROWD-11). One that comes too late, to another question or after a newer one
   * changes nothing and is no error: the view says what is stored.
   */
  async answer(secret: string, { round, seq, answer }: Answer): Promise<Result<JoinView>> {
    const found = await this.standing(secret);
    if (!found.ok) return found;
    if (found.as !== "seat") return fail("wrong_state");
    const [mark, voter] = [await markOf(secret), await voterOf(secret, round)];
    if (!this.within(this.pace, mark, frameWindow)) return fail("rate_limited");
    const stop = await this.stop();
    if (stop) return fail(stop);
    const shut = await this.shut();
    const k = this.live();
    if (!k) return fail("screen_gone");
    if (k.salt !== found.salt || isOut(k, mark)) return fail("pairing_invalid");
    const { asked } = this;
    if (shut) return fail(shut);
    if (asked && roundOf(asked.ask) === round && this.takes(asked)) {
      const choice = answerOf(asked.ask, answer);
      if (choice === null) return fail("bad_request");
      if (this.answers.put(round, voter, { seq, choice })) this.count(COUNT_MS);
    }
    const mine = await this.mine(secret);
    return { ok: true, value: this.view(this.k ?? k, "seat", { mark, mine }) };
  }

  /** Whether an answer still counts: on its way when the vote closed, it does, unless the result is out. */
  private takes({ ask, closedAt }: Asked): boolean {
    const late = !ask.shown && closedAt !== null && Date.now() - closedAt < LATE_MS;
    return this.asks(ask) && (ask.open || late);
  }

  /** Typed answers can be switched off in the middle of a vote: the phones are asked nothing then (CROWD-15). */
  private asks({ options }: StageAsk): boolean {
    return options > 0 || this.typed;
  }

  /** What this phone answered to what is asked now. */
  private async mine(secret: string): Promise<Own["mine"]> {
    if (!this.asked) return null;
    const round = roundOf(this.asked.ask);
    const voter = await voterOf(secret, round);
    return { round, said: this.answers.of(round, voter) };
  }

  /** The poll of a phone without a socket. */
  async seen(secret: string): Promise<Result<JoinView>> {
    const found = await this.standing(secret);
    if (!found.ok) return found;
    const mark = await markOf(secret);
    const sits = found.as === "seat";
    if (sits) this.answered(mark);
    await this.switches();
    const own = sits ? { mark, play: await this.playFor(mark), mine: await this.mine(secret) } : { mark };
    return this.k ? { ok: true, value: this.view(this.k, found.as, own) } : fail("screen_gone");
  }

  /** Whether the pass known by `mark` became a seat, as far as this object still knows. */
  private tapped(mark: string): boolean {
    const { sides = [], unanswered = [] } = this.k ?? {};
    if (sides.includes(mark) || unanswered.includes(mark) || this.answeredLately.has(mark)) return true;
    // Each seat has a name, and it outlives a sleep.
    return this.names.of(mark) !== null;
  }

  /** The seat's own key came: its tap was answered, and is forgotten. */
  private answered(mark: string): void {
    const { k } = this;
    if (!k?.unanswered.includes(mark)) return;
    this.answeredLately.add(mark);
    this.save({ ...k, unanswered: k.unanswered.filter((m) => m !== mark) });
  }

  override async fetch(): Promise<Response> {
    const now = Date.now();
    if (!this.live()) return refuse("screen_gone");
    if (!this.sockets.hit(now)) return refuse("rate_limited");
    const held = this.open();
    if (held.length >= MAX_PHONES) {
      const least = quietest(held);
      if (!least) return refuse("session_full");
      this.drop(least.ws, FULL, "full");
    }
    const [client, server] = Object.values(new WebSocketPair()) as [WebSocket, WebSocket];
    this.ctx.acceptWebSocket(server);
    const att: Attachment = { id: newRef(), authed: false, as: null, by: null, at: now, helloBy: now + HELLO_MS };
    server.serializeAttachment(att);
    await this.rearm();
    return new Response(null, { status: 101, webSocket: client });
  }

  override async webSocketMessage(ws: WebSocket, message: string | ArrayBuffer): Promise<void> {
    const att = ws.deserializeAttachment() as Attachment | null;
    if (!att) return this.drop(ws, 1011, "gone");
    if (typeof message !== "string" || utf8(message).length > MAX_SEAT_FRAME_BYTES) return this.drop(ws, 1008, "frame");
    const window = this.frames.get(att.id) ?? frameWindow();
    this.frames.set(att.id, window);
    if (!window.hit(Date.now())) return this.drop(ws, 1008, "rate");
    let raw: unknown;
    try {
      raw = JSON.parse(message);
    } catch {
      return this.drop(ws, 1008, "frame");
    }
    const parsed = seatFrameIn.safeParse(raw);
    if (!parsed.success) return this.drop(ws, 1008, "frame");
    if (!this.live()) return this.drop(ws, 1000, "ended");
    const frame = parsed.data;
    if (frame.t === "ping") return safeSend(ws, PONG);
    if (frame.t === "hello") return att.authed ? this.drop(ws, 1008, "hello") : this.hello(ws, att, frame.key);
    if (att.as !== "seat") return this.drop(ws, 1008, "hello");
    const act = socketAct.safeParse(frame.act);
    const cred = act.success ? parseCredential(act.data.key) : null;
    // Its frames pass no Worker, so the switch and the owner are asked here, each time (CROWD-20).
    const stop = act.success ? null : await this.stop();
    const got: Result<JoinView> = !act.success
      ? fail(stop ?? "wrong_state")
      : !cred || cred.ref !== this.k?.ref || (await markOf(cred.secret)) !== att.by
        ? fail("pairing_invalid")
        : await ("item" in act.data ? this.act(cred.secret, act.data) : this.answer(cred.secret, act.data));
    if (!this.live()) return;
    if (act.success && "item" in act.data) {
      const { seq } = act.data;
      return this.say(ws, { t: "acted", seq, ...(got.ok ? { view: got.value } : { code: got.error }) });
    }
    if (got.ok) return this.say(ws, { t: "state", view: got.value });
    if (got.error === "join_paused") return this.say(ws, { t: "state", view: pausedView() });
    this.say(ws, { t: "error", code: got.error, now: Date.now() });
  }

  override async webSocketClose(ws: WebSocket): Promise<void> {
    this.forget(ws);
  }

  override async webSocketError(ws: WebSocket): Promise<void> {
    this.forget(ws);
  }

  /** The end's own clock, should the room's word never come (CROWD-17), and the sockets that never said hello. */
  override async alarm(): Promise<void> {
    // Nothing this version reads: whatever another left here goes.
    if (!this.k) return this.clear();
    if (Date.now() >= this.k.endsAt) return this.end();
    closeLateHellos(this.open(), Date.now());
    await this.rearm();
  }

  // ---- internals -----------------------------------------------------------------------------------------------------

  private config(): Config {
    const result = configFor(this.env);
    if (!result.ok) throw new Error("config invalid");
    return result.config;
  }

  private save(k: Kept): void {
    this.k = k;
    this.ctx.storage.kv.put(KEY, k);
  }

  /** Everything here, the alarm with it (compatibility date 2026-02-24 and later), in one step. */
  private async clear(): Promise<void> {
    await this.ctx.storage.deleteAll();
  }

  /** The room while its session runs. Past the end it is ended here, whatever became of the alarm. */
  private live(): Kept | null {
    if (this.k && Date.now() >= this.k.endsAt) this.ctx.waitUntil(this.end());
    return this.k;
  }

  /** Whether the code still works, on the Screen or just hidden. */
  private admits(k: Kept): boolean {
    return k.door !== null && (k.door.closesAt === null || Date.now() < k.door.closesAt);
  }

  /** The code to type, and the address with the long key, which the QR holds. */
  private shown(ref: string, { code, key }: { code: string; key: string }): JoinShown {
    return { code, url: `${this.config().origin}${joinPath(ref + key)}` };
  }

  private async draw(): Promise<Result<JoinShown>> {
    for (let i = 0; i < MAX_CODE_DRAWS; i++) {
      const before = this.k;
      if (!before) return fail("wrong_state");
      if (before.door?.closesAt === null) {
        // Again, since the word of a longer session may not have reached the Directory.
        await this.route();
        return { ok: true, value: this.shown(before.ref, before.door) };
      }
      const code = drawCode(CODE_LENGTH, JOIN_FIRST);
      if ((await directoryStub(this.env, "join").put(code, before.ref, before.endsAt, false)) !== "ok") continue;
      const { k } = this;
      // Two taps on Show at once: the first one's code stands.
      if (!k || k.door?.closesAt === null) {
        await this.unroute(code);
        continue;
      }
      const door = { code, key: drawLinkKey(), closesAt: null };
      this.save({ ...k, door });
      if (k.door) await this.unroute(k.door.code);
      return { ok: true, value: this.shown(k.ref, door) };
    }
    return fail("internal");
  }

  /** A new code that leads here and stands nowhere yet; null: none could be had. */
  private async reserve(): Promise<string | null> {
    for (let i = 0; i < MAX_CODE_DRAWS; i++) {
      const { k } = this;
      if (!k) return null;
      const code = drawCode(CODE_LENGTH, JOIN_FIRST);
      let put = "";
      await attempt("join.reserve", async () => {
        put = await directoryStub(this.env, "join").put(code, k.ref, k.endsAt, false);
      });
      if (put === "ok") return code;
    }
    return null;
  }

  /**
   * The Directory routes the code for as long as it works. A failed call is made once more; after that the time before
   * stands, and `show` sends it again.
   */
  private async route(): Promise<void> {
    for (let tries = 0; tries < 2; tries++) {
      // Read for each call: the code or its time may have changed meanwhile.
      const { k } = this;
      if (!k?.door) return;
      const { code, closesAt } = k.door;
      const until = Math.min(k.endsAt, closesAt ?? k.endsAt);
      if (!(await attempt("join.route", () => directoryStub(this.env, "join").put(code, k.ref, until, false)))) return;
    }
  }

  private async unroute(code: string): Promise<void> {
    await attempt("join.unroute", () => directoryStub(this.env, "join").close(code));
  }

  /**
   * Whether the room's owner may have an audience now, judged as a member's own request is, read once in a while; a hall
   * that answers in one second waits for one read. A slow one is not waited out while the last answer may still count.
   */
  private async owner(userId: string): Promise<Owner> {
    if (this.owned && Date.now() - this.owned.at < SWITCH_REACH_MS) return this.owned.is;
    this.asking ??= {
      read: this.askOwner(userId).finally(() => {
        this.asking = null;
      }),
      slow: new Promise((done) => setTimeout(done, SLOW_READ_MS, null)),
    };
    const { read, slow } = this.asking;
    const last = this.owned ?? this.k?.owner;
    if (!last || Date.now() - last.at + SLOW_READ_MS >= OWNER_LAST_MS) return read;
    const is = await Promise.race([read, slow]);
    if (is) return is;
    this.owned ??= last;
    return this.owned.is;
  }

  private async askOwner(userId: string): Promise<Owner> {
    const now = Date.now();
    let timer: ReturnType<typeof setTimeout> | null = null;
    // One that never ends would hold up everybody who asks after it.
    const lost = new Promise<null>((done) => {
      timer = setTimeout(done, LOST_READ_MS, null);
    });
    const read = await Promise.race([this.readOwner(userId), lost]).catch(() => null);
    clearTimeout(timer);
    // Unread: nobody new, and nobody inside is thrown out for it.
    if (read === null) {
      console.error(JSON.stringify({ evt: "crowd_owner_unread" }));
      return "out";
    }
    this.owned = { at: now, ...read };
    if (this.k) this.save({ ...this.k, owner: this.owned });
    if (read.is === "gone") await this.end();
    return read.is;
  }

  private async readOwner(userId: string): Promise<{ is: Owner; admin: boolean }> {
    const row = await dbOf(this.env.DB)
      .prepare("SELECT tid, email_norm, status, suspended_at FROM app_user WHERE id = ?")
      .bind(userId)
      .first<{ tid: string; email_norm: string | null; status: string; suspended_at: number | null }>();
    if (row?.tid !== "email" || row.status !== "active" || row.suspended_at !== null)
      return { is: "gone", admin: false };
    const { account } = this.config();
    const admin = row.email_norm !== null && account.adminEmails.has(row.email_norm);
    return { is: admitted(await launchState(this.env), account, row.email_norm) ? "in" : "out", admin };
  }

  /** Why nobody here may act now: the switch, or an owner who is gone (the room ends with them). Null: go on. */
  private async stop(): Promise<"join_paused" | "screen_gone" | null> {
    if (!this.k || (await this.owner(this.k.userId)) === "gone") return "screen_gone";
    return (await this.switches()).crowd === "on" ? null : "join_paused";
  }

  /**
   * Why no module may be played here, null: go on; after `stop`, which read whether the owner is the admin. Not read, it is
   * `internal`: the phone tries again.
   */
  private async shut(): Promise<"wrong_state" | "internal" | null> {
    const { modules } = await this.switches();
    if (await modulesOpen(modules, () => this.owned?.admin === true)) return null;
    return modules === "admin_only" && !this.owned ? "internal" : "wrong_state";
  }

  private async switches() {
    const on = await switchesNow(this.env);
    this.typed = on.crowd_text === "on";
    return on;
  }

  private async standing(
    secret: string,
  ): Promise<
    { ok: true; as: Standing; salt: string; era: number } | { ok: false; error: "screen_gone" | "pairing_invalid" }
  > {
    await this.stageKnown();
    const k = this.live();
    if (!k) return fail("screen_gone");
    const { era } = k;
    const mark = await markOf(secret);
    for (const salt of k.duel ? [k.duel.salt, k.salt] : [k.salt]) {
      // A tap whose answer was lost is asked again with the pass of its own era.
      const as = await standingOf(salt, secret, era, this.tapped(mark) ? 0 : era);
      // Emptied while it was looked up: the salt of before opens nothing.
      if (!as || !this.k || ![this.k.salt, this.k.duel?.salt].includes(salt)) continue;
      if (as === "watch" && this.k.era !== era && !this.tapped(mark)) continue;
      if (!isOut(this.k, mark)) return { ok: true, as, salt, era };
    }
    return fail(this.k ? "pairing_invalid" : "screen_gone");
  }

  /**
   * What a phone may see: nothing of the others but whether a seat is free and whether anybody answered.
   */
  private view(k: Kept, as: Standing, { mark, play, mine }: Own = {}): JoinView {
    // A pass whose tap was never answered has its own seat to come back to, also where that seat filled the room.
    const own = as === "watch" && !!mark && this.tapped(mark);
    const free = k.players && as === "seat" ? waits(k) : own || !full(k);
    const now = { free, endsAt: k.endsAt, now: Date.now() };
    const asked = as === "seat" ? this.askedView(mine) : null;
    const side = as === "seat" && !!mark && this.sideFor(k, mark);
    // The first side of a duel is the owner's, and the code is for that phone alone.
    const host = !!k.duel && play?.seat === 0;
    const shown = host && waits(k) && k.door?.closesAt === null ? this.shown(k.ref, k.door) : null;
    const game = k.duel && this.games.module(GAME);
    // The file's name is the owner's alone: no big screen shows it.
    const stage = game ? joinStageOf({ module: game, title: "" }, false) : this.stands?.is;
    const name = as === "seat" && mark ? this.names.of(mark) : null;
    return {
      ...{ state: "open", paused: false, seated: as === "seat", ...now },
      ...(stage && { stage }),
      ...(name !== null && { name }),
      ...(k.duel && { duel: { host, shown } }),
      ...(play && { play }),
      ...(asked && { asked }),
      ...(side && { side }),
    };
  }

  private askedView(mine: Own["mine"]): AskedView | null {
    if (!this.asked || !this.asks(this.asked.ask)) return null;
    const { v, ask } = this.asked;
    const { item, module, version, open, state } = ask;
    const round = roundOf(ask);
    const own = mine?.round === round ? { mine: mine.said?.choice ?? null, seq: mine.said?.seq ?? 0 } : {};
    return { v, item, module, version, round, open, state, begun: this.answers.any(round), ...own };
  }

  // ---- The month's share (CROWD-19) ----------------------------------------------------------------------------------

  /** One call for a new lot at a time for each count; phones that come meanwhile wait for the same answer. */
  private lot(name: string, meter: "joined" | "joined_net", scope: string): Promise<number> {
    const under = this.filling.get(name);
    if (under) return under;
    const run = this.takeLot(meter, scope).finally(() => this.filling.delete(name));
    this.filling.set(name, run);
    return run;
  }

  private async takeLot(meter: "joined" | "joined_net", scope: string): Promise<number> {
    const caps = resolveCaps(
      this.env as unknown as Record<string, unknown>,
      capOverridesOf(await readSettings(this.env)),
    );
    const spend = await spendWithSettings(this.env);
    // Near a cap a whole lot no longer fits: then one by one, so the cap refuses at the exact phone.
    for (const n of new Set([lotOf(this.k?.seats ?? 1, caps.join_block, this.k?.opened ?? 0), 1])) {
      const taken = await spend.take(meter, n, scope);
      if (taken.ok) return n;
      // Unreachable is no yes: nobody new comes in, and whoever is in goes on.
      if (taken.reason !== "cap_hit") return 0;
    }
    return 0;
  }

  /** Whether the room has an opening to give away; with none left it takes a new lot. */
  private async stocked(): Promise<boolean> {
    if (!this.k) return false;
    if (this.k.lot > 0) return true;
    const first = !this.filling.has("all");
    const got = await this.lot("all", "joined", this.k.userId);
    if (first && got > 0 && this.k) this.save({ ...this.k, lot: this.k.lot + got });
    return got > 0;
  }

  /** The same for one network's day, past the few that count for nobody. */
  private async netStocked(net: string): Promise<boolean> {
    const own = this.nets.get(net) ?? { seen: 0, lot: 0 };
    this.nets.set(net, own);
    own.seen += 1;
    if (own.seen <= NET_FREE) return true;
    while (own.lot < 1) {
      const first = !this.filling.has(net);
      const got = await this.lot(net, "joined_net", net);
      if (got < 1) return false;
      if (first) own.lot += got;
    }
    own.lot -= 1;
    return true;
  }

  // ---- Sockets -------------------------------------------------------------------------------------------------------

  private open(): { ws: WebSocket; att: Attachment | null; heardAt: number }[] {
    return this.ctx
      .getWebSockets()
      .filter((ws) => ws.readyState === OPEN)
      .map((ws) => {
        const att = ws.deserializeAttachment() as Attachment | null;
        const pong = this.ctx.getWebSocketAutoResponseTimestamp(ws)?.getTime() ?? 0;
        return { ws, att, heardAt: Math.max(att?.at ?? 0, pong) };
      });
  }

  /** The key is the first frame, never in an address. */
  private async hello(ws: WebSocket, att: Attachment, key: string): Promise<void> {
    const on = await this.switches();
    const cred = parseCredential(key);
    const by = await markOf(cred?.secret ?? "");
    const found = cred?.ref === this.k?.ref && cred ? await this.standing(cred.secret) : fail("pairing_invalid");
    if (!found.ok || !this.k) {
      this.say(ws, { t: "error", code: found.ok ? "screen_gone" : found.error, now: Date.now() });
      return this.drop(ws, 1008, "auth");
    }
    ws.serializeAttachment({ ...att, authed: true, as: found.as, by } satisfies Attachment);
    if (found.as === "seat") this.answered(by);
    const others = this.open().filter((s) => s.att?.by === by && s.att.id !== att.id);
    others.sort((a, b) => (b.att?.at ?? 0) - (a.att?.at ?? 0));
    for (const old of others.slice(MAX_KEY_SOCKETS - 1)) this.drop(old.ws, FULL, "tabs");
    if (on.crowd !== "on") return this.say(ws, { t: "state", view: pausedView() });
    const sits = found.as === "seat";
    const own =
      sits && cred ? { mark: by, play: await this.playFor(by), mine: await this.mine(cred.secret) } : { mark: by };
    if (this.k) this.say(ws, { t: "state", view: this.view(this.k, found.as, own) });
  }

  private say(ws: WebSocket, frame: { t: string } & Record<string, unknown>): void {
    safeSend(ws, encodeFrame(frame));
  }

  /** The sockets of whoever `out` names, by its mark and standing (null before its hello): their keys open nothing any more. */
  private putOut(out: (by: string | null, as: Standing | null) => boolean): void {
    this.closeAll(encodeFrame({ t: "error", code: "pairing_invalid", now: Date.now() }), "emptied", out);
  }

  private closeAll(
    last: string,
    reason: string,
    which: (by: string | null, as: Standing | null) => boolean = () => true,
  ): void {
    for (const { ws, att } of this.open()) {
      if (!which(att?.by ?? null, att?.as ?? null)) continue;
      safeSend(ws, last);
      this.drop(ws, 1000, reason);
    }
  }

  private drop(ws: WebSocket, code: number, reason: string): void {
    this.forget(ws);
    try {
      ws.close(code, reason);
    } catch {
      // already closed
    }
  }

  private forget(ws: WebSocket): void {
    const id = (ws.deserializeAttachment() as Attachment | null)?.id;
    if (id) this.frames.delete(id);
  }

  /** One alarm: the session's end, or a socket's hello due before it. */
  private async rearm(): Promise<void> {
    if (!this.k) return;
    const hellos = this.open().flatMap(({ att }) => (att && !att.authed ? [att.helloBy] : []));
    const next = Math.min(this.k.endsAt, ...hellos);
    if ((await this.ctx.storage.getAlarm()) !== next) await this.ctx.storage.setAlarm(next);
  }
}
