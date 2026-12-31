// An item added to a session that runs (`POST /api/session/items`): who may, and what is refused. Project `sockets`.
import { evictDurableObject, runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { beforeEach, describe, expect, it } from "vitest";
import { MAX_ITEMS, SCREEN_STATE } from "../public/js/shared/session.js";
import { DEMO_ITEMS } from "../src/shared/demo-catalog.ts";
import { startMissing } from "../src/worker/library/present.ts";
import { add as addTo } from "../src/worker/machine/add.ts";
import { stageAdd } from "../src/worker/machine/stage.ts";
import type { Machine } from "../src/worker/machine.ts";
import { userLibraryStub } from "../src/worker/stubs.ts";
import {
  api,
  approve,
  approveDemo,
  claim,
  d1,
  files,
  hex,
  opened,
  r2Has,
  screen,
  screenObject,
  screenSocket,
  session,
  stagePut,
  type View,
} from "./harness.ts";
import { approveAs, as, converted, libraryFile, listed, pairedMember } from "./library-live.ts";
import { validPdf } from "./zip-builder.ts";

const SETUPS = {
  scoreboard: { teams: ["Red", "Blue"], steps: [1, 5] },
  clock: { face: "timer", time: [60] },
};
beforeEach(() => d1("INSERT OR REPLACE INTO setting (key, value, updated_at) VALUES ('modules', 'on', 0)"));

const moduleFile = (userId: string, module: keyof typeof SETUPS) =>
  libraryFile(
    userId,
    { name: `${module}.bloop`, ext: "bloop", module },
    JSON.stringify({ bloop: 1, module, version: 1, setup: SETUPS[module], saved: null }),
  );
const photo = (userId: string) => libraryFile(userId, { ext: "jpg", name: "Photo.jpg" });
/** A PowerPoint whose conversion runs now. */
async function converting(userId: string, over: Record<string, string> = {}) {
  const deck = await libraryFile(userId, over);
  await d1(
    "INSERT INTO derived (file_id, version, owner_kind, status, attempts, run_id, created_at, updated_at) VALUES (?1, 1, 'library', 'running', 0, 'r', ?2, ?2)",
    deck.id,
    Date.now(),
  );
  return deck;
}
const refsOf = (files: { ref: string }[]) => files.map((f) => f.ref);

const add = (pid: string, sid: string, ids: string[]) =>
  api<View>("/api/session/items", as(sid, { body: { ids }, auth: pid }));
const told = async (...args: Parameters<typeof add>) => {
  const { status, body } = await add(...args);
  return status === 200 ? "added" : body.code;
};
/** The screen's view with no socket. */
const seen = async (sid: string) => (await api<View>(SCREEN_STATE, { auth: sid })).body;
const idsOf = (view: View) => view.items.map((i: { id: string }) => i.id);
const machine = (ref: string) =>
  runInDurableObject(screenObject(ref), (_, { storage: { kv } }) => kv.get<Machine>("machine") as Machine);

/** A live session that shows `first` (a photo unless named). */
async function running(first?: (userId: string) => Promise<{ ref: string }[]>) {
  const { m, scr, pid } = await pairedMember();
  const items = first ? await first(m.id) : [await photo(m.id)];
  await listed(pid, m.sid);
  const approved = await approveAs(pid, m.sid, refsOf(items));
  expect(approved.status, JSON.stringify(approved.body)).toBe(200);
  return { m, scr, pid, items };
}

describe("an add to a session is refused", () => {
  // Break: a phone that may not choose what the room sees puts something on its screen.
  it("to a guest before its session, a demo naming a member's file, another person and the same person's second phone", async () => {
    const mine = await running();
    const file = await photo(mine.m.id);
    const guest = await claim((await screen("live")).code, "guest");
    expect(await told(guest.body.pid, mine.m.sid, [file.ref])).toBe("wrong_state");
    const demo = await approveDemo();
    expect(await told(demo.pid, mine.m.sid, [file.ref])).toBe("file_not_found");
    const other = await running();
    expect(await told(mine.pid, other.m.sid, [(await photo(other.m.id)).ref])).toBe("pairing_invalid");
    expect(await told(mine.pid, await session(mine.m.id), [file.ref])).toBe("pairing_invalid");
    expect((await api("/api/session/items", { body: { ids: [file.ref] }, auth: mine.pid })).status).toBe(401);
    expect(idsOf(await seen(mine.scr.sid))).toEqual(["i1"]);
    demo.screenSock.close();
  });

  // Break: another owner's file, one the list would not offer, or one already there gets in by its id.
  it("for a file that is not the owner's, is named twice, is there already, or still has to be prepared", async () => {
    const { m, scr, pid, items } = await running();
    const theirs = await photo((await pairedMember()).m.id);
    const [file, doc, trashed] = [
      await photo(m.id),
      await libraryFile(m.id, { ext: "docx", name: "Text.docx" }),
      await libraryFile(m.id, { ext: "jpg", name: "Old.jpg", trashed_at: 1 }),
    ];
    const conversion = (status: string) =>
      d1(
        "INSERT OR REPLACE INTO derived (file_id, version, owner_kind, status, attempts, run_id, created_at, updated_at) VALUES (?, 1, 'library', ?, 0, 'r', 1, 1)",
        doc.id,
        status,
      );
    const before = await machine(scr.ref);
    expect(await told(pid, m.sid, [theirs.ref])).toBe("file_not_found");
    expect(await told(pid, m.sid, [trashed.ref])).toBe("file_not_found");
    expect(await told(pid, m.sid, [file.ref, file.ref])).toBe("bad_request");
    expect(await told(pid, m.sid, [])).toBe("bad_request");
    expect(await told(pid, m.sid, refsOf(items))).toBe("wrong_state");
    await conversion("running");
    // One that cannot be added keeps the whole set out.
    expect(await told(pid, m.sid, [file.ref, doc.ref])).toBe("file_not_found");
    expect(await machine(scr.ref)).toEqual(before);
    await conversion("done");
    expect(await told(pid, m.sid, [file.ref, doc.ref])).toBe("added");
  });

  // Break: a session holds more than a phone and a screen can draw.
  it("past the last item there is room for, also when the last two come at once", async () => {
    const { m, scr, pid } = await running((id) => Promise.all(Array.from({ length: MAX_ITEMS - 2 }, () => photo(id))));
    const more = await Promise.all(Array.from({ length: 3 }, () => photo(m.id)));
    expect(await told(pid, m.sid, refsOf(more))).toBe("session_full");
    expect(await told(pid, m.sid, refsOf(more.slice(0, 1)))).toBe("added");
    const both = await Promise.all(more.slice(1).map((f) => told(pid, m.sid, [f.ref])));
    expect(both.sort()).toEqual(["added", "session_full"]);
    expect(idsOf(await seen(scr.sid))).toEqual(Array.from({ length: MAX_ITEMS }, (_, i) => `i${i + 1}`));
  });

  // Break: a room whose page is from before the modules is sent one it cannot draw.
  it("for a module while the room's page cannot draw one, or while the switch is off; a photo still goes", async () => {
    const { m, scr, pid } = await running();
    const clock = await moduleFile(m.id, "clock");
    const old = await screenSocket(scr.sid, "");
    expect(await told(pid, m.sid, [clock.ref])).toBe("screen_outdated");
    expect(await told(pid, m.sid, [(await photo(m.id)).ref])).toBe("added");
    old.close();
    await d1("UPDATE setting SET value = 'off' WHERE key = 'modules'");
    expect(await told(pid, m.sid, [clock.ref])).toBe("file_not_found");
    expect(idsOf(await seen(scr.sid))).toEqual(["i1", "i2"]);
  });

  // Break: an add opens a session nobody approved, or one that is over.
  it("before the session is open and after it has ended", async () => {
    const m = await pairedMember();
    const file = await photo(m.m.id);
    const scr = await screen("live");
    const claimed = await claim(scr.code, "owner", as(m.m.sid));
    expect(await told(claimed.body.pid, m.m.sid, [file.ref])).toBe("wrong_state");
    await listed(m.pid, m.m.sid);
    expect(await told(m.pid, m.m.sid, [file.ref])).toBe("wrong_state");
    expect((await approveAs(m.pid, m.m.sid, [file.ref])).status).toBe(200);
    await api("/api/end", { body: {}, auth: m.pid });
    expect(await told(m.pid, m.m.sid, [(await photo(m.m.id)).ref])).toBe("session_ended");
    expect((await seen(m.scr.sid)).items).toEqual([]);
  });
});

describe("an add to a session", () => {
  // Break: the room that polls, or whose object slept, misses the item or finds its games gone.
  it("reaches a screen with no socket, and is still there after a sleep, a retry adding nothing", async () => {
    const { m, scr, pid } = await running(async (id) => [await moduleFile(id, "clock")]);
    await evictDurableObject(screenObject(scr.ref));
    const board = await moduleFile(m.id, "scoreboard");
    expect(await told(pid, m.sid, [board.ref])).toBe("added");
    await evictDurableObject(screenObject(scr.ref));
    expect(await told(pid, m.sid, [board.ref])).toBe("wrong_state");
    const command = { item: "i2", do: "act", act: { do: "add", team: 0, by: 5 }, seq: 1 };
    expect((await api("/api/control/module", as(m.sid, { auth: pid, body: command }))).status).toBe(200);
    await api("/api/control", { auth: pid, body: { item: "i2", page: 1, present: false, seq: 1 } });
    const view = await seen(scr.sid);
    expect([idsOf(view), view.game.state.teams[0].points]).toEqual([["i1", "i2"], 5]);
  });

  // Break: a PowerPoint no conversion was started for is added, and stays on "Preparing".
  it("starts the conversion of a deck that has none", async () => {
    const { m, pid } = await running();
    const deck = await libraryFile(m.id);
    expect(await told(pid, m.sid, [deck.ref])).toBe("added");
    await expect.poll(() => d1("SELECT status FROM derived WHERE file_id = ?", deck.id)).toHaveLength(1);
  });

  // Break: a run that ends in the moment of the add tells no session, and the deck stays on "Preparing" until End.
  it("tells the session of a run that ended before its deck was there", async () => {
    const { m, scr, pid } = await running();
    const deck = await libraryFile(m.id);
    expect(await told(pid, m.sid, [deck.ref])).toBe("added");
    expect((await seen(scr.sid)).items[1].derived).toBeNull();
    await converted(m.id, deck, 3);
    const jobs: Promise<unknown>[] = [];
    startMissing(env, { waitUntil: (p) => jobs.push(p) }, m.id, [{ fileId: deck.id, version: 1 }]);
    await Promise.all(jobs);
    expect((await seen(scr.sid)).items[1].derived).toMatchObject({ slides: true, pages: 3 });
  });

  // Break: a deck that gets no slides, now or until tomorrow, stays on "Preparing" until End.
  it.each([
    ["failed", "timeout", "failed"],
    ["skipped", "daily_limit", "day"],
    ["skipped", "busy", "day"],
    ["skipped", "queue_full", undefined],
  ])("tells the session of a run that ends with no slides: %s, %s", async (status, error, held) => {
    const { m, scr, pid } = await running();
    const deck = await converting(m.id);
    expect(await told(pid, m.sid, [deck.ref])).toBe("added");
    await d1("UPDATE derived SET status = ?, error = ? WHERE file_id = ?", status, error, deck.id);
    await userLibraryStub(env, m.id).derivedFailed(deck.id, 1);
    expect((await seen(scr.sid)).items[1].held).toBe(held);
  });

  // Break: the alarm that ends a session comes late, and an item is added to one whose time is over.
  it("ends with the end time, before the alarm has come", async () => {
    const { m, scr } = await running();
    const at = await machine(scr.ref);
    const { ref } = await photo(m.id);
    const from = (now: number) => {
      const step = addTo(at, {
        e: "add",
        now,
        items: [{ kind: "file", source: "library", ref, name: "b.jpg", type: "jpg" }],
      });
      return step.ok ? "added" : step.error;
    };
    const end = at.session?.endsAt as number;
    expect([from(end - 1), from(end)]).toEqual(["added", "session_ended"]);
  });

  // Break: Trash and an ended account do not know the screen a file was added to, late news revives an ended one, or the
  // audit never names the file.
  it("counts as shown: its files stand with the owner's screen, two at once included, and with the session's record", async () => {
    const { m, scr, pid, items } = await running();
    const more = [await photo(m.id), await libraryFile(m.id, { name: "Late.pptx" })];
    expect(await Promise.all(more.map((f) => told(pid, m.sid, [f.ref])))).toEqual(["added", "added"]);
    const rows = async () => (await api<View>("/api/me/screens", as(m.sid))).body.screens;
    const want = [...(items as { ref: string }[]), ...more].map((f) => f.ref.split(":")[0]);
    expect((await rows())[0].fileIds.sort()).toEqual(want.sort());
    const { sessionId } = (await machine(scr.ref)).pairing as NonNullable<Machine["pairing"]>;
    await expect
      .poll(async () => (await d1("SELECT file_name FROM session WHERE id = ?", sessionId))[0]?.file_name)
      .toMatch(/Late\.pptx/);
    // News of an add that comes after the end must not make the screen a live one again.
    const [row] = await userLibraryStub(env, m.id).listScreens();
    await api("/api/end", { body: {}, auth: pid });
    await expect.poll(rows).toEqual([]);
    if (row) await userLibraryStub(env, m.id).screenStarted(row);
    expect(await rows()).toEqual([]);
  });
});

describe("a phone with no library adds what it sends itself", () => {
  const links = (n: number) =>
    Array.from({ length: n }, (_, i) => ({ url: `https://site.example/${i}`, name: `L${i}` }));
  const send = (pid: string, body: object) => api<View>("/api/session/items", { body, auth: pid });
  const sent = async (pid: string, body: object) => {
    const { status, body: answer } = await send(pid, body);
    return status === 200 ? "added" : answer.code;
  };
  /** A file sent whole, by the id its phone's view has it by. */
  async function file(pid: string, name: string, vars?: Record<string, string>) {
    const done = await stagePut(pid, validPdf(), { name, ...(vars && { vars }) });
    expect([done.status, done.body.state], JSON.stringify(done.body)).toEqual([200, "ready"]);
    return done.fileId as string;
  }
  const create = async (pid: string, vars?: Record<string, string>) => {
    const body = JSON.stringify({
      name: "more.pdf",
      bytes: validPdf().length,
      fingerprint: await hex(`${pid}${Math.random()}`),
    });
    const sized = vars && { vars, headers: { "Content-Length": String(body.length) } };
    return api<{ uploadId: string; fileId: string; code?: string }>("/api/stage", { body, auth: pid, ...sized });
  };
  const mine = async (pid: string) => (await api<View>("/api/pair/state", { auth: pid })).body;
  const row = async (id: string) =>
    (await d1("SELECT r2_key, deleted_at FROM guest_item WHERE id = ?", id))[0] as {
      r2_key: string;
      deleted_at: number;
    };

  async function off(key: "guest_drop" | "demo_drop", during: () => Promise<void>) {
    await d1("INSERT INTO setting (key, value, updated_at) VALUES (?, 'off', 0)", key);
    try {
      await during();
    } finally {
      await d1("DELETE FROM setting WHERE key = ?", key);
    }
  }

  // Break: what a guest sends while its session runs is refused, or the room hears of it before it is added, or twice.
  it("DROP-17 a guest's file and link: on no screen until they are added, then behind the rest, once", async () => {
    const { pid, scr, sock } = await opened(validPdf(), "First.pdf");
    const mark = sock.frames.length;
    const id = await file(pid, "secret-name.pdf");
    expect((await mine(pid)).staged).toMatchObject([{ id, ready: true }]);
    const wall = await seen(scr.sid);
    expect([wall.stagedCount, idsOf(wall)]).toEqual([0, ["i1"]]);
    expect(JSON.stringify([wall, sock.frames.slice(mark)])).not.toContain("secret-name");

    const [one, two] = await Promise.all([1, 2].map(() => sent(pid, { staged: [id], links: links(1) })));
    expect([one, two].sort()).toEqual(["added", "wrong_state"]);
    const view = await mine(pid);
    expect(view.items).toMatchObject([{ id: "i1" }, { url: "https://site.example/0" }, { name: "secret-name.pdf" }]);
    expect(view.staged).toEqual([]);
    expect(idsOf(await seen(scr.sid))).toEqual(["i1", "i2", "i3"]);
    // It is the guest's own, as the first one is: the original comes back to it.
    expect((await api("/api/session/download", { body: { item: "i3" }, auth: pid })).status).toBe(200);
    sock.close();
  });

  // Break: an id gets in that is another pairing's, a library's or not all there; or a shown file is deleted under the room.
  it("DROP-06 only the ready files of its own pairing; one that is shown stays, one that waits can go", async () => {
    const [a, b] = [await opened(validPdf(), "A.pdf"), await opened(validPdf(), "B.pdf")];
    const theirs = await file(b.pid, "theirs.pdf");
    const owner = await running();
    const { fileId, uploadId } = (await create(a.pid)).body;
    expect(await sent(a.pid, { staged: [theirs] })).toBe("file_not_found");
    expect(await sent(a.pid, { ids: refsOf(owner.items as { ref: string }[]) })).toBe("file_not_found");
    expect(await sent(a.pid, { staged: [fileId] })).toBe("wrong_state");
    expect(await sent(a.pid, { links: [{ url: "http://site.example/" }] })).toBe("bad_request");
    expect((await api(`/api/stage/${theirs}`, { method: "DELETE", auth: a.pid })).status).toBe(404);
    const shown = Object.values((await api<View>("/api/session/own", { auth: a.pid })).body.own)[0] as string;
    expect((await api(`/api/stage/${shown}`, { method: "DELETE", auth: a.pid })).body.code).toBe("wrong_state");
    expect(await r2Has("GUEST_FILES", (await row(shown)).r2_key)).toBe(true);
    expect((await api(`/api/stage/${uploadId}`, { method: "DELETE", auth: a.pid })).status).toBe(204);
    expect((await mine(a.pid)).staged).toEqual([]);
    expect(idsOf(await seen(a.scr.sid))).toEqual(["i1"]);
    for (const { sock } of [a, b]) sock.close();
  });

  // Break: a member's phone, whose files are the library's to count, sends them by the guests' way.
  it("a member's session takes neither an upload nor an address", async () => {
    const { m, pid } = await running();
    expect((await create(pid)).body.code).toBe("wrong_state");
    for (const body of [{ staged: ["x"] }, { links: links(1) }])
      expect((await api("/api/session/items", as(m.sid, { body, auth: pid }))).body.code).toBe("wrong_state");
  });

  // Break: what a session shows no longer counts, so its phone sends without end.
  it("DROP-05 shown and waiting files count together, in bytes and in number", async () => {
    const { pid, sock } = await opened(validPdf(), "First.pdf");
    const vars = { GUEST_SESSION_MAX_BYTES: String(validPdf().length * 2 + 1) };
    const id = await file(pid, "second.pdf", vars);
    expect((await create(pid, vars)).body.code).toBe("session_full");
    expect(await sent(pid, { staged: [id] })).toBe("added");
    expect((await create(pid, vars)).body.code).toBe("session_full");

    expect(await sent(pid, { links: links(MAX_ITEMS - 1) })).toBe("session_full");
    expect(await sent(pid, { links: links(MAX_ITEMS - 3) })).toBe("added");
    const last = (await create(pid)).body.fileId;
    const past = await create(pid);
    expect([past.status, past.body.code]).toEqual([409, "session_full"]);
    // What was refused keeps no place.
    const { sessionId } = (await d1("SELECT session_id AS sessionId FROM guest_item WHERE id = ?", last))[0] as {
      sessionId: string;
    };
    expect(await d1("SELECT id FROM guest_item WHERE session_id = ? AND deleted_at IS NULL", sessionId)).toHaveLength(
      3,
    );
    sock.close();
  });

  // Break: bytes outlive the session they were sent into, or land in one that is over.
  it("DROP-07 nothing after the end: an upload on its way, a file that waits and one shown are gone", async () => {
    const { pid, sock } = await opened(validPdf(), "First.pdf");
    const waits = await file(pid, "waits.pdf");
    const coming = (await create(pid)).body;
    const ids = [waits, coming.fileId, Object.values((await api<View>("/api/session/own", { auth: pid })).body.own)[0]];
    expect((await api("/api/end", { body: {}, auth: pid })).status).toBe(200);
    expect((await create(pid)).body.code).toBe("session_ended");
    expect((await api(`/api/stage/${coming.uploadId}/complete`, { body: {}, auth: pid })).body.code).toBe(
      "session_ended",
    );
    expect(await sent(pid, { staged: [waits] })).toBe("session_ended");
    for (const id of ids) {
      const { r2_key, deleted_at } = await row(id as string);
      expect([deleted_at !== null, await r2Has("GUEST_FILES", r2_key)], id as string).toEqual([true, false]);
    }
    sock.close();
  });

  // Break: the alarm that ends a session comes late, and its phone sends into a session whose time is over.
  it("ends with the end time, before the alarm has come", async () => {
    const { scr, sock } = await opened(validPdf(), "First.pdf");
    const at = await machine(scr.ref);
    const end = at.session?.endsAt as number;
    const from = (now: number) => {
      const step = stageAdd(at, {
        e: "stage.add",
        now,
        row: { id: "g2", ref: "g/2", name: "b.pdf", type: "pdf", size: 1, ready: false },
      });
      return step.ok ? "added" : step.error;
    };
    expect([from(end - 1), from(end)]).toEqual(["added", "session_ended"]);
    sock.close();
  });

  // Break: a demo's list stays as it was opened; or the switch that stops its uploads is not asked once it runs.
  it("a demo's phone: a file, a link and one of the demo's own; none while demo_drop is off", async () => {
    const { pid, scr, screenSock } = await approveDemo();
    const own = DEMO_ITEMS.horizontal.id;
    expect((await files(pid)).body.items.map((i) => i.id)).toContain(own);
    const id = await file(pid, "Mine.pdf");
    expect(await sent(pid, { ids: [own], staged: [id], links: links(1) })).toBe("added");
    expect(await sent(pid, { ids: [own] })).toBe("wrong_state");
    expect(await sent(pid, { ids: ["x"] })).toBe("file_not_found");
    expect(idsOf(await seen(scr.sid))).toEqual(["i1", "i2", "i3", "i4"]);
    const waits = await file(pid, "Waits.pdf");
    await off("demo_drop", async () => {
      expect((await create(pid)).body.code).toBe("drop_disabled");
      expect(await sent(pid, { staged: [waits] })).toBe("drop_disabled");
      expect(await sent(pid, { ids: [DEMO_ITEMS.vertical.id] })).toBe("added");
    });
    screenSock.close();
  });

  // Break: guests are switched off in an incident, and one in a session goes on putting things before the room.
  it("DROP-06 guest_drop=off stops a guest's waiting file and its links in a running session, and no member's", async () => {
    const { pid, scr, sock } = await opened(validPdf(), "First.pdf");
    const id = await file(pid, "waits.pdf");
    const member = await running();
    const more = await photo(member.m.id);
    await off("guest_drop", async () => {
      for (const body of [{ staged: [id] }, { links: links(1) }]) expect(await sent(pid, body)).toBe("drop_disabled");
      expect(await told(member.pid, member.m.sid, [more.ref])).toBe("added");
    });
    expect(idsOf(await seen(scr.sid))).toEqual(["i1"]);
    expect(await sent(pid, { staged: [id], links: links(1) })).toBe("added");
    sock.close();
  });

  // Break: the file is on the screen and its phone hears that it is not, so it is sent again.
  it("an add that worked says so, though its conversion could not be asked for", async () => {
    const { pid, scr, sock } = await opened(validPdf(), "First.pdf");
    const id = await file(pid, "second.pdf");
    let failed = 0;
    const DB = new Proxy(env.DB, {
      get(target, key) {
        if (key !== "prepare") return Reflect.get(target, key).bind(target);
        return (sql: string) => {
          if (!sql.startsWith("SELECT id, type, r2_key FROM guest_item")) return target.prepare(sql);
          failed++;
          throw new Error("away");
        };
      },
    });
    const body = JSON.stringify({ staged: [id] });
    const headers = { "Content-Length": String(body.length) };
    const added = await api("/api/session/items", { body, auth: pid, headers, vars: { DB: DB as never } });
    expect([added.status, failed]).toEqual([200, 1]);
    expect(idsOf(await seen(scr.sid))).toEqual(["i1", "i2"]);
    sock.close();
  });

  // Break: a file whose create began before the approval reaches the room by it, or outlives the session.
  it("DROP-17 a create that crosses the approval: its file waits, on no screen, and goes with the session", async () => {
    const scr = await screen("live");
    const { pid } = (await claim(scr.code, "guest")).body;
    const first = await file(pid, "first.pdf");
    // The Screen object hears of the new file only once it has taken the approval.
    let crossed = 0;
    const SCREEN = {
      idFromName: (name: string) => env.SCREEN.idFromName(name),
      get: (id: DurableObjectId) => {
        const stub = env.SCREEN.get(id);
        return new Proxy(stub, {
          get(target, key) {
            const method = Reflect.get(target, key) as (...args: unknown[]) => Promise<unknown>;
            return async (...args: unknown[]) => {
              if (key === "stageAdd") crossed = (await approve(pid, [], [first])).status;
              return Reflect.apply(method, target, args);
            };
          },
        });
      },
    };
    const made = await create(pid, { SCREEN: SCREEN as never });
    expect([made.status, crossed]).toEqual([201, 200]);
    const { fileId } = made.body;
    expect((await mine(pid)).staged).toMatchObject([{ id: fileId, ready: false }]);
    const wall = await seen(scr.sid);
    expect([wall.stagedCount, idsOf(wall)]).toEqual([0, ["i1"]]);
    expect(JSON.stringify(wall)).not.toContain("more.pdf");
    expect((await api("/api/end", { body: {}, auth: pid })).status).toBe(200);
    expect((await row(fileId)).deleted_at).not.toBeNull();
  });
});
