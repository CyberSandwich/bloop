// Add a File over HTTP: a phone stages files by multipart under /api/stage, the owner's phone approves them (listed and
// staged together), a guest's screen tap approves its own, and every end of a session purges them. Each case names the
// break that must turn it red.
import { runInDurableObject } from "cloudflare:test";
import { env, exports } from "cloudflare:workers";
import { describe, expect, it, vi } from "vitest";
import { dbOf } from "../src/worker/auth/db.ts";
import { convertDepsFor } from "../src/worker/convert/deps.ts";
import type { ConvertDeps } from "../src/worker/convert/deps-types.ts";
import { notifierFor } from "../src/worker/convert/notify.ts";
import { sweepConversions } from "../src/worker/convert/sweep.ts";
import { addFile } from "../src/worker/library/add.ts";
import { originalKey } from "../src/worker/library/purge.ts";
import { spendFor } from "../src/worker/spend/guard.ts";
import { screenStub, userLibraryStub } from "../src/worker/stubs.ts";
import {
  api,
  call,
  claim,
  d1,
  hex,
  links,
  member,
  ORIGIN,
  pair,
  r2Has,
  screen,
  screenObject,
  screenSocket,
  stagePut,
  withConvertOn,
} from "./harness.ts";
import { as, libraryFile, listed, pairedMember } from "./library-live.ts";
import { validDeck, validDocx, validJpeg, validPdf } from "./zip-builder.ts";

/**
 * The create alone, the upload left open. Under changed Worker vars the request goes straight to the Worker, which
 * gives it no Content-Length of its own.
 */
const createStage = async (pid: string, name: string, bytes: number, seed: string, o: CreateOptions = {}) => {
  const body = JSON.stringify({ name, bytes, fingerprint: await hex(seed), ...o.extra });
  const sized = o.vars
    ? { vars: o.vars, headers: { "Content-Length": String(new TextEncoder().encode(body).length) } }
    : {};
  return api<{ uploadId: string; fileId: string; code?: string }>("/api/stage", { body, auth: pid, ...sized });
};
type CreateOptions = { extra?: object; vars?: Record<string, string> };
/** One file staged to the ready state. */
async function stage(pid: string, name = "a.pdf", bytes: Uint8Array = validPdf()) {
  const done = await stagePut(pid, bytes, { name });
  expect([done.status, done.body.state], JSON.stringify(done.body)).toEqual([200, "ready"]);
  return { fileId: done.fileId as string, uploadId: done.uploadId as string };
}
const view = async (pid: string) =>
  (await api<{ staged: { id: string }[]; state: string }>("/api/pair/state", { auth: pid })).body;
const guestRows = (id: string) => d1("SELECT * FROM guest_item WHERE id = ?", id);
/** A guest phone on a live screen, or a signed-out owner phone on a demo screen (which claims as owner with no account). */
const live = async (kind: "demo-owner" | "guest") => {
  const scr = await screen(kind === "demo-owner" ? "demo" : "live");
  const sock = await screenSocket(scr.sid);
  const { pid } = await pair(scr.code, kind === "demo-owner" ? "owner" : "guest");
  return { scr, sock, pid };
};
/** A sweep whose Converter answers `result`, so a restart leaves no live run to hold a pool slot for later cases. */
const sweepGuests = (result: "queued" | "busy") =>
  withConvertOn(() =>
    sweepConversions({
      ...convertDepsFor(env),
      converter: () => ({ enqueue: async () => result }),
    } as unknown as ConvertDeps),
  );
type Live = Awaited<ReturnType<typeof live>>;
/** The guest screen's daily conversion cap spent, so its next deck is stopped. */
const spentGuestDay = async (scr: Live["scr"]) => {
  const scope = await runInDurableObject(
    screenObject(scr.ref),
    (_, s) => s.storage.kv.get<string>("screenIp") ?? scr.ref,
  );
  for (let i = 0; i < 10; i++) await convertDepsFor(env).spend.take("convert_guest", 1, scope);
};
/** A deck staged and opened on its screen under conversion, once its derived row exists. */
const openedDeck = (pid: string, sock: Live["sock"]) =>
  withConvertOn(async () => {
    const staged = await stage(pid, "d.pptx", validDeck());
    sock.send({ t: "open.click" });
    await sock.waitFor((f) => f.t === "open");
    await vi.waitFor(async () =>
      expect(await d1("SELECT 1 FROM derived WHERE file_id = ?", staged.fileId)).toHaveLength(1),
    );
    return staged;
  });
/** Why the screen's first item is held, if it is. */
const heldOn = async (scr: Live["scr"]) =>
  (await api<{ items: { held?: string }[] }>("/api/screen/state", { auth: scr.sid })).body.items[0]?.held;
/** A signed-in member's phone paired as owner on a live screen, on the library source. */
const memberOwner = async () => {
  const paired = await pairedMember();
  return { ...paired, sock: await screenSocket(paired.scr.sid) };
};
/**
 * One file staged by a phone that also carries the member's cookie, as a browser does. `complete` sends the finish
 * again, as a client does after a lost answer. Under changed vars the Worker gives a JSON call no Content-Length.
 */
async function stageAs(pid: string, sid: string, bytes: Uint8Array = validPdf(), name = "a.pdf", fingerprint?: string) {
  const json = (body: object) => {
    const text = JSON.stringify(body);
    return as(sid, {
      body: text,
      auth: pid,
      headers: { "Content-Length": String(new TextEncoder().encode(text).length) },
    });
  };
  const made = await api<{ uploadId: string; fileId: string }>(
    "/api/stage",
    json({ name, bytes: bytes.length, fingerprint: fingerprint ?? (await hex(`${pid}${name}`)) }),
  );
  const { uploadId, fileId } = made.body;
  const part = await exports.default.fetch(
    new Request(`${ORIGIN}/api/stage/${uploadId}/parts/1`, {
      method: "PUT",
      headers: { Origin: ORIGIN, Authorization: `Bearer ${pid}`, "Content-Type": "application/octet-stream" },
      body: bytes,
    }),
  );
  expect(part.status).toBe(200);
  const complete = () => api<{ state: string; library?: string }>(`/api/stage/${uploadId}/complete`, json({}));
  const done = await complete();
  return { ...done, fileId, complete };
}
const approveStaged = (pid: string, sid: string, ids: string[], staged: string[], ip?: string) =>
  api("/api/approve", as(sid, { body: { ids, staged }, auth: pid, ...(ip ? { ip } : {}) }));

describe("Add a File", () => {
  it("DROP-05 a session's staged bytes stop at the session cap, and the refusal leaves nothing behind", async () => {
    const { pid } = await live("guest");
    const bytes = validPdf();
    const vars = { GUEST_SESSION_MAX_BYTES: String(bytes.length * 2 + 1) };
    const sent = (n: number) => createStage(pid, `c${n}.pdf`, bytes.length, `cap-${pid}-${n}`, { vars });
    const [a, b] = [await sent(1), await sent(2)];
    expect([a.status, b.status], JSON.stringify([a.body, b.body])).toEqual([201, 201]);
    const third = await sent(3);
    expect([third.status, third.body.code]).toEqual([409, "session_full"]);
    expect((await view(pid)).staged).toHaveLength(2);
  });

  it("DROP-05 twelve files and no more per session", async () => {
    const { pid } = await live("guest");
    for (let i = 0; i < 12; i++) await stage(pid, `n${i}.pdf`, new TextEncoder().encode(`%PDF-1.4\n%${i}\n%%EOF\n`));
    const extra = await createStage(pid, "n12.pdf", 20, `n12-${pid}`);
    expect([extra.status, extra.body.code]).toEqual([409, "session_full"]);
  });

  // Break: selfApproves ignores the pairing's kind or its confirmed match.
  it("DROP-06 a guest phone cannot approve its own staged ids; the screen's tap approves the ready ones", async () => {
    const { pid, sock, scr } = await live("guest");
    const one = await stage(pid);
    const own = await api("/api/approve", { body: { ids: [], staged: [one.fileId] }, auth: pid });
    expect([own.status, own.body.code]).toEqual([409, "wrong_state"]);
    // The Screen object refuses on its own, whatever the route let through.
    const direct = await screenObject(scr.ref).approve(pid, [], null, undefined, [one.fileId]);
    expect(direct).toEqual({ ok: false, error: "wrong_state" });
    expect((await view(pid)).state).toBe("claimed");
    sock.send({ t: "open.click" });
    expect((await sock.waitFor((f) => f.t === "open")).t).toBe("open");
    expect((await view(pid)).staged).toEqual([]);
  });

  it("DROP-06 an owner whose match is not confirmed cannot approve staged ids, at the Screen object", async () => {
    const m = await member();
    const scr = await screen("live");
    const { pid } = (await claim(scr.code, "owner", as(m.sid))).body;
    const direct = await screenObject(scr.ref).approve(pid, [], m.id, undefined, ["any"]);
    expect(direct).toEqual({ ok: false, error: "wrong_state" });
  });

  // Break: the approve leaves the staged ids out, or the approved set loses a staged file.
  it("DROP-06 a confirmed owner on a demo screen, signed out, adds an image and a PDF and approves them with no tap", async () => {
    const { pid, sock } = await live("demo-owner");
    const photo = await stage(pid, "Site Photo.jpg", validJpeg());
    const pdf = await stage(pid);
    const ok = await api("/api/approve", { body: { ids: [], staged: [photo.fileId, pdf.fileId] }, auth: pid });
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
    expect((await sock.waitFor((f) => f.t === "open")).t).toBe("open");
    const after = (await api<{ items: { name: string }[] }>("/api/pair/state", { auth: pid })).body;
    expect(after.items.map((i) => i.name).sort()).toEqual(["Site Photo.jpg", "a.pdf"]);
  });

  // Break: the screen tap approves a deck and never starts its conversion.
  it("CONV a deck approved by the screen's tap starts its conversion", async () => {
    const { pid, sock } = await live("guest");
    const deck = await withConvertOn(() => stage(pid, "d.pptx", validDeck()));
    sock.send({ t: "open.click" });
    await sock.waitFor((f) => f.t === "open");
    await vi.waitFor(async () =>
      expect(await d1("SELECT owner_kind FROM derived WHERE file_id = ?", deck.fileId)).toEqual([
        { owner_kind: "guest" },
      ]),
    );
  });

  // Break: a deck a daily cap stopped is never told to the screen, which reads "Preparing" for the whole session.
  it("CONV a guest deck the daily cap stopped is held on the screen, and preparing again once its retry starts", async () => {
    const { pid, sock, scr } = await live("guest");
    await spentGuestDay(scr);
    const deck = await openedDeck(pid, sock);
    await vi.waitFor(async () => expect(await heldOn(scr)).toBe("day"));
    expect(await d1("SELECT error FROM derived WHERE file_id = ?", deck.fileId)).toEqual([{ error: "daily_limit" }]);
    // Break: the sweep restarts the deck and tells the screen nothing, so it keeps saying "Can't be prepared today".
    await d1(
      "UPDATE derived SET error = 'busy', updated_at = 1, guest_scope = 'ip-fresh' WHERE file_id = ?",
      deck.fileId,
    );
    expect((await sweepGuests("queued")).retried).toBe(1);
    await vi.waitFor(async () => expect(await heldOn(scr)).toBeUndefined());
  });

  // Break: a guest scope's busy backlog has no bound per sweep, so one IP's decks fill it and another's wait.
  it("CONV one guest scope's busy backlog takes 5 rows of a sweep, so another scope's stopped deck still converts", async () => {
    const { pid, scr } = await live("guest");
    const ids: string[] = [];
    for (let i = 0; i < 8; i++) {
      const bytes = new TextEncoder().encode(`%PDF-1.4\n%b${i}\n%%EOF\n`);
      ids.push((await stage(pid, `b${i}.pdf`, bytes)).fileId);
    }
    for (const [i, id] of ids.entries()) {
      await d1(
        `INSERT INTO derived (file_id, version, owner_kind, status, error, attempts, run_id, created_at, updated_at, guest_screen, guest_scope)
         VALUES (?, 1, 'guest', 'skipped', 'busy', 0, 'old-run', ?, 1, ?, ?)`,
        id,
        i + 1,
        scr.ref,
        i < 7 ? "ip-crowded" : "ip-quiet",
      );
    }
    await sweepGuests("busy");
    const stopped = await d1(
      "SELECT file_id FROM derived WHERE updated_at = 1 AND file_id IN (?, ?, ?, ?, ?, ?, ?, ?)",
      ...ids,
    );
    // Still stopped: the crowded scope's 6th and 7th; the quiet scope's deck (8th) was retried.
    expect(stopped.map((r) => r.file_id).sort()).toEqual(ids.slice(5, 7).sort());
  });

  // Break: the sweep retries library rows only, or restarts a guest file on its IP's meter: a signed-in owner's busy deck
  // would stay stopped, or start although its account's day is spent.
  it("CONV a busy signed-in owner's staged deck is retried by the sweep and metered on the account", async () => {
    const { pid, m, scr } = await memberOwner();
    const deck = await stage(pid, "d.pptx", validDeck());
    await d1(
      `INSERT INTO derived (file_id, version, owner_kind, status, error, attempts, run_id, created_at, updated_at, guest_screen, guest_scope, guest_user)
       VALUES (?, 1, 'guest', 'skipped', 'busy', 0, 'old-run', 1, 1, ?, 'ip-hash-x', ?)`,
      deck.fileId,
      scr.ref,
      m.id,
    );
    await convertDepsFor(env).spend.take("convert_user", 20, m.id);
    expect((await sweepConversions(convertDepsFor(env))).retried).toBe(0);
    expect(await d1("SELECT error FROM derived WHERE file_id = ?", deck.fileId)).toEqual([{ error: "daily_limit" }]);
  });

  // Break: the sweep fails a guest run whose Converter record is gone and tells nobody, so the file reads "Preparing".
  it("CONV a guest run the sweep finds lost is told to its screen", async () => {
    const { pid, sock, scr } = await live("guest");
    await spentGuestDay(scr);
    const deck = await openedDeck(pid, sock);
    await d1(
      "UPDATE derived SET status = 'running', error = NULL, run_id = 'gone', updated_at = 1, guest_screen = ? WHERE file_id = ?",
      scr.ref,
      deck.fileId,
    );
    expect((await sweepConversions(convertDepsFor(env))).lost).toBe(1);
    await vi.waitFor(async () => expect(await heldOn(scr)).toBe("failed"));
  });

  // Break: the notifier skips a guest target, or sends the screen a ref other than the item's stored key, or does not
  // check the row is done and the item is live.
  it("CONV DROP-18 a guest deck's finish reaches only its own screen as ready, and a deleted item, an unfinished run or another screen's job changes nothing", async () => {
    const { pid, sock, scr } = await live("guest");
    const deck = await withConvertOn(() => stage(pid, "d.pptx", validDeck()));
    sock.send({ t: "open.click" });
    await sock.waitFor((f) => f.t === "open");
    await vi.waitFor(async () =>
      expect(await d1("SELECT count(*) AS n FROM derived WHERE file_id = ?", deck.fileId)).toEqual([{ n: 1 }]),
    );
    const other = await live("guest");
    const notify = notifierFor((id) => userLibraryStub(env, id), {
      db: dbOf(env.DB),
      screen: (ref) => screenStub(env, ref),
    });
    const items = async (sid: string) =>
      (await api<{ items: { derived?: { pages: number } }[] }>("/api/screen/state", { auth: sid })).body.items;
    const finish = (ref: string) => notify.terminal({ kind: "guest", screenRef: ref }, deck.fileId, 1, "done", null);
    const done = (pages: number) =>
      d1(
        `UPDATE derived SET status = 'done', pages = ?1, has_notes = 0, has_motion = 0, fonts_missing = '[]', outputs = ?2
         WHERE file_id = ?3`,
        pages,
        JSON.stringify({
          v: 1,
          groups: { slides: true, pdf: true, notes: false, media: false, image: false },
          total: pages,
          rendered: pages,
          files: [],
          packs: {},
        }),
        deck.fileId,
      );
    await d1("UPDATE derived SET status = 'running' WHERE file_id = ?", deck.fileId);
    await finish(scr.ref);
    expect((await items(scr.sid))[0]?.derived ?? null, "a run that is not done").toBeNull();

    await done(3);
    await finish(other.scr.ref);
    expect((await items(scr.sid))[0]?.derived ?? null, "another screen's job").toBeNull();
    await d1("UPDATE guest_item SET deleted_at = 1 WHERE id = ?", deck.fileId);
    await finish(scr.ref);
    expect((await items(scr.sid))[0]?.derived ?? null, "a deleted item").toBeNull();

    await d1("UPDATE guest_item SET deleted_at = NULL WHERE id = ?", deck.fileId);
    await finish(scr.ref);
    expect((await items(scr.sid))[0]?.derived).toMatchObject({ pages: 3 });
  });

  // Break: the create takes a guest's deck whatever the convert switch says.
  it("a guest's deck is refused at create with its reason while conversion is not open to guests, and leaves no row", async () => {
    const { pid } = await live("guest");
    const refused = await createStage(pid, "d.pptx", validDeck().length, `deck-${pid}`);
    expect([refused.status, refused.body.code]).toEqual([415, "file_type_refused"]);
    expect((await view(pid)).staged).toEqual([]);
    const demo = await live("demo-owner");
    const signedOut = await createStage(demo.pid, "d.pptx", validDeck().length, `deck-${demo.pid}`);
    expect([signedOut.status, signedOut.body.code], "a signed-out owner is no account").toEqual([
      415,
      "file_type_refused",
    ]);
    const member = await memberOwner();
    const made = await createStage(member.pid, "d.pptx", validDeck().length, `deck-${member.pid}`);
    expect(made.status, "a signed-in owner's deck converts under account_only").toBe(201);
  });

  // Break: the stage route reads a shorter extension list than the library's format table.
  it.each([
    ["memo.docx", 201, undefined],
    ["sheet.xlsx", 201, undefined],
    ["run.exe", 415, "bad_type"],
    ["Talk.pptm", 415, "bad_type"],
  ])("an owner's phone adds %s: %i %s", async (name, status, code) => {
    const { pid } = await memberOwner();
    const made = await createStage(pid, name, 20, `type-${pid}`);
    expect([made.status, made.body.code]).toEqual([status, code]);
  });

  // Break: a repeated approve writes a second derived row; or the owner's file, which the create admits under the
  // default switch (account_only), is refused at start or in the run and never reaches the screen as converted.
  // A staged Word file is shown as slides, so it starts like a deck: no run left it "Preparing" with no derived row.
  it.each([
    ["d.pptx", validDeck()],
    ["memo.docx", validDocx()],
  ])(
    "CONV an owner's staged %s converts under the default switch; a repeated approve leaves one derived row",
    async (name, bytes) => {
      const { pid, m, scr } = await memberOwner();
      const deck = await stage(pid, name, bytes);
      // Its own address: the daily cap case above spent the shared one's guest takes.
      for (let i = 0; i < 2; i++) {
        expect((await approveStaged(pid, m.sid, [], [deck.fileId], "203.0.113.7")).status).toBe(200);
      }
      await vi.waitFor(
        async () => {
          const items = (await api<{ items: { derived?: object }[] }>("/api/screen/state", { auth: scr.sid })).body
            .items;
          expect(items[0]?.derived).toBeTruthy();
        },
        { timeout: 4000, interval: 500 },
      );
      expect(await d1("SELECT count(*) AS n FROM derived WHERE file_id = ?", deck.fileId)).toEqual([{ n: 1 }]);
      // Break: /b/ served library files only, so the screen's reads of a staged deck's pages were 404s and it drew the card.
      const link = await links(scr.sid, "bundle", 0);
      const read = await call(new Request(`${link.body.links.bundle}slides.json`));
      expect([read.status, read.headers.get("content-type")]).toEqual([200, "application/json"]);
    },
  );

  it("DROP-17 nothing staged reaches the screen: its view holds a count of ready files and no name, id or type", async () => {
    const { pid, sock, scr } = await live("guest");
    const one = await stage(pid, "secret-name.pdf");
    const poll = await api<Record<string, unknown>>("/api/screen/state", { auth: scr.sid });
    expect(poll.body.stagedCount).toBe(1);
    const text = `${JSON.stringify(poll.body)}${JSON.stringify(sock.frames)}`;
    for (const secret of ["secret-name", one.fileId, one.uploadId, "g/"]) expect(text, secret).not.toContain(secret);
  });

  it("DROP-18 a client-made thumbnail is refused at create, and the phone's staged view holds only the named keys", async () => {
    const { pid } = await live("guest");
    const extra = { thumbnail: "data:image/png;base64,AAAA" };
    const made = await createStage(pid, "t.pdf", validPdf().length, `thumb-${pid}`, { extra });
    expect([made.status, made.body.code]).toEqual([400, "bad_request"]);
    await stage(pid);
    expect(Object.keys((await view(pid)).staged[0] as object).sort()).toEqual(["id", "name", "ready", "size", "type"]);
  });

  it("DROP-06 D10 a member owner's phone approves listed and staged files together with no tap, and an uploading file is wrong_state", async () => {
    const { pid, m, sock } = await memberOwner();
    // Files sort by name and the first launches. A live library deck mints no protocol link, so a random name that
    // sorted before "a.pdf" left the session with no `open` frame. "z" keeps the staged PDF first.
    const file = await libraryFile(m.id, { name: "z-deck.pptx" });
    const items = (await listed(pid, m.sid)).body.items;
    expect(items.map((i) => i.name)).toContain(file.name);
    const ready = await stage(pid);
    const pending = await createStage(pid, "p.pdf", validPdf().length, `pending-${pid}`);
    expect(pending.status).toBe(201);
    const early = await approveStaged(pid, m.sid, [], [pending.body.fileId]);
    expect([early.status, early.body.code]).toEqual([409, "wrong_state"]);
    const listedId = items.find((i) => i.name === file.name)?.id as string;
    const ok = await approveStaged(pid, m.sid, [listedId], [ready.fileId]);
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
    await sock.waitFor((f) => f.t === "open");
  });

  // Break: DELETE answers only to an upload id, so a row removed from the phone's view stays on the server.
  it("DROP-07 Cancel by upload id or by the staged row's file id, and an unchecked file at approve, purge the row and the bytes", async () => {
    const { pid, m } = await memberOwner();
    const [keep, unchecked, cancelled, removed] = [
      await stage(pid, "k.pdf"),
      await stage(pid, "u.pdf"),
      await stage(pid, "c.pdf"),
      await stage(pid, "r.pdf"),
    ];
    const keys = new Map<string, string>();
    for (const f of [keep, unchecked, cancelled, removed]) {
      keys.set(f.fileId, String((await guestRows(f.fileId))[0]?.r2_key));
    }
    /** Whether the row is marked deleted and whether its bytes are still stored. */
    const left = async (id: string) => [
      (await guestRows(id))[0]?.deleted_at !== null,
      await r2Has("GUEST_FILES", keys.get(id) as string),
    ];
    for (const [f, id] of [
      [cancelled, cancelled.uploadId],
      [removed, removed.fileId],
    ] as const) {
      expect((await api(`/api/stage/${id}`, { method: "DELETE", auth: pid })).status).toBe(204);
      expect(await left(f.fileId)).toEqual([true, false]);
    }
    expect((await view(pid)).staged.map((s) => s.id)).not.toContain(removed.fileId);
    expect((await approveStaged(pid, m.sid, [], [keep.fileId])).status).toBe(200);
    expect(await left(unchecked.fileId)).toEqual([true, false]);
    expect(await left(keep.fileId)).toEqual([false, true]);
  });

  it("DROP-07 the end of a session purges its staged files from both tables and clears the pairing's rows (RES-03)", async () => {
    const { pid, scr } = await live("guest");
    const done = await stage(pid);
    const inFlight = await createStage(pid, "f.pdf", 20, `flight-${pid}`);
    const key = String((await guestRows(done.fileId))[0]?.r2_key);
    expect((await api("/api/screen/end", { body: {}, auth: scr.sid })).status).toBeLessThan(300);
    for (const id of [done.fileId, inFlight.body.fileId])
      expect((await guestRows(id))[0]?.deleted_at, id).not.toBeNull();
    expect(await r2Has("GUEST_FILES", key)).toBe(false);
    const machine = await runInDurableObject(screenObject(scr.ref), (_i, state) => state.storage.get("machine"));
    expect(JSON.stringify(machine)).not.toContain(key);
  });

  // Break: a guest's or a signed-out owner's file reaches a library, or a signed-in owner's is not kept once, in its
  // own bytes, whatever retries; or the session's purge takes the library copy with the guest one.
  describe("a signed-in owner's added file is also kept in their Library", () => {
    /** The library file a staged file's save made (its own id, kept on the guest row). */
    const libraryRows = (fileId: string) =>
      d1(
        `SELECT l.id, l.user_id, l.fingerprint, l.status FROM library_file l
         JOIN guest_item g ON g.library_file_id = l.id WHERE g.id = ?`,
        fileId,
      );

    it("a guest's and a signed-out owner's file stay in the session", async () => {
      for (const kind of ["guest", "demo-owner"] as const) {
        const { pid } = await live(kind);
        const done = await stagePut(pid, validPdf());
        expect([done.status, "library" in done.body], kind).toEqual([200, false]);
        expect(await libraryRows(done.fileId as string), kind).toEqual([]);
      }
    });

    it("an owner's file is saved once, a retried complete makes no second, and the session's end keeps the copy", async () => {
      const { pid, m, scr } = await memberOwner();
      const bytes = validPdf();
      const done = await stageAs(pid, m.sid, bytes);
      expect(done.body.library).toBe("saved");
      expect((await done.complete()).body.library, "a retry").toBe("saved");
      const rows = await libraryRows(done.fileId);
      expect(rows).toMatchObject([{ user_id: m.id, status: "ready" }]);
      expect(rows[0]?.fingerprint).toBeTruthy();
      const libId = String(rows[0]?.id);
      expect(libId, "its own id, not the guest file's").not.toBe(done.fileId);
      const copy = await env.LIBRARY.get(originalKey(m.id, libId));
      expect(new Uint8Array((await copy?.arrayBuffer()) ?? new ArrayBuffer(0))).toEqual(bytes);
      const key = String((await guestRows(done.fileId))[0]?.r2_key);
      expect((await api("/api/screen/end", { body: {}, auth: scr.sid })).status).toBeLessThan(300);
      expect(await r2Has("GUEST_FILES", key)).toBe(false);
      expect(await r2Has("LIBRARY", originalKey(m.id, libId))).toBe(true);
      expect(await libraryRows(done.fileId)).toHaveLength(1);
    });

    // Break: the library copy shares the guest file's id, so the session's purge cancels the library deck's conversion
    // and an approve of the same deck finds the library's run and stays on "Preparing" (derived is keyed by file id).
    it("a saved deck converts for the session and the Library, and the session's end leaves the Library's run alone", async () => {
      const { pid, m, scr } = await memberOwner();
      const done = await stageAs(pid, m.sid, validDeck(), "d.pptx");
      expect(done.body.library).toBe("saved");
      const libId = String((await libraryRows(done.fileId))[0]?.id);
      expect((await approveStaged(pid, m.sid, [], [done.fileId], "203.0.113.9")).status).toBe(200);
      const runs = () =>
        d1("SELECT file_id, owner_kind, status FROM derived WHERE file_id IN (?, ?)", done.fileId, libId);
      await vi.waitFor(
        async () => expect((await runs()).find((r) => r.file_id === done.fileId)?.status).toMatch(/^(done|ready720)$/),
        { timeout: 6000, interval: 300 },
      );
      expect((await api("/api/screen/end", { body: {}, auth: scr.sid })).status).toBeLessThan(300);
      const after = await runs();
      expect(after.find((r) => r.file_id === libId)).toMatchObject({ owner_kind: "library" });
      expect(after.find((r) => r.file_id === libId)?.status).not.toBe("cancelled");
    });

    // Break: a retry that meets the first try's file still `checking` (its copy in flight) answers refused on the
    // primary key, or promises a "Saved" the copy could still take back. Simulated: a real race is not reproducible.
    it("a retry while the first try's file is still checking answers already, never refused", async () => {
      const { pid, m } = await memberOwner();
      const done = await stageAs(pid, m.sid);
      expect(done.body.library).toBe("saved");
      await d1("UPDATE library_file SET status = 'checking' WHERE id = ?", (await libraryRows(done.fileId))[0]?.id);
      expect((await done.complete()).body.library).toBe("already");
      expect(await libraryRows(done.fileId)).toHaveLength(1);
    });

    it("the same file added again answers already and makes no second copy", async () => {
      const first = await memberOwner();
      const seed = await hex(`same-${first.pid}`);
      expect((await stageAs(first.pid, first.m.sid, validPdf(), "s.pdf", seed)).body.library).toBe("saved");
      const again = await pairedMember(first.m);
      const twice = await stageAs(again.pid, first.m.sid, validPdf(), "s.pdf", seed);
      expect(twice.body.library).toBe("already");
      expect(await d1("SELECT 1 FROM library_file WHERE user_id = ?", first.m.id)).toHaveLength(1);
    });

    it("a full quota still stages the file, and answers refused", async () => {
      const { pid, m } = await memberOwner();
      await d1("UPDATE app_user SET quota_bytes = 1 WHERE id = ?", m.id);
      const done = await stageAs(pid, m.sid);
      expect([done.status, done.body.state, done.body.library]).toEqual([200, "ready", "refused"]);
      expect(await libraryRows(done.fileId)).toEqual([]);
      expect((await view(pid)).staged.map((s) => s.id)).toContain(done.fileId);
    });

    // Break: adds from a phone skip the account's daily upload cap, so add, purge, repeat is unbounded.
    it("COST-11 a spent daily upload cap still stages the file, saves no copy and counts no bytes", async () => {
      const { pid, m } = await memberOwner();
      expect((await spendFor(env, () => ({})).take("upload_user", 50, m.id)).ok).toBe(true);
      const done = await stageAs(pid, m.sid);
      expect([done.status, done.body.state, done.body.library]).toEqual([200, "ready", "refused"]);
      expect(await libraryRows(done.fileId)).toEqual([]);
      expect(await d1("SELECT used_bytes FROM app_user WHERE id = ?", m.id)).toEqual([{ used_bytes: 0 }]);
    });

    // Break: a second try of one add, refused by the quota, counts the first try's bytes again.
    it("two tries under one id count the file's bytes once", async () => {
      const m = await member();
      const file = { id: crypto.randomUUID(), name: "a.pdf", ext: "pdf", bytes: 3, sha256: "0".repeat(64), crc32: 1 };
      const limits = { quotaBytes: 5, maxFiles: 10 };
      const now = Date.now();
      const twice: unknown[] = [];
      const first = addFile(
        env,
        String(m.id),
        { ...file, folderId: null },
        async () => {
          twice.push(
            await addFile(
              env,
              String(m.id),
              { ...file, folderId: null },
              async () => new Uint8Array(3),
              limits,
              now + 1,
            ),
          );
          return new Uint8Array(3);
        },
        limits,
        now,
      );
      expect([(await first).ok, twice]).toEqual([true, [{ ok: false, error: "quota_exceeded" }]]);
      expect(await d1("SELECT used_bytes FROM app_user WHERE id = ?", m.id)).toEqual([{ used_bytes: 3 }]);
    });

    it("another member's cookie saves nothing to either library", async () => {
      const { pid, m } = await memberOwner();
      const other = await member();
      const done = await stageAs(pid, other.sid);
      expect([done.status, done.body.state, done.body.library]).toEqual([200, "ready", "refused"]);
      expect(await libraryRows(done.fileId)).toEqual([]);
      expect(await d1("SELECT 1 FROM library_file WHERE user_id IN (?, ?)", m.id, other.id)).toEqual([]);
    });
  });

  it("UP-09 the same fingerprint resumes the same upload and adds no second file", async () => {
    const { pid } = await live("guest");
    const bytes = validPdf();
    const seed = `resume-${pid}`;
    const first = await createStage(pid, "r.pdf", bytes.length, seed);
    const again = await createStage(pid, "r.pdf", bytes.length, seed);
    expect([first.status, again.status]).toEqual([201, 200]);
    expect(again.body.uploadId).toBe(first.body.uploadId);
    expect((await view(pid)).staged).toHaveLength(1);
  });

  it("DROP-05 the budget counts both ledgers: a legacy guest_file row spends it", async () => {
    const { pid } = await live("guest");
    const bytes = validPdf();
    await d1(
      "INSERT INTO guest_file (session_id, r2_key, bytes, type, sha256, name, created_at) VALUES ('legacy-1', 'g/legacy-1', ?, 'pdf', '', 'f.pdf', ?)",
      bytes.length,
      Date.now(),
    );
    try {
      const vars = { GUEST_STORAGE_BUDGET_BYTES: String(bytes.length + 5) };
      const res = await createStage(pid, "b.pdf", bytes.length, `budget-${pid}`, { vars });
      expect([res.status, res.body.code]).toEqual([507, "storage_full"]);
    } finally {
      await d1("DELETE FROM guest_file WHERE session_id = 'legacy-1'");
    }
  });
});
