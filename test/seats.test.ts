// Chess between two phones of the audience: who gets a side, what a side may do, and what it sees. The door is
// join.test.ts, the room's word to its crowd join-room.test.ts. Project `worker`.
import { evictDurableObject, runInDurableObject } from "cloudflare:test";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { look, player, poll, setRow, sit, socketOf, stage, watcher } from "./crowd-live.ts";
import { api, d1, openSocket, type View } from "./harness.ts";

const refusal = (r: { status: number; body: { code?: string } }) => [r.status, r.body.code];
const WRONG = [409, "wrong_state"];
const move = (squares: string) => ({ do: "move", move: squares });

beforeEach(async () => {
  await setRow("crowd", "on");
  await setRow("modules", "on");
});
afterEach(async () => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  await d1("DELETE FROM setting");
});

/** A game with both players in; `chess`: its setup. */
async function pairUp(chess = {}) {
  const s = await stage(undefined, chess);
  const { code } = (await s.act("show")).body.shown;
  const passes = [await watcher(code), await watcher(code)] as const;
  const keys = [(await sit(passes[0])).body.key, (await sit(passes[1])).body.key] as const;
  let seq = Date.now();
  const owner = (step: object) =>
    api<View>("/api/control/module", { auth: s.pid, body: { item: "i1", seq: ++seq, ...step } });
  const game = async () => (await api<View>("/api/pair/state", { auth: s.pid })).body.game;
  return { ...s, code, passes, keys, white: player(keys[0]), black: player(keys[1]), owner, game };
}
const stateOf = (r: { body: { play: { game: { state: unknown } | null } } }) => r.body.play.game?.state as View;

// Break: a player moves for the other side, twice in a row, in another game or with a key that is not a player's; or
// stops the clock, steps back or starts again, which are the owner's.
it("CROWD-08 a seat moves its own side in its turn, and nothing else it sends changes the game", async () => {
  const s = await pairUp({ time: [600, 600] });
  const other = await pairUp();
  const before = await s.game();
  const still = async (what: string, sent: Promise<{ status: number; body: { code?: string } }>, wanted: unknown[]) => {
    expect(refusal(await sent), what).toEqual(wanted);
    expect((await s.game()).state, what).toEqual(state);
  };
  const SEEN = [200, undefined];
  let { state } = before;
  await still("Black first", s.black.act(move("e7e5")), SEEN);
  await still("White's own move by Black", s.black.act(move("e2e4")), SEEN);
  await still("Black's piece by White", s.white.act(move("e7e5")), SEEN);
  const first = await s.white.act(move("e2e4"));
  expect(stateOf(first)).toMatchObject({ count: 1, last: "e2e4" });
  ({ state } = await s.game());
  await still("White twice", s.white.act(move("d2d4")), SEEN);
  for (const act of [{ do: "pause" }, { do: "go" }, { do: "undo" }, { do: "reset" }, null])
    await still(JSON.stringify(act), s.black.act(act), SEEN);
  await still("a pass", player(s.passes[1]).act(move("e7e5")), WRONG);
  await still("the clock's item", s.black.act(move("e7e5"), "i2"), WRONG);
  // By the live socket a move needs the seat's own key: Black's socket with White's, a key nobody gave, a phone that looks.
  const { item, state: board } = (await s.black.see()).body.play.game as View;
  const act = { item, seq: 7, act: { ...move("e7e5"), at: board.place } };
  const black = await socketOf(s.keys[1]);
  for (const [i, key] of [s.keys[0], `${s.ref}.${"a".repeat(43)}`].entries()) {
    black.send({ t: "act", act: { ...act, key, seq: 20 + i } });
    expect((await black.waitFor((f) => f.t === "acted" && f.seq === 20 + i)).code).toBe("pairing_invalid");
  }
  const looks = await socketOf(s.passes[0]);
  looks.send({ t: "act", act: { ...act, key: s.keys[1] } });
  expect(await looks.waitClosed()).toEqual({ code: 1008, reason: "hello" });
  expect((await s.game()).state).toEqual(state);
  const [ref] = s.keys[1].split(".");
  await still("another game's key", player(`${ref}.${other.keys[1].split(".")[1]}`).act(move("e7e5")), [
    401,
    "pairing_invalid",
  ]);
  const twice = { item: "i1", seq: 1, act: move("e7e5"), seat: 1 };
  await still("a seat of its own choice", api("/j/game", { auth: s.keys[0], body: twice }), [400, "bad_request"]);
  await still("over 1 KB", s.black.act("x".repeat(1100)), [400, "bad_request"]);
  expect(stateOf(await s.black.act(move("e7e5")))).toMatchObject({ count: 2, last: "e7e5" });
});

// Break: a phone is told more than its own game: who the other one is, the owner's file, or what the other side may play.
it("CROWD-09 a player's view holds its own seat and the board, and nothing of the other player or the owner", async () => {
  const s = await pairUp();
  await s.white.act(move("e2e4"));
  const { body } = await s.white.see();
  expect(Object.keys(body).sort()).toEqual("endsAt free name now paused play seated stage state".split(" "));
  expect(Object.keys(body.play).sort()).toEqual(["game", "seat", "v"]);
  expect(Object.keys(body.play.game ?? {}).sort()).toEqual("item module seq state version".split(" "));
  const board = "check claim clock count end last legal moves offer place said".split(" ");
  expect(Object.keys(stateOf({ body })).sort()).toEqual(board);
  expect(stateOf({ body })).toMatchObject({ legal: [], moves: "" });
  expect(stateOf(await s.black.see()).legal).toHaveLength(20);
  // A phone that only looks sees no game at all.
  expect((await poll(s.passes[0])).body.play).toBeUndefined();
  expect((await look(s.code)).body.view).not.toHaveProperty("play");
});

/** A class that sits since a poll, now with chess on the stage; the first two phones took its sides. */
async function classGame() {
  const s = await stage(undefined, {}, false, [{ text: "7 x 8?", options: ["54", "56"], right: [1], many: false }]);
  await s.turn("i3");
  const hall = (await s.act("show")).body.shown.code;
  const passes = [await watcher(hall), await watcher(hall), await watcher(hall)] as const;
  const keys = (await Promise.all(passes.map(async (pass) => (await sit(pass)).body.key))) as [string, string, string];
  await s.turn("i1");
  const { code } = (await s.act("show")).body.shown;
  for (const key of keys.slice(0, 2)) expect((await sit(key)).body.view).toHaveProperty("play");
  return { ...s, passes, keys, code };
}
const OUT = [401, "pairing_invalid"];

// Break: a player who was put out taps again with what the phone still holds, and has a side before the next one does.
it("CROWD-05 CROWD-08 after New Players nothing the two held opens anything, after a sleep of the room too", async () => {
  const s = await classGame();
  await s.act("players");
  const shut = async (when: string) => {
    for (const held of [s.keys[0], s.keys[1], s.passes[0], s.passes[1]]) {
      expect(refusal(await sit(held)), when).toEqual(OUT);
      expect(refusal(await poll(held)), when).toEqual(OUT);
      expect(refusal(await player(held).act(move("e2e4"))), when).toEqual(OUT);
      const sock = await openSocket(`/j/ws?ref=${s.ref}`);
      sock.send({ t: "hello", key: held });
      expect((await sock.waitFor((f) => f.t === "error")).code, when).toBe("pairing_invalid");
    }
    expect((await s.tally()).body.taken, when).toBe(0);
  };
  await shut("at once");
  await evictDurableObject(s.crowd);
  await shut("after a sleep");
  await s.act("players");
  await shut("after the next round");
  // Nor do they answer the class's next question.
  await s.turn("i3");
  const answer = (key: string) => api("/j/answer", { auth: key, body: { round: "i3:1.1.1", answer: [1] } });
  expect(refusal(await answer(s.keys[0]))).toEqual(OUT);
  expect((await answer(s.keys[2])).status).toBe(200);
});

// Break: the players who were put out leave their names behind, or the class loses its own; a seat gets another name with a side.
it("New Players takes the two sides' nicknames alone, and a seat that takes a side keeps its own", async () => {
  const s = await classGame();
  const nameOf = async (key: string) => (await poll(key)).body.name;
  const third = await nameOf(s.keys[2]);
  const kept = () =>
    runInDurableObject(s.crowd, (_, { storage: { kv } }) => [...kv.list<string>({ prefix: "n:" })].map(([, n]) => n));
  expect((await kept()).length).toBe(3);
  await s.act("players");
  expect([await kept(), await nameOf(s.keys[2])]).toEqual([[third], third]);
  expect((await sit(s.keys[2], { body: { name: "Another" } })).body.view).toMatchObject({
    play: { seat: 0 },
    name: third,
  });
  expect(await kept()).toEqual([third]);
});
