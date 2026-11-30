// The acceptance test of every phase: the core handover on live and demo (pair by code, pick, list, approve, open, view,
// revoke, expiry), plus OPEN-01, RES-01, PAIR-12 (server half) and REL-14. Project `sockets`: real WebSockets, fake Date.
import { runDurableObjectAlarm, runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { afterEach, describe, expect, it, vi } from "vitest";
import { DEMO_IDS, DEMO_ITEMS } from "../src/shared/demo-catalog.ts";
import { userLibraryStub } from "../src/worker/stubs.ts";
import {
  api,
  approve,
  approveDemo,
  call,
  claim,
  d1,
  fetchLink,
  files,
  later,
  links,
  member,
  PROTOCOL_PREFIX,
  pair,
  phoneSocket,
  pick,
  problemOf,
  request,
  screen,
  screenObject,
  screenSocket,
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

const MINUTE = 60_000;

afterEach(() => {
  vi.useRealTimers();
});

describe("the demo and live round trips", () => {
  it("demo round trip: claim, list, approve, open, fetch, state open, screen End, link 410", async () => {
    const scr = await screen("demo");
    const sock = await screenSocket(scr.sid);
    // A phone holding a forged account cookie is ignored: the demo never reads it.
    const claimed = await claim(scr.code, "owner", { headers: { Cookie: "__Host-bloop_sid=forged" } });
    expect(claimed.status).toBe(200);
    expect(claimed.body).toMatchObject({ mode: "demo", needsAuth: false, dropMaxBytes: 26_214_400 });
    expect(claimed.body.match).toMatch(/^[0-9]{2}$/);
    const { pid } = claimed.body;
    await sock.stateWhere((v) => v.state === "claimed" && v.match === claimed.body.match);

    expect((await files(pid)).body.items.map((f) => f.id)).toEqual(DEMO_IDS);
    expect((await approve(pid, [DEMO_ITEMS.deck.id])).status).toBe(200);
    const open = await sock.waitFor((f) => f.t === "open");
    const protocol = (open.links as { protocol: string }).protocol;
    expect(protocol).toMatch(/^ms-powerpoint:ofv\|u\|http:\/\/localhost:8787\/f\/[A-Za-z0-9_-]{54}\/[^/]+\.pptx$/);
    const url = protocol.replace(PROTOCOL_PREFIX, "");
    expect(url.length).toBeLessThanOrEqual(200);
    expect(protocol.length).toBeLessThanOrEqual(256);
    // The link is never repeated in a state frame.
    expect(JSON.stringify(sock.frames.filter((f) => f.t === "state"))).not.toContain("/f/");

    sock.send({ t: "launched", mode: "protocol" });
    await sock.stateWhere((v) => v.state === "opening" && v.openMode === "protocol");
    const res = await fetchLink(url);
    expect(res.status).toBe(200);
    expect([...new Uint8Array(await res.arrayBuffer()).slice(0, 2)]).toEqual([0x50, 0x4b]);
    await sock.stateWhere((v) => v.state === "open");
    expect((await api<{ state: string }>("/api/pair/state", { auth: pid })).body.state).toBe("open");

    expect((await api("/api/screen/end", { body: {}, auth: scr.sid })).status).toBe(200);
    await sock.stateWhere((v) => v.state === "ended");
    const gone = await fetchLink(url);
    expect(gone.status).toBe(410);
    expect((await problemOf(gone)).code).toBe("link_revoked");
    sock.close();
  });

  it("PAIR-14 round trip: a live claim answers three choices and no match; the pick unlocks the list, approve opens", async () => {
    const scr = await screen("live");
    const sock = await screenSocket(scr.sid);
    const claimed = await claim(scr.code);
    expect(claimed.status).toBe(200);
    expect(claimed.body.match).toBeNull();
    const choices = claimed.body.choices as string[];
    expect(new Set(choices).size).toBe(3);
    const { pid } = claimed.body;
    const shown = (await sock.stateWhere((v) => v.state === "claimed")).view as { match: string; confirmed: boolean };
    expect(choices).toContain(shown.match);
    expect(shown.confirmed).toBe(false);
    const before = await api("/api/pair/state", { auth: pid });
    expect(before.body).toMatchObject({ match: null, choices, confirmed: false });
    expect((await files(pid)).body).toMatchObject({ code: "match_required" });

    const picked = await pick(pid);
    expect(picked.status).toBe(200);
    await sock.stateWhere((v) => v.confirmed === true);
    expect((await files(pid)).status).toBe(200);
    expect((await approve(pid, [DEMO_ITEMS.deck.id])).status).toBe(200);
    const url = urlOf((await sock.waitFor((f) => f.t === "open")).links as never);
    sock.send({ t: "launched", mode: "protocol" });
    await sock.stateWhere((v) => v.state === "opening");
    expect((await fetchLink(url)).status).toBe(200);
    expect((await api<{ state: string }>("/api/pair/state", { auth: pid })).body.state).toBe("open");
    sock.close();
  });

  it("OPEN-02 poll path: a screen with no socket polls its state, mints by POST /api/screen/link, and the fetch is 200", async () => {
    const scr = await screen("demo");
    const { pid } = await pair(scr.code);
    await files(pid);
    expect((await approve(pid, [DEMO_ITEMS.deck.id])).status).toBe(200);
    const minted = await links(scr.sid, "protocol");
    expect(minted.status).toBe(200);
    expect(minted.body.links.protocol).toMatch(/^ms-powerpoint:ofv\|u\|/);
    expect((await fetchLink(urlOf(minted.body.links))).status).toBe(200);
  });
});

describe("OPEN-01 link-life", () => {
  it("OPEN-01 revoke: after the phone ends the session every link is 410 link_revoked; a token never minted is 404", async () => {
    const { scr, screenSock, pid, url } = await approveDemo();
    screenSock.send({ t: "launched", mode: "protocol" });
    await screenSock.stateWhere((v) => v.state === "opening");
    const download = (await links(scr.sid, "download")).body.links.download as string;
    expect((await fetchLink(url)).status).toBe(200);

    expect((await api("/api/end", { body: {}, auth: pid })).status).toBe(200);
    // The answer alone cannot tell the ledger's revoke from the ended session having no file left; the record can.
    const records = await runInDurableObject(screenObject(scr.ref), (_, state) =>
      state.storage.kv.get<{ revoked: boolean }[]>("links"),
    );
    expect(records?.map((r) => r.revoked)).toEqual([true, true]);
    for (const gone of [url, download]) {
      const res = await fetchLink(gone);
      expect(res.status).toBe(410);
      expect((await problemOf(res)).code).toBe("link_revoked");
    }
    const ghost = await fetchLink(`http://localhost:8787/f/${scr.ref}${"d".repeat(32)}/x.pptx`);
    expect(ghost.status).toBe(404);
    expect((await problemOf(ghost)).code).toBe("link_unknown");
    screenSock.close();
  });

  it("OPEN-01 exhaustion: the 10th fetch is 200 and the 11th is 410 link_exhausted", async () => {
    const { screenSock, url } = await approveDemo();
    for (let i = 1; i <= 10; i++) expect((await fetchLink(url)).status, `fetch ${i}`).toBe(200);
    const eleventh = await fetchLink(url);
    expect(eleventh.status).toBe(410);
    expect((await problemOf(eleventh)).code).toBe("link_exhausted");
    expect(eleventh.headers.get("Cache-Control")).toBe("no-store");
    screenSock.close();
  });

  it("OPEN-01 windows: an unfetched link is 410 link_expired past 10 minutes, a fetched one past 2 minutes", async () => {
    const unfetched = await approveDemo();
    const fetched = await approveDemo();
    expect((await fetchLink(fetched.url)).status).toBe(200);

    later(119_000);
    expect((await fetchLink(fetched.url)).status).toBe(200);
    later(2000);
    const stale = await fetchLink(fetched.url);
    expect(stale.status).toBe(410);
    expect((await problemOf(stale)).code).toBe("link_expired");
    later(8 * MINUTE);
    const late = await fetchLink(unfetched.url);
    expect(late.status).toBe(410);
    expect((await problemOf(late)).code).toBe("link_expired");
    for (const a of [unfetched, fetched]) a.screenSock.close();
  });

  it("OPEN-01 ledger bounded: 12 sessions on one Screen leave one session of link records, and an earlier token is 404", {
    timeout: 60_000,
  }, async () => {
    const scr = await screen("demo");
    const sock = await screenSocket(scr.sid);
    const urls: string[] = [];
    let code = scr.code;
    // Each session costs about 150 ms (the Screen coalesces state frames on the real clock), so the count stays small.
    const SESSIONS = 12;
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
    const records = await runInDurableObject(screenObject(scr.ref), (_, state) =>
      state.storage.kv.get<{ revoked: boolean }[]>("links"),
    );
    expect(records).toHaveLength(1);
    expect(records?.[0]?.revoked).toBe(true);
    const first = await fetchLink(urls[0] as string);
    expect(first.status).toBe(404);
    expect((await problemOf(first)).code).toBe("link_unknown");
    const last = await fetchLink(urls[SESSIONS - 1] as string);
    expect(last.status).toBe(410);
    expect((await problemOf(last)).code).toBe("link_revoked");
    sock.close();
  });
});

describe("how a session ends", () => {
  it("RES-01 residue: the screen's own End answers Clear-Site-Data, revokes the links, and a later mint is 409", async () => {
    const { scr, screenSock, url } = await approveDemo();
    const ended = await api("/api/screen/end", { body: {}, auth: scr.sid });
    expect(ended.status).toBe(200);
    expect(ended.headers.get("Clear-Site-Data")).toBe('"storage"');
    expect((await fetchLink(url)).status).toBe(410);
    expect((await links(scr.sid, "download")).status).toBe(409);
    screenSock.close();
  });

  it("PAIR-12 server half: after End, Cancel, Start Over and a claim timeout the old pid is pairing_invalid on every phone route", async () => {
    const stale = async (pid: string) => {
      const state = await api("/api/pair/state", { auth: pid });
      const approved = await api("/api/approve", { body: { ids: [DEMO_ITEMS.deck.id] }, auth: pid });
      const control = await api("/api/control", {
        body: { item: DEMO_ITEMS.deck.id, page: 1, present: false, seq: 1 },
        auth: pid,
      });
      for (const res of [state, approved, control]) {
        expect(res.status).toBe(401);
        expect(res.body).toMatchObject({ code: "pairing_invalid" });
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
    const canceled = await screen("demo");
    const b = await pair(canceled.code);
    expect((await api("/api/cancel", { body: {}, auth: b.pid })).status).toBe(200);
    await stale(b.pid);

    const restarted = await screen("demo");
    const c = await pair(restarted.code);
    expect((await api("/api/screen/restart", { body: {}, auth: restarted.sid })).status).toBe(200);
    await stale(c.pid);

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
    for (const s of [sock, phone]) {
      const frame = await s.stateWhere((v) => v.state === "ended");
      expect((frame.view as { endReason: string }).endReason).toBe("auto");
    }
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
    expect(first.status).toBe(200);
    // The phone moved from the venue's Wi-Fi to mobile data; the same tab retries the lost answer.
    const again = await claim(scr.code, "owner", tab(TAB_A, "203.0.113.50"));
    expect(again.status).toBe(200);
    expect(again.body).toEqual(first.body);
    expect((await api("/api/pair/state", { auth: first.body.pid })).status).toBe(200);
    // Another tab behind the same address gets no answer of the first's.
    const other = await claim(scr.code, "owner", tab(TAB_B, "198.51.100.31"));
    expect(other.status).toBe(409);
    expect(other.body).toMatchObject({ code: "code_taken" });
  });

  it("REL-14 claim: an ended pairing never replays its pid, and the same key on the next code claims afresh", async () => {
    const scr = await screen("live", "198.51.100.40");
    const sock = await screenSocket(scr.sid);
    const first = await claim(scr.code, "owner", tab(TAB_A, "198.51.100.41"));
    expect(first.status).toBe(200);
    expect((await api("/api/cancel", { body: {}, auth: first.body.pid })).status).toBe(200);
    const replay = await claim(scr.code, "owner", tab(TAB_A, "198.51.100.41"));
    expect(replay.status).not.toBe(200);
    expect(replay.body.pid).toBeUndefined();
    const codeOf = (v: View) => v.code?.code as string | undefined;
    const next = await sock.stateWhere((v) => v.state === "waiting" && !!codeOf(v) && codeOf(v) !== scr.code);
    const nextCode = codeOf(next.view as View) as string;
    const fresh = await claim(nextCode, "owner", tab(TAB_A, "198.51.100.41"));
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

  it("SRC-02 a member pairs live, lists Up Next then the newest, approves three in their own order and each link serves its own file; the approved are stamped and queued for conversion", async () => {
    const { m, scr, pid } = await pairedMember();
    const [a, b, c] = [
      await libraryFile(m.id, { updated_at: 1000 }, "AAA"),
      await libraryFile(m.id, { updated_at: 3000 }, "BBB"),
      await libraryFile(m.id, { updated_at: 2000, selected_at: 100 }, "CCC"),
    ];
    await libraryFile(m.id, { updated_at: 9000, trashed_at: 1, purge_after: Date.now() + 1e9 });
    await libraryFile(m.id, { updated_at: 9000, status: "checking" });
    await libraryFile((await member()).id, { updated_at: 9000 });
    expect((await listed(pid, m.sid)).body.items.map((i) => i.id)).toEqual([c.ref, b.ref, a.ref]);

    const sock = await screenSocket(scr.sid);
    expect((await approveAs(pid, m.sid, [a.ref, c.ref, b.ref])).status).toBe(200);
    await sock.waitFor((f) => f.t === "open");
    sock.send({ t: "launched", mode: "protocol" });
    await sock.stateWhere((v) => v.state === "opening");
    const bodies = await Promise.all(
      [0, 1, 2].map(async (i) => (await fetchOnLibrary(await linkUrl(scr.sid, i, "download"))).text()),
    );
    expect(bodies).toEqual(["AAA", "CCC", "BBB"]);
    const stamped = await d1("SELECT id FROM library_file WHERE last_presented_at IS NOT NULL AND user_id = ?", m.id);
    expect(stamped).toHaveLength(3);
    const queued = await d1("SELECT file_id FROM derived WHERE file_id IN (?, ?, ?)", a.id, b.id, c.id);
    expect(queued).toHaveLength(3);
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

  it("SRC-02 the list is capped by config, and a session holds twelve items, no more", async () => {
    const { m, pid } = await pairedMember();
    const made = [];
    for (let i = 0; i < 13; i++) made.push(await libraryFile(m.id, { updated_at: 1000 + i }));
    const capped = await api<{ items: unknown[] }>("/api/files", {
      ...as(m.sid, { auth: pid }),
      vars: { ...LIBRARY, FILE_LIST_LIMIT: "2" },
    });
    expect(capped.body.items).toHaveLength(2);
    expect((await listed(pid, m.sid)).body.items).toHaveLength(13);
    const refs = made.map((f) => f.ref);
    expect((await approveAs(pid, m.sid, refs)).body).toMatchObject({ code: "bad_request" });
    expect((await approveAs(pid, m.sid, refs.slice(0, 12))).status).toBe(200);
  });
});

describe("a converted deck from the file origin", () => {
  const FILE_HOST = "https://files.example.test";
  const onHost = (url: string, headers: Record<string, string> = {}) =>
    call(new Request(url, { headers, redirect: "manual" }), LIBRARY);

  it("OPEN-08 the screen reads each stored asset from the file origin with a fixed type, sandbox and nosniff, no cookie, and notes.json is not one", async () => {
    const { bundle } = await presentedDeck(["", "Say hello"]);
    expect(bundle.startsWith(`${FILE_HOST}/b/`)).toBe(true);
    expect(bundle.endsWith("/")).toBe(true);
    for (const [name, type] of [
      ["t.webp", "image/webp"],
      ["slides.json", "application/json"],
      ["doc.pdf", "application/pdf"],
      ["s/1/480.webp", "image/webp"],
      ["s/480.pack", "application/octet-stream"],
    ] as const) {
      const res = await onHost(`${bundle}${name}`);
      expect(res.status, name).toBe(200);
      expect(new TextDecoder().decode(await res.arrayBuffer())).toBe(bundleBodies(2)[name] ?? HOSTILE);
      expect(res.headers.get("content-type"), name).toBe(type);
      expect(res.headers.get("x-content-type-options")).toBe("nosniff");
      expect(res.headers.get("content-security-policy")).toContain("sandbox");
      expect(res.headers.get("cross-origin-resource-policy")).toBe("cross-origin");
      expect(res.headers.get("access-control-allow-origin")).toBe("http://localhost:8787");
      expect(res.headers.get("set-cookie")).toBeNull();
    }
    const range = await onHost(`${bundle}s/480.pack`, { Range: "bytes=2-9" });
    expect(range.status).toBe(206);
    expect(range.headers.get("content-range")).toBe(`bytes 2-9/${HOSTILE.length}`);
    expect(new TextDecoder().decode(await range.arrayBuffer())).toBe(HOSTILE.slice(2, 10));
    for (const name of ["notes.json", "m/0.mp4", "nope.webp", "../t.webp", ""]) {
      expect((await onHost(`${bundle}${name}`)).status, name).toBe(404);
    }
    const token = bundle.split("/b/")[1] ?? "";
    expect((await onHost(`${FILE_HOST}/f/${token}`)).status).toBe(404);
  });

  it("OPEN-08 a member's preview token reads the bundle's page images from the file origin, and the app's own origin serves none", async () => {
    const { m, file } = await presentedDeck();
    const minted = await api<{ base: string }>(
      `/api/library/${file.id}/preview`,
      as(m.sid, { body: { asset: "bundle" } }),
    );
    expect(minted.status, JSON.stringify(minted.body)).toBe(200);
    expect(minted.body.base.startsWith(`${FILE_HOST}/p/`)).toBe(true);
    for (const name of ["t.webp", "s/1/480.webp"]) {
      const res = await onHost(`${minted.body.base}/${name}`);
      expect(res.status, name).toBe(200);
      expect(res.headers.get("content-type")).toBe("image/webp");
      expect(res.headers.get("content-security-policy")).toContain("sandbox");
    }
    expect((await onHost(`${minted.body.base.replace(FILE_HOST, "http://localhost:8787")}/t.webp`)).status).toBe(404);
  });

  it("NOTES-01 the phone reads a converted deck's notes from /api/notes, and the bundle never carries them", async () => {
    const { pid } = await presentedDeck(["", "Say hello"]);
    const notes = await api("/api/notes?item=i1", { auth: pid, vars: LIBRARY });
    expect(notes.body).toEqual({ notes: ["", "Say hello"] });
  });

  it("the phone reads each page of an approved converted deck from /api/notes/slide, cut from the 480 pack", async () => {
    const { pid } = await presentedDeck();
    const page = (n: number) => api(`/api/notes/slide?item=i1&page=${n}`, { auth: pid, vars: LIBRARY });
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
    expect((await page(3)).body).toMatchObject({ code: "file_not_found" });
  });

  it.each([
    ["an item the session never approved", "i9", 1],
    ["a page past the deck", "i1", 3],
    ["page zero", "i1", 0],
  ])("a slide of %s is a 404 or a bad request, never bytes", async (_name, item, page) => {
    const { pid } = await presentedDeck();
    const res = await api(`/api/notes/slide?item=${item}&page=${page}`, { auth: pid, vars: LIBRARY });
    expect([400, 404]).toContain(res.status);
  });

  it("a slide before any approve, and a slide asked by a guest phone, is a 404", async () => {
    const { pid } = await pairedMember();
    expect((await api("/api/notes/slide?item=i1&page=1", { auth: pid, vars: LIBRARY })).status).toBe(404);
    const guest = await claim((await screen("live")).code, "guest");
    expect((await api("/api/notes/slide?item=i1&page=1", { auth: guest.body.pid, vars: LIBRARY })).status).toBe(404);
  });

  it("PAIR-13 REL-13 the confirmed owner's phone commands a converted deck within its pages, the screen cannot, and an equal seq changes nothing", async () => {
    const { scr, pid } = await presentedDeck();
    const cmd = (page: number, seq: number) => ({ item: "i1", page, present: false, seq });
    const state = async () =>
      (await api<{ shown: { page: number } }>("/api/screen/state", { auth: scr.sid })).body.shown;
    expect((await api("/api/control", { body: cmd(2, 5), auth: pid })).status).toBe(200);
    expect(await state()).toEqual({ item: "i1", page: 2, present: false });
    expect((await api("/api/control", { body: cmd(3, 6), auth: pid })).body).toMatchObject({ code: "bad_request" });
    expect((await api("/api/control", { body: cmd(1, 7), auth: scr.sid })).body).toMatchObject({
      code: "pairing_invalid",
    });
    expect((await api("/api/screen/shown", { body: cmd(1, 8), auth: scr.sid })).status).toBe(200);
    expect(await state()).toEqual({ item: "i1", page: 1, present: false });
    await api("/api/screen/shown", { body: cmd(2, 8), auth: scr.sid });
    expect(await state()).toEqual({ item: "i1", page: 1, present: false });
    await api("/api/screen/shown", { body: cmd(2, 9), auth: scr.sid });
    expect(await state()).toEqual({ item: "i1", page: 2, present: false });
  });

  it("an approve before the conversion lists the screen, asks no bundle until the file is converted, and the push then opens it", async () => {
    const { m, scr, pid } = await pairedMember();
    const file = await libraryFile(m.id);
    await listed(pid, m.sid);
    expect((await approveAs(pid, m.sid, [file.ref])).status).toBe(200);
    const bundle = () =>
      api<{ links: { bundle?: string } }>("/api/screen/link", { body: { purpose: "bundle", item: 0 }, auth: scr.sid });
    expect((await bundle()).body).toMatchObject({ code: "wrong_state" });
    const screens = await api<{ screens: { fileIds: string[]; label: string }[] }>("/api/me/screens", as(m.sid));
    expect(screens.body.screens).toMatchObject([{ fileIds: [file.id], label: "a screen" }]);

    await converted(m.id, file);
    await userLibraryStub(env, m.id).derivedReady(file.id, 1);
    const view = await api<{ items: { derived: { pages: number } | null }[] }>("/api/screen/state", {
      auth: scr.sid,
    });
    expect(view.body.items[0]?.derived).toMatchObject({ pages: 2 });
    expect((await bundle()).status).toBe(200);
  });

  it.each([
    ["the phone ends the session", (m: { sid: string }, pid: string) => api("/api/end", { body: {}, auth: pid })],
    ["the member signs out", (m: { sid: string }) => api("/api/me/signout", as(m.sid, { body: {} }))],
  ])("LIB-04 OPEN-01 %s: the bundle link is revoked", async (_name, end) => {
    const { m, pid, bundle } = await presentedDeck();
    expect((await onHost(`${bundle}t.webp`)).status).toBe(200);
    expect((await end(m, pid)).status).toBe(200);
    expect((await onHost(`${bundle}t.webp`)).status).toBe(410);
  });

  it("a bundle token opens only /b/, a protocol token never does, and any number of bundle mints leaves the item's other links", async () => {
    const { scr, bundle } = await presentedDeck();
    for (let i = 0; i < 8; i++) {
      const again = await api("/api/screen/link", { body: { purpose: "bundle", item: 0 }, auth: scr.sid });
      expect(again.status, String(i)).toBe(200);
    }
    const protocol = await linkUrl(scr.sid, 0);
    const token = protocol.split("/f/")[1]?.split("/")[0] ?? "";
    expect((await onHost(`${FILE_HOST}/b/${token}/t.webp`)).status).toBe(404);
    expect((await onHost(`${FILE_HOST}/f/${bundle.split("/b/")[1]}`)).status).toBe(404);
  });
});
