// Joining a session by its code (routes/join.ts, do/crowd.ts): the door strangers' phones come through. One case for each
// row CROWD-* of the threat list. Project `worker`.
import { evictDurableObject, runDurableObjectAlarm, runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { endCrowd, hideCrowd, moveCrowdEnd } from "../src/worker/do/crowd-seam.ts";

import { spendStub } from "../src/worker/spend/guard.ts";
import { directoryStub } from "../src/worker/stubs.ts";
import { look, player, poll, room, seated, setRow, sit, socketOf, stage, watcher } from "./crowd-live.ts";
import { admin, claim, d1, freshIp, later, member, openSocket, screen, setLaunchMode, upgrade } from "./harness.ts";
import { as } from "./library-live.ts";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

beforeEach(async () => {
  await setRow("crowd", "on");
});
afterEach(async () => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  await d1("DELETE FROM setting");
  await spendStub(env).setOverrides({});
});

const refusal = (r: { status: number; body: { code?: string } }) => [r.status, r.body.code];
const CLOSED = [404, "code_unknown"];
const PAUSED = [503, "join_paused"];
type Room = Awaited<ReturnType<typeof room>>;
const kept = (r: Room) =>
  runInDurableObject(r.stub, async (_, state) => ({
    keys: [...(await state.storage.list()).keys()],
    alarm: await state.storage.getAlarm(),
  }));
const EMPTY = { keys: [], alarm: null };
/** What the QR of a room's code holds, after `/j/`. */
const linkOf = async (r: Room) => new URL((await r.stub.tally()).shown?.url ?? "").pathname.slice("/j/".length);
/** Bindings that fail when they are touched: what a refusal must not reach. */
const NO_OBJECTS = (() => {
  const touched = new Proxy(
    {},
    {
      get: (_, name) => {
        throw new Error(`an object was asked: ${String(name)}`);
      },
    },
  );
  return { DIRECTORY: touched, CROWD: touched } as unknown as Record<string, string>;
})();

it("CROWD-01 an unknown, a closed and an ended code read the same, and neither kind of code opens the other's door", async () => {
  const [hidden, over] = [await room(), await room()];
  await hidden.stub.hide();
  await over.stub.end();
  later(MINUTE);
  const answers = [];
  for (const code of ["222222", hidden.code, over.code]) answers.push(await look(code));
  for (const a of answers) expect([a.status, a.body]).toEqual([404, answers[0]?.body]);
  expect(refusal(answers[0] as never)).toEqual(CLOSED);

  expect(refusal(await look((await screen("live")).code))).toEqual(CLOSED);
  expect(refusal((await claim((await room()).code, "guest")) as never)).toEqual([400, "code_malformed"]);
  // A link with another key behind the right room opens nothing.
  const open = await room();
  const link = await linkOf(open);
  const otherKey = `${link.charAt(22) === "a" ? "b" : "a"}${link.slice(23)}`;
  expect(refusal(await look(open.ref + otherKey))).toEqual(CLOSED);
  expect((await look(link)).status).toBe(200);
});

it("CROWD-02 CROWD-03 a thousand wrong join codes: a network's 201st is refused, while its link and another network go on, and guests and owners there pair", async () => {
  const ip = freshIp();
  const r = await room();
  for (let i = 0; i < 20; i++) {
    const wrong = await Promise.all(Array.from({ length: 50 }, () => look("222222", { ip })));
    expect(new Set(wrong.map((a) => a.status))).toEqual(new Set([i < 4 ? 404 : 429]));
  }
  expect(refusal(await look(r.code, { ip }))).toEqual([429, "join_limited"]);
  // Past the network's limit a request is answered 429 and asks no object.
  const spent = { ...NO_OBJECTS, RL_JOIN: { limit: async () => ({ success: false }) } } as never;
  expect((await look("222222", { ip: freshIp(), vars: spent })).status).toBe(429);
  expect((await look(await linkOf(r), { ip })).status).toBe(200);
  expect((await look(r.code, { ip: freshIp() })).status).toBe(200);
  const m = await member();
  expect((await claim((await screen("live")).code, "guest", { ip })).status).toBe(200);
  expect((await claim((await screen("live")).code, "owner", { ...as(m.sid), ip })).status).toBe(200);
  // The codes stand in an object of their own, so a flood of joiners queues in front of nobody who pairs.
  const net = crypto.randomUUID();
  const where = (name: "directory" | "join") => directoryStub(env, name).route(r.code, net, Date.now());
  expect([await where("join"), await where("directory")]).toEqual([
    { ok: true, ref: r.ref },
    { ok: false, error: "code_unknown" },
  ]);
});

it("CROWD-05 seats are counted, a tap sent twice is one; Empty All refuses every old key and the old code", async () => {
  const r = await room();
  const pass = await watcher(r.code);
  const once = await sit(pass);
  // The tap whose answer was lost comes again after the object slept: the same seat.
  await evictDurableObject(r.stub);
  const twice = await sit(pass);
  expect(twice.body.key).toBe(once.body.key);
  const second = await seated(r.code);
  const late = await watcher(r.code);
  expect(refusal(await sit(late))).toEqual([409, "session_full"]);
  expect((await r.stub.tally()).taken).toBe(2);

  const sock = await socketOf(second);
  const emptied = await r.stub.empty();
  expect((await sock.waitFor((f) => f.t === "error")).code).toBe("pairing_invalid");
  for (const key of [once.body.key, second, late]) expect(refusal(await poll(key))).toEqual([401, "pairing_invalid"]);
  expect(refusal(await look(r.code))).toEqual(CLOSED);
  const fresh = emptied.ok ? emptied.value?.code : undefined;
  expect(fresh).not.toBe(r.code);
  await seated(fresh as string);
  expect((await r.stub.tally()).taken).toBe(1);
});

/** Every stored value of the room, by key. */
const stored = (r: Room) => runInDurableObject(r.stub, (_, { storage }) => Object.fromEntries(storage.kv.list()));
const nameOf = async (key: string) => (await poll(key)).body.name;

// Break: a refused nickname costs a seat, or the room's owner, the class or a stored answer learns who somebody is.
it("a nickname is its own seat's alone, one that may not stand takes no seat, and a tap sent again keeps the first", async () => {
  const r = await room({ seats: 9 });
  const pass = await watcher(r.code);
  for (const name of ["sh1t", "a.b", "x".repeat(21), "x".repeat(200)])
    expect(refusal(await sit(pass, { body: { name } })), name).toEqual([422, "name_refused"]);
  expect(refusal(await sit(pass, { body: { name: "x".repeat(201) } }))).toEqual([400, "bad_request"]);
  expect([(await r.stub.tally()).taken, Object.keys(await stored(r)).filter((k) => k.startsWith("n:"))]).toEqual([
    0,
    [],
  ]);

  const { key, view } = (await sit(pass, { body: { name: " Zoë " } })).body;
  expect(view).toMatchObject({ seated: true, name: "Zoë" });
  expect((await sit(pass, { body: { name: "Fuck" } })).body).toMatchObject({ key, view: { name: "Zoë" } });
  const twin = (await sit(await watcher(r.code), { body: { name: "zoe" } })).body;
  expect(twin.view).toMatchObject({ name: "zoe 2" });
  const looks = await watcher(r.code);
  const [own, other, watch] = [await socketOf(key), await socketOf(twin.key), await socketOf(looks)];
  await r.stub.stage({ v: 1e6, seats: 9, players: false, asked: null, stage: { module: "poll", title: "A" } });
  for (const sock of [own, other, watch]) await sock.stateWhere((v) => v.stage?.title === "A");
  expect(own.frames.map((f) => (f.view as { name?: string }).name)).toEqual(["Zoë", "Zoë"]);
  expect(JSON.stringify([other.frames, watch.frames, await r.stub.tally(), await poll(looks)])).not.toContain("Zoë");

  await evictDurableObject(r.stub);
  expect([await nameOf(key), await nameOf(twin.key)]).toEqual(["Zoë", "zoe 2"]);
  const { crowd } = await stored(r);
  expect(JSON.stringify(crowd)).not.toContain("Zoë");
});

// Break: names of the class before stand in the next one's way, or stay after the session.
it("nicknames go with Empty All and with the session, in memory too", async () => {
  const r = await room({ seats: 9 });
  const inside = () =>
    runInDurableObject(r.stub, (crowd) => (crowd as unknown as { names: { held: unknown } }).names.held);
  const sam = async (code: string) => (await sit(await watcher(code), { body: { name: "Sam" } })).body;
  await sam(r.code);
  const fresh = await r.stub.empty();
  expect([await inside(), Object.keys(await stored(r)).filter((k) => k.startsWith("n:"))]).toEqual([null, []]);
  // Nobody has it any more.
  expect((await sam(fresh.ok ? (fresh.value?.code as string) : "")).view).toMatchObject({ name: "Sam" });
  await r.stub.end();
  expect([await inside(), await kept(r)]).toEqual([null, EMPTY]);
});

it("400 who type nothing sit under 400 names", async () => {
  const r = await room({ seats: 400 });
  const names: unknown[] = [];
  for (let i = 0; i < 400; i += 50) {
    const sat = await Promise.all(Array.from({ length: 50 }, async () => sit(await watcher(r.code))));
    names.push(...sat.map(({ body }) => (body.view as { name?: string }).name));
  }
  expect([names.length, new Set(names).size, names.includes(undefined)]).toEqual([400, 400, false]);
});

it("CROWD-06 a code hidden for a minute lets nobody in, those seated go on, and shown again it is a new one", async () => {
  const r = await room();
  const key = await seated(r.code);
  expect(await r.show()).toBe(r.code);
  await hideCrowd(env, r.sessionId);
  // Whoever has just scanned it still gets in.
  const pass = await watcher(r.code);
  later(MINUTE);
  expect(refusal(await look(r.code))).toEqual(CLOSED);
  expect(refusal(await sit(pass))).toEqual(CLOSED);
  expect((await poll(key)).body).toMatchObject({ state: "open", seated: true });
  const again = await r.show();
  expect(again).not.toBe(r.code);
  expect(refusal(await look(r.code))).toEqual(CLOSED);
  expect((await look(again)).status).toBe(200);
  expect((await r.stub.tally()).taken).toBe(1);
});

it("CROWD-12 CROWD-13 the 21st frame in ten seconds and one over 1 KB close their socket, others' are still answered, and a fourth socket of one key closes its oldest", async () => {
  const r = await room();
  const [loud, wide, calm] = [
    await socketOf(await seated(r.code)),
    await socketOf(await seated(r.code)),
    await socketOf(await watcher(r.code)),
  ];
  // The hello was the first.
  for (let i = 0; i < 19; i++) loud.send({ t: "act", act: {} });
  await vi.waitFor(() => expect(loud.frames.filter((f) => f.code === "wrong_state")).toHaveLength(19));
  loud.send({ t: "act", act: {} });
  expect(await loud.waitClosed()).toEqual({ code: 1008, reason: "rate" });
  wide.send({ t: "act", act: { x: "é".repeat(600) } });
  expect(await wide.waitClosed()).toEqual({ code: 1008, reason: "frame" });
  // JSON the runtime does not answer by itself.
  calm.send('{"v":1, "t":"ping"}');
  await calm.waitFor((f) => f.t === "pong");

  // One key holds three sockets: a fourth closes its oldest, and nobody else's.
  const own = await room();
  const [key, other] = [await seated(own.code), await socketOf(await seated(own.code))];
  const mine = [];
  for (let i = 0; i < 3; i++) {
    later(1);
    mine.push(await socketOf(key));
  }
  expect(mine.map((s) => s.closed)).toEqual([null, null, null]);
  await evictDurableObject(own.stub);
  mine.push(await socketOf(key));
  expect((await mine[0]?.waitClosed())?.code).toBe(4013);
  expect([...mine.slice(1), other].map((s) => s.closed)).toEqual([null, null, null, null]);
});

it("CROWD-13 300 phones behind one address all stay; silent sockets that fill the room keep no real one out", async () => {
  const r = await room({ seats: 300 });
  const path = `/j/ws?ref=${r.ref}`;
  const many = <T>(n: number, one: () => Promise<T>) => Promise.all(Array.from({ length: n }, one));
  const hall = await many(300, async () => socketOf(await seated(r.code)));
  const silent = await many(300, () => openSocket(path));
  const real = await socketOf(await watcher(r.code));
  expect(hall.filter((s) => s.closed)).toEqual([]);
  await vi.waitFor(() => expect(silent.filter((s) => s.closed)).toHaveLength(1));
  expect((await r.stub.tally()).phones).toBe(600);
  later(10_000);
  expect(await runDurableObjectAlarm(r.stub)).toBe(true);
  expect((await r.stub.tally()).phones).toBe(301);
  expect(real.closed).toBeNull();
}, 60_000);

it("CROWD-14 another website opens, taps and connects nothing, and a socket without a key does nothing", async () => {
  const r = await room();
  const pass = await watcher(r.code);
  for (const origin of ["https://evil.example", null]) {
    expect(refusal(await look(r.code, { origin }))).toEqual([403, "forbidden_origin"]);
    expect(refusal(await sit(pass, { origin }))).toEqual([403, "forbidden_origin"]);
    expect(await upgrade(`/j/ws?ref=${r.ref}`, { origin })).toBe(403);
  }
  // The key is the first frame: one in the address is not read, and a frame before it closes the socket.
  const bare = await openSocket(`/j/ws?ref=${r.ref}&key=${pass}`);
  bare.send({ t: "act", act: {} });
  expect(await bare.waitClosed()).toEqual({ code: 1008, reason: "hello" });
  expect((await r.stub.tally()).taken).toBe(0);
});

it("CROWD-17 the crowd ends with its session, and by its own clock when that word is lost", async () => {
  const told = await room();
  const sock = await socketOf(await seated(told.code));
  await endCrowd(env, told.sessionId);
  expect((await sock.stateWhere((v) => v.state === "ended")).view).toMatchObject({ state: "ended" });
  expect(await kept(told)).toEqual(EMPTY);

  // The call fails and throws at nobody; the alarm clears it.
  const lost = await room();
  vi.spyOn(console, "error").mockImplementation(() => {});
  await endCrowd({ ...env, CROWD: NO_OBJECTS.CROWD } as never, lost.sessionId);
  expect((await kept(lost)).keys).toEqual(["crowd"]);
  // The alarm is lost too: past the end each request and frame is refused, and clears it.
  const late = await room();
  const key = await seated(late.code);
  const open = await socketOf(key);
  // A longer session moves the end, a shorter one brings it here.
  await moveCrowdEnd(env, late.sessionId, Date.now() + 2 * HOUR);
  await moveCrowdEnd(env, lost.sessionId, Date.now() + 2 * HOUR);
  later(HOUR);
  expect((await poll(key)).body).toMatchObject({ state: "open" });
  later(HOUR);
  expect(await runDurableObjectAlarm(lost.stub)).toBe(true);
  expect(await kept(lost)).toEqual(EMPTY);
  open.send({ t: "act", act: {} });
  await open.stateWhere((v) => v.state === "ended");
  expect(open.frames.filter((f) => f.code === "wrong_state")).toEqual([]);
  expect(refusal(await poll(key))).toEqual([410, "screen_gone"]);
  expect(await kept(late)).toEqual(EMPTY);
});

it("CROWD-04 CROWD-19 one room's openings and the shares of an owner, a network and the month each refuse alone, and guests still pair", async () => {
  // One room takes 900 openings a minute and 3,000 in its life; another still opens.
  const [flooded, free] = [await room(), await room()];
  type Inside = Record<"looks" | "sockets", { hit(now: number): boolean }> & { k: { opened: number } };
  const inRoom = (run: (crowd: Inside) => void) =>
    runInDurableObject(flooded.stub, (instance) => run(instance as unknown as Inside));
  await inRoom((crowd) => {
    for (let i = 0; i < 899; i++) crowd.looks.hit(Date.now());
    // A hall of 400: the pass's socket, the seat's, and a reload of each phone.
    for (let i = 0; i < 1200; i++) crowd.sockets.hit(Date.now());
  });
  expect(await upgrade(`/j/ws?ref=${flooded.ref}`)).toBe(101);
  expect((await look(flooded.code)).status).toBe(200);
  expect(refusal(await look(flooded.code))).toEqual([429, "rate_limited"]);
  later(MINUTE);
  await inRoom((crowd) => {
    crowd.k.opened = 2999;
  });
  expect((await look(flooded.code)).status).toBe(200);
  expect(refusal(await look(flooded.code))).toEqual([409, "session_full"]);
  expect((await look(free.code)).status).toBe(200);

  const guard = spendStub(env);
  await guard.setOverrides({ join_owner_day: 2 });
  const [spent, other] = [await room(), await room()];
  const inside = await socketOf(await watcher(spent.code));
  await watcher(spent.code);
  expect(refusal(await look(spent.code))).toEqual(PAUSED);
  expect((await look(other.code)).status).toBe(200);
  // Whoever is in goes on.
  inside.send('{"v":1, "t":"ping"}');
  await inside.waitFor((f) => f.t === "pong");

  await guard.setOverrides({ join_net_day: 0 });
  const [campus, ip] = [await room(), freshIp()];
  for (let i = 0; i < 20; i++) expect((await look(campus.code, { ip })).status).toBe(200);
  expect(refusal(await look(campus.code, { ip }))).toEqual(PAUSED);
  expect((await look(campus.code, { ip: freshIp() })).status).toBe(200);

  // An account at its month's limit lets nobody new in: whoever is in goes on, and other accounts' rooms open.
  await guard.setOverrides({ join_owner_month: 1 });
  const [full, open] = [await room(), await room()];
  const key = await seated(full.code);
  const seatedIn = await socketOf(key);
  expect(refusal(await look(full.code))).toEqual(PAUSED);
  await expect(room({ userId: full.userId })).rejects.toThrow("join_paused");
  expect((await look(open.code)).status).toBe(200);
  seatedIn.send('{"v":1, "t":"ping"}');
  await seatedIn.waitFor((f) => f.t === "pong");
  // Nor does a closed tab lose its seat.
  seatedIn.close();
  expect((await poll(key)).body).toMatchObject({ state: "open", paused: false, seated: true });
  expect((await socketOf(key)).frames[0]?.view).toMatchObject({ seated: true });

  // The owner hears it before a code is shown.
  await guard.setOverrides({ join_month: 0 });
  await expect(room()).rejects.toThrow("join_paused");
  expect((await claim((await screen("live")).code, "guest", { ip })).status).toBe(200);
});

it("CROWD-20 switched off, nothing is taken over an open socket, nobody joins, and on again the seat goes on", async () => {
  const r = await room();
  const key = await seated(r.code);
  const sock = await socketOf(key);
  await setRow("crowd", "off");
  sock.send({ t: "act", act: {} });
  await sock.stateWhere((v) => v.paused === true);
  expect(sock.frames.filter((f) => f.code === "wrong_state")).toEqual([]);
  // The Worker refuses by itself: no object is asked.
  const vars = NO_OBJECTS;
  expect(refusal(await look(r.code, { vars }))).toEqual(PAUSED);
  expect(await upgrade(`/j/ws?ref=${r.ref}`)).toBe(503);
  expect((await poll(key)).body).toMatchObject({ state: "open", paused: true });
  await setRow("crowd", "on");
  expect((await poll(key)).body).toMatchObject({ state: "open", paused: false, seated: true });

  // With modules switched off no player's move counts.
  await setRow("modules", "on");
  const game = await stage();
  const player1 = player(await seated((await game.act("show")).body.shown.code));
  await game.act("hide");
  const move = { do: "move", move: "e2e4" };
  await setRow("modules", "off");
  later(MINUTE);
  expect(refusal(await player1.act(move))).toEqual([409, "wrong_state"]);
  await setRow("modules", "on");
  later(MINUTE);
  expect((await player1.act(move)).body.play.game?.state).toMatchObject({ count: 1 });
});

it("a suspended owner's room closes to new phones and ends for those inside", async () => {
  const [m, other] = [await member(), await member()];
  const [r, asked] = [await room({ userId: m.id }), await room({ userId: other.id })];
  const sock = await socketOf(await seated(r.code));
  await d1("UPDATE app_user SET suspended_at = 1 WHERE id IN (?, ?)", m.id, other.id);
  later(MINUTE / 2);
  sock.send({ t: "act", act: {} });
  await sock.stateWhere((v) => v.state === "ended");
  expect(await kept(r)).toEqual(EMPTY);
  expect(refusal(await look(asked.code))).toEqual(CLOSED);
  expect(await kept(asked)).toEqual(EMPTY);
});

it("Preview lets an audience join; with its lockout only the rooms of admin and test accounts do", async () => {
  await setLaunchMode("preview");
  const r = await room();
  const key = await seated(r.code);
  await setLaunchMode("preview", true);
  const rooms = [
    await room({ userId: (await admin()).id }),
    await room({ userId: (await member("test@example.test")).id }),
  ];
  for (const { code } of rooms) await seated(code);
  await expect(room()).rejects.toThrow("join_paused");
  later(MINUTE / 2);
  expect(refusal(await look(r.code))).toEqual(CLOSED);
  // Those inside stay until their session ends.
  expect((await poll(key)).body).toMatchObject({ state: "open", seated: true });
});
