// Who may claim, pick, approve, command, mint and see; link binding; the WebSocket protocol. Project `sockets`: real
// sockets, shared storage, Date faked where a case moves time. Every case makes its own screens and addresses.
import { runDurableObjectAlarm, runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { afterEach, describe, expect, it, vi } from "vitest";
import { DEMO_FOLDER, DEMO_ITEMS } from "../src/shared/demo-catalog.ts";
import { parseConfig, problemVars } from "../src/worker/config.ts";
import { holdBinding } from "../src/worker/do/sockets.ts";
import { allowedLink } from "../src/worker/items.ts";
import { drawChoices } from "../src/worker/seams/pairing.ts";
import { spendStub } from "../src/worker/spend/guard.ts";
import { directoryStub } from "../src/worker/stubs.ts";
import {
  api,
  approve,
  approveDemo,
  approvePolled,
  claim,
  DEMO_IDS,
  d1,
  fetchLink,
  files,
  freshIp,
  later,
  links,
  member,
  opened,
  openSocket,
  pair,
  phoneSocket,
  pick,
  problemOf,
  r2Has,
  type Sock,
  screen,
  screenObject,
  screenSocket,
  session,
  stagePut,
  upgrade,
  urlOf,
  type View,
} from "./harness.ts";
import { approveAs, as, LIBRARY, libraryFile, listed, pairedMember } from "./library-live.ts";
import { validPdf } from "./zip-builder.ts";

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const MINUTE = 60_000;
const DECK = DEMO_ITEMS.deck;
const PHOTO = DEMO_ITEMS.horizontal;
const LINK = DEMO_ITEMS.link;
/** A credential with the right ref and a wrong secret. */
const forged = (credential: string) => `${credential.split(".")[0]}.${"A".repeat(43)}`;
const codeOf = (res: { body: unknown }) => (res.body as { code?: string }).code;

/** The first 429 a repeated call answers falls in [lo, hi): a window boundary can only let a few more through. */
async function limitedWithin(lo: number, hi: number, call: () => Promise<{ status: number }>) {
  let i = 0;
  while (i < hi && (await call()).status !== 429) i++;
  expect(i).toBeGreaterThanOrEqual(lo);
  expect(i).toBeLessThan(hi);
}

/** A command body with a newer seq on every call. */
let clock = 0;
const cmd = (item: string, page = 1, present = false, seq = ++clock) => ({
  item,
  page,
  present,
  seq,
});
const shown = (item: string, page = 1, present = false) => ({ item, page, present });
const post =
  (path: string) =>
  <T = Record<string, unknown>>(auth: string | undefined, body: unknown) =>
    api<T>(path, { body, ...(auth ? { auth } : {}) });
const control = post("/api/control");
const shownBy = post("/api/screen/shown");

describe("the code and the claim", () => {
  it("PAIR-01 a code claims inside TTL plus grace and is code_expired after; a rotated code works only for the grace", async () => {
    const codeNow = async (sid: string) =>
      (
        await api<{ code: { code: string } }>("/api/screen/state", {
          auth: sid,
        })
      ).body.code.code;
    const early = await screen("demo");
    later(65_000);
    expect((await claim(early.code)).status).toBe(200);

    const late = await screen("demo");
    later(71_000);
    expect((await claim(late.code)).body).toEqual({
      type: "about:blank",
      status: 410,
      code: "code_expired",
    });

    const quick = await screen("demo");
    later(61_000);
    expect(await codeNow(quick.sid)).not.toBe(quick.code);
    expect((await claim(quick.code)).status).toBe(200);

    const slow = await screen("demo");
    later(61_000);
    const fresh = await codeNow(slow.sid);
    later(9_500);
    expect(codeOf(await claim(slow.code))).toBe("code_expired");
    expect((await claim(fresh)).status).toBe(200);
  });

  it("PAIR-02 two phones claim one code at once and exactly one wins; Start Over drops the claim and cuts the old pid off", async () => {
    const racing = await screen("demo");
    const results = await Promise.all([claim(racing.code), claim(racing.code), claim(racing.code)]);
    expect(results.map((r) => r.status).sort()).toEqual([200, 409, 409]);
    expect(results.filter((r) => r.status === 409).map(codeOf)).toEqual(["code_taken", "code_taken"]);

    const scr = await screen("demo");
    const { pid } = (await claim(scr.code)).body;
    const restart = await api<View>("/api/screen/restart", {
      body: {},
      auth: scr.sid,
    });
    expect([restart.status, restart.body.state, restart.body.endReason]).toEqual([200, "waiting", "canceled"]);
    const next = restart.body.code.code;
    expect(next).toMatch(/^[23456789ABCDEFGHJKMNPQRSTVWXYZ]{6}$/);
    expect(next).not.toBe(scr.code);
    expect((await api("/api/pair/state", { auth: pid })).status).toBe(401);
    expect(codeOf(await approve(pid, [DECK.id]))).toBe("pairing_invalid");
    expect((await claim(scr.code)).status).toBe(404);
    expect((await claim(next)).status).toBe(200);
  });

  it("a claim key reused with another body is idempotency_key_reused from the Screen too, where two claims at once meet", async () => {
    const scr = await screen("demo");
    const phone = { kind: "owner" as const, ipHash: "a", userId: null, passHash: null };
    const idem = { owner: "device", keyHash: "a".repeat(64), bodyHash: "b".repeat(64) };
    expect((await screenObject(scr.ref).claim(scr.code, phone, idem)).ok).toBe(true);
    const reused = await screenObject(scr.ref).claim(scr.code, phone, { ...idem, bodyHash: "c".repeat(64) });
    expect(reused).toMatchObject({ ok: false, error: "idempotency_key_reused" });
  });

  it("every demo screen counts against the day's demo sessions and a live one does not; past the cap a demo create is 429", async () => {
    const guard = spendStub(env as never, "public");
    const today = async () => (await guard.snapshot()).counters.demo_session.day;
    const before = await today();
    await screen("live");
    await screen("demo");
    expect(await today()).toBe(before + 1);
    await guard.setOverrides({ demo_session_day: before + 1 });
    // One demo slot for this address: a refused create must give it back.
    const body = JSON.stringify({ mode: "demo" });
    const headers = { "Content-Length": String(body.length) };
    const create = { body, headers, ip: freshIp(), vars: { DEMO_MAX_PER_IP: "1" } };
    try {
      const over = await api("/api/screens", create);
      expect([over.status, codeOf(over)]).toEqual([429, "rate_limited"]);
    } finally {
      await guard.setOverrides({});
    }
    expect((await api("/api/screens", create)).status).toBe(201);
  });

  it("the screen names the guest file it shows by its stored object, server side only, and never as a library file", async () => {
    const { scr, sock } = await opened(validPdf(), "Talk.pdf");
    const item = (await api<View>("/api/screen/state", { auth: scr.sid })).body.items[0].id;
    expect((await shownBy(scr.sid, cmd(item))).status).toBe(200);
    const [row] = await d1(
      "SELECT r2_key FROM guest_item WHERE session_id = (SELECT id FROM session WHERE screen_ref = ?)",
      scr.ref,
    );
    const screenDo = screenObject(scr.ref);
    expect([await screenDo.shownGuestFile(), await screenDo.shownLibraryFile()]).toEqual([row?.r2_key, null]);
    sock.close();
  });

  it("PAIR-06 SRC-01 a cross-origin, cross-site or form write is refused and changes nothing; a body over 4 KB, or an approve with a name, url or ref, is refused", async () => {
    const scr = await screen("demo");
    const { pid } = await pair(scr.code);
    for (const origin of ["https://evil.example", "null", null]) {
      const res = await api("/api/approve", {
        body: { ids: [DECK.id] },
        auth: pid,
        origin,
      });
      expect([res.status, codeOf(res)], String(origin)).toEqual([403, "forbidden_origin"]);
    }
    const crossSite = { headers: { "Sec-Fetch-Site": "cross-site" } };
    expect(
      (
        await api("/api/approve", {
          body: { ids: [DECK.id] },
          auth: pid,
          ...crossSite,
        })
      ).status,
    ).toBe(403);
    for (const [path, auth] of [
      ["/api/end", pid],
      ["/api/cancel", pid],
      ["/api/screen/restart", scr.sid],
      ["/api/screen/end", scr.sid],
    ] as const) {
      expect((await api(path, { body: {}, auth, origin: "https://evil.example" })).status, path).toBe(403);
    }
    const form = await api("/api/approve", {
      body: `fileId=${DECK.id}`,
      auth: pid,
      contentType: "application/x-www-form-urlencoded",
    });
    expect(form.status).toBe(415);
    expect((await api("/api/approve", { body: { ids: [DECK.id] } })).status).toBe(401);
    expect((await api("/api/approve", { body: " ".repeat(5000), auth: pid })).status).toBe(400);
    expect((await api<{ state: string }>("/api/pair/state", { auth: pid })).body.state).toBe("claimed");
    expect((await api<{ state: string }>("/api/screen/state", { auth: scr.sid })).body.state).toBe("claimed");
    await files(pid);
    for (const extra of [
      { name: "Evil.pptx" },
      { url: "https://evil.example/a.pptx" },
      { ref: "x", source: "graph" },
    ]) {
      const res = await api("/api/approve", {
        body: { ids: [DECK.id], ...extra },
        auth: pid,
      });
      expect(codeOf(res), JSON.stringify(extra)).toBe("bad_request");
    }
  });

  it("PAIR-07 a malformed code costs no guess; the 11th miss from one address is 429, and a valid code is refused too; another address is unaffected", async () => {
    const scr = await screen("demo");
    const ip = freshIp();
    // Five, not more: with the eleven misses and two claims they stay under RL_CLAIM's 20 a minute.
    for (let i = 0; i < 5; i++) expect((await claim("!!", "owner", { ip })).status).toBe(400);
    for (const guess of [..."ABCDEFGHJK"].map((c) => c.repeat(6))) {
      const res = await claim(guess, "owner", { ip });
      expect(res.body, guess).toEqual({
        type: "about:blank",
        status: 404,
        code: "code_unknown",
      });
    }
    const eleventh = await claim("MMMMMM", "owner", { ip });
    expect(eleventh.body).toEqual({
      type: "about:blank",
      status: 429,
      code: "rate_limited",
    });
    expect((await claim(scr.code, "owner", { ip })).status).toBe(429);
    expect((await claim(scr.code, "owner", { ip: freshIp() })).status).toBe(200);
  });

  it("PAIR-07 1,000 misses across address hashes log one pair.miss_alarm and block no one else", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const dir = directoryStub(env);
    const who = { kind: "owner", signedIn: true, guestRefusal: null } as const;
    // A miss window of its own (they last ten minutes): a day ahead of every other case.
    const at = Date.now() + 24 * 60 * MINUTE;
    for (let i = 0; i < 1000; i++) {
      const res = await dir.lookup(`ZZ${String(i).padStart(4, "A")}`, `hash-${Math.floor(i / 10)}`, at, who);
      expect(res).toEqual({ ok: false, error: "code_unknown" });
    }
    const alarms = warn.mock.calls.map(String).filter((l) => l.includes("pair.miss_alarm"));
    expect(alarms).toHaveLength(1);
    expect(alarms[0]).toContain('"misses":1000');
    expect(await dir.lookup("ZZZZZZ", "hash-fresh", at, who)).toEqual({
      ok: false,
      error: "code_unknown",
    });
  });

  it("PAIR-09 screen creation, claims and the file listing are limited per address or session; others are unaffected", async () => {
    // RL_DEMO_CREATE 12 a minute, RL_CLAIM 120, RL_FILES 20.
    const ip = freshIp();
    await limitedWithin(12, 24, () => api("/api/screens", { body: { mode: "demo" }, ip }));
    expect((await api("/api/screens", { body: { mode: "demo" }, ip: freshIp() })).status).toBe(201);
    const claimIp = freshIp();
    await limitedWithin(120, 241, () => claim("!!", "owner", { ip: claimIp }));
    const { pid } = await pair((await screen("demo")).code);
    const filesIp = freshIp();
    await limitedWithin(20, 40, () => api("/api/files", { auth: pid, ip: filesIp }));
    const otherPid = (await pair((await screen("demo")).code)).pid;
    expect((await api("/api/files", { auth: otherPid, ip: filesIp })).status).toBe(200);
  });

  // One address can be a whole building. Per minute: 30 rooms turn slides and read a photo or video.
  const token = "A".repeat(43);
  it.each([
    ["slide turns and notes", 300, (ip: string) => api("/api/control", { body: cmd("i1"), ip })],
    ["file reads", 300, (ip: string) => api(`/f/${token}/a.pdf`, { ip })],
    ["library thumbnails", 600, (ip: string) => api(`/p/${token}/t.webp`, { ip })],
  ])(
    "PAIR-09 a building of 30 rooms behind one address: %s pass %i times a minute, then meet the limit",
    async (_n, least, call) => {
      const ip = freshIp();
      await limitedWithin(least, 2 * least + 1, () => call(ip));
    },
  );

  // Break: rooms that open on the same minute wait for later minutes to get a code.
  it("PAIR-09 a hundred rooms behind one address each get a code at the same start, then meet the limit", async () => {
    const ip = freshIp();
    await limitedWithin(100, 241, () => api("/api/screens", { body: { mode: "live" }, ip }));
  });

  // Break: the minute's burst, held all hour, gives one address more screens than the old 30 a minute did.
  it("PAIR-09 one network's screens stop at the hour's count, and another network's go on", async () => {
    const guard = spendStub(env as never);
    await guard.setOverrides({ screen_net_hour: 2 });
    try {
      const create = async (ip: string) => (await api("/api/screens", { body: { mode: "live" }, ip })).status;
      const ip = freshIp();
      expect([await create(ip), await create(ip), await create(ip)]).toEqual([201, 201, 429]);
      expect(await create(freshIp())).toBe(201);
    } finally {
      await guard.setOverrides({});
    }
  });

  it("PAIR-07 addresses of one IPv6 network count as one, for wrong codes and for claims a minute", async () => {
    let host = 0;
    // The networks differ in their third group; within one, every request has its own subnet and host.
    const from = (net: number) => ({ ip: `2001:db8:${net}:${++host}::${host.toString(16)}` });
    for (const c of "ABCDEFGHJK") expect((await claim(c.repeat(6), "owner", from(1))).status).toBe(404);
    expect((await claim("MMMMMM", "owner", from(1))).status).toBe(429);
    await limitedWithin(120, 241, () => claim("!!", "owner", from(2)));
  });

  it("DROP-05 one address starts at most 60 session files a minute, whatever phone it uses", async () => {
    const ip = freshIp();
    const { pid } = (await claim((await screen("demo")).code)).body;
    await limitedWithin(60, 121, () => api("/api/stage", { body: {}, auth: pid, ip }));
    const other = (await claim((await screen("demo")).code)).body.pid;
    expect((await api("/api/stage", { body: {}, auth: other, ip })).status).toBe(429);
  });

  it("VID-02 library thumbnails at their limit never refuse a room's file, nor the reverse", async () => {
    const spent = (name: string) =>
      ({ [name]: { limit: async () => ({ success: false }) } }) as unknown as Record<string, string>;
    const status = async (path: string, name: string) => (await api(path, { ip: freshIp(), vars: spent(name) })).status;
    const [file, thumb] = [`/f/${token}/a.pdf`, `/p/${token}/t.webp`];
    expect([await status(file, "RL_PREVIEW"), await status(thumb, "RL_FETCH")]).toEqual([404, 404]);
    expect([await status(file, "RL_FETCH"), await status(thumb, "RL_PREVIEW")]).toEqual([429, 429]);
  });
});

describe("what a credential allows", () => {
  it("PAIR-08 a sid is not a pid and the reverse; credentials are hashed at rest; an unknown screen is screen_gone", async () => {
    const scr = await screen("demo");
    const { pid } = (await claim(scr.code)).body;
    for (const [path, auth, body] of [
      ["/api/pair/state", scr.sid],
      ["/api/screen/state", pid],
      ["/api/screen/end", pid, {}],
      ["/api/end", scr.sid, {}],
      ["/api/screen/state", undefined],
      ["/api/screen/state", "not-a-credential"],
    ] as const) {
      expect((await api(path, { body, ...(auth ? { auth } : {}) })).status, `${path} ${auth}`).toBe(401);
    }
    const gone = await api("/api/screen/state", {
      auth: `${"A".repeat(22)}.${"B".repeat(43)}`,
    });
    expect([gone.status, codeOf(gone)]).toEqual([410, "screen_gone"]);

    const dump = await runInDurableObject(screenObject(scr.ref), (_, state) =>
      JSON.stringify(Object.fromEntries(state.storage.kv.list())),
    );
    for (const credential of [scr.sid, pid]) expect(dump).not.toContain(credential.split(".")[1] as string);
    expect(dump).toMatch(/[0-9a-f]{64}/);
  });

  it("PAIR-10 an upgrade with a foreign or no Origin is refused; a bad hello, or none for 5 s, gets an error frame and close 1008", async () => {
    const scr = await screen("demo");
    const ws = `/api/screen/ws?ref=${scr.ref}`;
    const evil = "https://evil.example";
    for (const [path, o, status] of [
      [ws, { origin: evil }, 403],
      [ws, { origin: null }, 403],
      [`/api/pair/ws?ref=${scr.ref}`, { origin: evil }, 403],
      [ws, { plain: true }, 400],
      ["/api/screen/ws?ref=short", {}, 400],
    ] as const) {
      expect(await upgrade(path, o), `${path} ${JSON.stringify(o)}`).toBe(status);
    }
    const shut = async (sock: Sock) => [
      (await sock.waitFor((f) => f.t === "error")).code,
      (await sock.waitClosed()).code,
    ];
    const forgedHello = await openSocket(ws);
    forgedHello.send({ t: "hello", sid: forged(scr.sid) });
    expect(await shut(forgedHello)).toEqual(["unauthorized", 1008]);
    const silent = await openSocket(ws);
    later(6000);
    expect(await runDurableObjectAlarm(screenObject(scr.ref))).toBe(true);
    expect(await shut(silent)).toEqual(["unauthorized", 1008]);
  });

  it("PAIR-10 ten parallel bare upgrades from one network leave at most 2 waiting", async () => {
    const scr = await screen("demo");
    const path = `/api/screen/ws?ref=${scr.ref}`;
    const opened = await Promise.all(Array.from({ length: 10 }, () => openSocket(path)));
    const evicted = () => opened.filter((s) => s.frames.some((f) => f.t === "error")).length;
    await vi.waitFor(() => expect(evicted()).toBe(8), { timeout: 5000 });
    for (const s of opened) s.close();
  });

  it("PAIR-10 two idle sockets behind the venue address do not keep the real screen out; other networks and the other role are unaffected", async () => {
    const scr = await screen("demo");
    const path = `/api/screen/ws?ref=${scr.ref}`;
    const venue = { headers: { "CF-Connecting-IP": freshIp() } };
    const idle = [await openSocket(path, venue), await openSocket(path, venue)];
    const real = await openSocket(path, venue);
    real.send({ t: "hello", sid: scr.sid });
    expect((await real.stateWhere((v) => v.code !== null)).t).toBe("state");
    // The evicted socket is closed by the alarm: run it now, not when the scheduler gets to it, and which of the two
    // idle sockets went (equal hello deadlines tie) is not the case's claim.
    await runDurableObjectAlarm(screenObject(scr.ref));
    const errored = () => idle.filter((s) => s.frames.some((f) => f.t === "error"));
    await vi.waitFor(() => expect(errored()).toHaveLength(1), {
      timeout: 5000,
    });
    const [evicted] = errored();
    expect(evicted?.frames.find((f) => f.t === "error")?.code).toBe("unauthorized");
    const other = await openSocket(path, {
      headers: { "CF-Connecting-IP": freshIp() },
    });
    const phone = await openSocket(`/api/pair/ws?ref=${scr.ref}`, venue);
    for (const s of [other, phone, idle.find((s) => s !== evicted)]) {
      expect(s?.frames.some((f) => f.t === "error")).toBe(false);
    }
    for (const s of [...idle, real, other, phone]) s.close();
  });

  it("PAIR-10 RL_UPGRADE is spent per screen and network and answers 429 before the Screen object; an IPv6 /48 is one budget", async () => {
    const scr = await screen("demo");
    const path = `/api/screen/ws?ref=${scr.ref}`;
    const rotating = ["2001:db8:1:2::1", "2001:db8:1:2:ffff::9"];
    let n = 0;
    await limitedWithin(30, 45, async () => ({
      status: await upgrade(path, { ip: rotating[n++ % 2] as string }),
    }));
    expect(await upgrade(path, { ip: "2001:db8:2::1" })).toBe(101);
    const another = await screen("demo");
    expect(
      await upgrade(`/api/screen/ws?ref=${another.ref}`, {
        ip: rotating[0] as string,
      }),
    ).toBe(101);
  });

  it("PAIR-11 a screen cannot launched, fetch or open.click out of order; a mint for a link item or past the list is file_not_found", async () => {
    const early = await screen("demo");
    const sock = await screenSocket(early.sid);
    sock.send({ t: "launched", mode: "protocol" });
    expect((await sock.waitFor((f) => f.t === "error")).code).toBe("wrong_state");
    const { pid } = (await claim(early.code)).body;
    await sock.stateWhere((v) => v.state === "claimed");
    const mark = sock.frames.length;
    sock.send({ t: "open.click" });
    await sock.waitFor((f) => f.t === "error", 5000, mark);
    expect((await api<{ state: string }>("/api/pair/state", { auth: pid })).body.state).toBe("claimed");
    sock.close();

    const { scr } = await approvePolled(DEMO_IDS);
    for (const item of [3, 4, 11]) {
      expect(codeOf(await links(scr.sid, "protocol", item)), String(item)).toBe("file_not_found");
    }
    expect((await links(scr.sid, "download", 12)).status).toBe(400);
  });

  it("PAIR-13 only the pairing's pid commands, only the sid reports shown, and a command reaches both views; a link item is never remote-opened, a page past the item is bad_request, before approval or after end it is wrong_state, and a missing rate-limit binding outside TEST_TIMING is the config-invalid 500", async () => {
    const { scr, pid } = await approvePolled(DEMO_IDS);
    const slot = DECK.slot;
    for (const [auth, code] of [
      [forged(pid), "pairing_invalid"],
      [scr.sid, "pairing_invalid"],
      [undefined, "unauthorized"],
    ]) {
      expect(codeOf(await control(auth, cmd(slot)))).toBe(code);
    }
    const other = await approvePolled();
    expect((await control(other.pid, cmd(slot))).status).toBe(200);
    expect((await api<{ shown: unknown }>("/api/pair/state", { auth: pid })).body.shown).toBeNull();

    const phone = await phoneSocket(pid);
    const want = shown(slot, 2, true);
    expect((await control<View>(pid, cmd(slot, 2, true))).body.shown).toEqual(want);
    await phone.stateWhere((v) => JSON.stringify(v.shown) === JSON.stringify(want));
    expect((await api<View>("/api/screen/state", { auth: scr.sid })).body.shown).toEqual(want);
    phone.close();

    for (const auth of [pid, forged(scr.sid), undefined]) {
      expect(codeOf(await shownBy(auth, cmd(slot))), auth).toBe("unauthorized");
    }
    const tap = await shownBy<{ shown: unknown }>(scr.sid, cmd(slot, 3));
    expect(tap.body.shown).toEqual(shown(slot, 3));

    // A missing rate-limit binding outside TEST_TIMING is the config-invalid 500.
    const vars = {
      RL_CONTROL: undefined,
      TEST_TIMING: "",
    } as unknown as Record<string, string>;
    const res = await api("/api/control", {
      body: cmd(DECK.slot),
      auth: pid,
      vars,
    });
    expect([res.status, res.body]).toEqual([500, { type: "about:blank", status: 500, code: "internal" }]);

    expect(codeOf(await control(pid, cmd(LINK.slot)))).toBe("file_not_found");
    for (const item of ["i9", "0", DECK.id]) expect(codeOf(await control(pid, cmd(item))), item).toBe("file_not_found");
    expect(codeOf(await control(pid, cmd(DECK.slot, 6)))).toBe("bad_request");
    expect((await control(pid, cmd(DECK.slot, 5))).status).toBe(200);
    expect(codeOf(await control(pid, cmd(PHOTO.slot, 2)))).toBe("bad_request");
    for (const body of [
      { item: DECK.slot, page: 1, present: false },
      { ...cmd(DECK.slot), seq: 0 },
      { ...cmd(DECK.slot), seq: 1.5 },
      { ...cmd(DECK.slot), page: 0 },
      { ...cmd(DECK.slot), page: 1001 },
      { ...cmd(DECK.slot), present: "yes" },
      { ...cmd(DECK.slot), item: "i".repeat(33) },
    ]) {
      expect(codeOf(await control(pid, body)), JSON.stringify(body)).toBe("bad_request");
    }
    // A later version's field is dropped: the command counts, and neither view carries it.
    const later = await control<View>(pid, { ...cmd(DECK.slot), extra: 1 });
    expect(later.status).toBe(200);
    expect(later.body.shown).toMatchObject({ item: DECK.slot, page: 1, present: false });
    expect(later.body.shown).not.toHaveProperty("extra");
    const claimed = (await claim((await screen("demo")).code)).body.pid;
    expect(codeOf(await control(claimed, cmd(DECK.slot)))).toBe("wrong_state");
    await api("/api/end", { body: {}, auth: pid });
    expect(codeOf(await control(pid, cmd(DECK.slot)))).toBe("wrong_state");
  });

  it("PAIR-13 a replayed or older command changes nothing and pushes nothing; a seq a day ahead is bad_request; v grows per applied change only", async () => {
    const { scr, pid } = await approvePolled(DEMO_IDS);
    const phone = await phoneSocket(pid);
    const slot = DECK.slot;
    const turn = async (page: number, seq: number) => (await control<View>(pid, cmd(slot, page, false, seq))).body;
    const v0 = (await api<View>("/api/pair/state", { auth: pid })).body.v;
    const first = await turn(2, 100);
    expect(first.v).toBeGreaterThan(v0);
    await phone.stateWhere((v) => v.v === first.v);
    const seen = phone.frames.length;
    expect((await turn(2, 100)).v).toBe(first.v);
    const stale = await turn(1, 99);
    expect([stale.shown, stale.seq, stale.v]).toEqual([shown(slot, 2), 100, first.v]);
    expect(phone.frames.length).toBe(seen);
    const tap = (await shownBy<View>(scr.sid, cmd(slot, 1, false, 1))).body;
    expect(tap.seq).toBe(1);
    expect(tap.v).toBeGreaterThan(first.v);
    const length = (
      await api<View>("/api/session/length", {
        body: { seconds: 1800 },
        auth: pid,
      })
    ).body;
    expect(length.v).toBeGreaterThan(tap.v);
    expect((await turn(2, Date.now() + 3 * 86_400_000)).code).toBe("bad_request");
    expect((await api<View>("/api/pair/state", { auth: pid })).body.v).toBe(length.v);
    phone.close();
  });

  it("PAIR-13 builds: the phone sets `step`, only the screen reports `steps`, a phone turn on the same page keeps the screen's count, and both views carry them", async () => {
    const { scr, pid } = await approvePolled(DEMO_IDS);
    const slot = DECK.slot;
    const phone = (extra: object, page = 2, seq = ++clock) =>
      control<View>(pid, { ...cmd(slot, page, false, seq), ...extra });
    const screen = (extra: object, page = 2) => shownBy<View>(scr.sid, { ...cmd(slot, page), ...extra });

    expect((await phone({ step: 1 })).body.shown).toEqual({
      ...shown(slot, 2),
      step: 1,
    });
    expect((await screen({ step: 1, steps: 3 })).body.shown).toEqual({
      ...shown(slot, 2),
      step: 1,
      steps: 3,
    });
    expect((await api<View>("/api/pair/state", { auth: pid })).body.shown).toEqual({
      ...shown(slot, 2),
      step: 1,
      steps: 3,
    });
    // The phone's next build carries no count; the same page keeps the screen's, another page has none yet.
    expect((await phone({ step: 2 })).body.shown).toEqual({
      ...shown(slot, 2),
      step: 2,
      steps: 3,
    });
    expect((await phone({ step: -1 })).body.shown).toEqual({
      ...shown(slot, 2),
      step: -1,
      steps: 3,
    });
    expect((await phone({ step: 0 }, 3)).body.shown).toEqual({
      ...shown(slot, 3),
      step: 0,
    });
    // `step` absent reads 0: an old phone's command equals a new one's, so it pushes nothing.
    const socket = await phoneSocket(pid);
    await socket.stateWhere((s) => s.shown?.page === 3);
    const seen = socket.frames.length;
    expect((await phone({}, 3)).body.shown).toEqual({
      ...shown(slot, 3),
      step: 0,
    });
    expect(socket.frames.length).toBe(seen);
    socket.close();

    // A command that arrives late, with a step, changes nothing.
    clock += 10;
    const seq = clock;
    expect((await phone({ step: 1 }, 2, seq)).body.shown).toEqual({
      ...shown(slot, 2),
      step: 1,
    });
    expect((await phone({ step: 2 }, 2, seq - 1)).body.shown).toEqual({
      ...shown(slot, 2),
      step: 1,
    });
    // A phone that echoes its view's `steps` is ignored: the screen's count stands, and another page has none.
    expect((await screen({ step: 1, steps: 3 })).body.shown).toEqual({
      ...shown(slot, 2),
      step: 1,
      steps: 3,
    });
    expect((await phone({ step: 2, steps: 9 })).body.shown).toEqual({
      ...shown(slot, 2),
      step: 2,
      steps: 3,
    });
    expect((await phone({ step: 0, steps: 3 }, 4)).body.shown).toEqual({
      ...shown(slot, 4),
      step: 0,
    });
  });

  it("PAIR-13 `step` is -1 to 99 and `steps` 0 to 99, whole numbers, from either sender", async () => {
    const { scr, pid } = await approvePolled(DEMO_IDS);
    const slot = DECK.slot;
    const phone = (extra: object) => control(pid, { ...cmd(slot, 2), ...extra });
    const screen = (extra: object) => shownBy(scr.sid, { ...cmd(slot, 2), ...extra });
    for (const step of [-2, 100, 1.5, "1", null])
      expect(codeOf(await phone({ step })), String(step)).toBe("bad_request");
    for (const step of [-1, 99]) expect((await phone({ step })).status, String(step)).toBe(200);
    // A phone's `steps` is dropped, but a malformed one is still refused.
    for (const steps of [-1, 100, 1.5, "2"]) expect(codeOf(await phone({ steps })), String(steps)).toBe("bad_request");
    expect((await phone({ steps: 7 })).status).toBe(200);
    for (const bad of [{ step: -2 }, { step: 100 }, { steps: -1 }, { steps: 100 }, { steps: 1.5 }, { steps: "2" }]) {
      expect(codeOf(await screen(bad)), JSON.stringify(bad)).toBe("bad_request");
    }
    expect((await screen({ step: 99, steps: 99 })).status).toBe(200);
  });

  // Break: the choices are shuffled, or the decoys are drawn apart from the match only: two decoys that share a digit or
  // are each other's swap (37 and 31) leave the third, the match, as the odd one out.
  it("PAIR-14 the three choices are pairwise apart, ascending, and hold the match, over every match", () => {
    const rand = (n: number) => Math.floor(Math.random() * n);
    const apart = (a: string, b: string) => a[0] !== b[0] && a[1] !== b[1] && b !== `${a[1]}${a[0]}`;
    for (let n = 0; n < 100; n++) {
      const match = String(n).padStart(2, "0");
      for (let again = 0; again < 20; again++) {
        const [x, y, z] = drawChoices(match, rand) as [string, string, string];
        expect([x, y, z]).toEqual([x, y, z].toSorted());
        expect([x, y, z]).toContain(match);
        expect([apart(x, y), apart(x, z), apart(y, z)], `${x} ${y} ${z}`).toEqual([true, true, true]);
      }
    }
  });

  it("PAIR-14 a wrong pick cancels the claim, answers match_wrong, and the old pid is pairing_invalid", async () => {
    const scr = await screen("live");
    const sock = await screenSocket(scr.sid);
    const claimed = await claim(scr.code);
    const view = (await sock.stateWhere((v) => v.state === "claimed")).view as View;
    const wrong = (claimed.body.choices as string[]).find((c) => c !== view.match) as string;
    const res = await pick(claimed.body.pid, wrong);
    expect([res.status, codeOf(res)]).toEqual([409, "match_wrong"]);
    expect(codeOf(await api("/api/pair/state", { auth: claimed.body.pid }))).toBe("pairing_invalid");
    await sock.stateWhere((v) => v.state === "waiting" && v.code !== null);
    sock.close();
  });
});

describe("what a view holds and who may set it", () => {
  const SCREEN_KEYS =
    "approvedAt choiceBytes code confirmed endReason endsAt items kind latestEnd match mode now openMode room seq shown stagedCount state upload v".split(
      " ",
    );
  const FILE_KEYS = "derived id kind name show size type".split(" ");
  const keys = (v: object) => Object.keys(v).sort();
  const leaves = (v: unknown, out: unknown[] = []): unknown[] => {
    if (v && typeof v === "object") for (const x of Object.values(v)) leaves(x, out);
    else out.push(v);
    return out;
  };

  it("PAIR-16 and SRC-01 the screen view's keys equal a literal at every depth and hold no source id or credential secret", async () => {
    const scr = await screen("demo");
    const sock = await screenSocket(scr.sid);
    const waiting = await api<View>("/api/screen/state", { auth: scr.sid });
    const { pid } = await pair(scr.code);
    await files(pid);
    await approve(pid, DEMO_IDS);
    const approved = await api<View>("/api/screen/state", { auth: scr.sid });
    await api("/api/control", { body: cmd(DECK.slot, 2, true), auth: pid });
    const presenting = await api<View>("/api/screen/state", { auth: scr.sid });
    await api("/api/end", { body: {}, auth: pid });
    const ended = await api<View>("/api/screen/state", { auth: scr.sid });
    for (const res of [waiting, approved, ended]) expect(keys(res.body)).toEqual(SCREEN_KEYS);
    // A phone's turn the screen has not drawn yet adds one mark.
    expect(keys(presenting.body)).toEqual([...SCREEN_KEYS, "awaits"].sort());
    expect(keys(waiting.body.code)).toEqual(["code", "expiresAt", "qrUrl"]);
    expect(keys(waiting.body.room)).toEqual(["registered"]);
    expect(approved.body.items.map((i: View) => keys(i))).toEqual([
      FILE_KEYS,
      FILE_KEYS,
      FILE_KEYS,
      ["id", "kind", "preview", "title", "url"],
      ["id", "kind", "title", "url"],
    ]);
    expect(keys(presenting.body.shown)).toEqual(["item", "page", "present"]);
    const everything = [approved.body, presenting.body, ended.body, ...sock.frames];
    for (const id of DEMO_IDS) expect(leaves(everything), id).not.toContain(id);
    for (const credential of [scr.sid, pid]) {
      expect(JSON.stringify(everything)).not.toContain(credential.split(".")[1] as string);
    }
    sock.close();
  });

  it("SRC-02 an id not in the list is refused in demo and live, and so is a listed folder and a listed file this screen was never shown", async () => {
    // A folder id shared with a file would approve that file.
    expect(DEMO_IDS).not.toContain(DEMO_FOLDER.id);
    for (const mode of ["demo", "live"] as const) {
      const scr = await screen(mode);
      const { pid } = await pair(scr.code);
      const list = await files(pid);
      expect(list.body).toMatchObject({ folders: [DEMO_FOLDER] });
      for (const id of [
        DEMO_FOLDER.id,
        "not-listed",
        "../../etc/passwd",
        `${DECK.id}/../x`,
        "constructor",
        "__proto__",
        "https://evil.example/a",
      ]) {
        const res = await approve(pid, [id]);
        expect([res.status, codeOf(res)], `${mode} ${id}`).toEqual([404, "file_not_found"]);
      }
    }
    const unlisted = await screen("live");
    const { pid } = await pair(unlisted.code);
    expect(codeOf(await approve(pid, [DECK.id]))).toBe("file_not_found");
  });

  it("SESS-01 only the pid sets the length; it is absolute, capped by the mode, wrong_state outside the session, and audited once per moved minute", async () => {
    type Ends = { endsAt: number; now: number; maxMinutes: number; v: number };
    const left = (v: Ends) => v.endsAt - v.now;
    const { scr, pid } = await approvePolled();
    const setLength = (seconds: unknown, auth = pid, o: object = {}) =>
      api<Ends>("/api/session/length", { body: { seconds }, auth, ...o });
    const view = (await api<Ends>("/api/pair/state", { auth: pid })).body;
    expect(view.maxMinutes).toBe(120);
    expect(left(view)).toBeGreaterThan(59 * MINUTE);
    // The screen says that time can be added by the same end as the phone's button.
    const at = async (auth: string, path: string) =>
      (await api<{ approvedAt?: number; latestEnd: number }>(path, { auth })).body;
    const wall = await at(scr.sid, "/api/screen/state");
    expect(wall.latestEnd).toBe((wall.approvedAt ?? 0) + 120 * MINUTE);
    expect((await at(pid, "/api/pair/state")).latestEnd).toBe(wall.latestEnd);
    const started = Date.now();

    // A demo stops at its own 2 hours: approval plus the cap, never 12 hours from now.
    for (const [seconds, minutes] of [
      [1800, 30],
      [60, 1],
      [43_200, 120],
    ] as const) {
      const ms = left((await setLength(seconds)).body);
      expect(ms > (minutes - 1) * MINUTE && ms <= minutes * MINUTE, `${seconds} s left ${ms} ms`).toBe(true);
    }
    expect(codeOf(await setLength(59))).toBe("bad_request");
    expect(codeOf(await api("/api/session/length", { body: { minutes: 5 }, auth: pid }))).toBe("bad_request");

    const other = await approvePolled();
    const before = (await api<Ends>("/api/pair/state", { auth: pid })).body.endsAt;
    for (const [o, want] of [
      [{ auth: forged(pid) }, "pairing_invalid"],
      [{ auth: scr.sid }, "pairing_invalid"],
      [{}, "unauthorized"],
      [{ auth: pid, origin: "https://evil.example" }, "forbidden_origin"],
      [
        {
          auth: pid,
          body: "seconds=1800",
          contentType: "application/x-www-form-urlencoded",
        },
        415,
      ],
    ] as const) {
      const res = await api("/api/session/length", {
        body: { seconds: 1800 },
        ...o,
      });
      expect(typeof want === "number" ? res.status : codeOf(res), JSON.stringify(o)).toBe(want);
    }
    expect((await setLength(1800, other.pid)).status).toBe(200);
    expect((await api<Ends>("/api/pair/state", { auth: pid })).body.endsAt).toBe(before);

    const audits = async () =>
      (await d1("SELECT count(*) AS n FROM audit_event WHERE type = 'session.length' AND at >= ?", started))[0]
        ?.n as number;
    const base = await vi.waitFor(async () => {
      const n = await audits();
      expect(n).toBeGreaterThan(0);
      return n;
    });
    await setLength(1500);
    await vi.waitFor(async () => expect(await audits()).toBe(base + 1));

    await api("/api/end", { body: {}, auth: pid });
    expect(codeOf(await setLength(1800))).toBe("wrong_state");
    const unapproved = await screen("demo");
    expect(codeOf(await setLength(1800, (await claim(unapproved.code)).body.pid))).toBe("wrong_state");
  });

  it("LINK-01 allowedLink refuses every scheme, host, port and credential trick; the catalog link is listed and approved but never minted", async () => {
    const at = String.fromCharCode(64);
    expect(allowedLink("https://www.vevox.com/join/123?x=1#y")).toBe("https://www.vevox.com/join/123?x=1#y");
    expect(allowedLink("HTTPS://WWW.VEVOX.COM")).toBe("https://www.vevox.com/");
    expect(allowedLink("https://www.vevox.com:443/x")).toBe("https://www.vevox.com/x");
    for (const url of [
      "http://www.vevox.com/",
      "javascript:alert(1)",
      "data:text/html,hi",
      "https://evil.example/",
      "https://www.vevox.com.evil.example/",
      `https://www.vevox.com${at}evil.example/`,
      `https://a${":"}b${at}www.vevox.com/`,
      "https://www.vevox.com:8443/",
      "https://www.vevox.com./",
      "https://www.vevоx.com/",
      "https://xn--www-vevox-o5a.com/",
      "https:\\\\evil.example\\www.vevox.com",
      "//www.vevox.com/",
      "",
    ]) {
      expect(allowedLink(url), url).toBeNull();
    }
    const { scr } = await approvePolled(DEMO_IDS);
    const state = await api<{ items: View[] }>("/api/screen/state", {
      auth: scr.sid,
    });
    expect(state.body.items[4]).toEqual({
      kind: "link",
      id: LINK.slot,
      url: "https://www.vevox.com/",
      title: LINK.name,
    });
    expect(codeOf(await links(scr.sid, "protocol", 4))).toBe("file_not_found");
  });

  it("LINK-02 the phone asks with an id only; the screen's answer counts once per ask", async () => {
    const { scr, pid } = await approvePolled(DEMO_IDS);
    type Opened = {
      linkOpen?: { item: string; n: number; opened: boolean | null } | null;
    };
    const ask = (body: unknown, auth?: string) => api<Opened>("/api/control/link", { body, ...(auth ? { auth } : {}) });
    expect((await ask({ item: LINK.slot, url: "https://www.vevox.com/" }, pid)).status).toBe(400);
    for (const item of ["i9", DECK.slot, LINK.id])
      expect(codeOf(await ask({ item }, pid)), item).toBe("file_not_found");
    expect(codeOf(await ask({ item: LINK.slot }, scr.sid))).toBe("pairing_invalid");
    expect(codeOf(await ask({ item: LINK.slot }))).toBe("unauthorized");
    const early = await api("/api/screen/opened", {
      body: { n: 1, opened: true },
      auth: pid,
    });
    expect(early.status).toBeGreaterThanOrEqual(400);
    expect((await api<Opened>("/api/pair/state", { auth: pid })).body.linkOpen ?? null).toBeNull();

    const asked = await ask({ item: LINK.slot }, pid);
    const n = asked.body.linkOpen?.n ?? 0;
    expect(n).toBeGreaterThan(0);
    expect(asked.body.linkOpen).toEqual({ item: LINK.slot, n, opened: null });
    expect(
      (
        await api("/api/screen/opened", {
          body: { n, opened: false },
          auth: scr.sid,
        })
      ).status,
    ).toBe(200);
    const again = await api<Opened>("/api/screen/opened", {
      body: { n, opened: true },
      auth: scr.sid,
    });
    expect(again.body.linkOpen).toEqual({ item: LINK.slot, n, opened: false });

    const live = await screen("live");
    const { pid: livePid } = await pair(live.code);
    expect(codeOf(await ask({ item: LINK.slot }, livePid))).toBe("wrong_state");
  });

  it("PC-02 each item gets its first link plus five more, then mint_limit; a spent item leaves the others theirs", async () => {
    const { scr, screenSock: sock } = await approveDemo([DECK.id, PHOTO.id]);
    sock.send({ t: "launched", mode: "protocol" });
    await sock.stateWhere((v) => v.state === "opening");
    for (let i = 0; i < 5; i++) expect((await links(scr.sid, "download", 0)).status).toBe(200);
    const sixth = await links(scr.sid, "download", 0);
    expect([sixth.status, codeOf(sixth)]).toEqual([429, "mint_limit"]);
    for (let i = 0; i < 6; i++) expect((await links(scr.sid, "download", 1)).status).toBe(200);
    expect(codeOf(await links(scr.sid, "download", 1))).toBe("mint_limit");
    sock.close();
  });
});

describe("OPEN-02 link binding under enforce", () => {
  const OTHER = "203.0.113.9";
  const from = (url: string, ip: string) => fetchLink(url, { headers: { "CF-Connecting-IP": ip } });

  it("OPEN-02 a polling-only screen binds; a fetch from another address is 403 link_binding_failed; neither an unauthenticated socket, a poll nor a hello from another address rebinds past a live lectern", async () => {
    const polling = await approvePolled();
    const pollUrl = urlOf((await links(polling.scr.sid, "protocol")).body.links);
    expect((await from(pollUrl, OTHER)).status).toBe(403);
    expect((await fetchLink(pollUrl)).status).toBe(200);

    const { scr, screenSock: sock, url } = await approveDemo();
    const bare = await openSocket(`/api/screen/ws?ref=${scr.ref}`, {
      headers: { "CF-Connecting-IP": OTHER },
    });
    expect((await api("/api/screen/state", { auth: scr.sid, ip: OTHER })).status).toBe(200);
    expect((await problemOf(await from(url, OTHER))).code).toBe("link_binding_failed");
    bare.close();
    const intruder = await openSocket(`/api/screen/ws?ref=${scr.ref}`, {
      headers: { "CF-Connecting-IP": OTHER },
    });
    intruder.send({ t: "hello", sid: scr.sid });
    await intruder.stateWhere(() => true);
    expect((await from(url, OTHER)).status).toBe(403);
    expect((await fetchLink(url)).status).toBe(200);
    intruder.close();
    sock.close();
  });

  it("OPEN-02 a lectern gone quiet past SILENCE_MS hands the binding to the newer live screen, which keeps it after closing", async () => {
    const { scr, screenSock: sock, url } = await approveDemo();
    const moved = "203.0.113.20";
    later(5000);
    const b = await openSocket(`/api/screen/ws?ref=${scr.ref}`, {
      headers: { "CF-Connecting-IP": moved },
    });
    b.send({ t: "hello", sid: scr.sid });
    await b.stateWhere(() => true);
    expect((await from(url, moved)).status).toBe(200);
    expect((await fetchLink(url)).status).toBe(403);
    b.close();
    await vi.waitFor(async () => expect((await from(url, moved)).status).toBe(200));
    sock.close();
  });

  it("OPEN-02 holdBinding fails closed with no address, roams on a new address, survives a reconnect and writes a takeover through", () => {
    const T = 5_000_000;
    const store = (ip?: string) => {
      const kept = new Map([["ip", ip]]);
      return {
        get: () => kept.get("ip"),
        set: (next: string) => kept.set("ip", next),
      };
    };
    expect(holdBinding([], T, store("lectern"))).toBe("lectern");
    expect(holdBinding([{ ip: "new-net", helloAt: T, heardAt: T }], T, store("old-net"))).toBe("new-net");
    const attacker = { ip: "attacker", helloAt: T, heardAt: T + 59_000 };
    const lectern = { ip: "lectern", helloAt: T + 30_000, heardAt: T + 60_000 };
    expect(holdBinding([attacker, lectern], T + 60_000, store("lectern"))).toBe("lectern");
    const held = store("A");
    const b = { ip: "B", helloAt: T + 1000, heardAt: T + 10 * MINUTE };
    expect(holdBinding([{ ip: "A", helloAt: T, heardAt: T }, b], T + 10 * MINUTE, held)).toBe("B");
    expect(held.get()).toBe("B");
    expect(holdBinding([], T + 11 * MINUTE, held)).toBe("B");
  });
});

describe("the guest drop and notes", () => {
  it("DROP-06 a live guest's staged file mints nothing until the screen's open.click; an unclicked one expires and is deleted", async () => {
    const scr = await screen("live");
    const sock = await screenSocket(scr.sid);
    const { pid } = await pair(scr.code, "guest");
    const bytes = validPdf();
    const newest = async () => (await d1("SELECT * FROM guest_item ORDER BY created_at DESC LIMIT 1"))[0];
    expect((await stagePut(pid, bytes, { name: "Talk.pdf" })).body.state).toBe("ready");
    expect(sock.frames.some((f) => f.t === "open")).toBe(false);
    const row = await newest();
    expect(row).toMatchObject({ bytes: bytes.length, deleted_at: null });
    expect(await r2Has("GUEST_FILES", String(row?.r2_key))).toBe(true);

    sock.send({ t: "open.click" });
    const fetched = await fetchLink(urlOf((await sock.waitFor((f) => f.t === "open")).links as never));
    expect(new Uint8Array(await fetched.arrayBuffer())).toEqual(bytes);
    sock.close();

    const idle = await screen("live");
    const idleSock = await screenSocket(idle.sid);
    const guest = await pair(idle.code, "guest");
    expect((await stagePut(guest.pid, validPdf(), { name: "Late.pdf" })).body.state).toBe("ready");
    const key = String((await newest())?.r2_key);
    expect(await r2Has("GUEST_FILES", key)).toBe(true);
    later(10 * MINUTE);
    expect(await runDurableObjectAlarm(screenObject(idle.ref))).toBe(true);
    await idleSock.stateWhere((v) => v.state === "waiting" && v.endReason === "claim_timeout");
    await vi.waitFor(async () => expect(await r2Has("GUEST_FILES", key)).toBe(false));
    expect((await api("/api/pair/state", { auth: guest.pid })).status).toBe(401);
    idleSock.close();
  });

  it("NOTES-01 notes answer only the pairing's pid, live and uncached; the sid, another session, a guest, before approval and after end are refused; no screen payload holds one", async () => {
    const notes = (await import("../src/worker/seams/file-source/demo-files/demo-notes.json")).default as string[];
    const snippets = notes.filter((n) => n !== "").map((n) => JSON.stringify(n.slice(0, 20)).slice(1, -1));
    const noNotes = (what: string, payload: unknown) => {
      for (const s of snippets) expect(JSON.stringify(payload), what).not.toContain(s);
    };
    const notesOf = (item: string, auth?: string) =>
      api<{ notes: string[] }>(`/api/notes?item=${item}`, auth ? { auth } : {});
    expect(snippets.length).toBeGreaterThan(0);

    const scr = await screen("demo");
    const sock = await screenSocket(scr.sid);
    const { pid } = await pair(scr.code);
    await files(pid);
    expect(codeOf(await notesOf(DECK.slot, pid))).toBe("wrong_state");
    await approve(pid, DEMO_IDS);
    const ok = await notesOf(DECK.slot, pid);
    expect(ok.body).toEqual({ notes });
    expect(ok.headers.get("cache-control")).toBe("no-store");
    expect((await notesOf(PHOTO.slot, pid)).body).toEqual({ notes: [] });
    expect((await notesOf(LINK.slot, pid)).body).toEqual({ notes: [] });

    const other = await approvePolled(DEMO_IDS);
    for (const [item, auth, code] of [
      [DECK.slot, undefined, "unauthorized"],
      [DECK.slot, scr.sid, "pairing_invalid"],
      [DECK.slot, forged(pid), "pairing_invalid"],
      [DECK.slot, `${pid.split(".")[0]}.${other.pid.split(".")[1]}`, "pairing_invalid"],
      ["zz9", pid, "file_not_found"],
      [DECK.id, pid, "file_not_found"],
    ]) {
      expect(codeOf(await notesOf(item as string, auth)), `${item} ${auth}`).toBe(code);
    }
    expect(codeOf(await api("/api/notes", { auth: pid }))).toBe("bad_request");
    const guest = (await pair((await screen("demo")).code, "guest")).pid;
    const refused = await notesOf(DECK.slot, guest);
    expect(refused.status).toBeGreaterThanOrEqual(400);
    noNotes("guest answer", refused.body);

    await api("/api/control", { body: cmd(DECK.slot, 2, true), auth: pid });
    await sock.stateWhere((v) => (v.shown as { page?: number } | null)?.page === 2);
    noNotes("poll", (await api("/api/screen/state", { auth: scr.sid })).body);
    noNotes("socket frames", sock.frames);
    noNotes("phone view", (await api("/api/pair/state", { auth: pid })).body);
    await api("/api/end", { body: {}, auth: pid });
    const after = await notesOf(DECK.slot, pid);
    expect(codeOf(after)).toBe("wrong_state");
    noNotes("ended answer", after.body);
    sock.close();
  });
});

describe("the library source", () => {
  it.each([
    ["mock", "https://bloop.here", true],
    ["mock", "http://localhost:8787", false],
    ["library", "https://bloop.here", false],
  ])("SRC-04 FILE_SOURCE=%s on %s is refused: %s", (source, origin, refused) => {
    const parsed = parseConfig({
      ...env,
      FILE_SOURCE: source,
      PUBLIC_ORIGIN: origin,
      TEST_TIMING: "0",
    });
    const problems = parsed.ok ? [] : problemVars(parsed.problems);
    expect(problems.includes("FILE_SOURCE")).toBe(refused);
  });

  it("SRC-04 a live claim on the library source needs the sign-in and spends no code; a forged cookie is signed out; mock still stands in", async () => {
    const scr = await screen("live");
    for (const headers of [undefined, { Cookie: "__Host-bloop_sid=forged" }]) {
      const refused = await claim(scr.code, "owner", {
        vars: LIBRARY,
        ...(headers ? { headers } : {}),
      });
      expect([refused.status, codeOf(refused)]).toEqual([401, "auth_required"]);
    }
    expect((await claim(scr.code, "owner", as((await member()).sid))).status).toBe(200);
    const mock = await screen("live");
    expect((await claim(mock.code)).status).toBe(200);
  });

  it("SRC-02 only listed refs of the paired member approve: a foreign file, one listed after, another version, a bare id and a listed folder are file_not_found", async () => {
    const { m, pid } = await pairedMember();
    const folder = "folder-of-mine";
    await d1(
      "INSERT INTO library_folder (id, user_id, name, created_at, updated_at) VALUES (?, ?, 'Talks', 1, 1)",
      folder,
      m.id,
    );
    const mine = await libraryFile(m.id, { folder_id: folder });
    const theirs = await libraryFile((await member()).id);
    const list = await listed(pid, m.sid);
    expect(list.body).toEqual({
      items: [expect.objectContaining({ id: mine.ref, folderId: folder })],
      folders: [{ id: folder, parentId: null, name: "Talks" }],
    });
    const late = await libraryFile(m.id);
    for (const ref of [theirs.ref, late.ref, `${mine.id}:2`, mine.id, `${mine.id}:1/../x`, folder]) {
      const res = await approveAs(pid, m.sid, [ref]);
      expect([res.status, codeOf(res)], ref).toEqual([404, "file_not_found"]);
    }
    expect((await approveAs(pid, m.sid, [mine.ref])).status).toBe(200);
  });

  it("SRC-02 the list holds only the member's live folders: another member's and a trashed one never show, and a file left in a trashed folder sits at the top", async () => {
    const { m, pid } = await pairedMember();
    const folderOf = async (userId: string, name: string, trashedAt: number | null = null) => {
      const id = crypto.randomUUID();
      await d1(
        "INSERT INTO library_folder (id, user_id, name, created_at, updated_at, trashed_at) VALUES (?, ?, ?, 1, 1, ?)",
        id,
        userId,
        name,
        trashedAt,
      );
      return id;
    };
    const live = await folderOf(m.id, "Talks");
    const trashed = await folderOf(m.id, "Old", 1);
    const theirs = await member();
    const foreign = await folderOf(theirs.id, "Theirs");
    // A trash moves a folder's files with it; this one's folder went between the list's two reads.
    const orphan = await libraryFile(m.id, {
      folder_id: trashed,
      updated_at: 2,
    });
    const mine = await libraryFile(m.id, { folder_id: live });
    await libraryFile(theirs.id, { folder_id: foreign });
    expect((await listed(pid, m.sid)).body).toEqual({
      items: [
        expect.objectContaining({ id: orphan.ref, folderId: null }),
        expect.objectContaining({ id: mine.ref, folderId: live }),
      ],
      folders: [{ id: live, parentId: null, name: "Talks" }],
    });
  });

  it("PAIR-14 a library pairing before the number tap lists nothing: match_required, no rows, no folders", async () => {
    const m = await member();
    await d1(
      "INSERT INTO library_folder (id, user_id, name, created_at, updated_at) VALUES (?, ?, 'Talks', 1, 1)",
      crypto.randomUUID(),
      m.id,
    );
    await libraryFile(m.id);
    const claimed = await claim((await screen("live")).code, "owner", as(m.sid));
    expect(claimed.status).toBe(200);
    const list = await listed(claimed.body.pid, m.sid);
    expect([list.status, codeOf(list)]).toEqual([409, "match_required"]);
    expect(list.body).not.toHaveProperty("items");
    expect(list.body).not.toHaveProperty("folders");
  });

  it("SRC-02 the pairing pins the phone session: another member's cookie, and the same member's other session, list and approve nothing", async () => {
    const { m, pid } = await pairedMember();
    const file = await libraryFile(m.id);
    expect((await listed(pid, m.sid)).status).toBe(200);
    for (const sid of [(await member()).sid, await session(m.id)]) {
      expect(codeOf(await listed(pid, sid))).toBe("pairing_invalid");
      expect(codeOf(await approveAs(pid, sid, [file.ref]))).toBe("pairing_invalid");
    }
    expect(codeOf(await api("/api/files", { auth: pid, vars: LIBRARY }))).toBe("auth_required");
  });

  it("NOTES-01 library notes come from the pinned member's servable file only: stored notes answer the pid, and a trashed file or a signed-out phone gets none", async () => {
    const { m, pid } = await pairedMember();
    const file = await libraryFile(m.id);
    const notesKey = `u/${m.id}/${file.id}/v1/n/notes.json`;
    const hello = JSON.stringify({
      v: 1,
      notes: [{ n: 2, text: "Say hello" }],
    });
    await env.LIBRARY.put(notesKey, hello);
    await listed(pid, m.sid);
    expect((await approveAs(pid, m.sid, [file.ref])).status).toBe(200);
    const notes = () =>
      api<{ notes: string[] }>("/api/notes?item=i1", {
        auth: pid,
        vars: LIBRARY,
      });
    const ok = await notes();
    expect(ok.body).toEqual({ notes: ["", "Say hello"] });
    expect(ok.headers.get("cache-control")).toBe("no-store");
    // A note on page 1e9 would make the answer's array that long: a notes file past the cap is read as none.
    await env.LIBRARY.put(notesKey, JSON.stringify({ v: 1, notes: [{ n: 1_000_000_000, text: "x" }] }));
    expect((await notes()).body).toEqual({ notes: [] });
    await env.LIBRARY.put(notesKey, hello);
    await d1("UPDATE library_file SET trashed_at = 1 WHERE id = ?", file.id);
    expect(codeOf(await notes())).toBe("file_not_found");
    await d1("UPDATE library_file SET trashed_at = NULL WHERE id = ?", file.id);
    expect((await notes()).status).toBe(200);
    await d1("DELETE FROM phone_session WHERE user_id = ?", m.id);
    expect(codeOf(await notes())).toBe("file_not_found");
  });
});
