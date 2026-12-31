// A session's crowd for the tests: the room that lets an audience join, and phones that do.
import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { expect } from "vitest";
import { SCREEN_STATE } from "../public/js/shared/session.js";
import type { JoinView, SeatPlay } from "../src/shared/contract/join.ts";
import { type CrowdRoom, crowdRef } from "../src/worker/do/crowd-seam.ts";
import type { Machine } from "../src/worker/machine.ts";
import { crowdStub } from "../src/worker/stubs.ts";
import {
  type ApiOptions,
  api,
  d1,
  member,
  openSocket,
  type Reply,
  screenObject,
  screenSocket,
  type View,
} from "./harness.ts";
import { approveAs, libraryFile, listed, pairedMember, ready } from "./library-live.ts";

const HOUR = 3_600_000;

export const setRow = (key: string, value: string) =>
  d1("INSERT OR REPLACE INTO setting (key, value, updated_at) VALUES (?, ?, 0)", key, value);

const refFor = (sessionId: string) => {
  const { HASH_PEPPER: hashPepper } = env as unknown as { HASH_PEPPER: string };
  return crowdRef({ hashPepper }, sessionId);
};

/** A room whose code stands on the Screen; its seats are an audience's, with no Screen object behind them. */
export async function room(over: Partial<CrowdRoom> = {}) {
  const userId = over.userId ?? (await member()).id;
  const made: CrowdRoom = {
    ...{ sessionId: crypto.randomUUID(), endsAt: Date.now() + HOUR, seats: 2, players: false, screenRef: "none" },
    ...over,
    userId,
  };
  const ref = await refFor(made.sessionId);
  const stub = crowdStub(env, ref);
  const show = async () => {
    const shown = await stub.show(ref, made);
    if (!shown.ok) throw new Error(`no code: ${shown.error}`);
    return shown.value.code;
  };
  return { ...made, ref, stub, show, code: await show() };
}

/** What an owner's phone asks about its session's crowd. */
export const askWith = (pid: string) => ({
  act: (act: string) => api<View>("/api/join", { body: { act }, auth: pid }),
  tally: () => api<View>("/api/join", { auth: pid }),
});

/**
 * A live session with chess, for two players, on the stage and a clock, which has no seats, behind it; `deck`: one before
 * both. `poll`: the questions of one after them, for an audience.
 */
export async function stage(
  before?: Awaited<ReturnType<typeof pairedMember>>,
  chess = {},
  deck = false,
  poll: object[] | null = null,
) {
  const { m, scr, pid } = before ?? (await pairedMember());
  const file = (module: string, setup: unknown) =>
    libraryFile(
      m.id,
      { name: `${module}.bloop`, ext: "bloop", module },
      JSON.stringify({ bloop: 1, module, version: 1, setup, saved: null }),
    );
  const board = await file("chess", { time: null, add: [0, 0], ...chess });
  const clock = await file("clock", { face: "timer", time: [60] });
  const first = deck ? [(await ready({ ...m, email: "" })).ref] : [];
  const last = poll ? [(await file("poll", { chart: "column", questions: poll })).ref] : [];
  await listed(pid, m.sid);
  const sock = await screenSocket(scr.sid);
  const approved = await approveAs(pid, m.sid, [...first, board.ref, clock.ref, ...last]);
  expect(approved.status, JSON.stringify(approved.body)).toBe(200);

  const object = screenObject(scr.ref);
  const { sessionId } = await runInDurableObject(
    object,
    (_, { storage: { kv } }) => (kv.get<Machine>("machine") as Machine).pairing as { sessionId: string },
  );
  const ref = await refFor(sessionId);
  const crowd = crowdStub(env, ref);
  /** What the crowd holds of the room; undefined: nothing. */
  const kept = () =>
    runInDurableObject(crowd, (_, { storage: { kv } }) =>
      kv.get<{ endsAt: number; door: { code: string; closesAt: number | null } | null }>("crowd"),
    );
  let seq = 0;
  const turn = (item: string) =>
    api<View>("/api/control", { auth: pid, body: { item, page: 1, present: false, seq: ++seq } });
  const drawn = async () => (await api<View>(SCREEN_STATE, { auth: scr.sid })).body.join;
  return { m, scr, pid, sock, object, sessionId, ref, crowd, kept, turn, drawn, ...askWith(pid) };
}

type Told<T> = T & { code?: string };
export const look = (code: string, o: ApiOptions = {}): Promise<Reply<Told<{ pass: string; view: JoinView }>>> =>
  api("/j/open", { body: { code }, ...o });
export const sit = (pass: string, o: ApiOptions = {}): Promise<Reply<Told<{ key: string; view: JoinView }>>> =>
  api("/j/seat", { body: {}, auth: pass, ...o });
export const poll = (key: string, o: ApiOptions = {}): Promise<Reply<Told<Record<string, unknown>>>> =>
  api("/j/state", { auth: key, ...o });

/** A player's own calls, by its key: what it sees, and an act in the chess on the stage, made on the board it then sees. */
export function player(key: string) {
  let seq = Date.now();
  type Seen = Told<Extract<JoinView, { paused: false }> & { play: SeatPlay }>;
  const see = () => api<Seen>("/j/game", { auth: key });
  return {
    see,
    async act(raw: unknown, item = "i1") {
      const at = ((await see()).body.play?.game?.state as View | undefined)?.place;
      const act = raw && typeof raw === "object" ? { at, ...raw } : raw;
      return api<Seen>("/j/game", { auth: key, body: { item, seq: ++seq, act } });
    },
  };
}

/** A phone that only looks. */
export async function watcher(code: string): Promise<string> {
  const seen = await look(code);
  expect(seen.status, JSON.stringify(seen.body)).toBe(200);
  return seen.body.pass;
}
/** A phone with a seat; its key. */
export async function seated(code: string): Promise<string> {
  const got = await sit(await watcher(code));
  expect(got.status, JSON.stringify(got.body)).toBe(200);
  return got.body.key;
}
/** Its socket, once the first state is there. */
export async function socketOf(key: string) {
  const sock = await openSocket(`/j/ws?ref=${key.split(".")[0]}`);
  sock.send({ t: "hello", key });
  await sock.waitFor((f) => f.t === "state");
  return sock;
}
