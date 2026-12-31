// A session in use: what plays by itself keeps it open (the Screen's alarm; when an act does is test/idle-end.test.ts),
// the phone that drives it saves an original (PAIR-17) or takes an item out (its rules: test/session-remove.test.ts), and a
// guest's works with the files it sent. Project `worker`.

import { runDurableObjectAlarm, runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MAX_ITEMS } from "../public/js/shared/session.js";
import type { Machine } from "../src/worker/machine.ts";
import { closeStaleSessions } from "../src/worker/retention.ts";
import {
  api,
  approve,
  approveDemo,
  call,
  claim,
  d1,
  later,
  links,
  opened,
  openSocket,
  pair,
  recorded,
  screen,
  screenObject,
  screenSocket,
  session,
  stagePut,
  type View,
  withConvertOn,
} from "./harness.ts";
import {
  approveAs,
  as,
  converted,
  fetchOnLibrary,
  folder,
  LIBRARY,
  libraryFile,
  listed,
  pairedMember,
} from "./library-live.ts";
import { validDeck, validPdf } from "./zip-builder.ts";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const NAME = "Vortrag Übung.pdf";

beforeEach(() => d1("INSERT OR REPLACE INTO setting (key, value, updated_at) VALUES ('modules', 'on', 0)"));
afterEach(() => {
  vi.useRealTimers();
});

const clockOf = (id: string, face: "timer" | "stopwatch") =>
  libraryFile(
    id,
    { name: "c.bloop", ext: "bloop", module: "clock" },
    JSON.stringify({
      ...{ bloop: 1, module: "clock", version: 1, saved: null },
      setup: face === "timer" ? { face, time: [45 * 60] } : { face },
    }),
  );
const pdf = (id: string) => libraryFile(id, { name: NAME, ext: "pdf" }, "the original");

/** A member's phone driving a live session of the files `make` gives, in order: i1, i2... */
async function running(make: (id: string) => Promise<{ ref: string; id: string }[]>) {
  const { m, scr, pid } = await pairedMember();
  const files = await make(m.id);
  await listed(pid, m.sid);
  await api("/api/screen/state?modules=1", { auth: scr.sid });
  const refs = files.map((f) => f.ref);
  const approved = await approveAs(pid, m.sid, refs);
  expect(approved.status, JSON.stringify(approved.body)).toBe(200);
  let seq = 0;
  const show = (item: string, more: object = {}) =>
    api("/api/control", { auth: pid, body: { item, page: 1, present: false, seq: ++seq, ...more } });
  const machine = () =>
    runInDurableObject(screenObject(scr.ref), (_, s) => s.storage.kv.get<Machine>("machine") as Machine);
  return { m, scr, pid, files, show, machine };
}

describe("what runs by itself keeps a session open", () => {
  const film = (id: string) => libraryFile(id, { name: "f.mp4", ext: "mp4" });
  const start = (pid: string, sid: string) =>
    api("/api/control/module", as(sid, { auth: pid, body: { item: "i2", do: "act", act: { do: "start" }, seq: 1 } }));

  // Break: a film of an hour is cut at 30 minutes; or one that stopped, or whose screen is off, holds a room for hours.
  it.each<[string, { item: string; play?: boolean } | "timer", "there" | "gone", boolean]>([
    ["a film that plays", { item: "i1", play: true }, "there", true],
    ["not a film nobody pressed Play on", { item: "i1" }, "there", false],
    ["not a film on a screen that is gone", { item: "i1", play: true }, "gone", false],
    ["a timer that runs", "timer", "there", true],
  ])("%s", async (_name, what, screenIs, stays) => {
    const { m, scr, pid, show, machine } = await running(async (id) => [
      await film(id),
      await clockOf(id, "timer"),
      await pdf(id),
    ]);
    if (typeof what === "string") {
      expect((await show("i2")).status).toBe(200);
      expect((await start(pid, m.sid)).status).toBe(200);
    } else expect((await show(what.item, what)).status).toBe(200);
    const from = Date.now();
    const ends = async () => (await machine()).session?.endsAt ?? 0;
    // The look before the warning, then the end itself.
    for (const before of [6 * MINUTE, 0]) {
      later((await ends()) - Date.now() - before + 1);
      if (screenIs === "there") await api("/api/screen/state?modules=1", { auth: scr.sid });
      // One deadline an alarm: the first may be the start that was missed.
      for (let n = 0; n < 3; n++) await runDurableObjectAlarm(screenObject(scr.ref));
      if (stays) break;
    }
    expect((await machine()).state === "ended").toBe(!stays);
    if (stays) expect((await ends()) - from).toBeGreaterThan(50 * MINUTE);
  });
});

// Break: the server never hears that a PDF stands in its own window, or that it was closed; or the phone's own copy counts as one.
it("a PDF read in its own window has two hours, until the screen says it is closed", async () => {
  const { m, scr, pid, machine } = await running(async (id) => [await pdf(id)]);
  const left = async () => Math.round((((await machine()).session?.endsAt ?? 0) - Date.now()) / MINUTE);
  await api("/api/screen/shown", { auth: scr.sid, body: { item: "i1", page: 1, present: false, seq: 1 } });
  const copy = await api<{ url: string }>("/api/session/download", as(m.sid, { auth: pid, body: { item: "i1" } }));
  await fetchOnLibrary(copy.body.url);
  expect(await left()).toBeLessThanOrEqual(33);
  expect((await fetchOnLibrary((await links(scr.sid, "pdf", 0)).body.links.pdf as string)).status).toBe(200);
  expect(await left()).toBeGreaterThanOrEqual(119);
  const sock = await openSocket(`/api/screen/ws?ref=${scr.ref}`);
  sock.send({ t: "hello", sid: scr.sid });
  await sock.stateWhere((view) => view.state === "open");
  sock.send({ t: "closed" });
  await sock.stateWhere((view) => view.endsAt - Date.now() < 34 * MINUTE);
  sock.close();
});

// Break: the hourly job marks a session in use for a day as over, and a sign-out everywhere no longer reaches it.
it("the hourly job closes an old row only when its screen says that the session is over", async () => {
  const [on, off] = [await running(async (id) => [await pdf(id)]), await running(async (id) => [await pdf(id)])];
  for (const { scr } of [on, off]) await recorded(scr.ref);
  const idOf = async (s: typeof on) => (await s.machine()).pairing?.sessionId as string;
  const [a, b] = [await idOf(on), await idOf(off)];
  await d1("UPDATE session SET claimed_at = 1, approved_at = ? WHERE id IN (?, ?)", Date.now() - 20 * HOUR, a, b);
  const close = (now: number, runs: (ref: string, id: string) => Promise<boolean>) =>
    closeStaleSessions(env, { longestSessionMs: 12 * HOUR }, now, runs);
  const open = async () => (await d1("SELECT id FROM session WHERE id IN (?, ?) AND ended_at IS NULL", a, b)).length;
  // The second row's screen is asked for a session it does not run.
  await close(Date.now(), async (ref, id) => screenObject(ref).sessionRuns(id === b ? "another" : id));
  expect(await d1("SELECT id FROM session WHERE id IN (?, ?) AND ended_at IS NULL", a, b)).toEqual([{ id: a }]);
  // One that cannot be asked is let be at first, and closed once it is far past any length.
  const down = () => Promise.reject(new Error("down"));
  await close(Date.now(), down);
  expect(await open()).toBe(1);
  await close(Date.now() + 12 * HOUR, down);
  expect(await open()).toBe(0);
});

describe("an item taken out of the session", () => {
  const remove = (pid: string, sid: string | null, item: string, undo = false) =>
    api<View>("/api/session/remove", {
      ...(sid ? as(sid) : { vars: LIBRARY }),
      ...{ auth: pid, body: { items: [item], undo } },
    });

  // Break: a file taken out is still read by a link made before, or by the phone; or its game starts anew after Undo.
  it("is read by nothing until Undo, and its game goes on", async () => {
    const make = async (id: string) => [await pdf(id), await clockOf(id, "timer")];
    const { m, scr, pid, show, machine } = await running(make);
    await api("/api/screen/shown", { auth: scr.sid, body: { item: "i1", page: 1, present: false, seq: 1 } });
    const url = (await links(scr.sid, "download", 0)).body.links.download as string;
    await show("i2");
    const act = { item: "i2", do: "act", act: { do: "start" }, seq: 1 };
    expect((await api("/api/control/module", as(m.sid, { auth: pid, body: act }))).status).toBe(200);

    const gone = await remove(pid, m.sid, "i1");
    expect([gone.status, gone.body.items.map((i: View) => i.id)]).toEqual([200, ["i2"]]);
    expect((await fetchOnLibrary(url)).status).toBe(410);
    const ask = await api<View>("/api/session/download", as(m.sid, { auth: pid, body: { item: "i1" } }));
    expect(ask.body.code).toBe("file_not_found");
    expect((await remove(pid, m.sid, "i2")).body.code).toBe("wrong_state");
    expect((await remove(pid, m.sid, "i1", true)).body.items.map((i: View) => i.id)).toEqual(["i1", "i2"]);
    expect((await fetchOnLibrary(url)).status).toBe(200);

    // The screen asks by the place the file had when it asked, and by its id.
    const asked = async (id: string) => {
      const approvedAt = (await machine()).session?.approvedAt;
      const body = { purpose: "download", item: 0, id, approvedAt };
      return (await api<View>("/api/screen/link", { auth: scr.sid, body })).body;
    };
    expect(await asked("i1")).toMatchObject({ item: 0, id: "i1" });
    expect((await asked("i9")).code).toBe("file_not_found");

    const off = await remove(pid, m.sid, "i2");
    expect([off.body.shown, off.body.game]).toEqual([{ item: "i1", page: 1, present: false }, undefined]);
    await remove(pid, m.sid, "i2", true);
    expect((await show("i2")).body).toMatchObject({ game: { item: "i2", seq: 1, state: { clock: { on: 0 } } } });

    // Several go in one call, whose links then serve none of them; a call of another shape is refused.
    const many = await running(async (id) => [await pdf(id), await pdf(id), await pdf(id)]);
    await api("/api/screen/shown", { auth: many.scr.sid, body: { item: "i1", page: 1, present: false, seq: 1 } });
    const link = async (at: number) => (await links(many.scr.sid, "download", at)).body.links.download as string;
    const urls = [await link(0), await link(1)];
    const several = (body: object) => api<View>("/api/session/remove", as(many.m.sid, { auth: many.pid, body }));
    for (const bad of [
      { undo: false },
      { items: [], undo: false },
      { item: "i1", items: ["i2"], undo: false },
      { items: ["i1", "i1"], undo: false },
      { items: ["i1"] },
    ])
      expect((await several(bad)).body.code, JSON.stringify(bad)).toBe("bad_request");
    const both = await several({ items: ["i1", "i2"], undo: false });
    expect(both.body.items.map((i: View) => i.id)).toEqual(["i3"]);
    for (const u of urls) expect((await fetchOnLibrary(u)).status).toBe(410);
    const back = await several({ items: ["i1", "i2"], undo: true });
    expect(back.body.items.map((i: View) => i.id)).toEqual(["i1", "i2", "i3"]);
    for (const u of urls) expect((await fetchOnLibrary(u)).status).toBe(200);
  });

  it("by the owner's own phone only, in a live session that runs", async () => {
    const make = async (id: string) => [await pdf(id), await pdf(id)];
    const [mine, other] = [await running(make), await running(make)];
    const demo = await approveDemo();
    const guest = await opened(validPdf(), "Mine.pdf");
    const said = async (...a: Parameters<typeof remove>) => (await remove(...a)).body.code;
    expect(await said(mine.pid, null, "i1")).toBe("auth_required");
    expect(await said(mine.pid, await session(mine.m.id), "i1")).toBe("pairing_invalid");
    expect(await said(mine.pid, other.m.sid, "i1")).toBe("pairing_invalid");
    expect(await said(demo.pid, null, "i1")).toBe("wrong_state");
    expect(await said(guest.pid, null, "i1")).toBe("wrong_state");
    expect((await mine.machine()).session?.items).toHaveLength(2);
    await api("/api/end", { body: {}, auth: mine.pid });
    expect(await said(mine.pid, mine.m.sid, "i1")).toBe("session_ended");
    for (const s of [demo.screenSock, guest.sock]) s.close();
  });

  // Break: the record of a talk names only what was left at its end.
  it("stays named in the record of the session", async () => {
    const make = async (id: string) => [
      await libraryFile(id, { name: "A.pdf", ext: "pdf" }),
      await libraryFile(id, { name: "B.pdf", ext: "pdf" }),
    ];
    const { m, scr, pid, machine } = await running(make);
    const id = (await machine()).pairing?.sessionId;
    await remove(pid, m.sid, "i1");
    const c = await libraryFile(m.id, { name: "C.pdf", ext: "pdf" });
    await api("/api/session/items", as(m.sid, { auth: pid, body: { ids: [c.ref] } }));
    await recorded(scr.ref);
    const names = String((await d1("SELECT file_name AS n FROM session WHERE id = ?", id))[0]?.n);
    expect(names.split(", ").sort()).toEqual(["A.pdf", "B.pdf", "C.pdf"]);
  });
});

describe("a text on the big screen", () => {
  const LEAD = 11_000;
  const two = async (id: string) => {
    const text = await libraryFile(id, { name: "a.md", ext: "md" }, "# <b>Heading</b>");
    await converted(id, text);
    return [text, await pdf(id)];
  };
  const read = (url: string, headers: Record<string, string> = {}) =>
    call(new Request(url, { redirect: "manual", headers }), LIBRARY);
  const viewOf = async (sid: string, at = 0) => (await links(sid, "protocol", at)).body.links.view as string;

  // Break: the screen gets the converted pages, or a text that a browser would run as a page.
  it("is read as it is, in parts, and never as a page", async () => {
    const { scr, show } = await running(two);
    const { items } = (await api<View>("/api/screen/state", { auth: scr.sid })).body;
    expect(items[0]).toMatchObject({ show: "text", derived: null });
    const part = await read(await viewOf(scr.sid), { Range: "bytes=0-4" });
    expect([part.status, await part.text()]).toEqual([206, "# <b>"]);
    const said = ["Content-Type", "X-Content-Type-Options", "Content-Security-Policy", "Cache-Control"];
    expect(said.map((h) => part.headers.get(h))).toEqual([
      ...["text/markdown; charset=utf-8", "nosniff", "default-src 'none'; sandbox; frame-ancestors 'none'", "no-store"],
    ]);
    expect((await links(scr.sid, "bundle", 0)).body).toMatchObject({ code: "wrong_state" });
    expect((await show("i1", { page: 2 })).status).toBe(400);
  });

  // Break: a link kept from the talk reads the presenter's text while another file is shown, or once it is taken out.
  it("PAIR-18 opens only while it stands there, and to nobody once the session is over", async () => {
    const { m, scr, pid, show } = await running(two);
    const url = await viewOf(scr.sid);
    const status = async (u = url) => (await read(u)).status;
    later(LEAD);
    expect(await status()).toBe(200);
    await show("i2");
    expect(await status()).toBe(410);
    expect((await read(url, { Range: "bytes=0-4" })).status).toBe(410);
    // Asked for in the same moment as the screen moves there, which it may say a little later.
    const early = await viewOf(scr.sid);
    expect(await status(early)).toBe(200);
    later(LEAD);
    expect(await status(early)).toBe(410);
    // The phone's own copy does not hang on the stage.
    const copy = await api<{ url: string }>("/api/session/download", as(m.sid, { auth: pid, body: { item: "i1" } }));
    later(LEAD);
    expect(await status(copy.body.url)).toBe(200);
    await show("i1");
    expect([await status(), await status(early)]).toEqual([200, 200]);
    await api("/api/session/remove", as(m.sid, { auth: pid, body: { items: ["i1"], undo: false } }));
    expect(await status()).toBe(410);
    await api("/api/session/remove", as(m.sid, { auth: pid, body: { items: ["i1"], undo: true } }));
    await show("i1");
    expect(await status()).toBe(200);
    await api("/api/end", { body: {}, auth: pid });
    expect(await status()).toBe(410);
  });
});

describe("the folders the files came from", () => {
  const named = (items: View[]) => items.map((i) => [i.name ?? i.title, i.folderId ?? null]);
  const seen = async (path: string, auth: string) => (await api<View>(path, { auth, vars: LIBRARY })).body;

  // Break: the names of the owner's folders stand on the wall, or go to a phone that may not list them.
  it("are told to the owner's phone alone, only those that hold an item, each before what lies beside it", async () => {
    let ids = { talks: "", inner: "" };
    const { m, scr, pid } = await running(async (id) => {
      const m = { id, sid: await session(id), email: "" };
      const talks = await folder(m, "Secret Talks");
      const inner = await folder(m, "Inner", talks);
      const [other, gone] = [await folder(m, "Payroll"), await folder(m, "Old")];
      ids = { talks, inner };
      const at = (name: string, folder_id: string | null) => libraryFile(id, { name, ext: "pdf", folder_id });
      await at("Pay.pdf", other);
      const link = crypto.randomUUID();
      await d1(
        "INSERT INTO library_link (id, user_id, folder_id, url, name, created_at, updated_at) VALUES (?, ?, ?, 'https://a.example/', 'Site', 1, 1)",
        ...[link, id, talks],
      );
      const files = [await at("Top.pdf", null), await at("Orphan.pdf", gone), await at("Beside.pdf", talks)];
      const all = [...files, { ref: link, id: link }, await at("Deep.pdf", inner)];
      // Trashed between the list's two reads.
      await d1("UPDATE library_folder SET trashed_at = 1 WHERE id = ?", gone);
      return all;
    });
    const { talks, inner } = ids;
    const view = await seen("/api/pair/state", pid);
    const [deep, beside, top, orphan] = [
      ["Deep.pdf", inner],
      ["Beside.pdf", talks],
      ["Top.pdf", null],
      ["Orphan.pdf", null],
    ];
    expect(named(view.items)).toEqual([deep, beside, top, orphan, ["Site", talks]]);
    const both = [
      { id: talks, parentId: null, name: "Secret Talks" },
      { id: inner, parentId: talks, name: "Inner" },
    ];
    expect(new Set(view.folders)).toEqual(new Set(both));
    const wall = JSON.stringify(await seen("/api/screen/state", scr.sid));
    for (const word of ["Secret Talks", "Inner", talks, inner, "folder"]) expect(wall, word).not.toContain(word);

    // One added later brings its folder; one taken out takes the name along, until Undo.
    const box = await folder({ ...m, email: "" }, "Box");
    const late = await libraryFile(m.id, { name: "Late.pdf", ext: "pdf", folder_id: box });
    const added = await api<View>("/api/session/items", as(m.sid, { auth: pid, body: { ids: [late.ref] } }));
    expect(added.body.folders).toHaveLength(3);
    const act = async (item: string, undo: boolean) =>
      (await api<View>("/api/session/remove", as(m.sid, { auth: pid, body: { items: [item], undo } }))).body.folders;
    expect(JSON.stringify(await act("i1", false))).not.toContain("Inner");
    expect(await act("i1", true)).toHaveLength(3);

    await api("/api/end", { body: {}, auth: pid });
    expect(await seen("/api/pair/state", pid)).not.toHaveProperty("folders");
  });
});

describe("the phone that drives saves the original", () => {
  const ask = (pid: string | null, sid: string | null, item = "i1") =>
    api<{ url?: string; code?: string }>("/api/session/download", {
      ...(sid ? as(sid) : { vars: LIBRARY }),
      ...(pid ? { auth: pid } : {}),
      body: { item },
    });
  const word = async (asked: ReturnType<typeof ask>) => {
    const { status, body } = await asked;
    return status === 200 ? "given" : body.code;
  };

  it("PAIR-17 gets the file under its own name, and the session is not started by it", async () => {
    const { m, pid, machine } = await running(async (id) => [await pdf(id)]);
    const before = (await machine()).state;
    const { status, body } = await ask(pid, m.sid);
    expect([status, Object.keys(body)]).toEqual([200, ["url"]]);
    const res = await fetchOnLibrary(body.url as string);
    expect([res.status, await res.text()]).toEqual([200, "the original"]);
    expect(res.headers.get("Content-Disposition")).toBe(
      `attachment; filename="Vortrag _bung.pdf"; filename*=UTF-8''Vortrag%20%C3%9Cbung.pdf`,
    );
    expect(res.headers.get("Cache-Control")).toContain("no-store");
    expect((await machine()).state).toBe(before);
  });

  // Break: who found or forged the pairing, or sits at another of the owner's devices, takes the original.
  it("PAIR-17 is refused to every other caller", async () => {
    const mine = await running(async (id) => [await pdf(id)]);
    const other = await running(async (id) => [await pdf(id)]);
    const forged = `${mine.pid.split(".")[0]}.${"A".repeat(43)}`;
    expect(await word(ask(mine.pid, null))).toBe("auth_required");
    expect(await word(ask(mine.pid, await session(mine.m.id)))).toBe("pairing_invalid");
    expect(await word(ask(mine.pid, other.m.sid))).toBe("pairing_invalid");
    expect(await word(ask(forged, mine.m.sid))).toBe("pairing_invalid");
    expect(await word(ask(mine.scr.sid, mine.m.sid))).toBe("pairing_invalid");
    expect(await word(ask(null, mine.m.sid))).toBe("unauthorized");
    // A demo has no original to give, to its owner's phone or a guest's.
    const demo = await approveDemo();
    expect(await word(ask(demo.pid, null))).toBe("wrong_state");
    const guest = await opened(validPdf(), "Mine.pdf", { mode: "demo" });
    expect(await word(ask(guest.pid, null))).toBe("wrong_state");
    for (const s of [demo.screenSock, guest.sock]) s.close();
  });

  // Break: the pairing reads the whole library, or what the owner has just put in the trash.
  it("PAIR-17 gives an item of this session only, a file, and while it is there", async () => {
    const { m, pid, files } = await running(async (id) => [await pdf(id), await clockOf(id, "timer")]);
    const outside = await pdf(m.id);
    for (const item of ["i2", "i3", outside.id, outside.ref])
      expect(await word(ask(pid, m.sid, item)), item).toMatch(/file_not_found|bad_request/);
    const { url } = (await ask(pid, m.sid)).body;
    await d1("UPDATE library_file SET trashed_at = 1 WHERE id = ?", files[0]?.id);
    expect(await word(ask(pid, m.sid))).toBe("file_not_found");
    expect((await fetchOnLibrary(url as string)).status).toBeGreaterThanOrEqual(400);
  });

  // Break: a link kept from the talk, or the pairing itself, reads the file afterwards.
  it("PAIR-17 ends with the session, and with the sign-in", async () => {
    const a = await running(async (id) => [await pdf(id)]);
    const kept = (await ask(a.pid, a.m.sid)).body.url as string;
    expect((await api("/api/end", { body: {}, auth: a.pid })).status).toBe(200);
    expect(await word(ask(a.pid, a.m.sid))).toBe("session_ended");
    expect((await fetchOnLibrary(kept)).status).toBe(410);

    const b = await running(async (id) => [await pdf(id)]);
    const open = (await ask(b.pid, b.m.sid)).body.url as string;
    await d1("DELETE FROM phone_session WHERE user_id = ?", b.m.id);
    expect(await word(ask(b.pid, b.m.sid))).toBe("auth_required");
    expect((await fetchOnLibrary(open)).status).toBeGreaterThanOrEqual(400);
  });

  // Break: a talk that comes back to a file again and again gets no link any more.
  it("lives a minute unused, and is given six at a time for one item", async () => {
    const { m, pid } = await running(async (id) => [await pdf(id), await pdf(id)]);
    const said: unknown[] = [];
    for (let n = 0; n < 7; n++) said.push(await word(ask(pid, m.sid)));
    expect(said).toEqual([...Array(6).fill("given"), "rate_limited"]);
    const { url } = (await ask(pid, m.sid, "i2")).body;
    later(MINUTE);
    expect((await fetchOnLibrary(url as string)).status).toBe(410);
    expect(await word(ask(pid, m.sid))).toBe("given");
  });

  // Break: a phone that only saves files is counted as nobody there; or the record shows no trace of a copy.
  it("counts as use and is in the record", async () => {
    const { m, scr, pid, machine } = await running(async (id) => [await pdf(id)]);
    later(20 * MINUTE);
    const { url } = (await ask(pid, m.sid)).body;
    await fetchOnLibrary(url as string);
    const { session: s, pairing } = await machine();
    expect((s?.endsAt ?? 0) - Date.now()).toBeGreaterThan(29 * MINUTE);
    await recorded(scr.ref);
    const rows = await d1(
      "SELECT type FROM audit_event WHERE session_id = ? AND type = 'link.minted' AND actor = 'phone'",
      pairing?.sessionId,
    );
    expect(rows).toHaveLength(1);
    // It opened nothing on the screen.
    const row = "SELECT first_open_at AS at, open_mode AS mode FROM session WHERE id = ?";
    expect(await d1(row, pairing?.sessionId)).toEqual([{ at: null, mode: null }]);
  });
});

describe("a guest's phone works with the files it sent", () => {
  type Said = { url?: string; code?: string };
  const said = ({ status, body }: { status: number; body: Said }) => (status === 200 ? "ok" : body.code);
  let seq = 0;
  const steer = async (pid: string, item = "i1") =>
    said(await api<Said>("/api/control", { auth: pid, body: { item, page: 1, present: true, seq: ++seq } }));
  const save = (pid: string, item = "i1") => api<Said>("/api/session/download", { auth: pid, body: { item } });
  const picture = (pid: string, item = "i1", page = 1) =>
    call(
      new Request(`http://localhost:8787/api/notes/slide?item=${item}&page=${page}`, {
        headers: { Authorization: `Bearer ${pid}` },
      }),
    );
  /** Every way in, as its answer: a turn, the original, a page. */
  const ways = async (pid: string, item?: string) => [
    await steer(pid, item),
    said(await save(pid, item)),
    (await picture(pid, item)).status,
  ];

  it("DROP-06 DROP-09 steers and saves them once it presents, till the end, and no other phone does", async () => {
    const scr = await screen("live");
    const sock = await screenSocket(scr.sid);
    const { pid } = await pair(scr.code, "guest");
    const bytes = validPdf();
    const ids: string[] = [];
    for (const name of ["One.pdf", "Two.pdf"]) ids.push((await stagePut(pid, bytes, { name })).fileId as string);
    expect(await ways(pid), "before Present").toEqual(["wrong_state", "wrong_state", 404]);
    expect((await approve(pid, [], ids)).status).toBe(200);

    expect(await steer(pid, "i2")).toBe("ok");
    expect((await api<View>("/api/screen/state", { auth: scr.sid })).body.shown).toMatchObject({ item: "i2" });
    for (const [undo, left] of [
      [false, ["i2"]],
      [true, ["i1", "i2"]],
    ] as const) {
      const { body } = await api<View>("/api/session/remove", { auth: pid, body: { items: ["i1"], undo } });
      expect(body.items.map((i: View) => i.id)).toEqual(left);
    }
    const { url } = (await save(pid, "i2")).body;
    const res = await fetchOnLibrary(url as string);
    expect(res.headers.get("Content-Disposition")).toContain('attachment; filename="Two.pdf"');
    expect(new Uint8Array(await res.arrayBuffer())).toEqual(bytes);
    // A file that is gone is given no more.
    await d1("UPDATE guest_item SET deleted_at = 1 WHERE id = (SELECT id FROM guest_item ORDER BY rowid DESC LIMIT 1)");
    expect(said(await save(pid, "i2"))).toBe("file_not_found");

    const other = await opened(validPdf(), "Other.pdf");
    const mixed = `${pid.split(".")[0]}.${other.pid.split(".")[1]}`;
    expect(await ways(mixed), "another guest's secret").toEqual(["pairing_invalid", "pairing_invalid", 401]);
    expect(await ways(pid, "i3"), "no item of this session").toEqual(["file_not_found", "file_not_found", 404]);
    expect(await steer(other.pid)).toBe("ok");

    const kept = (await save(pid)).body.url as string;
    await api("/api/end", { body: {}, auth: pid });
    expect(await ways(pid), "after End").toEqual(["wrong_state", "session_ended", 404]);
    expect((await fetchOnLibrary(kept)).status).toBe(410);

    // The next session of the same screen has an i1 too: the phone before it reads and moves nothing of it.
    later(10_000);
    const from = sock.frames.length;
    sock.send({ t: "code.next" });
    const next = await sock.stateWhere((v) => v.state === "waiting" && v.code !== null, 5000, from);
    const second = await pair((next.view as { code: { code: string } }).code.code, "guest");
    const { fileId } = await stagePut(second.pid, bytes, { name: "Next.pdf" });
    expect((await approve(second.pid, [], [fileId as string])).status).toBe(200);
    expect(await steer(second.pid)).toBe("ok");
    expect(await ways(pid), "the phone before").toEqual(["pairing_invalid", "pairing_invalid", 401]);
    expect((await fetchOnLibrary(kept)).status).toBe(404);
    for (const s of [sock, other.sock]) s.close();
  });

  // Break: Back or End at the big screen frees it, and the phone goes on with a session nobody sees, or its files stay.
  it.each([
    ["Back", "/api/screen/restart", false, "pairing_invalid"],
    ["End", "/api/screen/end", true, "session_ended"],
  ] as const)(
    "DROP-06 DROP-07 %s at the big screen shuts the phone out of every route, takes its files and gives a new code",
    async (_name, path, presents, code) => {
      const scr = await screen("live");
      const sock = await screenSocket(scr.sid);
      const { pid } = await pair(scr.code, "guest");
      const { fileId } = await stagePut(pid, validPdf(), { name: "Mine.pdf" });
      const id = fileId as string;
      if (presents) expect((await approve(pid, [], [id])).status).toBe(200);
      const from = sock.frames.length;
      expect((await api(path, { auth: scr.sid, body: {} })).status).toBe(200);

      const fingerprint = "a".repeat(64);
      const routes: [string, object?][] = [
        ["/api/files"],
        ["/api/session/own"],
        ["/api/approve", { ids: [], staged: [id] }],
        ["/api/control", { item: "i1", page: 1, present: true, seq: ++seq }],
        ["/api/session/download", { item: "i1" }],
        ["/api/session/remove", { items: ["i1"], undo: false }],
        ["/api/session/length", { seconds: 600 }],
        ["/api/stage", { name: "b.pdf", bytes: 9, fingerprint }],
        [`/api/stage/${id}`],
      ];
      for (const [route, body] of routes) {
        const res = await api<Said>(route, { auth: pid, ...(body && { body }) });
        expect(res.status, route).toBeGreaterThanOrEqual(400);
        expect([code, "pairing_invalid", "wrong_state"], `${route} ${res.body.code}`).toContain(res.body.code);
      }
      expect((await picture(pid)).status).toBeGreaterThanOrEqual(400);
      expect(await d1("SELECT id FROM guest_item WHERE id = ? AND deleted_at IS NULL", id)).toEqual([]);

      if (presents) {
        later(10_000);
        sock.send({ t: "code.next" });
      }
      const next = await sock.stateWhere(
        (v) => v.state === "waiting" && !!v.code && v.code.code !== scr.code,
        5000,
        from,
      );
      expect((await pair((next.view as { code: { code: string } }).code.code, "guest")).pid).not.toBe(pid);
      expect((await api<Said>("/api/pair/state", { auth: pid })).body.code).toBe("pairing_invalid");
      sock.close();
    },
  );

  // Break: a guest's claim takes the account of the cookie that came with it, and a member's library with it.
  it("DROP-06 D10 a guest signed in as a member stays a guest: no account, no list, no file of the library", async () => {
    const { m } = await pairedMember();
    const file = await pdf(m.id);
    const scr = await screen("live");
    const { pid } = (await claim(scr.code, "guest", as(m.sid))).body;
    const pairing = await runInDurableObject(
      screenObject(scr.ref),
      (_, s) => s.storage.kv.get<Machine>("machine")?.pairing,
    );
    expect(pairing).toMatchObject({ kind: "guest", userId: null });
    expect((await api("/api/files", as(m.sid, { auth: pid }))).body).toEqual({ items: [] });
    const { fileId } = await stagePut(pid, validPdf(), { name: "Mine.pdf" });
    const show = (ids: string[]) =>
      api<View>("/api/approve", as(m.sid, { auth: pid, body: { ids, staged: [fileId as string] } }));
    expect((await show([file.ref])).body.code).toBe("file_not_found");
    expect((await show([])).body.items).toMatchObject([{ id: "i1", name: "Mine.pdf" }]);
    const own = await api("/api/session/own", as(m.sid, { auth: pid }));
    expect(own.body).toEqual({ own: { i1: fileId } });
  });

  it("DROP-06 opens nothing else to it: no list, library file, link of the room's or notes", async () => {
    const { pid, sock } = await opened(validPdf(), "Mine.pdf");
    const post = async (path: string, body: object) => said(await api<Said>(path, { auth: pid, body }));
    expect((await api("/api/files", { auth: pid })).body).toEqual({ items: [] });
    expect(await post("/api/approve", { ids: ["a"], staged: [] })).toBe("file_not_found");
    expect(await post("/api/session/items", { ids: ["a"] })).toBe("file_not_found");
    // The only item stands: what is shown cannot go, as for a member.
    expect(await post("/api/session/remove", { items: ["i1"], undo: false })).toBe("wrong_state");
    expect(await post("/api/control/link", { item: "i1" })).toBe("wrong_state");
    expect(await post("/api/control/module", { item: "i1", seq: 1, do: "undo" })).toBe("wrong_state");
    expect((await api("/api/notes?item=i1", { auth: pid })).body).toEqual({ notes: [] });
    sock.close();
  });

  // Break: an address a stranger typed is one the server or the room must not reach, or opens a page by itself.
  it.each(["live", "demo"] as const)(
    "LINK-01 LINK-02 LINK-03 shows an https link as a card, and opens none from the phone: %s",
    async (mode) => {
      const scr = await screen(mode);
      const { pid } = await pair(scr.code, "guest");
      const { fileId } = await stagePut(pid, validPdf(), { name: "Mine.pdf" });
      const show = (...links: object[]) =>
        api<View>("/api/approve", { auth: pid, body: { staged: [fileId as string], links } });
      for (const url of [
        "http://site.example/",
        "https://192.168.1.1/",
        "https://[::1]/",
        "https://files.pages.test/",
        "https://localhost/",
        "javascript:alert(1)",
      ])
        expect((await show({ url: "https://site.example/" }, { url })).body.code, url).toBe("bad_request");
      const same = [{ url: "https://site.example/a" }, { url: "https://site.example/a?utm_source=x" }];
      expect((await show(...same)).body.code).toBe("bad_request");
      const most = Array.from({ length: MAX_ITEMS }, (_, n) => ({ url: `https://site.example/${n}` }));
      expect((await show(...most)).body.code, "with the file, one too many").toBe("bad_request");

      const links = [{ url: "https://www.site.example/a" }, { url: "https://site.example/b", name: "Mine" }];
      const shown = await show(...links);
      expect(shown.body.items).toMatchObject([
        { id: "i1", name: "Mine.pdf" },
        { id: "i2", kind: "link", title: "Mine", url: "https://site.example/b" },
        { id: "i3", kind: "link", title: "site.example", url: "https://www.site.example/a" },
      ]);
      expect((await show(...links)).status, "asked again").toBe(200);
      const open = await api<Said>("/api/control/link", { auth: pid, body: { item: "i2" } });
      expect(said(open)).toBe("wrong_state");
      expect((await api<View>("/api/screen/state", { auth: scr.sid })).body.linkOpen ?? null).toBeNull();
    },
  );

  // Break: a member's phone shows an address that no row of the library holds, with the demo's or a guest's right.
  it("LINK-01 takes no typed address from a member's phone", async () => {
    const { m, pid } = await pairedMember();
    const file = await pdf(m.id);
    await listed(pid, m.sid);
    const show = (more: object) =>
      api<View>("/api/approve", as(m.sid, { auth: pid, body: { ids: [file.ref], ...more } }));
    expect((await show({ links: [{ url: "https://site.example/" }] })).body.code).toBe("wrong_state");
    expect((await show({})).status).toBe(200);
  });

  // Break: the phone never hears that its deck is ready, so there is nothing to look at before Present, or the room waits
  // for it again; or a guest looks at another's file, or the big screen learns of one before it is presented.
  it.each(["live", "demo"] as const)(
    "DROP-09 DROP-17 sees its own deck's pages before Present and after, and only while the file is there: %s",
    async (mode) => {
      const guest = async (bytes: Uint8Array, name: string) => {
        const scr = await screen(mode);
        const { pid } = await pair(scr.code, "guest");
        return { scr, pid, id: (await stagePut(pid, bytes, { name })).fileId as string };
      };
      const view = async (pid: string) => (await api<View>("/api/pair/state", { auth: pid })).body;
      const page = async (pid: string, item: string, n = 2) => {
        const res = await picture(pid, item, n);
        if (res.status !== 200) return res.status;
        expect([res.headers.get("Content-Type"), res.headers.get("Cache-Control")]).toEqual(["image/webp", "no-store"]);
        return (await res.arrayBuffer()).byteLength > 0 ? "seen" : "empty";
      };
      await withConvertOn(async () => {
        const [mine, other] = [await guest(validDeck(), "Mine.pptx"), await guest(validPdf(), "Other.pdf")];
        const added = await vi.waitFor(
          async () => {
            const [row] = (await view(mine.pid)).staged;
            expect(row?.derived?.pages).toBeGreaterThan(1);
            return row;
          },
          { timeout: 20_000, interval: 200 },
        );
        expect(await page(mine.pid, mine.id)).toBe("seen");
        const closed: [string, string, string][] = [
          ["another guest's phone", other.pid, mine.id],
          ["another guest's file", mine.pid, other.id],
          ["never converted", other.pid, other.id],
          ["no item yet", mine.pid, "i1"],
        ];
        for (const [who, pid, item] of closed) expect(await page(pid, item), who).toBe(404);
        const wall = JSON.stringify((await api("/api/screen/state", { auth: mine.scr.sid })).body);
        for (const word of ["Mine", mine.id, "derived", "fontsMissing"]) expect(wall, word).not.toContain(word);

        const shown = (await approve(mine.pid, [], [mine.id])).body as View;
        expect(shown.items).toMatchObject([{ id: "i1", derived: added.derived, extra: added.extra }]);
        expect([await page(mine.pid, "i1"), await page(mine.pid, "i1", 99)]).toEqual(["seen", 404]);
        expect(await page(other.pid, "i1")).toBe(404);
        await d1("UPDATE guest_item SET deleted_at = 1 WHERE id = ?", mine.id);
        expect(await page(mine.pid, "i1")).toBe(404);
      });
    },
  );
});
