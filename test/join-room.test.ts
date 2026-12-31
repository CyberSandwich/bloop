// The room's side of joining by a code (do/crowd-seam.ts): what the Screen object says its crowd hangs on, the code it
// draws, and the word it sends when the stage, the length or the end moves. The door itself: join.test.ts. Project
// `worker`.
import { evictDurableObject, runDurableObjectAlarm, runInDurableObject } from "cloudflare:test";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { SCREEN_STATE } from "../public/js/shared/session.js";
import { Crowd } from "../src/worker/do/crowd.ts";
import { Screen } from "../src/worker/do/screen.ts";
import { askWith, look, poll, seated, setRow, socketOf, stage } from "./crowd-live.ts";
import { api, approvePolled, d1, ORIGIN, opened, openPick, type View } from "./harness.ts";
import { as, pairedMember } from "./library-live.ts";

const HOUR = 3_600_000;
const WRONG = [409, "wrong_state"];
const refusal = (r: { status: number; body: { code?: string } }) => [r.status, r.body.code];

beforeEach(async () => {
  await setRow("crowd", "on");
  await setRow("modules", "on");
});
afterEach(async () => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  await d1("DELETE FROM setting");
});

// Break: strangers join a demo or a guest's session, which no account answers for. Asked by the reading, since a session
// without seats is refused a code for that alone.
it("no joining in the Demo, none for a guest's phone or a phone with no session, and another session's code changes nothing", async () => {
  const demo = await approvePolled();
  expect(refusal(await askWith(demo.pid).tally())).toEqual(WRONG);

  const guest = await opened(new TextEncoder().encode("%PDF-1.4\n1 0 obj\n<<>>\nendobj\n%%EOF\n"), "a.pdf");
  expect(refusal(await askWith(guest.pid).tally())).toEqual(WRONG);

  const { m, scr, pid } = await pairedMember();
  expect(refusal(await askWith(pid).tally())).toEqual(WRONG);
  const waiting = await pairedMember(m);
  await openPick(waiting.scr.ref);
  expect(refusal(await askWith(waiting.pid).tally())).toEqual([409, "match_required"]);
  expect(refusal(await askWith(`${scr.ref}.${"x".repeat(43)}`).tally())).toEqual([401, "pairing_invalid"]);

  const over = await stage({ m, scr, pid });
  expect((await api("/api/end", { body: {}, auth: pid })).status).toBe(200);
  expect(refusal(await over.tally())).toEqual(WRONG);

  // A code drawn for a session that has just ended stands on no Screen.
  const s = await stage();
  const code = { code: "222222", url: `${ORIGIN}/j/222222` };
  const endsAt = Date.now() + HOUR;
  const { v } = (await api<View>(SCREEN_STATE, { auth: s.scr.sid })).body;
  expect(await s.object.joinShown({ sessionId: "another", endsAt }, code)).toEqual({ ok: false, error: "wrong_state" });
  expect((await api<View>(SCREEN_STATE, { auth: s.scr.sid })).body).toMatchObject({ v });
  await api("/api/end", { body: {}, auth: s.pid });
  expect((await s.object.joinShown({ sessionId: s.sessionId, endsAt }, code)).ok).toBe(false);
  expect(await s.drawn()).toBeUndefined();
});

// Break: phones stay in a room that is over, or the crowd's word goes out for sessions that never had one.
it("the end of the session ends its crowd, by the phone and by a repair", async () => {
  const ends = vi.spyOn(Crowd.prototype, "end");
  const quiet = await stage();
  await api("/api/end", { body: {}, auth: quiet.pid });
  const s = await stage();
  await s.act("show");
  await api("/api/end", { body: {}, auth: s.pid });
  await vi.waitFor(async () => expect(await s.kept()).toBeUndefined());
  expect(await s.drawn()).toBeUndefined();
  expect(ends).toHaveBeenCalledTimes(1);

  // Hidden, the code has gone, and those who joined are still there.
  const broken = await stage();
  await broken.act("show");
  await broken.act("hide");
  await runInDurableObject(broken.object, (_, { storage: { kv } }) =>
    kv.put("corruptEnd", { sessionId: broken.sessionId, effects: [] }),
  );
  await runDurableObjectAlarm(broken.object);
  await vi.waitFor(async () => expect(await broken.kept()).toBeUndefined());

  // What the Screen says of the stage after the room has ended is not kept.
  const late = await stage();
  const { code } = (await late.act("show")).body.shown;
  await runInDurableObject(late.crowd, (_, { storage: { kv } }) => void kv.delete("stage"));
  await evictDurableObject(late.crowd);
  let go = () => {};
  const held = new Promise<void>((done) => {
    go = done;
  });
  const { stageNow } = Screen.prototype;
  const asks = vi.spyOn(Screen.prototype, "stageNow").mockImplementation(async function (this: Screen, id: string) {
    const got = await stageNow.call(this, id);
    await held;
    return got;
  });
  const looking = look(code);
  await vi.waitFor(() => expect(asks).toHaveBeenCalled());
  await late.crowd.end();
  go();
  await looking;
  const left = await runInDurableObject(late.crowd, (_, { storage: { kv } }) => [...kv.list()].map(([name]) => name));
  expect(left).toEqual([]);
});

/** What a phone sees of the stage, by its pass or key. */
const stageOf = async (key: string) => (await poll(key)).body.stage;

// Break: a phone that waits before Join goes on naming what has left the stage, or is told a title the big screen hides, a
// file, or what comes next.
it("whoever waits and whoever sits hear what stands on the stage: a module, its title only while the big screen prints it", async () => {
  const s = await stage(undefined, {}, true);
  const chess = { module: "chess", title: "chess" };
  await s.turn("i2");
  const { code } = (await s.act("show")).body.shown;
  const first = (await look(code)).body;
  expect(first.view).toMatchObject({ stage: chess });
  const [waiting, sitting] = [await socketOf(first.pass), await socketOf(await seated(code))];
  const both = async (stands: object | undefined, from: number[]) => {
    for (const [i, sock] of [waiting, sitting].entries())
      await sock.stateWhere((v) => JSON.stringify(v.stage) === JSON.stringify(stands), 5000, from[i]);
    expect(await stageOf(first.pass)).toEqual(stands);
  };
  let seq = Date.now();
  const show = async (item: string, present: boolean) => {
    const from = [waiting.frames.length, sitting.frames.length];
    const body = { item, page: 1, present, seq: ++seq };
    expect((await api("/api/control", { auth: s.pid, body })).status).toBe(200);
    return from;
  };
  await both({ ...chess, title: "" }, await show("i2", true));
  await both(chess, await show("i2", false));
  await both(undefined, await show("i1", false));
  await both({ module: "clock", title: "clock" }, await show("i3", false));
  const { items } = (await api<View>(SCREEN_STATE, { auth: s.scr.sid })).body as { items: { name?: string }[] };
  const deck = items[0]?.name as string;
  expect(deck.length).toBeGreaterThan(3);
  expect(JSON.stringify([waiting.frames, sitting.frames])).not.toContain(deck);
  // A turn that changes nothing of it tells nobody.
  const quiet = waiting.frames.length;
  await show("i3", false);
  await s.tally();
  expect(waiting.frames.length).toBe(quiet);
});

// Break: the code of a game stays up, and open, over a slide that has nothing to join.
it("CROWD-06 the code comes down with its module, by the phone's turn, the Screen's or its removal", async () => {
  const s = await stage();
  const report = (item: string) =>
    api("/api/screen/shown", { body: { item, page: 1, present: false, seq: Date.now() }, auth: s.scr.sid });
  const remove = () =>
    api("/api/session/remove", { ...as(s.m.sid), auth: s.pid, body: { items: ["i1"], undo: false } });
  for (const leave of [s.turn, report, remove]) {
    await s.turn("i1");
    await s.act("show");
    expect(await s.drawn()).toBeDefined();
    expect((await leave("i2")).status).toBe(200);
    expect(await s.drawn()).toBeUndefined();
    await vi.waitFor(async () => expect((await s.kept())?.door?.closesAt).not.toBeNull());
  }
});
