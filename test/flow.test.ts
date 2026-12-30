// The acceptance test of every phase: the core handover on live and demo (pair by code, pick, list, approve, open, view,
// revoke, expiry), plus OPEN-01, RES-01, PAIR-12 (server half) and REL-14. Project `sockets`: real WebSockets, fake Date.
import { evictDurableObject, runDurableObjectAlarm, runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DEMO_ITEMS } from "../src/shared/demo-catalog.ts";
import { D1AuditLog } from "../src/worker/audit-d1.ts";
import { configFor } from "../src/worker/config.ts";
import { LinkLedger } from "../src/worker/do/ledger.ts";
import { retentionDepsFor } from "../src/worker/library/wiring.ts";
import type { CodeDirectory } from "../src/worker/seams/pairing.ts";
import { directoryStub, userLibraryStub } from "../src/worker/stubs.ts";
import {
  type Approved,
  api,
  approve,
  approveDemo,
  approvePolled,
  call,
  claim,
  d1,
  fetchLink,
  files,
  later,
  links,
  member,
  openSocket,
  PROTOCOL_PREFIX,
  pair,
  phoneSocket,
  pick,
  problemOf,
  r2Has,
  recorded,
  recordsKept,
  request,
  screen,
  screenDb,
  screenObject,
  screenSocket,
  session,
  stagePut,
  urlOf,
  type View,
} from "./harness.ts";
import {
  approveAs,
  as,
  bundleBodies,
  converted,
  fetchOnLibrary,
  HOSTILE,
  LIBRARY,
  libraryFile,
  linkUrl,
  listed,
  PAGE_BYTES,
  pairedMember,
  presentedDeck,
} from "./library-live.ts";
import { validPdf } from "./zip-builder.ts";

const MINUTE = 60_000;

// The pages' own rules. A glob, not an import: this project's Worker types cannot check a page's code.
type Rules = { converting(item: unknown): boolean; pagesOf(item: unknown, view: unknown): string[] | null };
type Glob = { glob: (p: string[], o: object) => Record<string, object> };
const { converting, pagesOf } = Object.assign(
  {},
  ...Object.values(
    (import.meta as unknown as Glob).glob(["../public/js/core/demo.js", "../public/js/core/states.js"], {
      eager: true,
    }),
  ),
) as Rules;

/**
 * The moments of the metrics this screen keeps from now on, filled as it does. A metric names no session, and the alarms
 * of other tests' screens write to the same table, so its time is what tells it apart.
 */
async function moments(ref: string): Promise<number[]> {
  const at: number[] = [];
  await runInDurableObject(screenObject(ref), (instance) => {
    const held = instance as unknown as { keep(record: { metric?: { at: number } }): void };
    const keep = held.keep.bind(instance);
    held.keep = (record) => {
      if (record.metric) at.push(record.metric.at);
      keep(record);
    };
  });
  return at;
}

afterEach(() => {
  vi.useRealTimers();
});

describe("the demo and live round trips", () => {
  it("RES-01 PAIR-14 demo round trip: claim, pick, list, approve, open, fetch, state open; the screen's End answers Clear-Site-Data, the link and a later mint are 410 link_revoked", async () => {
    const scr = await screen("demo");
    const sock = await screenSocket(scr.sid);
    // A phone holding a forged account cookie is ignored: the demo never reads it.
    const claimed = await claim(scr.code, "owner", { headers: { Cookie: "__Host-bloop_sid=forged" } });
    expect(claimed.body).toMatchObject({ mode: "demo", needsAuth: false, dropMaxBytes: 26_214_400 });
    const { pid, match, choices } = claimed.body;
    const shown = (await sock.stateWhere((v) => v.state === "claimed")).view as View;
    expect([match, choices?.length, choices?.includes(shown.match)]).toEqual([null, 3, true]);
    expect((await files(pid)).body).toMatchObject({ code: "match_required" });
    expect((await pick(pid)).status).toBe(200);

    expect((await files(pid)).body.items.map((f) => f.id)).toEqual([
      "demo-deck",
      "demo-horizontal",
      "demo-vertical",
      "demo-video",
      "demo-vevox",
    ]);
    expect((await approve(pid, [DEMO_ITEMS.deck.id])).status).toBe(200);
    const open = await sock.waitFor((f) => f.t === "open");
    const protocol = (open.links as { protocol: string }).protocol;
    expect(protocol).toMatch(/^ms-powerpoint:ofv\|u\|http:\/\/localhost:8787\/f\/[A-Za-z0-9_-]{54}\/[^/]+\.pptx$/);
    const url = protocol.replace(PROTOCOL_PREFIX, "");
    expect([url.length <= 200, protocol.length <= 256]).toEqual([true, true]);
    // The link is never repeated in a state frame.
    expect(JSON.stringify(sock.frames.filter((f) => f.t === "state"))).not.toContain("/f/");

    sock.send({ t: "launched", mode: "protocol" });
    await sock.stateWhere((v) => v.state === "opening" && v.openMode === "protocol");
    const res = await fetchLink(url);
    expect(res.status).toBe(200);
    expect([...new Uint8Array(await res.arrayBuffer()).slice(0, 2)]).toEqual([0x50, 0x4b]);
    await sock.stateWhere((v) => v.state === "open");
    expect((await api<{ state: string }>("/api/pair/state", { auth: pid })).body.state).toBe("open");

    const ended = await api("/api/screen/end", { body: {}, auth: scr.sid });
    expect([ended.status, ended.headers.get("Clear-Site-Data")]).toEqual([200, '"storage"']);
    await sock.stateWhere((v) => v.state === "ended");
    const gone = await fetchLink(url);
    expect([gone.status, (await problemOf(gone)).code]).toEqual([410, "link_revoked"]);
    expect((await links(scr.sid, "download")).status).toBe(410);
    sock.close();
  });

  it("PAIR-14 round trip: a live claim answers three choices and no match; the pick unlocks the list and approve", async () => {
    const scr = await screen("live");
    const sock = await screenSocket(scr.sid);
    const claimed = await claim(scr.code);
    const { pid, match, choices } = claimed.body;
    expect([claimed.status, match, new Set(choices).size]).toEqual([200, null, 3]);
    const shown = (await sock.stateWhere((v) => v.state === "claimed")).view as View;
    expect(choices).toContain(shown.match);
    expect(shown.confirmed).toBe(false);
    expect((await api("/api/pair/state", { auth: pid })).body).toMatchObject({
      match: null,
      choices,
      confirmed: false,
    });
    expect((await files(pid)).body).toMatchObject({ code: "match_required" });

    expect((await pick(pid)).status).toBe(200);
    await sock.stateWhere((v) => v.confirmed === true);
    expect((await files(pid)).status).toBe(200);
    expect((await approve(pid, [DEMO_ITEMS.deck.id])).status).toBe(200);
    sock.close();
  });

  // Break: a claim sent before its screen ended lands after it, and a number shows that nobody can answer.
  it.each([false, true])("a screen's End kills its code, claimed: %s", async (claimed) => {
    const scr = await screen("demo");
    if (claimed) await claim(scr.code);
    expect((await api("/api/screen/end", { body: {}, auth: scr.sid })).status).toBe(200);
    expect((await claim(scr.code)).body).toMatchObject({ code: expect.stringMatching(/^code_(unknown|expired)$/) });
  });

  // Break: a step run on the wake tells the two modes apart, and the claim comes back as picked.
  it.each(["demo", "live"] as const)("PAIR-14 a %s claim waits for its pick after the object wakes", async (mode) => {
    const scr = await screen(mode);
    const { pid, choices } = (await claim(scr.code)).body;
    await evictDurableObject(screenObject(scr.ref));
    expect((await files(pid)).body).toMatchObject({ code: "match_required" });
    const { match } = (await api<View>("/api/screen/state", { auth: scr.sid })).body;
    const wrong = choices?.find((n) => n !== match) as string;
    expect((await pick(pid, wrong)).body).toMatchObject({ code: "match_wrong" });
  });

  // Break: a new screen is told that it waits, and its code comes in a second frame that the pacing of O10 holds.
  it("a new screen's first frame carries its code; with the Directory out of reach it still hears that it waits, with no code", async () => {
    const fresh = async (cut: boolean) => {
      const made = await api<{ sid: string }>("/api/screens", { body: { mode: "demo" } });
      const { sid } = made.body;
      const ref = sid.split(".")[0] as string;
      if (cut) {
        await runInDurableObject(screenObject(ref), (instance) => {
          const put = async () => {
            throw new Error("unreachable");
          };
          const DIRECTORY = { idFromName: () => "directory", get: () => ({ put }) };
          Object.assign(instance, { env: { ...env, DIRECTORY } });
        });
      }
      const sock = await openSocket(`/api/screen/ws?ref=${ref}`);
      sock.send({ t: "hello", sid });
      const first = (await sock.waitFor((f) => f.t === "state")).view as View;
      sock.close();
      return [first.state, first.code?.code ?? null];
    };
    expect(await fresh(false)).toEqual(["waiting", expect.stringMatching(/^[A-Z0-9]{6}$/)]);
    vi.spyOn(console, "error").mockImplementation(() => {});
    expect(await fresh(true)).toEqual(["waiting", null]);
  });

  it("a new screen hears that it waits while the Directory is slow, and its code once that answers", async () => {
    const { sid } = (await api<{ sid: string }>("/api/screens", { body: { mode: "demo" } })).body;
    const ref = sid.split(".")[0] as string;
    let slow = true;
    await runInDurableObject(screenObject(ref), (instance) => {
      const put = async () => {
        while (slow) await new Promise((r) => setTimeout(r, 5));
        return "ok";
      };
      const DIRECTORY = { idFromName: () => "directory", get: () => ({ put }) };
      Object.assign(instance, { env: { ...env, DIRECTORY } });
    });
    const sock = await openSocket(`/api/screen/ws?ref=${ref}`);
    sock.send({ t: "hello", sid });
    const first = (await sock.waitFor((f) => f.t === "state")).view as View;
    expect([first.state, first.code]).toEqual(["waiting", null]);
    slow = false;
    await sock.stateWhere((v) => typeof v.code?.code === "string");
    sock.close();
  });

  // Break: the screen's record held a code the Directory never took, and every later read showed it.
  it("a code the Directory did not take is never shown: the one before it stands, and the next ask brings another", async () => {
    const scr = await screen("demo");
    const sock = await screenSocket(scr.sid);
    const wire = (DIRECTORY: unknown) =>
      runInDurableObject(screenObject(scr.ref), (instance) => {
        Object.assign(instance, { env: { ...env, DIRECTORY } });
      });
    const put = vi.fn(async () => {
      throw new Error("unreachable");
    });
    await wire({ idFromName: () => "directory", get: () => ({ put }) });
    vi.spyOn(console, "error").mockImplementation(() => {});
    later(55_000);
    sock.send({ t: "code.next" });
    await vi.waitFor(() => expect(put).toHaveBeenCalled());
    const read = async () => (await api<View>("/api/screen/state", { auth: scr.sid })).body.code?.code;
    expect(await read()).toBe(scr.code);

    await wire(env.DIRECTORY);
    const mark = sock.frames.length;
    sock.send({ t: "code.next" });
    const next = (await sock.stateWhere((v) => !!v.code, 5000, mark)).view as View;
    expect(next.code?.code).not.toBe(scr.code);
    expect((await claim(next.code?.code as string)).status).toBe(200);
    sock.close();
  });

  // Break: the second ask dropped the code on show; a restart mid-ask left a code no phone could use on show.
  it.each(["two asks at once, both failed", "a restart during an ask"])(
    "the code on show can be claimed after %s",
    async (what) => {
      const scr = await screen("demo");
      const sock = await screenSocket(scr.sid);
      let fail = () => {};
      const put = vi.fn(() => new Promise((_, no) => (fail = () => no(new Error("unreachable")))));
      await runInDurableObject(screenObject(scr.ref), (instance) => {
        const DIRECTORY = { idFromName: () => "directory", get: () => ({ put }) };
        Object.assign(instance, { env: { ...env, DIRECTORY } });
      });
      vi.spyOn(console, "error").mockImplementation(() => {});
      sock.send({ t: "code.next" });
      await vi.waitFor(() => expect(put).toHaveBeenCalledTimes(1));
      if (what.startsWith("two")) {
        const first = fail;
        sock.send({ t: "code.next" });
        await vi.waitFor(() => expect(put).toHaveBeenCalledTimes(2));
        await runInDurableObject(screenObject(scr.ref), () => {
          first();
          fail();
        });
      } else {
        // What storage held while the Directory was asked is what the next start reads.
        await runInDurableObject(screenObject(scr.ref), async (_, state) => {
          const held = state.storage.kv.get("machine");
          fail();
          await new Promise((done) => setTimeout(done, 50));
          state.storage.kv.put("machine", held);
        });
        await evictDurableObject(screenObject(scr.ref));
      }
      const shown = (await api<View>("/api/screen/state", { auth: scr.sid })).body.code?.code;
      expect((await claim(shown ?? "")).status).toBe(200);
      sock.close();
    },
  );

  // Breaks: a late answer confirmed the newer code; a poll took an unanswered code for a fresh one; a taken code ended the ask.
  it("a poll beside an unanswered ask draws its own code, again when that one is taken, and shows it only once it is registered", async () => {
    const { sid } = (await api<{ sid: string }>("/api/screens", { body: { mode: "demo" } })).body;
    const object = screenObject(sid.split(".")[0] as string);
    const answer: (() => void)[] = [];
    const held = () => new Promise<void>((done) => answer.push(done));
    const put = vi
      .fn<(...code: Parameters<CodeDirectory["put"]>) => Promise<string>>()
      .mockImplementationOnce(async () => held().then(() => "ok"))
      .mockImplementationOnce(async () => "collision")
      .mockImplementationOnce(async (...code) => held().then(() => directoryStub(env).put(...code)));
    await runInDurableObject(object, (instance) => {
      const DIRECTORY = { idFromName: () => "directory", get: () => ({ put }) };
      Object.assign(instance, { env: { ...env, DIRECTORY } });
    });
    const sock = await openSocket(`/api/screen/ws?ref=${sid.split(".")[0]}`);
    sock.send({ t: "hello", sid });
    await sock.stateWhere((v) => v.code === null);
    const poll = api<View>("/api/screen/state", { auth: sid });
    await vi.waitFor(() => expect(put).toHaveBeenCalledTimes(3));

    const mark = sock.frames.length;
    await runInDurableObject(object, () => answer[0]?.());
    const late = (await sock.stateWhere(() => true, 5000, mark)).view as View;
    expect(late.code).toBeNull();

    await runInDurableObject(object, () => answer[1]?.());
    const shown = (await poll).body.code?.code;
    expect(shown).toBe(put.mock.calls[2]?.[0]);
    expect((await claim(shown ?? "")).status).toBe(200);
    sock.close();
  });

  // Break: a new screen whose first code was replaced heard nothing until the later ask was answered.
  it("a new screen hears that it waits as soon as its first ask is answered, though a poll's ask is still open", async () => {
    const { sid } = (await api<{ sid: string }>("/api/screens", { body: { mode: "demo" } })).body;
    const ref = sid.split(".")[0] as string;
    const object = screenObject(ref);
    const answer: (() => void)[] = [];
    const put = vi.fn(() => new Promise<string>((done) => answer.push(() => done("ok"))));
    await runInDurableObject(object, (instance) => {
      const DIRECTORY = { idFromName: () => "directory", get: () => ({ put }) };
      Object.assign(instance, { env: { ...env, DIRECTORY } });
    });
    const sock = await openSocket(`/api/screen/ws?ref=${ref}`);
    sock.send({ t: "hello", sid });
    // Both asks inside the half second after which a slow one is told anyway.
    await vi.waitFor(() => expect(put).toHaveBeenCalledTimes(1), { interval: 2 });
    const poll = api<View>("/api/screen/state", { auth: sid });
    await vi.waitFor(() => expect(put).toHaveBeenCalledTimes(2), { interval: 2 });
    await runInDurableObject(object, () => answer[0]?.());
    const first = (await sock.waitFor((f) => f.t === "state")).view as View;
    expect([first.state, first.code]).toEqual(["waiting", null]);
    await runInDurableObject(object, () => answer[1]?.());
    expect((await poll).body.code?.code).toMatch(/^[A-Z0-9]{6}$/);
    sock.close();
  });

  it("FO-01 REL-16 a hello that fell back to the main origin leaves the start cause fo_fallback once approval starts the clock, and a file-origin hello leaves none", async () => {
    const causeAfterApproval = async (fo: "file" | "main") => {
      const scr = await screen("demo");
      const sock = await openSocket(`/api/screen/ws?ref=${scr.ref}`);
      sock.send({ t: "hello", sid: scr.sid, fo });
      await sock.stateWhere(() => true);
      const { pid } = await pair(scr.code);
      await files(pid);
      expect((await approve(pid, [DEMO_ITEMS.deck.id])).status).toBe(200);
      sock.close();
      return runInDurableObject(
        screenObject(scr.ref),
        (_, state) => state.storage.kv.get<{ session: { startCause?: string | null } }>("machine")?.session.startCause,
      );
    };
    expect(await causeAfterApproval("main")).toBe("fo_fallback");
    expect(await causeAfterApproval("file")).toBeNull();
  });

  it("REL-16 a session nothing opens writes one failed start with its cause, one that opens writes one ok start, a late open adds none, and an end before the start counts as failed", async () => {
    const starts = async (own: number[]) =>
      (
        await d1(
          "SELECT mode, kind, room_id, name, ms, cause FROM metric_event WHERE at IN (SELECT value FROM json_each(?)) AND name LIKE 'start_%'",
          JSON.stringify(own),
        )
      ).map((r) => [r.mode, r.kind, r.room_id, r.name, r.ms, r.cause]);
    const failed = await approveDemo();
    const before = await moments(failed.scr.ref);
    later(16_000);
    await runDurableObjectAlarm(screenObject(failed.scr.ref));
    await recorded(failed.scr.ref);
    expect(await starts(before)).toEqual([["demo", "owner", null, "start_failed", null, "timeout"]]);
    expect((await fetchLink(failed.url)).status).toBe(200);
    await recorded(failed.scr.ref);
    expect(await starts(before)).toHaveLength(1);
    failed.screenSock.close();

    const opened = await approveDemo();
    const between = await moments(opened.scr.ref);
    expect((await fetchLink(opened.url)).status).toBe(200);
    await recorded(opened.scr.ref);
    expect(await starts(between)).toEqual([["demo", "owner", null, "start_ok", null, null]]);
    expect((await api("/api/end", { body: {}, auth: opened.pid })).status).toBe(200);
    await recorded(opened.scr.ref);
    expect(await starts(between)).toHaveLength(1);
    opened.screenSock.close();

    // Ended before the 15 seconds are over: by the phone, then by the screen after its app launch.
    const byPhone = await approveDemo();
    const early = await moments(byPhone.scr.ref);
    later(10_000);
    expect((await api("/api/end", { body: {}, auth: byPhone.pid })).status).toBe(200);
    await recorded(byPhone.scr.ref);
    expect(await starts(early)).toEqual([["demo", "owner", null, "start_failed", null, "ended_early"]]);
    byPhone.screenSock.close();
    const byScreen = await approveDemo();
    const launched = await moments(byScreen.scr.ref);
    byScreen.screenSock.send({ t: "launched", mode: "protocol" });
    await byScreen.screenSock.stateWhere((v) => v.state === "opening");
    later(14_000);
    expect((await api("/api/screen/end", { body: {}, auth: byScreen.scr.sid })).status).toBe(200);
    await recorded(byScreen.scr.ref);
    expect(await starts(launched)).toEqual([["demo", "owner", null, "start_failed", null, "launch_no_fetch"]]);
    byScreen.screenSock.close();
  });

  it("PowerPoint's own GET of its link is the launch, so the phone reads it with the screen's socket down; a HEAD or a browser fetch is not one", async () => {
    const fetchAs = async (method: string, agent: string) => {
      const { scr, pid } = await approvePolled();
      const url = urlOf((await links(scr.sid, "protocol")).body.links);
      const read = async () => (await api<View>("/api/pair/state", { auth: pid })).body.openMode;
      expect((await fetchLink(url, { method, headers: { "User-Agent": agent } })).status).toBe(200);
      return { url, read };
    };
    // No source: what real PowerPoint sends is unrecorded. It stands for the "office" class (open-path/links.ts).
    const office = "Microsoft Office PowerPoint 2014";
    expect(await (await fetchAs("GET", "Mozilla/5.0 Safari")).read()).toBeNull();
    // PowerPoint asks HEAD first, which already opens the session: the GET after it still counts.
    const ppt = await fetchAs("HEAD", office);
    expect(await ppt.read()).toBeNull();
    expect((await fetchLink(ppt.url, { headers: { "User-Agent": office } })).status).toBe(200);
    expect(await ppt.read()).toBe("protocol");
  });

  it("PowerPoint fetching another file does not mark the launched one, which `openMode` speaks of", async () => {
    const { m, scr, pid } = await pairedMember();
    const two = [await libraryFile(m.id), await libraryFile(m.id)];
    await listed(pid, m.sid);
    expect(
      (
        await approveAs(
          pid,
          m.sid,
          two.map((f) => f.ref),
        )
      ).status,
    ).toBe(200);
    const fetched = async (item: number) => {
      const headers = { "User-Agent": "Microsoft Office PowerPoint 2014" };
      const res = await call(new Request(await linkUrl(scr.sid, item), { headers }), LIBRARY);
      expect(res.status).toBe(200);
      return (await api<View>("/api/pair/state", { auth: pid })).body.openMode;
    };
    expect(await fetched(1)).toBeNull();
    expect(await fetched(0)).toBe("protocol");
  });
});

describe("sign-out", () => {
  /** A member's approved room, then the row the member's object keeps for it lost. */
  const roomWithoutRow = async (who?: { id: string; sid: string }) => {
    const { m, scr, pid } = await pairedMember(who);
    const file = await libraryFile(m.id);
    await listed(pid, m.sid);
    expect((await approveAs(pid, m.sid, [file.ref])).status).toBe(200);
    const ids = await d1("SELECT id FROM session WHERE screen_ref = ?", scr.ref);
    await userLibraryStub(env, m.id).forgetScreens(ids.map((r) => String(r.id)));
    const state = async () => (await api<View>("/api/screen/state", { auth: scr.sid })).body.state;
    return { m, state };
  };

  it("the account purge ends a room whose row was lost", async () => {
    const { m, state } = await roomWithoutRow();
    const parsed = configFor(env);
    if (!parsed.ok) throw new Error(parsed.problems.join("; "));
    await (await retentionDepsFor(env, parsed.config)).endScreens(m.id);
    expect(await state()).toBe("ended");
  });

  it("ends it as well when the database is slow with the room's records", async () => {
    const { record } = D1AuditLog.prototype;
    vi.spyOn(D1AuditLog.prototype, "record").mockImplementation(async function (this: D1AuditLog, ...args) {
      await new Promise((r) => setTimeout(r, 500));
      return record.apply(this, args);
    });
    // The row the member's object keeps is lost by the pairing's own id, so nothing here waits for the database.
    const { m, scr, pid } = await pairedMember();
    const file = await libraryFile(m.id);
    await listed(pid, m.sid);
    expect((await approveAs(pid, m.sid, [file.ref])).status).toBe(200);
    const id = await runInDurableObject(
      screenObject(scr.ref),
      (_, s) => s.storage.kv.get<{ pairing: { sessionId: string } }>("machine")?.pairing.sessionId,
    );
    await userLibraryStub(env, m.id).forgetScreens([String(id)]);
    expect((await api("/api/me/signout", as(m.sid, { body: {} }))).status).toBe(200);
    expect((await api<View>("/api/screen/state", { auth: scr.sid })).body.state).toBe("ended");
    vi.restoreAllMocks();
  });

  it("ends the room it started though the member's object lost its row, and leaves another sign-in's room live", async () => {
    const first = await roomWithoutRow();
    const second = await roomWithoutRow({ id: first.m.id, sid: await session(first.m.id) });
    expect((await api("/api/me/signout", as(first.m.sid, { body: {} }))).status).toBe(200);
    expect([await first.state(), await second.state()]).toEqual(["ended", "approved"]);
  });
});

describe("the way to the first slide", () => {
  // Break: the app waits for its file, or the screen for its link, until the database has the rows about them.
  it.each(["slow", "down"] as const)(
    "the link and the file come while D1 is %s, and each of the six rows is there once afterwards, also when the object slept",
    async (mode) => {
      vi.spyOn(console, "error").mockImplementation(() => {});
      const { scr, screenSock } = await approveDemo();
      screenSock.send({ t: "launched", mode: "protocol" });
      await screenSock.stateWhere((v) => v.state === "opening");
      await recorded(scr.ref);
      const own = await moments(scr.ref);
      const db = await screenDb(scr.ref, mode);
      const minted = await links(scr.sid, "download");
      expect(minted.status).toBe(200);
      expect((await fetchLink(minted.body.links.download as string)).status).toBe(200);
      await screenSock.stateWhere((v) => v.state === "open");
      // The first write is in flight or failed; nothing has reached D1. Asking for the link by hand adds its own metric.
      expect(await recordsKept(scr.ref)).toBe(6);

      if (mode === "down") {
        screenSock.close();
        await evictDurableObject(screenObject(scr.ref));
        await runDurableObjectAlarm(screenObject(scr.ref));
      } else db.mode = "up";
      await recorded(scr.ref);
      const audited = await d1(
        `SELECT a.type, json_extract(a.detail, '$.purpose') AS purpose, s.open_mode FROM audit_event a
         JOIN session s ON s.id = a.session_id WHERE s.screen_ref = ? AND a.type LIKE 'link.%' ORDER BY a.id`,
        scr.ref,
      );
      expect(audited.map((r) => [r.type, r.purpose, r.open_mode])).toEqual([
        ["link.minted", "protocol", "download"],
        ["link.minted", "download", "download"],
        ["link.fetched", "download", "download"],
      ]);
      const metrics = await d1(
        "SELECT name FROM metric_event WHERE at IN (SELECT value FROM json_each(?)) ORDER BY id",
        JSON.stringify(own),
      );
      expect(metrics.map((r) => r.name)).toEqual(["fallback", "start_ok", "scan_to_open_ms", "approve_to_open_ms"]);
      screenSock.close();
    },
  );
});

describe("an item of a kind this build does not know, as a later version stored it", () => {
  const GAME = { kind: "widget", id: "i9", ref: "r:1", title: "Board Game", board: [1, 2] };
  const kept = (ref: string) =>
    runInDurableObject(screenObject(ref), (_, state) => ({
      items: state.storage.kv.get<{ session: { items: object[] } | null }>("machine")?.session?.items,
      links: state.storage.kv.get<object[]>("links")?.length,
      states: [...state.storage.kv.list({ prefix: "mod:" })].length,
    }));

  // Break: the object wakes on such an item and ends the talk of everybody in the room.
  it.each([
    ["beside slides and a link", false],
    ["alone", true],
  ])("%s: the session goes on, mints nothing for it, and End leaves nothing of it", async (_name, alone) => {
    const { scr, pid } = await approvePolled([DEMO_ITEMS.deck.id, DEMO_ITEMS.link.id]);
    const before = (await kept(scr.ref)).links;
    await runInDurableObject(screenObject(scr.ref), (_, state) => {
      const { kv } = state.storage;
      const m = kv.get("machine") as { session: { items: object[]; minted: number[] } };
      const items = alone ? [GAME] : [...m.session.items, GAME];
      const minted = alone ? [0] : [...m.session.minted, 0];
      const shown = { item: GAME.id, page: 1, present: false };
      kv.put("machine", { ...m, session: { ...m.session, items, minted, shown } });
      kv.put(`mod:${GAME.id}`, { board: [1, 2] });
      kv.put("mod:of-a-later-version", 1);
    });
    await evictDurableObject(screenObject(scr.ref));

    for (const [path, auth] of [
      ["/api/screen/state", scr.sid],
      ["/api/pair/state", pid],
    ] as const) {
      const { state, items, shown } = (await api<View>(path, { auth })).body;
      expect(state).toBe("approved");
      expect(items).toHaveLength(alone ? 1 : 3);
      expect(items.at(-1)).toEqual({ kind: "other", id: "i9", title: "Board Game" });
      expect(shown.item).toBe("i9");
    }
    expect((await links(scr.sid, "download", alone ? 0 : 2)).status).not.toBe(200);
    expect(await kept(scr.ref)).toMatchObject({ links: before, states: 2 });
    if (!alone) {
      const next = { item: "i1", page: 2, present: true, seq: Date.now() };
      expect((await api<View>("/api/control", { body: next, auth: pid })).body.shown).toMatchObject({ page: 2 });
    }
    // Whole, so that the later version finds it as it was.
    expect((await kept(scr.ref)).items?.at(-1)).toEqual(GAME);
    expect((await api<View>("/api/end", { body: {}, auth: pid })).body.state).toBe("ended");
    expect((await kept(scr.ref)).states).toBe(0);
  });
});

describe("a guest's file of a type this build does not know, as a later version stored it", () => {
  // Break: the file is taken for a card alone, and the guest's bytes stay after the session.
  it("stands as a card with no link, and its bytes are deleted when the session ends", async () => {
    const scr = await screen("live");
    const sock = await screenSocket(scr.sid);
    const { pid } = await pair(scr.code, "guest");
    expect((await stagePut(pid, validPdf(), { name: "Talk.pdf" })).body.state).toBe("ready");
    sock.send({ t: "open.click" });
    const url = urlOf((await sock.waitFor((f) => f.t === "open")).links as never);
    sock.close();
    const stored = () =>
      runInDurableObject(screenObject(scr.ref), (_, state) => {
        const m = state.storage.kv.get("machine") as { session: { items: { ref: string; type: string }[] } };
        return m.session.items[0] as { ref: string; type: string };
      });
    const { ref: key } = await stored();
    await runInDurableObject(screenObject(scr.ref), (_, state) => {
      const m = state.storage.kv.get("machine") as { session: { items: object[] } };
      const items = m.session.items.map((i) => ({ ...i, type: "hologram", show: "hologram" }));
      state.storage.kv.put("machine", { ...m, session: { ...m.session, items } });
    });
    await evictDurableObject(screenObject(scr.ref));

    const { state, items } = (await api<View>("/api/screen/state", { auth: scr.sid })).body;
    expect([["approved", "opening", "open"].includes(state), items]).toEqual([
      true,
      [{ kind: "other", id: "i1", title: "Talk.pdf" }],
    ]);
    expect(await stored()).toMatchObject({ kind: "file", source: "guest", type: "hologram" });
    expect((await links(scr.sid, "download", 0)).status).not.toBe(200);
    expect((await fetchLink(url)).status).toBe(410);
    expect(await r2Has("GUEST_FILES", key)).toBe(true);
    expect((await api<View>("/api/end", { body: {}, auth: pid })).body.state).toBe("ended");
    await vi.waitFor(async () => expect(await r2Has("GUEST_FILES", key)).toBe(false));
  });
});

describe("OPEN-01 link-life", () => {
  const records = (ref: string) =>
    runInDurableObject(screenObject(ref), (_, state) => state.storage.kv.get<{ revoked: boolean }[]>("links"));
  /** A refused fetch as its status and problem code. */
  const refusal = async (url: string) => {
    const res = await fetchLink(url);
    return [res.status, (await problemOf(res)).code];
  };

  it("OPEN-01 revoke: after the phone ends the session every link is 410 link_revoked; a token never minted is 404", async () => {
    const { scr, screenSock, pid, url } = await approveDemo();
    screenSock.send({ t: "launched", mode: "protocol" });
    await screenSock.stateWhere((v) => v.state === "opening");
    const download = (await links(scr.sid, "download")).body.links.download as string;
    expect((await fetchLink(url)).status).toBe(200);

    expect((await api("/api/end", { body: {}, auth: pid })).status).toBe(200);
    // The answer alone cannot tell the ledger's revoke from the ended session having no file left; the record can.
    expect((await records(scr.ref))?.map((r) => r.revoked)).toEqual([true, true]);
    for (const gone of [url, download]) expect(await refusal(gone)).toEqual([410, "link_revoked"]);
    expect(await refusal(`http://localhost:8787/f/${scr.ref}${"d".repeat(32)}/x.pptx`)).toEqual([404, "link_unknown"]);
    screenSock.close();
  });

  it("a launch told after its file came, and a download of an item that was not launched, reach the phone's ended view", async () => {
    const { scr, screenSock, pid, url } = await approveDemo([DEMO_ITEMS.deck.id, DEMO_ITEMS.horizontal.id]);
    expect((await fetchLink(url)).status).toBe(200);
    await screenSock.stateWhere((v) => v.state === "open");
    screenSock.send({ t: "launched", mode: "protocol" });
    await screenSock.stateWhere((v) => v.state === "open" && v.openMode === "protocol");
    await linkUrl(scr.sid, 1, "download");
    expect((await api("/api/end", { body: {}, auth: pid })).status).toBe(200);
    const ended = (await api("/api/pair/state", { auth: pid })).body;
    expect(ended).toMatchObject({ state: "ended", openMode: null, downloaded: true, launched: true });
    screenSock.close();
  });

  it("OPEN-01 exhaustion: the 10th fetch is 200 and the 11th is 410 link_exhausted", async () => {
    const { screenSock, url } = await approveDemo();
    for (let i = 1; i <= 10; i++) expect((await fetchLink(url)).status, `fetch ${i}`).toBe(200);
    const eleventh = await fetchLink(url);
    expect(eleventh.headers.get("Cache-Control")).toBe("no-store");
    expect([eleventh.status, (await problemOf(eleventh)).code]).toEqual([410, "link_exhausted"]);
    screenSock.close();
  });

  describe("with two demos approved", () => {
    let unfetched: Approved;
    let fetched: Approved;
    beforeEach(async () => {
      unfetched = await approveDemo();
      fetched = await approveDemo();
    });

    it("OPEN-01 windows: an unfetched link is 410 link_expired past 10 minutes, a fetched one past 2 minutes", async () => {
      // Stops the clock before the first fetch, so only the moves below count towards the two minutes.
      later(0);
      expect((await fetchLink(fetched.url)).status).toBe(200);
      later(119_000);
      expect((await fetchLink(fetched.url)).status).toBe(200);
      later(2000);
      expect(await refusal(fetched.url)).toEqual([410, "link_expired"]);
      later(8 * MINUTE);
      expect(await refusal(unfetched.url)).toEqual([410, "link_expired"]);
      for (const a of [unfetched, fetched]) a.screenSock.close();
    });
  });

  it("OPEN-01 ledger bounded: three sessions on one Screen leave one session of link records, and an earlier token is 404", async () => {
    const scr = await screen("demo");
    const sock = await screenSocket(scr.sid);
    const urls: string[] = [];
    let code = scr.code;
    // Three: an unbounded ledger already holds two sessions' records after the second, and each session costs about
    // 150 ms (the Screen coalesces state frames on the real clock).
    const SESSIONS = 3;
    for (let n = 0; n < SESSIONS; n++) {
      const mark = sock.frames.length;
      const { pid } = await pair(code);
      await files(pid);
      expect((await approve(pid, [DEMO_ITEMS.deck.id])).status).toBe(200);
      urls.push(urlOf((await sock.waitFor((f) => f.t === "open", 5000, mark)).links as never));
      expect((await api("/api/end", { body: {}, auth: pid })).status).toBe(200);
      // The last session stays ended: a screen showing a new code answers every old link 404.
      if (n === SESSIONS - 1) break;
      // The next code is refused for a few seconds after an End, and six a minute: step the clock a minute.
      later(MINUTE + 1000);
      const ended = sock.frames.length;
      sock.send({ t: "code.next" });
      const waiting = await sock.stateWhere((v) => v.state === "waiting" && !!v.code, 5000, ended);
      code = (waiting.view as { code: { code: string } }).code.code;
    }
    expect((await records(scr.ref))?.map((r) => r.revoked)).toEqual([true]);
    expect(await refusal(urls[0] as string)).toEqual([404, "link_unknown"]);
    expect(await refusal(urls[SESSIONS - 1] as string)).toEqual([410, "link_revoked"]);
    sock.close();
  });

  it("PAIR-11 a link request made for session A and landing after session B is approved is link_revoked; B's mints; one naming no session is refused", async () => {
    const scr = await screen("demo");
    const sock = await screenSocket(scr.sid);
    const approvedAt = async (code: string) => {
      const { pid } = await pair(code);
      await files(pid);
      expect((await approve(pid, [DEMO_ITEMS.deck.id])).status).toBe(200);
      const view = await api<{ approvedAt: number }>("/api/screen/state", { auth: scr.sid });
      return { pid, at: view.body.approvedAt };
    };
    const a = await approvedAt(scr.code);
    expect((await api("/api/end", { body: {}, auth: a.pid })).status).toBe(200);
    later(MINUTE + 1000);
    const ended = sock.frames.length;
    sock.send({ t: "code.next" });
    const waiting = await sock.stateWhere((v) => v.state === "waiting" && !!v.code, 5000, ended);
    const b = await approvedAt((waiting.view as { code: { code: string } }).code.code);
    const mint = (approved?: number) =>
      api("/api/screen/link", {
        body: { purpose: "protocol", item: 0, ...(approved === undefined ? {} : { approvedAt: approved }) },
        auth: scr.sid,
      });
    expect(b.at).not.toBe(a.at);
    expect((await mint(a.at)).body).toMatchObject({ code: "link_revoked" });
    expect((await mint(b.at)).status).toBe(200);
    expect((await mint()).status).toBe(400);
    sock.close();
  });
});

describe("how a session ends", () => {
  it("PAIR-12 server half: after End, Cancel, Start Over and a claim timeout the old pid is pairing_invalid on every phone route", async () => {
    const stale = async (pid: string) => {
      for (const [path, body] of [
        ["/api/pair/state", undefined],
        ["/api/approve", { ids: [DEMO_ITEMS.deck.id] }],
        ["/api/control", { item: DEMO_ITEMS.deck.id, page: 1, present: false, seq: 1 }],
      ] as const) {
        const res = await api(path, { body, auth: pid });
        expect([res.status, res.body.code], path).toEqual([401, "pairing_invalid"]);
      }
    };

    // End from the phone: ended first, then dead once the screen shows a new code.
    const ended = await screen("demo");
    const endedSock = await screenSocket(ended.sid);
    const a = await pair(ended.code);
    expect((await api("/api/end", { body: {}, auth: a.pid })).status).toBe(200);
    expect((await api<{ state: string }>("/api/pair/state", { auth: a.pid })).body.state).toBe("ended");
    later(MINUTE);
    endedSock.send({ t: "code.next" });
    await endedSock.stateWhere((v) => v.state === "waiting" && !!v.code);
    await stale(a.pid);

    // Cancel and Start Over drop the screen back to waiting at once.
    for (const restart of [false, true]) {
      const scr = await screen("demo");
      const { pid } = await pair(scr.code);
      const [path, auth] = restart ? ["/api/screen/restart", scr.sid] : ["/api/cancel", pid];
      expect((await api(path, { body: {}, auth })).status, path).toBe(200);
      await stale(pid);
    }

    // The claim timeout: an unapproved claim is dropped when the alarm finds the deadline past.
    const idle = await screen("demo");
    const d = await pair(idle.code);
    later(10 * MINUTE);
    expect(await runDurableObjectAlarm(screenObject(idle.ref))).toBe(true);
    await stale(d.pid);
    endedSock.close();
  });

  it("PC-04 expiry: an approved session ends by itself at endsAt, on both sockets and by polling, and its links are 410", async () => {
    const scr = await screen("demo");
    const sock = await screenSocket(scr.sid);
    const { pid } = await pair(scr.code);
    const phone = await phoneSocket(pid);
    await files(pid);
    const approved = await approve(pid, [DEMO_ITEMS.deck.id]);
    const { endsAt } = approved.body as { endsAt: number };
    const url = urlOf((await sock.waitFor((f) => f.t === "open")).links as never);
    expect(endsAt - Date.now()).toBeGreaterThan(59 * MINUTE);

    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(endsAt + 1000);
    expect(await runDurableObjectAlarm(screenObject(scr.ref))).toBe(true);
    for (const s of [sock, phone])
      expect(((await s.stateWhere((v) => v.state === "ended")).view as View).endReason).toBe("auto");
    expect((await api("/api/pair/state", { auth: pid })).body).toMatchObject({ state: "ended", endReason: "auto" });
    expect((await approve(pid, [DEMO_ITEMS.deck.id])).status).toBe(410);
    expect((await fetchLink(url)).status).toBe(410);
    sock.close();
    phone.close();
  });
});

describe("REL-14 claim replay", () => {
  const KEY = "6f1c2a9e-3b4d-4c5e-8f70-112233445566";
  const TAB_A = "A".repeat(43);
  const TAB_B = "B".repeat(43);
  /** A signed-out phone's claim: its key, its tab's nonce (X-Bloop-Nonce) and the address it comes from. */
  const tab = (nonce: string, ip: string) => ({
    ip,
    headers: { "Idempotency-Key": KEY, "X-Bloop-Nonce": nonce },
  });

  it("REL-14 claim: a retried claim with one key and nonce gets the first pid, whatever the network; another nonce shares nothing", async () => {
    const scr = await screen("live", "198.51.100.30");
    const first = await claim(scr.code, "owner", tab(TAB_A, "198.51.100.31"));
    // The phone moved from the venue's Wi-Fi to mobile data; the same tab retries the lost answer.
    const again = await claim(scr.code, "owner", tab(TAB_A, "203.0.113.50"));
    expect([first.status, again.status, again.body]).toEqual([200, 200, first.body]);
    expect((await api("/api/pair/state", { auth: first.body.pid })).status).toBe(200);
    // Another tab behind the same address gets no answer of the first's.
    const other = await claim(scr.code, "owner", tab(TAB_B, "198.51.100.31"));
    expect([other.status, (other.body as View).code]).toEqual([409, "code_taken"]);
  });

  it("REL-14 claim: an ended pairing never replays its pid, and the same key on the next code claims afresh", async () => {
    const scr = await screen("live", "198.51.100.40");
    const sock = await screenSocket(scr.sid);
    const first = await claim(scr.code, "owner", tab(TAB_A, "198.51.100.41"));
    expect(first.status).toBe(200);
    expect((await api("/api/cancel", { body: {}, auth: first.body.pid })).status).toBe(200);
    const replay = await claim(scr.code, "owner", tab(TAB_A, "198.51.100.41"));
    expect([replay.status === 200, replay.body.pid]).toEqual([false, undefined]);
    const codeOf = (v: View) => v.code?.code as string | undefined;
    const next = await sock.stateWhere((v) => v.state === "waiting" && !!codeOf(v) && codeOf(v) !== scr.code);
    const fresh = await claim(codeOf(next.view as View) as string, "owner", tab(TAB_A, "198.51.100.41"));
    expect(fresh.status).toBe(200);
    expect(fresh.body.pid).not.toBe(first.body.pid);
    expect((await api("/api/pair/state", { auth: first.body.pid })).status).toBe(401);
    sock.close();
  });
});

describe("present from the library", () => {
  it("SRC-04 a session approved under mock ends cleanly after the flip: its link stops serving and the phone's End still ends it", async () => {
    const scr = await screen("live");
    const { pid } = await pair(scr.code);
    await files(pid);
    expect((await approve(pid, [DEMO_ITEMS.deck.id])).status).toBe(200);
    const url = urlOf((await links(scr.sid, "protocol")).body.links);
    expect((await fetchLink(url)).status).toBe(200);
    const flipped = await fetchOnLibrary(url);
    expect(flipped.status).toBe(502);
    const ended = await api<View>("/api/end", { body: {}, auth: pid, vars: LIBRARY });
    expect([ended.status, ended.body.state]).toEqual([200, "ended"]);
    expect((await fetchOnLibrary(url)).status).toBe(410);
  });

  it("SRC-02 a member pairs live, lists the newest first, approves three in their own order and each link serves its own file; the approved are stamped and queued for conversion", async () => {
    const { m, scr, pid } = await pairedMember();
    const [a, b, c] = [
      await libraryFile(m.id, { updated_at: 1000 }, "AAA"),
      await libraryFile(m.id, { updated_at: 3000 }, "BBB"),
      await libraryFile(m.id, { updated_at: 2000 }, "CCC"),
    ];
    await libraryFile(m.id, { updated_at: 9000, trashed_at: 1, purge_after: Date.now() + 1e9 });
    await libraryFile(m.id, { updated_at: 9000, status: "checking" });
    await libraryFile((await member()).id, { updated_at: 9000 });
    expect((await listed(pid, m.sid)).body.items.map((i) => i.id)).toEqual([b.ref, c.ref, a.ref]);

    const sock = await screenSocket(scr.sid);
    expect((await approveAs(pid, m.sid, [a.ref, c.ref, b.ref])).status).toBe(200);
    // A library deck is shown in the page: approval mints no protocol link, so the app launch asks for its own.
    await sock.stateWhere((v) => v.state === "approved");
    expect((await linkUrl(scr.sid, 0, "protocol")).length).toBeGreaterThan(0);
    await sock.waitFor((f) => f.t === "open");
    sock.send({ t: "launched", mode: "protocol" });
    await sock.stateWhere((v) => v.state === "opening");
    const bodies = await Promise.all(
      [0, 1, 2].map(async (i) => (await fetchOnLibrary(await linkUrl(scr.sid, i, "download"))).text()),
    );
    expect(bodies).toEqual(["AAA", "CCC", "BBB"]);
    expect(
      await d1("SELECT id FROM library_file WHERE last_presented_at IS NOT NULL AND user_id = ?", m.id),
    ).toHaveLength(3);
    expect(await d1("SELECT file_id FROM derived WHERE file_id IN (?, ?, ?)", a.id, b.id, c.id)).toHaveLength(3);
    sock.close();
  });

  it("SRC-02 an approve restarts a cancelled conversion, and leaves a done one alone", async () => {
    const { m, pid } = await pairedMember();
    const [cancelled, done] = [await libraryFile(m.id), await libraryFile(m.id)];
    for (const [f, status] of [
      [cancelled, "cancelled"],
      [done, "done"],
    ] as const) {
      await d1(
        "INSERT INTO derived (file_id, version, owner_kind, status, attempts, run_id, created_at, updated_at) VALUES (?, 1, 'library', ?, 0, 'old-run', 1, 1)",
        f.id,
        status,
      );
    }
    await listed(pid, m.sid);
    expect((await approveAs(pid, m.sid, [cancelled.ref, done.ref])).status).toBe(200);
    const run = async (id: string) => (await d1("SELECT status, run_id FROM derived WHERE file_id = ?", id))[0];
    expect((await run(cancelled.id))?.run_id).not.toBe("old-run");
    expect((await run(cancelled.id))?.status).not.toBe("cancelled");
    expect(await run(done.id)).toEqual({ status: "done", run_id: "old-run" });
  });

  it("SRC-02 the library lists whole, past the recents cap, up to the member's row cap; a session holds twelve items, no more", async () => {
    const { m, pid } = await pairedMember();
    const made = [];
    for (let i = 0; i < 13; i++) made.push(await libraryFile(m.id, { updated_at: 1000 + i }));
    const listedWith = async (vars: Record<string, string>) =>
      (await api<{ items: unknown[] }>("/api/files", { ...as(m.sid, { auth: pid }), vars: { ...LIBRARY, ...vars } }))
        .body.items;
    expect(await listedWith({ LIBRARY_MAX_FILES: "2" })).toHaveLength(2);
    expect(await listedWith({ FILE_LIST_LIMIT: "2" })).toHaveLength(13);
    const refs = made.map((f) => f.ref);
    expect((await approveAs(pid, m.sid, refs)).body).toMatchObject({ code: "bad_request" });
    expect((await approveAs(pid, m.sid, refs.slice(0, 12))).status).toBe(200);
  });
});

it("the phone's list names the fonts a deck's conversion lacked, before anything is approved", async () => {
  const { m, pid } = await pairedMember();
  const [deck, plain] = [await libraryFile(m.id), await libraryFile(m.id)];
  await converted(m.id, deck);
  await converted(m.id, plain);
  await d1(`UPDATE derived SET fonts_missing = '["Aptos"]' WHERE file_id = ?`, deck.id);
  const { items } = (await listed(pid, m.sid)).body as { items: { id: string; fontsMissing?: string[] }[] };
  expect(new Map(items.map((i) => [i.id, i.fontsMissing]))).toEqual(
    new Map([
      [deck.ref, ["Aptos"]],
      [plain.ref, undefined],
    ]),
  );
});

// Break: a new version of a file is listed with the old version's conversion, which shows other pages.
it("the phone's list never takes another version's conversion", async () => {
  const { m, pid } = await pairedMember();
  const deck = await libraryFile(m.id);
  const memo = await libraryFile(m.id, { ext: "docx", name: "Memo.docx" });
  for (const f of [deck, memo]) {
    await converted(m.id, f);
    await d1(`UPDATE derived SET version = 2, fonts_missing = '["Aptos"]' WHERE file_id = ?`, f.id);
  }
  const { items } = (await listed(pid, m.sid)).body as { items: { id: string; fontsMissing?: string[] }[] };
  expect(items.map((i) => [i.id, i.fontsMissing])).toEqual([[deck.ref, undefined]]);
});

// Break: a deck reads as ready while its conversion runs, or as preparing when none is on its way today; a file only its
// conversion can show is missing without a word, or can be approved before it is done.
it.each([
  ["queued", null, "pptx", true, undefined],
  ["running", null, "pptx", true, undefined],
  ["skipped", "queue_full", "pptx", true, undefined],
  ["skipped", "daily_limit", "pptx", undefined, "day"],
  ["failed", "timeout", "pptx", undefined, undefined],
  ["done", null, "pptx", undefined, undefined],
  ["running", null, "jpg", undefined, undefined],
  ["running", null, "docx", true, undefined],
  ["skipped", "daily_limit", "docx", true, "day"],
  ["skipped", "busy", "docx", true, undefined],
  ["done", null, "docx", undefined, undefined],
])("the phone's list, a conversion %s (%s): a %s says preparing: %s, held: %s", async (...row) => {
  const [status, error, ext, preparing, held] = row;
  const { m, pid } = await pairedMember();
  const file = await libraryFile(m.id, { ext, name: `Talk.${ext}` });
  await d1(
    "INSERT INTO derived (file_id, version, owner_kind, status, error, attempts, run_id, created_at, updated_at) VALUES (?, 1, 'library', ?, ?, 0, 'r', 1, 1)",
    file.id,
    status,
    error,
  );
  const { items } = (await listed(pid, m.sid)).body as { items: { id: string; preparing?: true; held?: string }[] };
  expect(items.map((i) => [i.id, i.preparing, i.held])).toEqual([[file.ref, preparing, held]]);
  const shows = ext !== "docx" || !preparing;
  expect((await approveAs(pid, m.sid, [file.ref])).status === 200).toBe(shows);
});

describe("a converted deck from the file origin", () => {
  const FILE_HOST = "https://files.example.test";
  const onHost = (url: string, headers: Record<string, string> = {}) =>
    call(new Request(url, { headers, redirect: "manual" }), LIBRARY);

  it("OPEN-08 NOTES-01 the screen reads each stored asset from the file origin with a fixed type, sandbox and nosniff, no cookie, and notes.json is not one: the phone reads the notes from /api/notes; a bundle token opens only /b/, a protocol token never does, and any number of bundle mints leaves the item's other links", async () => {
    const { scr, bundle, pid } = await presentedDeck(["", "Say hello"]);
    const notes = await api("/api/notes?item=i1", { auth: pid, vars: LIBRARY });
    expect(notes.body).toEqual({ notes: ["", "Say hello"] });
    expect(bundle).toMatch(/^https:\/\/files\.example\.test\/b\/.+\/$/);
    for (const [name, type] of [
      ["t.webp", "image/webp"],
      ["slides.json", "application/json"],
      ["doc.pdf", "application/pdf"],
      ["s/1/480.webp", "image/webp"],
      ["s/480.pack", "application/octet-stream"],
    ] as const) {
      const res = await onHost(`${bundle}${name}`);
      const h = (k: string) => res.headers.get(k);
      expect([res.status, h("content-type"), h("x-content-type-options"), h("cross-origin-resource-policy")]).toEqual([
        200,
        type,
        "nosniff",
        "cross-origin",
      ]);
      expect([h("access-control-allow-origin"), h("set-cookie")]).toEqual(["http://localhost:8787", null]);
      expect(h("content-security-policy")).toContain("sandbox");
      expect(new TextDecoder().decode(await res.arrayBuffer())).toBe(bundleBodies(2)[name] ?? HOSTILE);
    }
    const range = await onHost(`${bundle}s/480.pack`, { Range: "bytes=2-9" });
    expect([range.status, range.headers.get("content-range")]).toEqual([206, `bytes 2-9/${HOSTILE.length}`]);
    expect(new TextDecoder().decode(await range.arrayBuffer())).toBe(HOSTILE.slice(2, 10));
    for (const name of ["notes.json", "m/0.mp4", "nope.webp", "../t.webp", ""]) {
      expect((await onHost(`${bundle}${name}`)).status, name).toBe(404);
    }
    expect((await onHost(`${FILE_HOST}/f/${bundle.split("/b/")[1]}`)).status).toBe(404);
    for (let i = 0; i < 8; i++) {
      const again = await links(scr.sid, "bundle", 0);
      expect(again.status, String(i)).toBe(200);
    }
    const token = (await linkUrl(scr.sid, 0)).split("/f/")[1]?.split("/")[0] ?? "";
    expect((await onHost(`${FILE_HOST}/b/${token}/t.webp`)).status).toBe(404);
  });

  it.each([
    ["before", "http://localhost:8787"],
    ["after", FILE_HOST],
  ] as const)(
    "FO-01 a hello that names the main origin %s approval: the deck's link is on %s, its answers the same on either host",
    async (when, origin) => {
      const { m, scr, pid } = await pairedMember();
      const file = await libraryFile(m.id);
      await converted(m.id, file);
      await listed(pid, m.sid);
      const approved = async () => expect((await approveAs(pid, m.sid, [file.ref])).status).toBe(200);
      if (when === "after") await approved();
      const sock = await openSocket(`/api/screen/ws?ref=${scr.ref}`);
      sock.send({ t: "hello", sid: scr.sid, fo: "main" });
      await sock.stateWhere(() => true);
      if (when === "before") await approved();
      const { bundle = "" } = (await links(scr.sid, "bundle", 0)).body.links;
      expect(bundle.split("/b/")[0]).toBe(origin);
      const read = async (host: string) => {
        const res = await onHost(`${host}/b/${bundle.split("/b/")[1]}slides.json`);
        return [res.status, Object.fromEntries(res.headers)];
      };
      const served = await read(origin);
      expect(served[0]).toBe(200);
      expect(served).toEqual(await read(origin === FILE_HOST ? "http://localhost:8787" : FILE_HOST));
      sock.close();
    },
  );

  it("PAIR-11 a link that fails to mint at approval leaves the approval whole: answered, audited and on the member's list of screens; the screen's next request mints", async () => {
    const { m, scr, pid } = await pairedMember();
    const file = await libraryFile(m.id, { ext: "pdf", name: "Plan.pdf" });
    await listed(pid, m.sid);
    const add = vi.spyOn(LinkLedger.prototype, "add").mockImplementationOnce(() => {
      throw new Error("storage");
    });
    const approved = await approveAs(pid, m.sid, [file.ref]);
    expect(add).toHaveBeenCalledOnce();
    add.mockRestore();
    expect(approved.status).toBe(200);
    await recorded(scr.ref);
    const audited =
      "SELECT a.type FROM audit_event a JOIN session s ON s.id = a.session_id WHERE s.screen_ref = ? AND a.type = 'approved'";
    expect(await d1(audited, scr.ref)).toEqual([{ type: "approved" }]);
    expect((await api<View>("/api/me/screens", as(m.sid))).body.screens).toMatchObject([{ fileIds: [file.id] }]);
    expect((await links(scr.sid, "protocol")).status).toBe(200);
  });

  it("REL-16 a library deck approved for the page mints no protocol link and stays approved until its first bundle read, which opens the session; an app launch is not opened by one", async () => {
    const { scr, bundle } = await presentedDeck();
    const stateOf = async () => (await api<View>("/api/screen/state", { auth: scr.sid })).body.state;
    const minted = () =>
      runInDurableObject(
        screenObject(scr.ref),
        (_, state) => state.storage.kv.get<{ session: { minted: number[] } }>("machine")?.session.minted,
      );
    expect([await stateOf(), await minted()]).toEqual(["approved", [0]]);
    expect((await onHost(`${bundle}t.webp`)).status).toBe(200);
    expect(await stateOf()).toBe("open");

    const launched = await presentedDeck();
    const sock = await screenSocket(launched.scr.sid);
    sock.send({ t: "launched", mode: "protocol" });
    await sock.stateWhere((v) => v.state === "opening");
    expect((await onHost(`${launched.bundle}t.webp`)).status).toBe(200);
    expect((await api<View>("/api/screen/state", { auth: launched.scr.sid })).body.state).toBe("opening");
    sock.close();
  });

  it("VID-02 a deck's page reads spend RL_BUNDLE alone: a refusing RL_FETCH never stops /b/, a refusing RL_BUNDLE answers 429", async () => {
    const { bundle } = await presentedDeck();
    const refusing = { limit: async () => ({ success: false }) } as never;
    const allowing = { limit: async () => ({ success: true }) } as never;
    const read = (vars: Record<string, string>) =>
      call(new Request(`${bundle}t.webp`, { redirect: "manual" }), { ...LIBRARY, TEST_TIMING: "0", ...vars });
    expect((await read({ RL_FETCH: refusing, RL_BUNDLE: allowing })).status).toBe(200);
    expect((await read({ RL_FETCH: allowing, RL_BUNDLE: refusing })).status).toBe(429);
  });

  it("OPEN-08 a member's preview token reads the bundle's page images from the file origin, and the app's own origin serves none", async () => {
    const { m, file } = await presentedDeck();
    const { base } = (
      await api<{ base: string }>(`/api/library/${file.id}/preview`, as(m.sid, { body: { asset: "bundle" } }))
    ).body;
    expect(base).toMatch(/^https:\/\/files\.example\.test\/p\//);
    for (const name of ["t.webp", "s/1/480.webp"]) {
      const res = await onHost(`${base}/${name}`);
      expect([res.status, res.headers.get("content-type")], name).toEqual([200, "image/webp"]);
      expect(res.headers.get("content-security-policy")).toContain("sandbox");
    }
    expect((await onHost(`${base.replace(FILE_HOST, "http://localhost:8787")}/t.webp`)).status).toBe(404);
  });

  it("the phone reads each page of an approved converted deck from /api/notes/slide, cut from the 480 pack; an unapproved item, a page past the deck and page zero are a 404 or a bad request, never bytes", async () => {
    const { pid } = await presentedDeck();
    for (const [item, page] of [
      ["i9", 1],
      ["i1", 3],
      ["i1", 0],
    ] as const) {
      const res = await api(`/api/notes/slide?item=${item}&page=${page}`, { auth: pid, vars: LIBRARY });
      expect([400, 404], `${item} ${page}`).toContain(res.status);
      if (page === 3) expect(res.body).toMatchObject({ code: "file_not_found" });
    }
    for (const [n, bytes] of [
      [1, HOSTILE.slice(0, PAGE_BYTES)],
      [2, HOSTILE.slice(PAGE_BYTES)],
    ] as const) {
      const res = await call(request(`/api/notes/slide?item=i1&page=${n}`, { auth: pid }), LIBRARY);
      expect(res.status).toBe(200);
      expect(res.headers.get("content-type")).toBe("image/webp");
      expect(res.headers.get("cache-control")).toBe("no-store");
      expect(res.headers.get("x-content-type-options")).toBe("nosniff");
      expect(new TextDecoder().decode(await res.arrayBuffer())).toBe(bytes);
    }
  });

  it("a slide before any approve, and a slide asked by a guest phone, is a 404", async () => {
    const { pid } = await pairedMember();
    expect((await api("/api/notes/slide?item=i1&page=1", { auth: pid, vars: LIBRARY })).status).toBe(404);
    const guest = await claim((await screen("live")).code, "guest");
    expect((await api("/api/notes/slide?item=i1&page=1", { auth: guest.body.pid, vars: LIBRARY })).status).toBe(404);
  });

  it("PAIR-13 REL-13 the confirmed owner's phone commands a converted deck within its pages, the screen cannot, and an equal seq changes nothing", async () => {
    const { scr, pid } = await presentedDeck();
    const send = async (path: string, auth: string, page: number, seq: number, base?: number) =>
      (
        await api(path, {
          body: { item: "i1", page, present: false, seq, ...(base === undefined ? {} : { base }) },
          auth,
        })
      ).body.code ?? "ok";
    const page = async () => (await api<View>("/api/screen/state", { auth: scr.sid })).body.shown;
    expect(await send("/api/control", pid, 2, 5)).toBe("ok");
    expect(await page()).toEqual({ item: "i1", page: 2, present: false });
    expect(await send("/api/control", pid, 3, 6)).toBe("bad_request");
    expect((await api<View>("/api/screen/state", { auth: scr.sid })).body.state).toBe("approved");
    expect(await send("/api/control", scr.sid, 1, 7)).toBe("pairing_invalid");
    for (const [n, seq, want] of [
      [1, 8, 1],
      [2, 8, 1],
      [2, 9, 2],
    ]) {
      await send("/api/screen/shown", scr.sid, n as number, seq as number);
      expect(await page(), `page ${n} seq ${seq}`).toEqual({ item: "i1", page: want, present: false });
    }
    // The screen's first report is the viewer showing the deck: the session is open.
    expect((await api<View>("/api/screen/state", { auth: scr.sid })).body.state).toBe("open");
    // A report on a view from before the phone's turn changes nothing; one from an old page, with no base, still applies.
    expect(await send("/api/screen/shown", scr.sid, 1, 10, 0)).toBe("ok");
    expect(await page()).toEqual({ item: "i1", page: 2, present: false });
    expect(await send("/api/screen/shown", scr.sid, 1, 11)).toBe("ok");
    expect(await page()).toEqual({ item: "i1", page: 1, present: false });
  });

  it("an approve before the conversion lists the screen, asks no bundle until the file is converted, and the push then opens it", async () => {
    const { m, scr, pid } = await pairedMember();
    const file = await libraryFile(m.id);
    await listed(pid, m.sid);
    expect((await approveAs(pid, m.sid, [file.ref])).status).toBe(200);
    const bundle = () => links(scr.sid, "bundle", 0);
    expect((await bundle()).body).toMatchObject({ code: "wrong_state" });
    const screens = await api<View>("/api/me/screens", as(m.sid));
    expect(screens.body.screens).toMatchObject([{ fileIds: [file.id], label: "a screen" }]);

    await converted(m.id, file);
    await userLibraryStub(env, m.id).derivedReady(file.id, 1);
    const view = await api<View>("/api/screen/state", { auth: scr.sid });
    expect(view.body.items[0]?.derived).toMatchObject({ pages: 2 });
    expect((await bundle()).status).toBe(200);
  });

  // Break: a deck that becomes ready in a session stays at "Preparing Slides" until a reload.
  it("a deck ready during its session is pushed to both pages, and by their own rules it has its slides", async () => {
    const { m, scr, pid } = await pairedMember();
    const file = await libraryFile(m.id);
    await listed(pid, m.sid);
    const socks = [await phoneSocket(pid), await screenSocket(scr.sid)];
    expect((await approveAs(pid, m.sid, [file.ref])).status).toBe(200);
    /** What both pages draw by: whether they say "Preparing Slides", and how many slides they have. */
    const drawn = (frame: Awaited<ReturnType<(typeof socks)[number]["stateWhere"]>>) => {
      const v = frame.view as View;
      return [converting(v.items[0]), pagesOf(v.items[0], v)?.length];
    };
    for (const s of socks) expect(drawn(await s.stateWhere((v) => v.state === "approved"))).toEqual([true, undefined]);

    const from = socks.map((s) => s.frames.length);
    await converted(m.id, file);
    await userLibraryStub(env, m.id).derivedReady(file.id, 1);
    for (const [i, s] of socks.entries())
      expect(drawn(await s.stateWhere(() => true, 5000, from[i]))).toEqual([false, 2]);
    for (const s of socks) s.close();
  });

  it.each([
    ["the phone ends the session", (_m: { sid: string }, pid: string) => api("/api/end", { body: {}, auth: pid })],
    ["the member signs out", (m: { sid: string }) => api("/api/me/signout", as(m.sid, { body: {} }))],
    [
      "the member ends the screen from Account",
      async (m: { sid: string }) => {
        const { screens } = (await api<View>("/api/me/screens", as(m.sid))).body;
        return api(`/api/me/screens/${screens[0].sessionId}`, as(m.sid, { method: "DELETE", body: {} }));
      },
    ],
  ])("LIB-04 OPEN-01 %s: the bundle link is revoked and the screen is clear", async (_name, end) => {
    const { m, scr, pid, bundle } = await presentedDeck();
    expect((await onHost(`${bundle}t.webp`)).status).toBe(200);
    expect((await end(m, pid)).status).toBe(200);
    expect((await onHost(`${bundle}t.webp`)).status).toBe(410);
    expect((await api<View>("/api/screen/state", { auth: scr.sid })).body).toMatchObject({ state: "ended", items: [] });
    expect((await api<View>("/api/me/screens", as(m.sid))).body.screens ?? []).toEqual([]);
  });
});

// Stored by the last version with the modules, copied from its Screen object: a member's deck, a chess on the stage with
// both seats taken and a move made, and a clock.
const BY_THE_MODULES =
  '{"sid": "4e5AdLn4B99GD-_s-4piLw.OF1Oes4ykfblRPIoxq2Wg6LP4BRLysYP7057mCVMbDE", "pid": "4e5AdLn4B99GD-_s-4piLw.y1V_EVxufvRgQKKR-XRgO1l8aqllAltu_PQeReghOP8", "now": 1798152533870, "entries": {"machine": {"state": "approved", "mode": "live", "codes": {"current": {"value": "BQMDM2", "issuedAt": 1798152533190, "expiresAt": 1798152603190, "keptAt": 1798152533196}, "previous": null}, "codeRequests": [1798152533190], "pairing": {"sessionId": "kEHeg7iPndp74P7U7YRu9w", "kind": "owner", "match": "78", "claimedAt": 1798152533218, "secretHash": "9a2f7e21d1f0ed03d7914b2421206866f5c4467850d7fda76f8a17dabbea72f2", "listed": [], "userId": "BR7uPuHlxNj1icYejsxO0A", "phoneSession": "SunXGTjodZF7eHOt61-uYA", "passHash": null, "staged": [], "confirmed": true, "choices": ["61", "78", "83"]}, "session": {"items": [{"kind": "file", "source": "library", "ref": "JHnoUZSUu3CEGJO_Jr5maw:1", "name": "JHnoUZSUu3CEGJO_Jr5maw.pptx", "type": "pptx", "size": 5, "id": "i1"}, {"kind": "module", "ref": "2M6MVXylmrLrnkGMYIXYSQ:1", "title": "chess", "module": "chess", "id": "i2"}, {"kind": "module", "ref": "1D1kjQbRyhZ6sSBlLUTqIg:1", "title": "clock", "module": "clock", "id": "i3"}], "approvedAt": 1798152533283, "endsAt": 1798159733283, "openMode": null, "firstOpenAt": null, "minted": [0, 0, 0], "shown": {"item": "i2", "page": 1, "present": false}, "seq": {"phone": 1, "screen": 0}, "extra": {}, "startedAt": null, "startBy": 1798152548283, "startCause": null, "firstShownAt": 1798152533309, "phoneV": 8, "join": null}, "endedAt": null, "endReason": null, "closeAt": null, "sockets": 1, "v": 11}, "meta": {"screenRef": "4e5AdLn4B99GD-_s-4piLw", "mode": "live", "roomId": null, "screenSecretHash": "6196aa156e123cb4233cec1d78d811a4d4240c46c29f3dd0448accac35ef7cad", "createdAt": 1798152533188, "linkOrigin": "file", "modules": true}, "mod:i2": {"module": "chess", "game": {"version": 1, "setup": {"time": null, "add": [0, 0]}, "state": {"moves": "e4", "end": "", "clock": null, "add": [0, 0]}, "past": [{"moves": "", "end": "", "clock": null, "add": [0, 0]}]}, "seqs": {"player:0": 1798152533359}, "changed": 1798152533364}, "mod:i3": {"module": "clock", "game": {"version": 1, "setup": {"face": "timer", "time": [60]}, "state": {"face": "timer", "clock": {"left": [60000], "on": null, "since": 0}, "turn": 0, "add": [0]}, "past": []}, "seqs": {}}, "schemaVersion": 12}}';

describe("a session stored by the version with the modules, woken by the way back from it", () => {
  // Break: the way back ends, or can no longer read, a session that runs while it goes live; or its game outlives it.
  it("goes on with its modules as cards and its deck, and its End leaves nothing of the games", async () => {
    const { sid, pid, now, entries } = JSON.parse(BY_THE_MODULES) as Record<"sid" | "pid", string> & {
      now: number;
      entries: object;
    };
    const later = Date.now() - now;
    const moved = JSON.parse(JSON.stringify(entries), (_, v) => (typeof v === "number" && v > 1e12 ? v + later : v));
    const object = screenObject(sid.split(".")[0] as string);
    await runInDurableObject(object, (_, state) => {
      for (const [key, value] of Object.entries(moved)) state.storage.kv.put(key, value);
    });
    await evictDurableObject(object);
    const stored = () => runInDurableObject(object, (_, state) => Object.fromEntries(state.storage.kv.list<View>()));

    const cards = [
      { kind: "other", id: "i2", title: "chess" },
      { kind: "other", id: "i3", title: "clock" },
    ];
    const deck = { kind: "file", id: "i1", type: "pptx", show: "deck", derived: null };
    for (const [path, auth] of [
      ["/api/screen/state", sid],
      ["/api/pair/state", pid],
    ] as const) {
      const { body } = await api<View>(path, { auth });
      expect(body).toMatchObject({ state: "approved", items: [deck, ...cards], shown: { item: "i2" } });
    }
    const kept = await stored();
    // Whole, so that the later version finds them as they were.
    expect(kept.machine?.session.items.slice(1)).toEqual(moved.machine.session.items.slice(1));
    expect(kept["mod:i2"]).toEqual(moved["mod:i2"]);

    // A phone sends back all that the view told it, so also what the later version put there: a film's place, a text's.
    const turn = { item: "i1", page: 1, present: false };
    const more = { time: 12, since: Date.now(), length: 60, at: 2.5, zoom: 1, seq: Date.now() };
    const turned = await api<View>("/api/control", { body: { ...turn, ...more }, auth: pid });
    expect(turned.body.shown).toEqual(turn);
    expect((await api("/api/screen/end", { body: {}, auth: sid })).status).toBe(200);
    expect((await api<View>("/api/screen/state", { auth: sid })).body.state).toBe("ended");
    expect(Object.keys(await stored()).filter((key) => key.startsWith("mod:"))).toEqual([]);
  });
});
