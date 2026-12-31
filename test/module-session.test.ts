// A module in a session: what the phone may do to its game, what the screen is told, and when the game is over. The
// games are kept by do/modules.ts; what a module itself allows is tested in test/modules/. Project `sockets`.
import { evictDurableObject, runInDurableObject } from "cloudflare:test";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { admin, api, d1, type Reply, screenObject, screenSocket, type View } from "./harness.ts";
import { approveAs, as, libraryFile, listed, pairedMember } from "./library-live.ts";

const BOARD = { teams: ["Red", "Blue"], steps: [1, 5] };
const CLOCK = { face: "timer", time: [60] };
const fileOf = (module: string, setup: unknown, saved: unknown = null) =>
  JSON.stringify({ bloop: 1, module, version: 1, setup, saved });

const setSwitch = (value: string) =>
  d1("INSERT OR REPLACE INTO setting (key, value, updated_at) VALUES ('modules', ?, 0)", value);
beforeEach(() => setSwitch("on"));

/** A live session with a scoreboard and a timer on it, then a deck; `saved`: the scoreboard's saved game; `who`: its owner, else a new member. */
async function onStage(saved: unknown = null, who?: { id: string; sid: string }) {
  const { m, scr, pid } = await pairedMember(who);
  const module = (name: string, text: string) =>
    libraryFile(m.id, { name: `${name}.bloop`, ext: "bloop", module: name }, text);
  const board = await module("scoreboard", fileOf("scoreboard", BOARD, saved));
  const clock = await module("clock", fileOf("clock", CLOCK));
  const deck = await libraryFile(m.id, { sha256: "a".repeat(64), crc32: 1 });
  await listed(pid, m.sid);
  const approved = await approveAs(pid, m.sid, [board.ref, clock.ref, deck.ref]);
  expect(approved.status, JSON.stringify(approved.body)).toBe(200);
  const send = (body: Record<string, unknown>, auth = pid): Promise<Reply<View>> =>
    api("/api/control/module", as(m.sid, { auth, body: { item: "i1", do: "act", ...body } }));
  const show = (item: string, seq: number) =>
    api<View>("/api/control", { auth: pid, body: { item, page: 1, present: false, seq } });
  const seen = async () => (await api<View>("/api/screen/state", { auth: scr.sid })).body;
  return { m, scr, pid, board, view: approved.body as View, send, show, seen };
}

const add = (by: number, team = 0) => ({ act: { do: "add", team, by } });
const points = (view: View) => view.game.state.teams.map((t: { points: number }) => t.points);
const games = (ref: string) =>
  runInDurableObject(screenObject(ref), (_, { storage: { kv } }) => [...kv.list<View>({ prefix: "mod:" })]);

describe("a module in a session", () => {
  // Break: a room whose page is from before the release is sent something it cannot draw, by either of its two ways.
  it("MOD-03 is refused before anything changes while a page of the screen does not say that it can draw one", async () => {
    const { m, scr, pid } = await pairedMember();
    const clock = await libraryFile(m.id, { name: "c.bloop", ext: "bloop", module: "clock" }, fileOf("clock", CLOCK));
    await listed(pid, m.sid);
    const approve = async () => {
      const { status, body } = await approveAs(pid, m.sid, [clock.ref]);
      return [status, body.code ?? body.state];
    };
    const refused = [409, "screen_outdated"];
    await api("/api/screen/state", { auth: scr.sid });
    expect(await approve()).toEqual(refused);
    const old = await screenSocket(scr.sid, "");
    const today = await screenSocket(scr.sid);
    expect(await approve()).toEqual(refused);
    const view = old.frames.at(-1)?.view as View;
    expect([view.state, view.items]).toEqual(["choosing", []]);
    expect(await games(scr.ref)).toEqual([]);
    old.close();
    await vi.waitFor(async () => expect(await approve()).toEqual([200, "approved"]));
    today.close();
  });

  // Break: the screen is not told of an act, a repeated tap counts twice, or a late one undoes a newer.
  it("moves on both sides with the phone's act, and a repeat or an older one changes nothing", async () => {
    const s = await onStage();
    const sock = await screenSocket(s.scr.sid);
    expect(s.view.game).toMatchObject({ item: "i1", undo: false, seq: 0 });
    const first = await s.send({ seq: 2, ...add(5) });
    expect(points(first.body)).toEqual([5, 0]);
    expect(first.body.game).toMatchObject({ seq: 2, undo: true });
    await sock.stateWhere((v) => v.game?.state.teams[0].points === 5);
    for (const seq of [2, 1]) {
      const again = await s.send({ seq, ...add(5) });
      expect([again.status, points(again.body), again.body.v]).toEqual([200, [5, 0], first.body.v]);
    }
    // One the module does not take is answered with the view, and spends no seq.
    expect(points((await s.send({ seq: 3, ...add(4) })).body)).toEqual([5, 0]);
    expect(points((await s.send({ seq: 3, ...add(1, 1) })).body)).toEqual([5, 1]);
    expect(points((await s.send({ seq: 4, do: "reset" })).body)).toEqual([0, 0]);
    expect(points((await s.send({ seq: 5, do: "undo" })).body)).toEqual([5, 1]);
    expect(points(await s.seen())).toEqual([5, 1]);
    sock.close();
  });

  // Break: somebody else's phone, or an item that is no module, moves a game; or the switch stops nothing.
  it("MOD-01 is moved by its own phone alone, on a module, while the switch is on", async () => {
    const [mine, other] = [await onStage(), await onStage()];
    const forged = `${mine.pid.split(".")[0]}.${other.pid.split(".")[1]}`;
    expect((await mine.send({ seq: 1, ...add(5) }, forged)).body.code).toBe("pairing_invalid");
    expect((await mine.send({ seq: 1, ...add(5), item: "i3" })).body.code).toBe("file_not_found");
    expect((await mine.send({ seq: Date.now() + 2 * 86_400_000, ...add(5) })).body.code).toBe("bad_request");
    await setSwitch("off");
    expect((await mine.send({ seq: 1, ...add(5) })).body.code).toBe("wrong_state");
    expect(points(await mine.seen())).toEqual([0, 0]);
    // The admin alone tries modules out: their own act is taken, a member's still refused.
    await setSwitch("admin_only");
    const theirs = await onStage(null, await admin());
    expect(points((await theirs.send({ seq: 1, ...add(5) })).body)).toEqual([5, 0]);
    expect((await mine.send({ seq: 1, ...add(5) })).body.code).toBe("wrong_state");
  });

  // Break: Save writes a file that starts at nothing in front of the next room, or hands the game to another phone.
  it("is saved as a file, and starts in the next room from the game saved in it", async () => {
    const s = await onStage();
    await s.send({ seq: 1, ...add(5) });
    const file = (auth = s.pid, item = "i1") =>
      api<View>(`/api/control/module/file?item=${item}`, as(s.m.sid, { auth }));
    const { status, body } = await file();
    expect([status, body.fileId]).toEqual([200, s.board.id]);
    expect(points((await onStage(JSON.parse(body.text).saved)).view)).toEqual([5, 0]);
    expect((await file(`${s.pid.split(".")[0]}.${"x".repeat(43)}`)).status).toBe(401);
    expect((await file(s.pid, "i3")).body.code).toBe("file_not_found");

    // The owner's phone is told when each game last changed, and Save which change it holds.
    const t = await onStage({ ...BOARD, teams: BOARD.teams.map((name) => ({ name, points: 3 })) });
    expect(t.view.changed).toBeUndefined();
    expect((await t.send({ seq: 1, act: { do: "nothing" } })).body.changed).toBeUndefined();
    const first = (await t.send({ seq: 2, ...add(5) })).body.changed;
    expect(Object.keys(first)).toEqual(["i1"]);
    await t.send({ seq: 1, item: "i2", act: { do: "start" } });
    const held = async () =>
      (await api<View>("/api/control/module/file?item=i1", as(t.m.sid, { auth: t.pid }))).body.changed;
    expect(await held()).toBe(first.i1);
    // Off the stage, and after a sleep, it still stands unsaved.
    await evictDurableObject(screenObject(t.scr.ref));
    expect((await t.show("i3", 1)).body.changed).toMatchObject(first);
    await t.show("i1", 2);
    const next = (await t.send({ seq: 3, ...add(1) })).body.changed;
    expect(next.i1).toBeGreaterThan(first.i1);
    expect(await held()).toBe(next.i1);
    expect((await t.seen()).changed).toBeUndefined();
  });

  // Break: End loses a game without a word, since the phone knows only of the module on the stage; or it asks about one
  // Break: a sleep loses the game, or one that a release can no longer read takes the session or its neighbour with it.
  it("is read again after a sleep; one that cannot be read starts again from its settings, and it alone", async () => {
    const s = await onStage();
    await s.send({ seq: 1, ...add(5) });
    await s.send({ seq: 1, item: "i2", act: { do: "start" } });
    await evictDurableObject(screenObject(s.scr.ref));
    // A tap whose answer was lost comes again after the sleep.
    expect(points((await s.send({ seq: 1, ...add(5) })).body)).toEqual([5, 0]);
    expect(points(await s.seen())).toEqual([5, 0]);
    await runInDurableObject(screenObject(s.scr.ref), (_, { storage: { kv } }) => {
      const held = kv.get<View>("mod:i1") as View;
      kv.put("mod:i1", { ...held, game: { ...held.game, state: { teams: "?" } } });
    });
    await evictDurableObject(screenObject(s.scr.ref));
    const view = await s.seen();
    expect([view.items.length, points(view)]).toEqual([3, [0, 0]]);
    // Nor is it offered to be saved: it would go over the file that holds more.
    const again = await api<View>("/api/control/module/file?item=i1", as(s.m.sid, { auth: s.pid }));
    expect([again.status, again.body.changed]).toEqual([200, undefined]);
    expect(points((await s.send({ seq: 2, ...add(1) })).body)).toEqual([1, 0]);
    expect((await s.show("i2", 1)).body.game.state.clock.on).toBe(0);
  });

  // Break: the next session's item, which has the same id, finds this one's game.
  it("MOD-02 is over with the session", async () => {
    const s = await onStage();
    expect((await games(s.scr.ref)).length).toBe(2);
    const ended = await api<View>("/api/end", { body: {}, auth: s.pid });
    expect([ended.status, ended.body.game]).toEqual([200, undefined]);
    expect(await games(s.scr.ref)).toEqual([]);
  });
});
