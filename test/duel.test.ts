// A game from one phone to another, with no Screen: started from the library, joined by its link, held and judged by its
// Crowd. The seats themselves are seats.test.ts, the door is join.test.ts. Project `worker`.
import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { Crowd } from "../src/worker/do/crowd.ts";
import { UserLibrary } from "../src/worker/do/user-library.ts";
import { crowdStub, userLibraryStub } from "../src/worker/stubs.ts";
import { look, player, setRow, sit, socketOf, watcher } from "./crowd-live.ts";
import { admin, api, cookie, d1, later, member, type Reply, session, type View } from "./harness.ts";
import { asMember, LIBRARY, libraryFile, type Who } from "./library-live.ts";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const refusal = (r: { status: number; body: { code?: string } }) => [r.status, r.body.code];
const move = (squares: string) => ({ do: "move", move: squares });
const FULL = [409, "session_full"];
const WRONG = [409, "wrong_state"];
const DEAD = [401, "pairing_invalid"];
const GONE = [410, "screen_gone"];
const NO_CODE = [404, "code_unknown"];

beforeEach(async () => {
  await setRow("crowd", "on");
  await setRow("modules", "on");
});
afterEach(async () => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  await d1("DELETE FROM setting");
});

type Started = Reply<{ key: string; code: string } & { code?: string }>;
const board = (m: Who, setup = {}, saved: unknown = null, module = "chess") => {
  const file = { bloop: 1, module, version: 1, setup: { time: null, add: [0, 0], ...setup }, saved };
  return libraryFile(m.id, { name: `${module}.bloop`, ext: "bloop", module }, JSON.stringify(file));
};
const play = (m: Who, id: string, vars: Record<string, string> = LIBRARY): Promise<Started> =>
  asMember(m, `/api/library/${id}/play`, {}, { vars }) as Promise<Started>;

/** A game its owner has started, and what the owner's phone may do in it. */
async function start(setup = {}, saved: unknown = null, who?: Who) {
  const m = who ?? (await member());
  const file = await board(m, setup, saved);
  const began = await play(m, file.id);
  expect(began.status, JSON.stringify(began.body)).toBe(200);
  const { key, code } = began.body;
  const crowd = crowdStub(env, key.split(".")[0] as string);
  const kept = () => runInDurableObject(crowd, (_, { storage }) => [...storage.kv.list()].map(([name]) => name));
  const host = (act: string, auth = key) => api<View>("/j/duel", { auth, body: { act } });
  const rows = () => userLibraryStub(env, m.id).listScreens();
  return { m, file, key, code, crowd, kept, host, rows, white: player(key) };
}
/** The same with a friend in. */
async function both(setup = {}, saved: unknown = null) {
  const s = await start(setup, saved);
  const pass = await watcher(s.code);
  const friend = (await sit(pass)).body.key;
  return { ...s, pass, friend, black: player(friend) };
}

// Break: the friend, a watcher or a player of another game empties the seat, ends the game or reads the owner's file.
it("CROWD-05 CROWD-08 the link opens the one free seat once, and only the owner's own key empties it, ends the game or saves it", async () => {
  const lone = await start();
  const [pass, late] = [await watcher(lone.code), await watcher(lone.code)];
  const { body } = await sit(pass);
  // The friend is Black, and is not told the file's name.
  expect(body.view).toMatchObject({ play: { seat: 1 }, stage: { module: "chess", title: "" } });
  expect(Object.keys(body.view).sort()).toEqual("duel endsAt free name now paused play seated stage state".split(" "));
  expect(refusal(await sit(late))).toEqual(FULL);
  // The same phone's second tap is the same seat.
  expect((await sit(pass)).body.key).toBe(body.key);
  const s = { ...lone, pass, friend: body.key, black: player(body.key) };
  const other = await start();
  const [ref] = s.key.split(".");
  const cases = [
    [s.friend, WRONG],
    [s.pass, WRONG],
    [`${ref}.${other.key.split(".")[1]}`, DEAD],
  ] as const;
  for (const [key, refused] of cases) {
    for (const act of ["empty", "end"]) expect(refusal(await s.host(act, key)), act).toEqual(refused);
    expect(refusal(await api("/j/duel/file", { auth: key })), "file").toEqual(refused);
  }
  expect((await s.black.see()).body).toMatchObject({ seated: true, free: false });
  const saved = await api<{ fileId: string; text: string }>("/j/duel/file", { auth: s.key });
  expect([saved.body.fileId, JSON.parse(saved.body.text).module]).toEqual([s.file.id, "chess"]);
  // Empty Seat: the friend's old key and the old link open nothing.
  expect((await s.host("empty")).body.duel.shown.code).not.toBe(s.code);
  expect(refusal(await s.black.act(move("e7e5")))).toEqual(DEAD);
  expect(refusal(await look(s.code))).toEqual(NO_CODE);
});

// Break: a second tap makes a second game; a fourth game opens; or an ended game counts for good.
it("one game for each file, three open at most, and an ended one makes room", async () => {
  const s = await start();
  expect((await play(s.m, s.file.id)).body).toEqual({ key: s.key, code: s.code });
  const [two, three, four] = [await board(s.m), await board(s.m), await board(s.m)];
  // The list is slow to answer the first tap, so the second finds the file taken and no game there yet.
  const { gameStarted } = UserLibrary.prototype;
  const slow = vi.spyOn(UserLibrary.prototype, "gameStarted").mockImplementation(async function (
    this: UserLibrary,
    row,
  ) {
    const stands = await gameStarted.call(this, row);
    if (stands === row) await new Promise((done) => setTimeout(done, 100));
    return stands;
  });
  const twice = await Promise.all([play(s.m, two.id), play(s.m, two.id)]);
  slow.mockRestore();
  expect(twice[0]?.body).toEqual(twice[1]?.body);
  expect(await look(twice[0]?.body.code as string)).toMatchObject({ status: 200 });
  expect((await play(s.m, three.id)).status).toBe(200);
  expect(refusal(await play(s.m, four.id))).toEqual(FULL);
  expect((await s.host("end")).body.state).toBe("ended");
  expect((await s.rows()).length).toBe(2);
  expect((await play(s.m, four.id)).status).toBe(200);
  // One whose end was never heard is past any game's life by then.
  vi.spyOn(Crowd.prototype, "endFromOwner").mockResolvedValue({ ok: false, error: "internal" });
  later(13 * HOUR);
  const later4 = { ...s.m, sid: await session(s.m.id) };
  expect((await play(later4, s.file.id)).status).toBe(200);
});

// Break: a game nobody joined, or one both have left, lies there for good; or a long one ends in the middle.
it("CROWD-17 gone after 10 minutes with nobody in, two hours after the last move, and nothing of it is left", async () => {
  const lone = await start();
  later(10 * MINUTE);
  expect(refusal(await look(lone.code))).toEqual(NO_CODE);
  expect(refusal(await lone.white.see())).toEqual(GONE);
  await vi.waitFor(async () => expect([await lone.kept(), await lone.rows()]).toEqual([[], []]));

  const s = await both();
  later(110 * MINUTE);
  await s.white.act(move("e2e4"));
  later(110 * MINUTE);
  expect((await s.black.see()).body.play.game).not.toBeNull();
  later(11 * MINUTE);
  expect(refusal(await s.black.see())).toEqual(GONE);
  await vi.waitFor(async () => expect([await s.kept(), await s.rows()]).toEqual([[], []]));

  // No game lives past 12 hours, however often somebody moves.
  const long = await both();
  const ends = [];
  for (let i = 0; i < 6; i++) {
    later(118 * MINUTE);
    const at = Date.now();
    const act = move(["g1f3", "g8f6", "f3g1", "f6g8", "g1f3", "g8f6"][i] as string);
    ends.push(((await (i % 2 ? long.black : long.white).act(act)).body.endsAt - at) / MINUTE);
  }
  expect(ends.slice(0, 5).map(Math.round)).toEqual([120, 120, 120, 120, 120]);
  expect(Math.round(ends[5] as number)).toBe(12);
});

// Break: a suspended owner's game goes on, since it has no Screen; or one on a phone that was logged out, or of a
// deleted account.
it.each([
  [
    "a suspension",
    async (m: Who) => {
      const { sid } = await admin();
      return api(`/api/admin/members/${m.id}/suspend`, { body: { reason: "abuse report" }, ...cookie(sid) });
    },
  ],
  ["logging out everywhere", (m: Who) => asMember(m, "/api/me/signout-all", {})],
  ["a request to delete the account", (m: Who) => asMember(m, "/api/me", {}, { method: "DELETE" })],
])("CROWD-18 %s ends the owner's games, for both phones and at once", async (_what, end) => {
  const s = await both();
  const theirs = await socketOf(s.friend);
  // Another member's id, or an older game's, ends nothing.
  const [row] = await s.rows();
  await s.crowd.endFromOwner((await member()).id, row?.sessionId ?? "");
  await s.crowd.endFromOwner(s.m.id, crypto.randomUUID());
  expect((await s.white.see()).status).toBe(200);
  // A running game whose code has just gone stays on the owner's list, so that the end below still reaches it.
  const open = await start({}, null, s.m);
  const lose = (crowd: Crowd) => {
    const held = crowd as unknown as { k: { door: unknown } };
    held.k = { ...held.k, door: null };
    return true;
  };
  await runInDurableObject(open.crowd, (crowd) => lose(crowd as Crowd));
  // Another phone's Empty Seat takes the code that this tap has drawn.
  const inner = Crowd.prototype as unknown as { tell: () => Promise<void> };
  vi.spyOn(inner, "tell").mockImplementationOnce(async function (this: unknown) {
    lose(this as Crowd);
  });
  expect(refusal(await play(s.m, open.file.id))).toEqual(WRONG);
  expect(await s.rows()).toHaveLength(2);
  expect((await play(s.m, open.file.id)).body).toMatchObject({ key: open.key });
  const done = await end(s.m);
  expect(done.status, JSON.stringify(done.body)).toBeLessThan(300);
  await theirs.stateWhere((v) => v.state === "ended");
  expect(refusal(await s.black.act(move("e7e5")))).toEqual(GONE);
  expect([await s.kept(), await open.kept(), await s.rows()]).toEqual([[], [], []]);

  // An owner found suspended ends the game at the next act.
  const found = await both();
  await d1("UPDATE app_user SET suspended_at = 1 WHERE id = ?", found.m.id);
  later(MINUTE);
  expect(refusal(await found.white.act(move("e2e4")))).toEqual(GONE);
});
// Break: the Demo, a file of another kind or somebody else's, or a member while a switch is off starts a game.
it("CROWD-20 no game without the switches, in the Demo, or from a file with no seats; switched off, one stands still, and its owner can end it", async () => {
  const m = await member();
  const chess = await board(m);
  expect(refusal(await play(m, chess.id, {}))).toEqual([404, "not_found"]);
  expect(refusal(await play(await member(), chess.id))).toEqual([404, "not_found"]);
  expect(refusal(await play(m, (await libraryFile(m.id)).id))).toEqual([404, "not_found"]);
  const clock = await board(m, { face: "timer", time: [60], add: undefined }, null, "clock");
  expect(refusal(await play(m, clock.id))).toEqual(WRONG);
  await setRow("modules", "off");
  later(MINUTE);
  expect(refusal(await play(m, chess.id))).toEqual([404, "not_found"]);
  await setRow("modules", "on");
  await setRow("crowd", "off");
  later(MINUTE);
  expect(refusal(await play(m, chess.id))).toEqual([503, "join_paused"]);
  expect(await userLibraryStub(env, m.id).listScreens()).toEqual([]);

  await setRow("crowd", "on");
  later(MINUTE);
  const s = await both();
  await setRow("crowd", "off");
  later(MINUTE);
  expect(refusal(await s.white.act(move("e2e4")))).toEqual([503, "join_paused"]);
  expect(refusal(await s.host("empty"))).toEqual([503, "join_paused"]);
  // A key nobody was given reads the same as the owner's: the switch answers before any Crowd is asked.
  for (const auth of [s.key, `${"A".repeat(22)}.${"A".repeat(43)}`])
    expect(refusal(await api("/j/duel/file", { auth }))).toEqual([503, "join_paused"]);
  expect((await s.host("end")).body.state).toBe("ended");
});
