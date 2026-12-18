// The acceptance test of every phase: the core handover on live and demo (pair by code, pick, list, approve, open, view,
// revoke, expiry), plus OPEN-01, RES-01, PAIR-12 (server half) and REL-14. Project `sockets`: real WebSockets, fake Date.
import { runDurableObjectAlarm, runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { afterEach, describe, expect, it, vi } from "vitest";
import { DEMO_ITEMS } from "../src/shared/demo-catalog.ts";
import { LinkLedger } from "../src/worker/do/ledger.ts";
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
  openSocket,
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
  it("RES-01 demo round trip: claim, list, approve, open, fetch, state open; the screen's End answers Clear-Site-Data, the link and a later mint are 410 link_revoked", async () => {
    const scr = await screen("demo");
    const sock = await screenSocket(scr.sid);
    // A phone holding a forged account cookie is ignored: the demo never reads it.
    const claimed = await claim(scr.code, "owner", { headers: { Cookie: "__Host-bloop_sid=forged" } });
    expect(claimed.body).toMatchObject({ mode: "demo", needsAuth: false, dropMaxBytes: 26_214_400 });
    expect(claimed.body.match).toMatch(/^[0-9]{2}$/);
    const { pid } = claimed.body;
    await sock.stateWhere((v) => v.state === "claimed" && v.match === claimed.body.match);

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

  it("OPEN-01 exhaustion: the 10th fetch is 200 and the 11th is 410 link_exhausted", async () => {
    const { screenSock, url } = await approveDemo();
    for (let i = 1; i <= 10; i++) expect((await fetchLink(url)).status, `fetch ${i}`).toBe(200);
    const eleventh = await fetchLink(url);
    expect(eleventh.headers.get("Cache-Control")).toBe("no-store");
    expect([eleventh.status, (await problemOf(eleventh)).code]).toEqual([410, "link_exhausted"]);
    screenSock.close();
  });

  it("OPEN-01 windows: an unfetched link is 410 link_expired past 10 minutes, a fetched one past 2 minutes", async () => {
    const unfetched = await approveDemo();
    const fetched = await approveDemo();
    expect((await fetchLink(fetched.url)).status).toBe(200);
    later(119_000);
    expect((await fetchLink(fetched.url)).status).toBe(200);
    later(2000);
    expect(await refusal(fetched.url)).toEqual([410, "link_expired"]);
    later(8 * MINUTE);
    expect(await refusal(unfetched.url)).toEqual([410, "link_expired"]);
    for (const a of [unfetched, fetched]) a.screenSock.close();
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

  it.each([
    ["the phone ends the session", (_m: { sid: string }, pid: string) => api("/api/end", { body: {}, auth: pid })],
    ["the member signs out", (m: { sid: string }) => api("/api/me/signout", as(m.sid, { body: {} }))],
  ])("LIB-04 OPEN-01 %s: the bundle link is revoked", async (_name, end) => {
    const { m, pid, bundle } = await presentedDeck();
    expect((await onHost(`${bundle}t.webp`)).status).toBe(200);
    expect((await end(m, pid)).status).toBe(200);
    expect((await onHost(`${bundle}t.webp`)).status).toBe(410);
  });
});
