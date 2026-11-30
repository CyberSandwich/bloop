// Who may claim, pick, approve, command, mint and see; link binding; the WebSocket protocol. Project `sockets`: real
// sockets, shared storage, Date faked where a case moves time. Every case makes its own screens and addresses.
import { runDurableObjectAlarm, runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { afterEach, describe, expect, it, vi } from "vitest";
import { DECK_PAGES, DEMO_IDS, DEMO_ITEMS } from "../src/shared/demo-catalog.ts";
import { parseConfig, problemVars } from "../src/worker/config.ts";
import { countAuthed, holdBinding } from "../src/worker/do/sockets.ts";
import { allowedLink } from "../src/worker/items.ts";
import { directoryStub } from "../src/worker/stubs.ts";
import {
  api,
  approve,
  approvePolled,
  claim,
  d1,
  fetchLink,
  files,
  freshIp,
  later,
  links,
  member,
  openSocket,
  PROTOCOL_PREFIX,
  pair,
  phoneSocket,
  pick,
  problemOf,
  putDrop,
  r2Has,
  screen,
  screenObject,
  screenSocket,
  session,
  upgrade,
  urlOf,
  type View,
} from "./harness.ts";
import { approveAs, as, LIBRARY, libraryFile, listed, pairedMember } from "./library-live.ts";
import { validDeck } from "./zip-builder.ts";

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

/** The index of the first 429 a repeated call answers, or -1. */
async function firstLimited(n: number, call: () => Promise<{ status: number }>) {
  for (let i = 0; i < n; i++) if ((await call()).status === 429) return i;
  return -1;
}

/** A command body with a newer seq on every call. */
let clock = 0;
const cmd = (item: string, page = 1, present = false, seq = ++clock) => ({ item, page, present, seq });
const shown = (item: string, page = 1, present = false) => ({ item, page, present });

describe("the code and the claim", () => {
  it("PAIR-01 a code claims inside TTL plus grace and is code_expired after; a rotated code works only for the grace", async () => {
    const early = await screen("demo");
    later(65_000);
    expect((await claim(early.code)).status).toBe(200);

    const late = await screen("demo");
    later(71_000);
    const expired = await claim(late.code);
    expect(expired.status).toBe(410);
    expect(expired.body).toEqual({ type: "about:blank", status: 410, code: "code_expired" });

    const quick = await screen("demo");
    later(61_000);
    const second = (await api<{ code: { code: string } }>("/api/screen/state", { auth: quick.sid })).body.code.code;
    expect(second).not.toBe(quick.code);
    expect((await claim(quick.code)).status).toBe(200);

    const slow = await screen("demo");
    later(61_000);
    const fresh = (await api<{ code: { code: string } }>("/api/screen/state", { auth: slow.sid })).body.code.code;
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
    const restart = await api<{ state: string; endReason: string; code: { code: string } }>("/api/screen/restart", {
      body: {},
      auth: scr.sid,
    });
    expect(restart.status).toBe(200);
    expect(restart.body).toMatchObject({ state: "waiting", endReason: "canceled" });
    const next = restart.body.code.code;
    expect(next).toMatch(/^[23456789ABCDEFGHJKMNPQRSTVWXYZ]{6}$/);
    expect(next).not.toBe(scr.code);
    expect((await api("/api/pair/state", { auth: pid })).status).toBe(401);
    expect(codeOf(await approve(pid, [DECK.id]))).toBe("pairing_invalid");
    expect((await claim(scr.code)).status).toBe(404);
    expect((await claim(next)).status).toBe(200);
  });

  it("PAIR-06 a cross-origin, cross-site or form write is refused and changes nothing; a body over 4 KB is refused", async () => {
    const scr = await screen("demo");
    const { pid } = (await claim(scr.code)).body;
    for (const origin of ["https://evil.example", "null", null]) {
      const res = await api("/api/approve", { body: { ids: [DECK.id] }, auth: pid, origin });
      expect(res.status, String(origin)).toBe(403);
      expect(codeOf(res)).toBe("forbidden_origin");
    }
    const crossSite = await api("/api/approve", {
      body: { ids: [DECK.id] },
      auth: pid,
      headers: { "Sec-Fetch-Site": "cross-site" },
    });
    expect(crossSite.status).toBe(403);
    const evil = { origin: "https://evil.example" };
    expect((await api("/api/end", { body: {}, auth: pid, ...evil })).status).toBe(403);
    expect((await api("/api/cancel", { body: {}, auth: pid, ...evil })).status).toBe(403);
    expect((await api("/api/screen/restart", { body: {}, auth: scr.sid, ...evil })).status).toBe(403);
    expect((await api("/api/screen/end", { body: {}, auth: scr.sid, ...evil })).status).toBe(403);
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
  });

  it("PAIR-07 the 11th miss from one address is 429, and a valid code is refused too; another address is unaffected", async () => {
    const scr = await screen("demo");
    const ip = freshIp();
    const guesses = [
      "AAAAAA",
      "BBBBBB",
      "CCCCCC",
      "DDDDDD",
      "EEEEEE",
      "FFFFFF",
      "GGGGGG",
      "HHHHHH",
      "JJJJJJ",
      "KKKKKK",
    ];
    for (const guess of guesses) {
      const res = await claim(guess, "owner", { ip });
      expect(res.status, guess).toBe(404);
      expect(res.body).toEqual({ type: "about:blank", status: 404, code: "code_unknown" });
    }
    const eleventh = await claim("MMMMMM", "owner", { ip });
    expect(eleventh.status).toBe(429);
    expect(eleventh.body).toEqual({ type: "about:blank", status: 429, code: "rate_limited" });
    expect((await claim(scr.code, "owner", { ip })).status).toBe(429);
    expect((await claim(scr.code, "owner", { ip: freshIp() })).status).toBe(200);
  });

  it("PAIR-07 a malformed code costs no guess", async () => {
    const ip = freshIp();
    for (let i = 0; i < 12; i++) expect((await claim("!!", "owner", { ip })).status).toBe(400);
    const scr = await screen("demo");
    expect((await claim(scr.code, "owner", { ip })).status).toBe(200);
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
    expect(await dir.lookup("ZZZZZZ", "hash-fresh", at, who)).toEqual({ ok: false, error: "code_unknown" });
  });

  it("PAIR-09 screen creation, claims and the file listing are limited per address or session; others are unaffected", async () => {
    // RL_DEMO_CREATE 12 a minute, RL_CLAIM 20, RL_FILES 20; a window boundary can only let a few more through.
    const ip = freshIp();
    const flood = await firstLimited(30, () => api("/api/screens", { body: { mode: "demo" }, ip }));
    expect(flood).toBeGreaterThanOrEqual(12);
    expect(flood).toBeLessThan(24);
    expect((await api("/api/screens", { body: { mode: "demo" }, ip: freshIp() })).status).toBe(201);

    const claimIp = freshIp();
    const claims = await firstLimited(60, () => claim("!!", "owner", { ip: claimIp }));
    expect(claims).toBeGreaterThanOrEqual(20);
    expect(claims).toBeLessThan(40);

    const mine = await screen("demo");
    const { pid } = (await claim(mine.code)).body;
    const filesIp = freshIp();
    const listed = await firstLimited(60, () => api("/api/files", { auth: pid, ip: filesIp }));
    expect(listed).toBeGreaterThanOrEqual(20);
    expect(listed).toBeLessThan(40);
    const other = await screen("demo");
    const otherPid = (await claim(other.code)).body.pid;
    expect((await api("/api/files", { auth: otherPid, ip: filesIp })).status).toBe(200);
  });
});

describe("what a credential allows", () => {
  it("PAIR-08 a sid is not a pid and the reverse; credentials are hashed at rest; an unknown screen is screen_gone", async () => {
    const scr = await screen("demo");
    const { pid } = (await claim(scr.code)).body;
    expect((await api("/api/pair/state", { auth: scr.sid })).status).toBe(401);
    expect((await api("/api/screen/state", { auth: pid })).status).toBe(401);
    expect((await api("/api/screen/end", { body: {}, auth: pid })).status).toBe(401);
    expect((await api("/api/end", { body: {}, auth: scr.sid })).status).toBe(401);
    expect((await api("/api/screen/state")).status).toBe(401);
    expect((await api("/api/screen/state", { auth: "not-a-credential" })).status).toBe(401);
    const gone = await api("/api/screen/state", { auth: `${"A".repeat(22)}.${"B".repeat(43)}` });
    expect(gone.status).toBe(410);
    expect(codeOf(gone)).toBe("screen_gone");

    const dump = await runInDurableObject(screenObject(scr.ref), (_, state) =>
      JSON.stringify(Object.fromEntries(state.storage.kv.list())),
    );
    for (const credential of [scr.sid, pid]) expect(dump).not.toContain(credential.split(".")[1] as string);
    expect(dump).toMatch(/[0-9a-f]{64}/);
  });

  it("PAIR-10 an upgrade with a foreign or no Origin is refused, and a bad hello gets an error frame and close 1008", async () => {
    const scr = await screen("demo");
    expect(await upgrade(`/api/screen/ws?ref=${scr.ref}`, { origin: "https://evil.example" })).toBe(403);
    expect(await upgrade(`/api/screen/ws?ref=${scr.ref}`, { origin: null })).toBe(403);
    expect(await upgrade(`/api/pair/ws?ref=${scr.ref}`, { origin: "https://evil.example" })).toBe(403);
    expect(await upgrade("/api/screen/ws?ref=short")).toBe(400);
    expect(await upgrade(`/api/screen/ws?ref=${scr.ref}`, { plain: true })).toBe(400);
    const sock = await openSocket(`/api/screen/ws?ref=${scr.ref}`);
    sock.send({ t: "hello", sid: forged(scr.sid) });
    expect((await sock.waitFor((f) => f.t === "error")).code).toBe("unauthorized");
    expect((await sock.waitClosed()).code).toBe(1008);
  });

  it("PAIR-10 ten parallel bare upgrades from one network leave at most 2 waiting", async () => {
    const scr = await screen("demo");
    const path = `/api/screen/ws?ref=${scr.ref}`;
    const opened = await Promise.all(Array.from({ length: 10 }, () => openSocket(path)));
    const evicted = () => opened.filter((s) => s.frames.some((f) => f.t === "error")).length;
    await vi.waitFor(() => expect(evicted()).toBe(8));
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
    const errored = () => idle.filter((s) => s?.frames.some((f) => f.t === "error"));
    await vi.waitFor(() => expect(errored()).toHaveLength(1), { timeout: 5000 });
    const [evicted] = errored();
    expect(evicted?.frames.find((f) => f.t === "error")?.code).toBe("unauthorized");
    const other = await openSocket(path, { headers: { "CF-Connecting-IP": freshIp() } });
    const phone = await openSocket(`/api/pair/ws?ref=${scr.ref}`, venue);
    expect([other, phone, idle.find((s) => s !== evicted)].every((s) => !s?.frames.some((f) => f.t === "error"))).toBe(
      true,
    );
    for (const s of [...idle, real, other, phone]) s?.close();
  });

  it("PAIR-10 an unauthed socket holds no close deadline; one silent for 5 s is closed", async () => {
    expect(countAuthed([{ authed: false }, null, { authed: false }])).toBe(0);
    expect(countAuthed([{ authed: false }, { authed: true }])).toBe(1);
    const scr = await screen("demo");
    const bare = await openSocket(`/api/screen/ws?ref=${scr.ref}`);
    later(6000);
    expect(await runDurableObjectAlarm(screenObject(scr.ref))).toBe(true);
    expect((await bare.waitFor((f) => f.t === "error")).code).toBe("unauthorized");
    expect((await bare.waitClosed()).code).toBe(1008);
  });

  it("PAIR-10 RL_UPGRADE is spent per screen and network and answers 429 before the Screen object; an IPv6 /64 is one budget", async () => {
    const scr = await screen("demo");
    const path = `/api/screen/ws?ref=${scr.ref}`;
    const rotating = ["2001:db8:1:2::1", "2001:db8:1:2:ffff::9"];
    let n = 0;
    const refusedAt = await firstLimited(70, async () => ({
      status: await upgrade(path, { ip: rotating[n++ % 2] as string }),
    }));
    expect(refusedAt).toBeGreaterThanOrEqual(30);
    expect(refusedAt).toBeLessThan(45);
    expect(await upgrade(path, { ip: "2001:db8:1:3::1" })).toBe(101);
    const another = await screen("demo");
    expect(await upgrade(`/api/screen/ws?ref=${another.ref}`, { ip: rotating[0] as string })).toBe(101);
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

  it("PAIR-13 only the pairing's pid commands, only the sid reports shown, and a command reaches both views", async () => {
    const { scr, pid } = await approvePolled(DEMO_IDS);
    const slot = DECK.slot;
    for (const auth of [forged(pid), scr.sid]) {
      expect(codeOf(await api("/api/control", { body: cmd(slot), auth }))).toBe("pairing_invalid");
    }
    expect(codeOf(await api("/api/control", { body: cmd(slot) }))).toBe("unauthorized");
    const other = await approvePolled();
    expect((await api("/api/control", { body: cmd(slot), auth: other.pid })).status).toBe(200);
    expect((await api<{ shown: unknown }>("/api/pair/state", { auth: pid })).body.shown).toBeNull();

    const phone = await phoneSocket(pid);
    const res = await api<{ shown: unknown }>("/api/control", { body: cmd(slot, 2, true), auth: pid });
    expect(res.body.shown).toEqual(shown(slot, 2, true));
    await phone.stateWhere((v) => JSON.stringify(v.shown) === JSON.stringify(shown(slot, 2, true)));
    const polled = await api<{ shown: unknown }>("/api/screen/state", { auth: scr.sid });
    expect(polled.body.shown).toEqual(shown(slot, 2, true));
    phone.close();

    for (const auth of [pid, forged(scr.sid)]) {
      expect(codeOf(await api("/api/screen/shown", { body: cmd(slot), auth })), auth).toBe("unauthorized");
    }
    expect(codeOf(await api("/api/screen/shown", { body: cmd(slot) }))).toBe("unauthorized");
    const tap = await api<{ shown: unknown }>("/api/screen/shown", { body: cmd(slot, 3), auth: scr.sid });
    expect(tap.body.shown).toEqual(shown(slot, 3));
  });

  it("PAIR-13 a replayed or older command changes nothing and pushes nothing; a seq a day ahead is bad_request; v grows per applied change only", async () => {
    const { scr, pid } = await approvePolled(DEMO_IDS);
    const phone = await phoneSocket(pid);
    const slot = DECK.slot;
    const vOf = async () => (await api<{ v: number }>("/api/pair/state", { auth: pid })).body.v;
    const v0 = await vOf();
    const first = await api<{ v: number }>("/api/control", { body: cmd(slot, 2, false, 100), auth: pid });
    expect(first.body.v).toBeGreaterThan(v0);
    await phone.stateWhere((v) => v.v === first.body.v);
    const seen = phone.frames.length;
    const again = await api<{ v: number }>("/api/control", { body: cmd(slot, 2, false, 100), auth: pid });
    expect(again.body.v).toBe(first.body.v);
    const stale = await api<{ shown: unknown; seq: number; v: number }>("/api/control", {
      body: cmd(slot, 1, false, 99),
      auth: pid,
    });
    expect(stale.body.shown).toEqual(shown(slot, 2));
    expect(stale.body.seq).toBe(100);
    expect(stale.body.v).toBe(first.body.v);
    expect(phone.frames.length).toBe(seen);
    const tap = await api<{ seq: number; v: number }>("/api/screen/shown", {
      body: cmd(slot, 1, false, 1),
      auth: scr.sid,
    });
    expect(tap.body.seq).toBe(1);
    expect(tap.body.v).toBeGreaterThan(first.body.v);
    const length = await api<{ v: number }>("/api/session/length", { body: { seconds: 1800 }, auth: pid });
    expect(length.body.v).toBeGreaterThan(tap.body.v);
    const far = await api("/api/control", { body: cmd(slot, 2, false, Date.now() + 3 * 86_400_000), auth: pid });
    expect(codeOf(far)).toBe("bad_request");
    expect(await vOf()).toBe(length.body.v);
    phone.close();
  });

  it("PAIR-13 a link item is never remote-opened, a page past the item is bad_request, and before approval or after end it is wrong_state", async () => {
    const { pid } = await approvePolled(DEMO_IDS);
    const control = (body: unknown) => api("/api/control", { body, auth: pid });
    expect(codeOf(await control(cmd(LINK.slot)))).toBe("file_not_found");
    for (const item of ["i9", "0", DECK.id]) expect(codeOf(await control(cmd(item))), item).toBe("file_not_found");
    expect(codeOf(await control(cmd(DECK.slot, DECK_PAGES + 1)))).toBe("bad_request");
    expect((await control(cmd(DECK.slot, DECK_PAGES))).status).toBe(200);
    expect(codeOf(await control(cmd(PHOTO.slot, 2)))).toBe("bad_request");
    for (const body of [
      { item: DECK.slot, page: 1, present: false },
      { ...cmd(DECK.slot), seq: 0 },
      { ...cmd(DECK.slot), seq: 1.5 },
      { ...cmd(DECK.slot), page: 0 },
      { ...cmd(DECK.slot), page: 1001 },
      { ...cmd(DECK.slot), present: "yes" },
      { ...cmd(DECK.slot), item: "i".repeat(33) },
      { ...cmd(DECK.slot), extra: 1 },
    ]) {
      expect(codeOf(await control(body)), JSON.stringify(body)).toBe("bad_request");
    }
    const unapproved = await screen("demo");
    const claimed = (await claim(unapproved.code)).body.pid;
    expect(codeOf(await api("/api/control", { body: cmd(DECK.slot), auth: claimed }))).toBe("wrong_state");
    await api("/api/end", { body: {}, auth: pid });
    expect(codeOf(await control(cmd(DECK.slot)))).toBe("wrong_state");
  });

  it("PAIR-13 a missing rate-limit binding outside TEST_TIMING is the config-invalid 500", async () => {
    const { pid } = await approvePolled();
    const vars = { RL_CONTROL: undefined, TEST_TIMING: "" } as unknown as Record<string, string>;
    const res = await api("/api/control", { body: cmd(DECK.slot), auth: pid, vars });
    expect(res.status).toBe(500);
    expect(res.body).toEqual({ type: "about:blank", status: 500, code: "internal" });
  });

  it("PAIR-14 a wrong pick cancels the claim, answers match_wrong, and the old pid is pairing_invalid", async () => {
    const scr = await screen("live");
    const sock = await screenSocket(scr.sid);
    const claimed = await claim(scr.code);
    const view = (await sock.stateWhere((v) => v.state === "claimed")).view as View;
    const wrong = (claimed.body.choices as string[]).find((c) => c !== view.match) as string;
    const res = await pick(claimed.body.pid, wrong);
    expect(res.status).toBe(409);
    expect(codeOf(res)).toBe("match_wrong");
    expect(codeOf(await api("/api/pair/state", { auth: claimed.body.pid }))).toBe("pairing_invalid");
    await sock.stateWhere((v) => v.state === "waiting" && v.code !== null);
    sock.close();
  });
});

describe("what a view holds and who may set it", () => {
  const SCREEN_KEYS = [
    "choiceBytes",
    "code",
    "confirmed",
    "endReason",
    "endsAt",
    "items",
    "kind",
    "match",
    "mode",
    "now",
    "openMode",
    "room",
    "seq",
    "shown",
    "stagedCount",
    "state",
    "upload",
    "v",
  ];
  const FILE_KEYS = ["derived", "id", "kind", "name", "show", "size", "type"];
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
    const { pid } = (await claim(scr.code)).body;
    await files(pid);
    await approve(pid, DEMO_IDS);
    const approved = await api<View>("/api/screen/state", { auth: scr.sid });
    await api("/api/control", { body: cmd(DECK.slot, 2, true), auth: pid });
    const presenting = await api<View>("/api/screen/state", { auth: scr.sid });
    await api("/api/end", { body: {}, auth: pid });
    const ended = await api<View>("/api/screen/state", { auth: scr.sid });
    for (const res of [waiting, approved, presenting, ended]) expect(keys(res.body)).toEqual(SCREEN_KEYS);
    expect(keys(waiting.body.code)).toEqual(["code", "expiresAt", "qrUrl"]);
    expect(keys(waiting.body.room)).toEqual(["name", "registered"]);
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

  it("SRC-01 approve takes ids only: a body with a name, url or ref is refused", async () => {
    const scr = await screen("demo");
    const { pid } = (await claim(scr.code)).body;
    await files(pid);
    for (const extra of [
      { name: "Evil.pptx" },
      { url: "https://evil.example/a.pptx" },
      { ref: "x", source: "graph" },
    ]) {
      const res = await api("/api/approve", { body: { ids: [DECK.id], ...extra }, auth: pid });
      expect(codeOf(res)).toBe("bad_request");
    }
  });

  it("SRC-02 an id not in the list is refused in demo and live, and so is a listed file this screen was never shown", async () => {
    for (const mode of ["demo", "live"] as const) {
      const scr = await screen(mode);
      const { pid } = await pair(scr.code);
      await files(pid);
      const ids = [
        "not-listed",
        "../../etc/passwd",
        `${DECK.id}/../x`,
        "constructor",
        "__proto__",
        "https://evil.example/a",
      ];
      for (const id of ids) {
        const res = await approve(pid, [id]);
        expect(res.status, `${mode} ${id}`).toBe(404);
        expect(codeOf(res)).toBe("file_not_found");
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
    const started = Date.now();

    const res = await setLength(1800);
    expect(left(res.body)).toBeLessThanOrEqual(30 * MINUTE);
    expect(left(res.body)).toBeGreaterThan(29 * MINUTE);
    expect(left((await setLength(60)).body)).toBeLessThanOrEqual(60_000);
    expect(codeOf(await setLength(59))).toBe("bad_request");
    expect(codeOf(await api("/api/session/length", { body: { minutes: 5 }, auth: pid }))).toBe("bad_request");
    // A demo stops at its own 2 hours: approval plus the cap, never 12 hours from now.
    const clamped = await setLength(43_200);
    expect(left(clamped.body)).toBeLessThanOrEqual(120 * MINUTE);
    expect(left(clamped.body)).toBeGreaterThan(119 * MINUTE);

    const other = await approvePolled();
    const before = (await api<Ends>("/api/pair/state", { auth: pid })).body.endsAt;
    expect(codeOf(await setLength(1800, forged(pid)))).toBe("pairing_invalid");
    expect(codeOf(await setLength(1800, scr.sid))).toBe("pairing_invalid");
    expect(codeOf(await api("/api/session/length", { body: { seconds: 1800 } }))).toBe("unauthorized");
    expect(codeOf(await setLength(1800, pid, { origin: "https://evil.example" }))).toBe("forbidden_origin");
    const form = await api("/api/session/length", {
      body: "seconds=1800",
      auth: pid,
      contentType: "application/x-www-form-urlencoded",
    });
    expect(form.status).toBe(415);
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
    const state = await api<{ items: View[] }>("/api/screen/state", { auth: scr.sid });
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
    type Opened = { linkOpen?: { item: string; n: number; opened: boolean | null } | null };
    const ask = (body: unknown, auth?: string) => api<Opened>("/api/control/link", { body, ...(auth ? { auth } : {}) });
    expect((await ask({ item: LINK.slot, url: "https://www.vevox.com/" }, pid)).status).toBe(400);
    for (const item of ["i9", DECK.slot, LINK.id])
      expect(codeOf(await ask({ item }, pid)), item).toBe("file_not_found");
    expect(codeOf(await ask({ item: LINK.slot }, scr.sid))).toBe("pairing_invalid");
    expect(codeOf(await ask({ item: LINK.slot }))).toBe("unauthorized");
    const early = await api("/api/screen/opened", { body: { n: 1, opened: true }, auth: pid });
    expect(early.status).toBeGreaterThanOrEqual(400);
    expect((await api<Opened>("/api/pair/state", { auth: pid })).body.linkOpen ?? null).toBeNull();

    const asked = await ask({ item: LINK.slot }, pid);
    const n = asked.body.linkOpen?.n ?? 0;
    expect(n).toBeGreaterThan(0);
    expect(asked.body.linkOpen).toEqual({ item: LINK.slot, n, opened: null });
    expect((await api("/api/screen/opened", { body: { n, opened: false }, auth: scr.sid })).status).toBe(200);
    const again = await api<Opened>("/api/screen/opened", { body: { n, opened: true }, auth: scr.sid });
    expect(again.body.linkOpen).toEqual({ item: LINK.slot, n, opened: false });

    const live = await screen("live");
    const { pid: livePid } = await pair(live.code);
    expect(codeOf(await ask({ item: LINK.slot }, livePid))).toBe("wrong_state");
  });

  it("PC-02 each item gets its first link plus five more, then mint_limit; a spent item leaves the others theirs", async () => {
    const scr = await screen("demo");
    const sock = await screenSocket(scr.sid);
    const { pid } = await pair(scr.code);
    await files(pid);
    await approve(pid, [DECK.id, PHOTO.id]);
    await sock.waitFor((f) => f.t === "open");
    sock.send({ t: "launched", mode: "protocol" });
    await sock.stateWhere((v) => v.state === "opening");
    for (let i = 0; i < 5; i++) expect((await links(scr.sid, "download", 0)).status).toBe(200);
    const sixth = await links(scr.sid, "download", 0);
    expect(sixth.status).toBe(429);
    expect(codeOf(sixth)).toBe("mint_limit");
    for (let i = 0; i < 6; i++) expect((await links(scr.sid, "download", 1)).status).toBe(200);
    expect(codeOf(await links(scr.sid, "download", 1))).toBe("mint_limit");
    sock.close();
  });
});

describe("OPEN-02 link binding under enforce", () => {
  const OTHER = "203.0.113.9";
  /** A demo screen with a socket, one deck approved, and its first link. */
  async function bound() {
    const scr = await screen("demo");
    const sock = await screenSocket(scr.sid);
    const { pid } = await pair(scr.code);
    await files(pid);
    await approve(pid, [DECK.id]);
    const url = urlOf((await sock.waitFor((f) => f.t === "open")).links as never);
    return { scr, sock, pid, url };
  }
  const from = (url: string, ip: string) => fetchLink(url, { headers: { "CF-Connecting-IP": ip } });

  it("OPEN-02 a fetch from another address is 403 link_binding_failed and costs no fetch; an unauthenticated socket leaves the binding", async () => {
    const { scr, sock, url } = await bound();
    const bare = await openSocket(`/api/screen/ws?ref=${scr.ref}`, { headers: { "CF-Connecting-IP": OTHER } });
    const refused = await from(url, OTHER);
    expect(refused.status).toBe(403);
    expect((await problemOf(refused)).code).toBe("link_binding_failed");
    expect((await fetchLink(url)).status).toBe(200);
    bare.close();
    sock.close();
  });

  it("OPEN-02 a polling-only screen binds, and neither a poll nor a hello from another address rebinds past a live lectern", async () => {
    const polling = await approvePolled();
    const pollUrl = urlOf((await links(polling.scr.sid, "protocol")).body.links);
    expect((await from(pollUrl, OTHER)).status).toBe(403);
    expect((await fetchLink(pollUrl)).status).toBe(200);

    const { scr, sock, url } = await bound();
    expect((await api("/api/screen/state", { auth: scr.sid, ip: OTHER })).status).toBe(200);
    expect((await from(url, OTHER)).status).toBe(403);
    const intruder = await openSocket(`/api/screen/ws?ref=${scr.ref}`, { headers: { "CF-Connecting-IP": OTHER } });
    intruder.send({ t: "hello", sid: scr.sid });
    await intruder.stateWhere(() => true);
    expect((await from(url, OTHER)).status).toBe(403);
    expect((await fetchLink(url)).status).toBe(200);
    intruder.close();
    sock.close();
  });

  it("OPEN-02 a lectern gone quiet past SILENCE_MS hands the binding to the newer live screen, which keeps it after closing", async () => {
    const { scr, sock, url } = await bound();
    const moved = "203.0.113.20";
    later(5000);
    const b = await openSocket(`/api/screen/ws?ref=${scr.ref}`, { headers: { "CF-Connecting-IP": moved } });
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
    const store = (initial?: string) => {
      let stored = initial;
      return {
        get: () => stored,
        set: (ip: string) => {
          stored = ip;
        },
      };
    };
    expect(holdBinding([], T, store("lectern"))).toBe("lectern");
    expect(holdBinding([{ ip: "new-net", helloAt: T, heardAt: T }], T, store("old-net"))).toBe("new-net");
    const attacker = { ip: "attacker", helloAt: T, heardAt: T + 59_000 };
    const lectern = { ip: "lectern", helloAt: T + 30_000, heardAt: T + 60_000 };
    expect(holdBinding([attacker, lectern], T + 60_000, store("lectern"))).toBe("lectern");
    const held = store("A");
    const both = [
      { ip: "A", helloAt: T, heardAt: T },
      { ip: "B", helloAt: T + 1000, heardAt: T + 10 * MINUTE },
    ];
    expect(holdBinding(both, T + 10 * MINUTE, held)).toBe("B");
    expect(held.get()).toBe("B");
    expect(holdBinding([], T + 11 * MINUTE, held)).toBe("B");
  });
});

describe("the guest drop and notes", () => {
  it("DROP-06 a live guest drop stays offered and mints nothing until the screen's open.click; an unclicked offer expires and is deleted", async () => {
    const scr = await screen("live");
    const sock = await screenSocket(scr.sid);
    const { pid } = await pair(scr.code, "guest");
    const bytes = validDeck();
    const res = await putDrop(pid, bytes, { name: "Talk.pptx" });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ state: "offered", kind: "guest", items: [{ name: "Talk.pptx" }] });
    await sock.stateWhere((v) => v.state === "offered");
    expect(sock.frames.some((f) => f.t === "open")).toBe(false);
    const row = (await d1("SELECT r2_key, bytes, deleted_at FROM guest_file ORDER BY created_at DESC LIMIT 1"))[0];
    expect(row).toMatchObject({ bytes: bytes.length, deleted_at: null });
    expect(await r2Has("GUEST_FILES", String(row?.r2_key))).toBe(true);

    sock.send({ t: "open.click" });
    const open = await sock.waitFor((f) => f.t === "open");
    const url = ((open.links as { protocol: string }).protocol ?? "").replace(PROTOCOL_PREFIX, "");
    const fetched = await fetchLink(url);
    expect(fetched.status).toBe(200);
    expect(new Uint8Array(await fetched.arrayBuffer())).toEqual(bytes);
    sock.close();

    const idle = await screen("live");
    const idleSock = await screenSocket(idle.sid);
    const guest = await pair(idle.code, "guest");
    expect((await putDrop(guest.pid, validDeck(), { name: "Late.pptx" })).status).toBe(200);
    const key = String((await d1("SELECT r2_key FROM guest_file ORDER BY created_at DESC LIMIT 1"))[0]?.r2_key);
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

    expect(codeOf(await notesOf(DECK.slot))).toBe("unauthorized");
    expect(codeOf(await notesOf(DECK.slot, scr.sid))).toBe("pairing_invalid");
    expect(codeOf(await notesOf(DECK.slot, forged(pid)))).toBe("pairing_invalid");
    const other = await approvePolled(DEMO_IDS);
    expect(codeOf(await notesOf(DECK.slot, `${pid.split(".")[0]}.${other.pid.split(".")[1]}`))).toBe("pairing_invalid");
    expect(codeOf(await notesOf("zz9", pid))).toBe("file_not_found");
    expect(codeOf(await notesOf(DECK.id, pid))).toBe("file_not_found");
    expect(codeOf(await api("/api/notes", { auth: pid }))).toBe("bad_request");
    const guestScreen = await screen("demo");
    const guest = (await claim(guestScreen.code, "guest")).body.pid;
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
    const parsed = parseConfig({ ...env, FILE_SOURCE: source, PUBLIC_ORIGIN: origin, TEST_TIMING: "0" });
    const problems = parsed.ok ? [] : problemVars(parsed.problems);
    expect(problems.includes("FILE_SOURCE")).toBe(refused);
  });

  it("SRC-04 a live claim on the library source needs the sign-in and spends no code; a forged cookie is signed out; mock still stands in", async () => {
    const scr = await screen("live");
    for (const headers of [undefined, { Cookie: "__Host-bloop_sid=forged" }]) {
      const refused = await claim(scr.code, "owner", { vars: LIBRARY, ...(headers ? { headers } : {}) });
      expect([refused.status, codeOf(refused)]).toEqual([401, "auth_required"]);
    }
    expect((await claim(scr.code, "owner", as((await member()).sid))).status).toBe(200);
    const mock = await screen("live");
    expect((await claim(mock.code)).status).toBe(200);
  });

  it("SRC-02 only listed refs of the paired member approve: a foreign file, one listed after, another version and a bare id are file_not_found", async () => {
    const { m, pid } = await pairedMember();
    const mine = await libraryFile(m.id);
    const theirs = await libraryFile((await member()).id);
    await listed(pid, m.sid);
    const late = await libraryFile(m.id);
    for (const ref of [theirs.ref, late.ref, `${mine.id}:2`, mine.id, `${mine.id}:1/../x`]) {
      const res = await approveAs(pid, m.sid, [ref]);
      expect([res.status, codeOf(res)], ref).toEqual([404, "file_not_found"]);
    }
    expect((await approveAs(pid, m.sid, [mine.ref])).status).toBe(200);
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
    await env.LIBRARY.put(
      `u/${m.id}/${file.id}/v1/n/notes.json`,
      JSON.stringify({ v: 1, notes: [{ n: 2, text: "Say hello" }] }),
    );
    await listed(pid, m.sid);
    expect((await approveAs(pid, m.sid, [file.ref])).status).toBe(200);
    const notes = () => api<{ notes: string[] }>("/api/notes?item=i1", { auth: pid, vars: LIBRARY });
    const ok = await notes();
    expect(ok.body).toEqual({ notes: ["", "Say hello"] });
    expect(ok.headers.get("cache-control")).toBe("no-store");
    // A note on page 1e9 would make the answer's array that long: a notes file past the cap is read as none.
    const notesKey = `u/${m.id}/${file.id}/v1/n/notes.json`;
    await env.LIBRARY.put(notesKey, JSON.stringify({ v: 1, notes: [{ n: 1_000_000_000, text: "x" }] }));
    expect((await notes()).body).toEqual({ notes: [] });
    await env.LIBRARY.put(notesKey, JSON.stringify({ v: 1, notes: [{ n: 2, text: "Say hello" }] }));
    await d1("UPDATE library_file SET trashed_at = 1 WHERE id = ?", file.id);
    expect(codeOf(await notes())).toBe("file_not_found");
    await d1("UPDATE library_file SET trashed_at = NULL WHERE id = ?", file.id);
    expect((await notes()).status).toBe(200);
    await d1("DELETE FROM phone_session WHERE user_id = ?", m.id);
    expect(codeOf(await notes())).toBe("file_not_found");
  });
});
