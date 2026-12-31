// Add a File over HTTP: a phone stages files by multipart under /api/stage and presents them (a member's listed and staged
// ones together, a guest's its own alone), and every end of a session purges them. Each case names the break that must
// turn it red.

import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { describe, expect, it, vi } from "vitest";
import { MAX_ITEMS } from "../public/js/shared/session.js";
import { dbOf } from "../src/worker/auth/db.ts";
import { parseConfig } from "../src/worker/config.ts";
import { convertDepsFor } from "../src/worker/convert/deps.ts";
import type { ConvertDeps } from "../src/worker/convert/deps-types.ts";
import { notifierFor } from "../src/worker/convert/notify.ts";
import { sweepConversions } from "../src/worker/convert/sweep.ts";
import { addFile } from "../src/worker/library/add.ts";
import { startMissing } from "../src/worker/library/present.ts";
import { originalKey } from "../src/worker/library/purge.ts";
import { spendFor, spendStub } from "../src/worker/spend/guard.ts";
import { GUEST_LIMITS } from "../src/worker/spend/guest-limits.ts";
import { screenStub, userLibraryStub } from "../src/worker/stubs.ts";
import { convertAdded } from "../src/worker/uploads/convert-ready.ts";
import { uploadDepsFor } from "../src/worker/uploads/deps.ts";
import { createGuest } from "../src/worker/uploads/guest-pipeline.ts";
import {
  api,
  approve,
  call,
  claim,
  d1,
  fetchLink,
  hex,
  links,
  member,
  ORIGIN,
  opened,
  pair,
  r2Has,
  screen,
  screenObject,
  screenSocket,
  stagePut,
  withConvertOn,
} from "./harness.ts";
import { as, libraryFile, listed, pairedMember } from "./library-live.ts";
import { validDeck, validJpeg, validPdf } from "./zip-builder.ts";

/**
 * The create alone, the upload left open. Under changed Worker vars the request goes straight to the Worker, which
 * gives it no Content-Length of its own.
 */
const createStage = async (pid: string, name: string, bytes: number, seed: string, o: CreateOptions = {}) => {
  const body = JSON.stringify({ name, bytes, fingerprint: await hex(seed), ...o.extra });
  const sized = o.vars
    ? { vars: o.vars, headers: { "Content-Length": String(new TextEncoder().encode(body).length) } }
    : {};
  const from = o.ip ? { ip: o.ip } : {};
  return api<{ uploadId: string; fileId: string; code?: string }>("/api/stage", { body, auth: pid, ...sized, ...from });
};
type CreateOptions = { extra?: object; vars?: Record<string, string>; ip?: string };
/** One file staged to the ready state. */
async function stage(pid: string, name = "a.pdf", bytes: Uint8Array = validPdf(), ip?: string) {
  const done = await stagePut(pid, bytes, { name, ...(ip ? { ip } : {}) });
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
    (_, s) => ((s.getWebSockets("screen")[0] as WebSocket).deserializeAttachment() as { net: string }).net,
  );
  for (let i = 0; i < 10; i++) await convertDepsFor(env).spend.take("convert_guest", 1, scope);
};
/**
 * Once the deck's run has a place in its pool, waits for one or was stopped. Before that no lease shows it: a later case
 * that finds the pool empty could still lose the one public place to it, and wait a minute for the next try.
 */
const runAsked = (fileId: string) =>
  vi.waitFor(
    async () =>
      expect(
        await d1("SELECT 1 FROM derived WHERE file_id = ? AND (status != 'queued' OR stage IS NOT NULL)", fileId),
      ).toHaveLength(1),
    { timeout: 20_000 },
  );
/**
 * A deck staged and presented under conversion, once its run has asked for its place. The run's first alarm reads the
 * switch again, so a case that waits for what the run does waits in `then`, while the switch is still on.
 */
const openedDeck = (pid: string, then?: (fileId: string) => Promise<void>) =>
  withConvertOn(async () => {
    const staged = await stage(pid, "d.pptx", validDeck());
    expect((await approve(pid, [], [staged.fileId])).status).toBe(200);
    await runAsked(staged.fileId);
    await then?.(staged.fileId);
    return staged;
  });
/** A deck's create under conversion, its bytes unsent; the returned call sends them and answers the file's id. */
const createdDeck = async (pid: string) => {
  const seed = `later-${pid}`;
  await withConvertOn(async () => {
    expect((await createStage(pid, "d.pptx", validDeck().length, seed)).status).toBe(201);
  });
  return async () => {
    const done = await stagePut(pid, validDeck(), { name: "d.pptx", fingerprint: await hex(seed) });
    expect([done.status, done.body.state], JSON.stringify(done.body)).toEqual([200, "ready"]);
    return done.fileId as string;
  };
};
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
  const part = await call(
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
  // Break: a switch flipped in an incident is read only at the claim, or strands an upload already sending.
  it.each([
    ["guest_drop", "off", "guest", "drop_disabled"],
    ["demo_drop", "off", "demo-owner", "drop_disabled"],
  ] as const)(
    "DROP-06 %s=%s refuses a paired %s phone's next file (%s); one already sending finishes or is cancelled",
    async (key, value, kind, code) => {
      const { pid } = await live(kind);
      const bytes = validPdf();
      const [sending, dropped] = [
        (await createStage(pid, "a.pdf", bytes.length, `a-${pid}`)).body.uploadId,
        (await createStage(pid, "b.pdf", bytes.length, `b-${pid}`)).body.uploadId,
      ];
      await d1("INSERT INTO setting (key, value, updated_at) VALUES (?, ?, 0)", key, value);
      try {
        const next = await createStage(pid, "c.pdf", bytes.length, `c-${pid}`);
        expect([next.status, next.body.code]).toEqual([403, code]);
        const part = new Request(`${ORIGIN}/api/stage/${sending}/parts/1`, {
          method: "PUT",
          headers: { Origin: ORIGIN, Authorization: `Bearer ${pid}`, "Content-Type": "application/octet-stream" },
          body: bytes,
        });
        expect((await call(part)).status).toBe(200);
        const done = await api(`/api/stage/${sending}/complete`, { body: {}, auth: pid });
        expect([done.status, done.body.state]).toEqual([200, "ready"]);
        expect((await api(`/api/stage/${dropped}`, { method: "DELETE", auth: pid })).status).toBe(204);
      } finally {
        await d1("DELETE FROM setting WHERE key = ?", key);
      }
    },
  );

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

  it("DROP-05 as many files as a session holds, and no more", async () => {
    const { pid } = await live("guest");
    for (let i = 0; i < MAX_ITEMS; i++)
      await stage(pid, `n${i}.pdf`, new TextEncoder().encode(`%PDF-1.4\n%${i}\n%%EOF\n`));
    const extra = await createStage(pid, "more.pdf", 20, `more-${pid}`);
    expect([extra.status, extra.body.code]).toEqual([409, "session_full"]);
  });

  // Break: a guest's phone presents a member's file, another session's, or one not all there; or a big screen still on
  // the page of the release before loses its socket by the frame of its old button, or presents by it.
  it("DROP-06 a guest's phone presents its own ready files and no other; the old button's frame does nothing", async () => {
    const [{ pid, sock, scr }, other] = [await live("guest"), await live("guest")];
    const [one, theirs] = [await stage(pid, "p.jpg", validJpeg()), await stage(other.pid)];
    const pending = await createStage(pid, "p.pdf", validPdf().length, `pending-${pid}`);
    const file = await libraryFile((await member()).id);
    for (const [ids, staged, want] of [
      [[file.ref], [], "file_not_found"],
      [[file.ref], [one.fileId], "file_not_found"],
      [[], [theirs.fileId], "file_not_found"],
      [[], [pending.body.fileId], "wrong_state"],
    ] as const)
      expect((await approve(pid, [...ids], [...staged])).body.code).toBe(want);
    // The Screen object refuses on its own, whatever the route let through.
    const item = { kind: "file", source: "library", ref: file.ref, name: "d", type: "pptx" } as const;
    expect(await screenObject(scr.ref).approve(pid, [item], null)).toEqual({ ok: false, error: "file_not_found" });
    const mark = sock.frames.length;
    sock.send({ t: "open.click" });
    await sock.stateWhere((v) => v.state === "claimed", 5000, mark);
    expect((await view(pid)).state).toBe("claimed");

    expect((await approve(pid, [], [one.fileId])).body).toMatchObject({
      state: "approved",
      shown: { item: "i1", page: 1, present: false },
      staged: [],
    });
    await sock.waitFor((f) => f.t === "open");
    expect((await api("/api/end", { body: {}, auth: pid })).status).toBe(200);
    expect((await approve(pid, [], [one.fileId])).body.code).toBe("session_ended");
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
    // Not a deck: one starts as it is added, and its row would meet the planted one.
    const deck = await stage(pid);
    await d1(
      `INSERT INTO derived (file_id, version, owner_kind, status, error, attempts, run_id, created_at, updated_at, guest_screen, guest_scope, guest_user)
       VALUES (?, 1, 'guest', 'skipped', 'busy', 0, 'old-run', 1, 1, ?, 'ip-hash-x', ?)`,
      deck.fileId,
      scr.ref,
      m.id,
    );
    await convertDepsFor(env).spend.take("convert_user", 40, m.id);
    expect((await sweepConversions(convertDepsFor(env))).retried).toBe(0);
    expect(await d1("SELECT error FROM derived WHERE file_id = ?", deck.fileId)).toEqual([{ error: "daily_limit" }]);
  });

  // Break: one screen that cannot be told holds up every guest file behind it.
  it("CONV a guest file the sweep cannot restart does not hold up the next; when it is the only one, the job fails", async () => {
    const [first, second] = [await live("guest"), await live("guest")];
    const pdf = (tag: string) => new TextEncoder().encode(`%PDF-1.4\n%restart ${tag}\n%%EOF\n`);
    const decks = [await stage(first.pid, "a.pdf", pdf("a")), await stage(second.pid, "b.pdf", pdf("b"))];
    for (const [i, { scr }] of [first, second].entries())
      await d1(
        `INSERT INTO derived (file_id, version, owner_kind, status, error, attempts, run_id, created_at, updated_at, guest_screen, guest_scope)
         VALUES (?, 1, 'guest', 'skipped', 'busy', 0, 'old-run', ?, 1, ?, ?)`,
        decks[i]?.fileId,
        i + 1,
        scr.ref,
        `ip-restart-${i}`,
      );
    const sweep = () =>
      withConvertOn(() => {
        const deps = convertDepsFor(env);
        const guestQueued: ConvertDeps["guestQueued"] = async (ref, id) => {
          if (ref === first.scr.ref) throw new Error("no screen");
          return deps.guestQueued(ref, id);
        };
        return sweepConversions({
          ...deps,
          guestQueued,
          converter: () => ({ enqueue: async () => "queued" }),
        } as never);
      });
    expect((await sweep()).retried).toBe(1);
    await d1("UPDATE derived SET status = 'done' WHERE file_id = ?", decks[1]?.fileId);
    await expect(sweep()).rejects.toThrow("every row failed");
    // Break: no Converter answers, a waiting file is refused as `busy` again, and that refusal counts as a success.
    await d1(
      "UPDATE derived SET status = 'running', run_id = 'r', updated_at = ? WHERE file_id = ?",
      Date.now() - 3_600_000,
      decks[1]?.fileId,
    );
    const away = async () => {
      throw new Error("no converter");
    };
    const deps = { ...convertDepsFor(env), guestQueued: async () => {}, guestEnded: async () => {} };
    await expect(
      withConvertOn(() => sweepConversions({ ...deps, converter: () => ({ check: away, enqueue: away }) } as never)),
    ).rejects.toThrow("every row failed");
    for (const deck of decks) await d1("UPDATE derived SET status = 'done' WHERE file_id = ?", deck.fileId);
  });

  // Break: the sweep fails a guest run whose Converter record is gone and tells nobody, so the file reads "Preparing".
  it("CONV a guest run the sweep finds lost is told to its screen", async () => {
    const { pid, scr } = await live("guest");
    await spentGuestDay(scr);
    const deck = await openedDeck(pid);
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
    const { pid, scr } = await live("guest");
    const deck = await withConvertOn(() => stage(pid, "d.pptx", validDeck()));
    expect((await approve(pid, [], [deck.fileId])).status).toBe(200);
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

  // Break: the deck starts only at the approval and the room waits; or its end came before the approval, when no session
  // was there to hear it, and the screen stays on "Preparing" for good.
  it("CONV an owner's staged deck converts as it is added, and one done by the approval shows its pages", async () => {
    const { pid, m, scr } = await memberOwner();
    const deck = await stage(pid, "d.pptx", validDeck());
    await vi.waitFor(
      async () =>
        expect(await d1("SELECT status FROM derived WHERE file_id = ?", deck.fileId)).toEqual([{ status: "done" }]),
      { timeout: 4000, interval: 200 },
    );
    expect((await approveStaged(pid, m.sid, [], [deck.fileId])).status).toBe(200);
    await vi.waitFor(async () => {
      const { items } = (await api<{ items: { derived?: object }[] }>("/api/screen/state", { auth: scr.sid })).body;
      expect(items[0]?.derived).toBeTruthy();
    });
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
  it("an owner's phone adds Talk.pptm: 415 bad_type", async () => {
    const { pid } = await memberOwner();
    const made = await createStage(pid, "Talk.pptm", 20, `type-${pid}`);
    expect([made.status, made.body.code]).toEqual([415, "bad_type"]);
  });

  // Break: a repeated approve writes a second derived row; or the owner's file, which the create admits under the
  // default switch (account_only), is refused at start or in the run and never reaches the screen as converted.
  it("CONV an owner's staged d.pptx converts under the default switch; a repeated approve leaves one derived row", async () => {
    const { pid, m, scr } = await memberOwner();
    const deck = await stage(pid, "d.pptx", validDeck());
    // Its own address: the daily cap case above spent the shared one's guest takes.
    for (let i = 0; i < 2; i++) {
      expect((await approveStaged(pid, m.sid, [], [deck.fileId], "203.0.113.7")).status).toBe(200);
    }
    await vi.waitFor(
      async () => {
        const items = (await api<{ items: { derived?: object }[] }>("/api/screen/state", { auth: scr.sid })).body.items;
        expect(items[0]?.derived).toBeTruthy();
      },
      { timeout: 4000, interval: 500 },
    );
    expect(await d1("SELECT count(*) AS n FROM derived WHERE file_id = ?", deck.fileId)).toEqual([{ n: 1 }]);
    // Break: /b/ served library files only, so the screen's reads of a staged deck's pages were 404s and it drew the card.
    const link = await links(scr.sid, "bundle", 0);
    const read = await call(new Request(`${link.body.links.bundle}slides.json`));
    expect([read.status, read.headers.get("content-type")]).toEqual([200, "application/json"]);
  });

  it("DROP-17 nothing staged reaches the screen: its view holds a count of ready files and no name, id or type", async () => {
    const { pid, sock, scr } = await live("guest");
    const one = await stage(pid, "secret-name.pdf");
    const poll = await api<Record<string, unknown>>("/api/screen/state", { auth: scr.sid });
    expect(poll.body.stagedCount).toBe(1);
    const text = `${JSON.stringify(poll.body)}${JSON.stringify(sock.frames)}`;
    for (const secret of ["secret-name", one.fileId, one.uploadId, "g/"]) expect(text, secret).not.toContain(secret);

    // Break: the files a member adds are counted only until its phone has read its list.
    const owner = await memberOwner();
    await stage(owner.pid);
    await libraryFile(owner.m.id);
    await listed(owner.pid, owner.m.sid);
    const wall = (await api("/api/screen/state", { auth: owner.scr.sid })).body;
    expect(wall).toMatchObject({ state: "choosing", stagedCount: 1, items: [] });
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
      // A retry that meets the first try's file still `checking` answers already, never refused. Simulated: a real race
      // is not reproducible.
      const setStatus = async (status: string) =>
        d1("UPDATE library_file SET status = ? WHERE id = ?", status, (await libraryRows(done.fileId))[0]?.id);
      await setStatus("checking");
      expect((await done.complete()).body.library).toBe("already");
      await setStatus("ready");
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

    // Break: a photo the owner's phone added has no picture in the session once that page is loaded again.
    it("PAIR-17 a photo has its small picture in the session from its copy, for its own phone alone, till the copy is trashed", async () => {
      const { pid, m } = await memberOwner();
      const done = await stageAs(pid, m.sid, validJpeg(), "photo.jpg");
      const libId = String((await libraryRows(done.fileId))[0]?.id);
      // A second item, after it by name: the last one cannot be removed.
      const second = await stageAs(pid, m.sid, validPdf(), "z.pdf");
      expect((await approveStaged(pid, m.sid, [], [done.fileId, second.fileId])).status).toBe(200);
      const small = (auth: string, query = "&small=1") =>
        call(
          new Request(`${ORIGIN}/api/notes/slide?item=i1&page=1${query}`, {
            headers: { Authorization: `Bearer ${auth}` },
          }),
        );
      await vi.waitFor(async () => expect((await small(pid)).status).toBe(200), { timeout: 6000, interval: 300 });
      expect((await small(pid)).headers.get("Content-Type")).toBe("image/webp");
      expect((await small(pid, "")).status, "it has no page").toBe(404);
      expect((await small((await live("guest")).pid)).status).toBe(404);
      const remove = (undo: boolean) =>
        api("/api/session/remove", as(m.sid, { auth: pid, body: { items: ["i1"], undo } }));
      expect((await remove(false)).status).toBe(200);
      expect((await small(pid)).status, "removed from the session").toBe(404);
      expect((await remove(true)).status).toBe(200);
      const disabledAt = (at: number | null) => d1("UPDATE library_file SET disabled_at = ? WHERE id = ?", at, libId);
      await disabledAt(1);
      expect((await small(pid)).status, "its copy is disabled").toBe(404);
      await disabledAt(null);
      expect((await small(pid)).status).toBe(200);
      await d1("UPDATE library_file SET trashed_at = 1 WHERE id = ?", libId);
      expect((await small(pid)).status).toBe(404);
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

  // Break: a repeated create answers the upload without telling the screen, and the whole file is sent for nothing.
  it("UP-09 a create that ended before the screen knew its file is finished by its retry, and the file lands", async () => {
    const { scr, pid } = await live("guest");
    const bytes = validPdf();
    const seed = `untold-${pid}`;
    const session = await screenObject(scr.ref).stageSession(pid);
    if (!session.ok) throw new Error(session.error);
    const owner = { kind: "guest" as const, sessionId: session.value.sessionId, screenRef: scr.ref };
    const file = {
      name: "u.pdf",
      bytes: bytes.length,
      fingerprint: await hex(seed),
      idemKey: null,
      ext: "pdf" as const,
    };
    const limits = { maxFileBytes: 1e8, budgetBytes: 1e12, sessionBytes: 1e8, network: null };
    const config = parseConfig(env as never);
    if (!config.ok) throw new Error(config.problems.join());
    const first = await createGuest(await uploadDepsFor(env, config.config), owner, file, limits);
    if (!first.ok) throw new Error(first.error);
    const id = first.value.answer.uploadId;
    expect((await view(pid)).staged).toEqual([]);

    const again = await createStage(pid, "u.pdf", bytes.length, seed);
    expect([again.status, again.body.uploadId]).toEqual([200, id]);
    expect((await view(pid)).staged).toMatchObject([{ id: again.body.fileId }]);
    const headers = { Origin: ORIGIN, Authorization: `Bearer ${pid}`, "Content-Type": "application/octet-stream" };
    const part = await call(new Request(`${ORIGIN}/api/stage/${id}/parts/1`, { method: "PUT", headers, body: bytes }));
    expect(part.status).toBe(200);
    expect((await api(`/api/stage/${id}/complete`, { body: {}, auth: pid })).body).toMatchObject({ state: "ready" });
  });

  /** Runs `body` with these caps lowered, then lifts them. */
  const capped = async (caps: Record<string, number>, body: () => Promise<void>) => {
    const guard = spendStub(env as never);
    await guard.setOverrides(caps);
    try {
      await body();
    } finally {
      await guard.setOverrides({});
    }
  };
  const used = async (meter: "convert_guest" | "convert_demo" | "container_seconds") =>
    (await spendStub(env as never).snapshot()).counters[meter].day;

  // Break: demo decks are counted as guest decks, and an IPv6 network gets a fresh day with every address.
  it("COST-16 a demo deck counts as a demo conversion, for its whole network, and guests' stop at a day's total", async () => {
    await capped({ convert_demo_net_day: 1 }, async () => {
      const [guests, demos] = [await used("convert_guest"), await used("convert_demo")];
      const approve = (ip: string) =>
        withConvertOn(async () => {
          const demo = await live("demo-owner");
          const { fileId } = await stage(demo.pid, "d.pptx", validDeck(), ip);
          const res = await api("/api/approve", { body: { ids: [], staged: [fileId] }, auth: demo.pid, ip });
          expect(res.status, JSON.stringify(res.body)).toBe(200);
          await runAsked(fileId);
          return demo;
        });
      await approve("2001:db8:5:a::1");
      const second = await approve("2001:db8:5:a:ffff::2");
      await vi.waitFor(async () => expect(await heldOn(second.scr)).toBe("day"));
      expect([(await used("convert_demo")) - demos, (await used("convert_guest")) - guests]).toEqual([1, 0]);
    });
    await capped({ convert_guest_day: (await used("convert_guest")) + 1 }, async () => {
      const [a, b] = [await live("guest"), await live("guest")];
      // b's create comes while the day still has room, and its bytes after a has spent it.
      const sendRest = await createdDeck(b.pid);
      await openedDeck(a.pid);
      await withConvertOn(async () => {
        const fileId = await sendRest();
        expect((await approve(b.pid, [], [fileId])).status).toBe(200);
        await runAsked(fileId);
      });
      await vi.waitFor(async () => expect(await heldOn(b.scr)).toBe("day"));
    });
  });

  // Break: one network claims, opens demos or asks for passkeys without end, each writing rows someone pays for.
  it("COST-16 guest claims, demo screens and passkey options stop at one network's count, members' claims go on", async () => {
    await capped({ guest_claim_net_hour: 0, demo_net_day: 0, passkey_options_net_day: 0 }, async () => {
      const scr = await screen("live");
      await expect(pair(scr.code, "guest")).rejects.toThrow();
      await expect(pair(scr.code, "owner")).resolves.toBeTruthy();
      const demo = await api<{ code: string }>("/api/screens", { body: { mode: "demo" } });
      expect([demo.status, demo.body.code]).toEqual([429, "rate_limited"]);
      const passkey = await api<{ code: string }>("/api/auth/passkey/options", { body: {} });
      expect([passkey.status, passkey.body.code]).toEqual([429, "rate_limited"]);
    });
  });

  // Break: a guest is told to wait a few minutes for what only a new month brings back.
  it("COST-16 with the guests' month spent a guest's claim and its next file say so, not a wait", async () => {
    const { pid } = await live("guest");
    await capped({ strangers_month_cents: 0 }, async () => {
      const res = await claim((await screen("live")).code, "guest");
      expect([res.status, res.body]).toMatchObject([429, { code: "guests_paused" }]);
      const file = await createStage(pid, "a.pdf", validPdf().length, `month-${pid}`);
      expect([file.status, file.body]).toMatchObject([429, { code: "guests_paused" }]);
    });
  });

  /** What Present and Complete ask for the file, with all it starts done. */
  const asked = async (fileId: string, screenRef: string, scope: string) => {
    const waits: Promise<unknown>[] = [];
    const ctx = { waitUntil: (p: Promise<unknown>) => void waits.push(p) };
    await convertAdded(env, ctx, { ids: [fileId], screenRef, scope, accountId: null });
    await Promise.all(waits);
    return (await d1("SELECT * FROM derived WHERE file_id = ?", fileId))[0];
  };

  // Break: each repeat of a Present takes a refused run back and refuses it again, some rows a file and without end.
  it("COST-16 a repeated approve writes nothing for a deck the day has refused, and starts it once the reason is gone", async () => {
    const { pid, scr } = await live("guest");
    const sendRest = await createdDeck(pid);
    await withConvertOn(async () => {
      let fileId = "";
      let refused: Record<string, unknown> | undefined;
      await capped({ convert_guest_net_day: 0 }, async () => {
        fileId = await sendRest();
        await runAsked(fileId);
        const row = async () => (await d1("SELECT * FROM derived WHERE file_id = ?", fileId))[0];
        await vi.waitFor(async () => expect((await row())?.error).toBe("daily_limit"));
        refused = await row();
        expect((await approve(pid, [], [fileId])).status).toBe(200);
        expect(await asked(fileId, scr.ref, String(refused?.guest_scope))).toEqual(refused);
        // From another network its day is asked, and no row is written where that is spent too.
        expect(await asked(fileId, scr.ref, "another-network")).toEqual(refused);
        expect(await heldOn(scr)).toBe("day");
      });
      expect(await asked(fileId, scr.ref, String(refused?.guest_scope)), "the same day").toEqual(refused);
      const yesterday = Date.now() - 86_400_000;
      await d1("UPDATE derived SET created_at = ?1, updated_at = ?1 WHERE file_id = ?2", yesterday, fileId);
      // A network of its own: the shared one's decks may be spent by the cases before.
      await d1("UPDATE derived SET guest_scope = 'a-new-day' WHERE file_id = ?", fileId);
      const again = await asked(fileId, scr.ref, "a-new-day");
      expect(again?.run_id).not.toBe(refused?.run_id);
      expect(["queued", "running", "done"]).toContain(again?.status);
      await vi.waitFor(async () => expect(await heldOn(scr)).toBeUndefined());
    });
  });

  const plantGuest = (fileId: string, ref: string, o: { status: string; error: string; scope: string; at: number }) =>
    d1(
      `INSERT OR REPLACE INTO derived (file_id, version, owner_kind, status, error, attempts, run_id, created_at, updated_at, guest_screen, guest_scope)
       VALUES (?1, 1, 'guest', ?2, ?3, 0, 'old-run', ?4, ?4, ?5, ?6)`,
      ...[fileId, o.status, o.error, o.at, ref, o.scope],
    );
  const derivedRow = async (fileId: string) => (await d1("SELECT * FROM derived WHERE file_id = ?", fileId))[0];
  /** Runs that hold a place in the queue, of files that are nobody's. */
  const holdPlaces = async (scope: string, count: number) => {
    for (let i = 0; i < count; i++)
      await d1(
        `INSERT INTO derived (file_id, version, owner_kind, status, attempts, run_id, created_at, updated_at, guest_scope)
         VALUES (?1, 1, 'guest', 'running', 0, 'planted', ?2, ?2, ?3)`,
        ...[`held-${scope}-${i}`, Date.now(), scope],
      );
    return () => d1("DELETE FROM derived WHERE file_id LIKE ?", `held-${scope}-%`);
  };

  // Break: a repeated Present takes a refused run back and refuses it again, some rows a file and without end, a
  // member's from the Library or a phone's own.
  it.each([
    ["library", "daily_limit"],
    ["library", "queue_full"],
    ["library", "busy"],
    ["guest", "daily_limit"],
    ["guest", "queue_full"],
    ["guest", "busy"],
  ] as const)(
    "COST-16 a %s deck refused %s is asked for again without a write, and starts once it may",
    async (kind, error) => {
      const scope = `again-${error}`;
      let ask: () => Promise<unknown>;
      let fileId: string;
      let full: () => Promise<() => Promise<unknown>>;
      if (kind === "library") {
        const m = await member();
        const deck = await libraryFile(m.id);
        fileId = deck.id;
        const waits: Promise<unknown>[] = [];
        ask = async () => {
          startMissing(env, { waitUntil: (p) => void waits.push(p) }, m.id, [{ fileId, version: 1 }]);
          await Promise.all(waits);
        };
        full = async () => {
          const others: string[] = [];
          for (let i = 0; i < 5; i++) others.push((await libraryFile(m.id)).id);
          for (const id of others)
            await d1(
              `INSERT INTO derived (file_id, version, owner_kind, status, attempts, run_id, created_at, updated_at)
             VALUES (?1, 1, 'library', 'running', 0, 'planted', ?2, ?2)`,
              ...[id, Date.now()],
            );
          return () =>
            d1("DELETE FROM derived WHERE file_id IN (SELECT value FROM json_each(?))", JSON.stringify(others));
        };
        await plantGuest(fileId, "", { status: "skipped", error, scope: "", at: Date.now() });
        await d1(
          "UPDATE derived SET owner_kind = 'library', guest_screen = NULL, guest_scope = NULL WHERE file_id = ?",
          fileId,
        );
        if (error === "daily_limit") await convertDepsFor(env).spend.take("convert_user", 40, m.id);
      } else {
        const { pid, scr } = await live("guest");
        fileId = (await stage(pid)).fileId;
        await d1("UPDATE guest_item SET type = 'pptx' WHERE id = ?", fileId);
        ask = () => asked(fileId, scr.ref, scope);
        full = () => holdPlaces(scope, GUEST_LIMITS.netQueue);
        await plantGuest(fileId, scr.ref, { status: "skipped", error, scope, at: Date.now() });
      }
      await withConvertOn(async () => {
        const free = error === "queue_full" ? await full() : null;
        const before = await derivedRow(fileId);
        try {
          for (let i = 0; i < 2; i++) await ask();
          expect(await derivedRow(fileId)).toEqual(before);
        } finally {
          await free?.();
        }
        // The reason gone: another day, a place free, or the pause over.
        const age = { daily_limit: 86_400_000, queue_full: 0, busy: 31_000 }[error];
        await d1(
          "UPDATE derived SET created_at = created_at - ?1, updated_at = updated_at - ?1 WHERE file_id = ?2",
          age,
          fileId,
        );
        await ask();
        expect((await derivedRow(fileId))?.run_id).not.toBe("old-run");
        await d1("UPDATE derived SET status = 'cancelled', stage = NULL WHERE file_id = ?", fileId);
      });
    },
  );

  // Break: Present takes a deck whose converter did not start as a new one, the day refuses it, and the start it paid
  // for is never made.
  it("COST-16 a deck whose converter did not start is left to the sweep by Present, and starts there for nothing", async () => {
    const { pid, scr } = await live("guest");
    const { fileId } = await stage(pid);
    await d1("UPDATE guest_item SET type = 'pptx' WHERE id = ?", fileId);
    const at = Date.now() - 600_000;
    await plantGuest(fileId, scr.ref, { status: "failed", error: "start_failed", scope: "owed", at });
    await capped({ convert_guest_net_day: 0 }, async () => {
      const before = await derivedRow(fileId);
      expect(await withConvertOn(() => asked(fileId, scr.ref, "owed"))).toEqual(before);
      expect((await sweepGuests("queued")).retried).toBe(1);
      expect(await derivedRow(fileId)).toMatchObject({ status: "queued", error: null });
    });
    await d1("UPDATE derived SET status = 'done' WHERE file_id = ?", fileId);
  });

  // Break: a guest's deck whose converter did not start waits hours for its next try, long after its session ended.
  it("CONV-11 a guest's deck is tried again within minutes, however long its starts have failed", async () => {
    const { pid, scr } = await live("guest");
    const { fileId } = await stage(pid);
    await d1("UPDATE guest_item SET type = 'pptx' WHERE id = ?", fileId);
    const tried = async (ago: number) => {
      const at = Date.now() - ago;
      await plantGuest(fileId, scr.ref, { status: "failed", error: "start_failed", scope: "owed", at });
      await d1("UPDATE derived SET created_at = ? WHERE file_id = ?", at - 3_600_000, fileId);
      await sweepGuests("queued");
      return (await derivedRow(fileId))?.run_id !== "old-run";
    };
    expect([await tried(4 * 60_000), await tried(6 * 60_000)]).toEqual([false, true]);
    await d1("UPDATE derived SET status = 'done' WHERE file_id = ?", fileId);
  });

  // Break: a deck the full queue refused never starts once there is room, or each sweep writes its row again meanwhile.
  it("CONV-11 the sweep leaves a guest's deck alone while the queue is full, and starts it once there is room", async () => {
    const { pid, scr } = await live("guest");
    const { fileId } = await stage(pid);
    await plantGuest(fileId, scr.ref, {
      status: "skipped",
      error: "queue_full",
      scope: "crowd",
      at: Date.now() - 600_000,
    });
    const free = await holdPlaces("crowd", GUEST_LIMITS.netQueue);
    try {
      const before = await derivedRow(fileId);
      expect((await sweepGuests("queued")).retried).toBe(0);
      expect(await derivedRow(fileId)).toEqual(before);
    } finally {
      await free();
    }
    expect((await sweepGuests("queued")).retried).toBe(1);
    await d1("UPDATE derived SET status = 'done' WHERE file_id = ?", fileId);
  });

  // Break: a deck whose turn never came takes a second of its network's decks when it starts again; or one that was
  // refused before any take starts for nothing.
  it("COST-16 a deck that waited in vain starts again on the deck it paid for", async () => {
    const { pid, scr } = await live("guest");
    const { fileId } = await stage(pid);
    const retried = async (created: number, updated: number) => {
      await d1("DELETE FROM derived WHERE file_id = ?", fileId);
      await d1(
        `INSERT INTO derived (file_id, version, owner_kind, status, error, attempts, run_id, created_at, updated_at, guest_screen, guest_scope)
         VALUES (?, 1, 'guest', 'skipped', 'busy', 0, 'old-run', ?, ?, ?, 'waited-in-vain')`,
        fileId,
        created,
        updated,
        scr.ref,
      );
      const before = await used("convert_guest");
      expect((await sweepGuests("queued")).retried).toBe(1);
      return (await used("convert_guest")) - before;
    };
    try {
      expect([await retried(1, 1_800_001), await retried(1, 1)]).toEqual([0, 1]);
      // No Converter takes it on, twice: still paid for.
      await retried(1, 1_800_001);
      await d1("UPDATE derived SET status = 'skipped', error = 'busy', updated_at = 2 WHERE file_id = ?", fileId);
      const before = await used("convert_guest");
      await sweepGuests("busy");
      // Past the wait before a retry.
      const aged = "created_at = created_at - 600000, updated_at = updated_at - 600000";
      await d1(`UPDATE derived SET ${aged} WHERE file_id = ?`, fileId);
      await sweepGuests("queued");
      expect((await used("convert_guest")) - before).toBe(0);
    } finally {
      await d1("UPDATE derived SET status = 'done' WHERE file_id = ?", fileId);
    }
  });

  // Break: a phone with no account sends a video that only a conversion shows, and one of them takes everybody's day.
  it("COST-16 with no account a video that no browser shows is refused before a byte, and none is ever converted", async () => {
    await withConvertOn(async () => {
      for (const kind of ["guest", "demo-owner"] as const) {
        const { pid, scr } = await live(kind);
        const add = async (name: string) => {
          const made = await createStage(pid, name, 100, `${name}-${pid}`);
          return made.body.code ?? made.status;
        };
        expect([await add("a.webm"), await add("b.m4v")], kind).toEqual(["mp4_only", "mp4_only"]);
        expect([await add("c.mp4"), await add("d.mov"), await add("e.gif")], kind).toEqual([201, 201, 201]);
        // One added before the refusal was there.
        const { fileId } = await stage(pid);
        await d1("UPDATE guest_item SET type = 'webm', name = 'a.webm' WHERE id = ?", fileId);
        expect(await asked(fileId, scr.ref, "films"), kind).toMatchObject({ status: "skipped", error: "video_off" });
      }
      const owner = await memberOwner();
      expect((await createStage(owner.pid, "a.webm", 100, `film-${owner.pid}`)).status).toBe(201);
    });
  });

  /** The networks a meter has counted under since `clear`, without the all-networks row. */
  const scopes = (meter: string, clear = false) =>
    runInDurableObject(spendStub(env as never) as never, (_, state: DurableObjectState) => {
      if (clear) state.storage.sql.exec("DELETE FROM counter WHERE meter = ?", meter);
      const rows = state.storage.sql.exec("SELECT DISTINCT scope FROM counter WHERE meter = ? AND scope != ''", meter);
      return rows.toArray().map((r) => String(r.scope));
    });

  // Break: the reader's network is not handed to the meter, so one visitor spends everybody's count; or one IPv6 line's
  // 256 networks each get a count of their own.
  it("COST-16 claims, uploads, reads and a deck's seconds count under the network they come from, a /48 for IPv6", async () => {
    // A file to read, made before the counts are cleared.
    const shown = await opened(validPdf(), "r.pdf");
    for (const meter of ["guest_claim", "guest_r2_a", "guest_r2_b"]) await scopes(meter, true);
    for (const ip of ["2001:db8:a:1::1", "2001:db8:a:2::1", "2001:db8:b::1"]) {
      const scr = await screen("live", ip);
      const sock = await screenSocket(scr.sid);
      const claimed = (await claim(scr.code, "guest", { ip })).body;
      const bytes = validPdf();
      const made = await createStage(claimed.pid, "a.pdf", bytes.length, `net-${ip}`, { ip });
      expect(made.status).toBe(201);
      await fetchLink(shown.url, { headers: { "CF-Connecting-IP": ip } });
      sock.close();
    }
    for (const meter of ["guest_claim", "guest_r2_a", "guest_r2_b"]) expect(await scopes(meter), meter).toHaveLength(2);
    shown.sock.close();

    // A guest deck's seconds. A run of an earlier case takes its seconds under its own network.
    await vi.waitFor(async () => expect((await spendStub(env as never).snapshot()).pools.convert_public.live).toBe(0), {
      timeout: 20_000,
    });
    await scopes("guest_container_seconds", true);
    await scopes("convert_guest", true);
    const { pid } = await live("guest");
    await openedDeck(pid, async (fileId) => {
      const [row] = await d1("SELECT guest_scope FROM derived WHERE file_id = ?", fileId);
      await vi.waitFor(async () => expect(await scopes("guest_container_seconds")).toContain(row?.guest_scope), {
        timeout: 20_000,
      });
    });
    // A demo claim.
    await scopes("guest_claim", true);
    await claim((await screen("demo")).code, "owner", { ip: "2001:db8:c::1" });
    expect(await scopes("guest_claim")).toHaveLength(1);
  });

  // Break: one network fills the public queue, and every other guest and every signed-in owner's deck is refused or
  // waits behind the one public run.
  it("CONV-11 one network's guests hold their share of the queue's places;a signed-in owner's deck takes none and no public run", async () => {
    const guard = spendStub(env as never);
    const idle = () =>
      vi.waitFor(async () => expect((await guard.snapshot()).pools.convert_public.live).toBe(0), { timeout: 20_000 });
    const rowOf = async (fileId: string) =>
      (await d1("SELECT status, stage, error, guest_scope FROM derived WHERE file_id = ?", fileId))[0];
    const plant = async (scope: unknown, from: number, count: number) => {
      for (let i = from; i < from + count; i++)
        await d1(
          `INSERT INTO derived (file_id, version, owner_kind, status, attempts, run_id, created_at, updated_at, guest_scope)
           VALUES (?, 1, 'guest', 'running', 0, 'planted', ?, ?, ?)`,
          `planted-${i}`,
          Date.now(),
          Date.now(),
          scope,
        );
    };
    await idle();
    await runInDurableObject(guard as never, (_, state: DurableObjectState) => {
      state.storage.sql.exec("DELETE FROM counter WHERE meter = 'convert_guest'");
    });
    const first = await live("guest");
    const mine = (await rowOf((await openedDeck(first.pid)).fileId))?.guest_scope;
    await idle();
    try {
      await plant(mine, 0, GUEST_LIMITS.netQueue);
      const full = await live("guest");
      const refused = (await openedDeck(full.pid)).fileId;
      await vi.waitFor(async () => expect((await rowOf(refused))?.error).toBe("queue_full"), { timeout: 20_000 });
      // Every place a guest with no account may take is taken.
      await plant("another-network", GUEST_LIMITS.netQueue, GUEST_LIMITS.queue - GUEST_LIMITS.netQueue);
      // The public's one place is taken: a signed-in owner's deck runs all the same.
      const lease = await guard.acquire("convert_public", 1800);
      try {
        const owner = await memberOwner();
        const deck = await stage(owner.pid, "d.pptx", validDeck());
        await withConvertOn(async () => {
          expect((await approveStaged(owner.pid, owner.m.sid, [], [deck.fileId], "203.0.113.11")).status).toBe(200);
          await vi.waitFor(
            async () => expect(["running", "done", "failed"]).toContain((await rowOf(deck.fileId))?.status),
            { timeout: 20_000 },
          );
        });
      } finally {
        if (lease.ok) await guard.release(lease.leaseId);
      }
    } finally {
      await d1("DELETE FROM derived WHERE run_id = 'planted'");
    }
  });

  // Break: guests use up the containers' day, and members' conversions stop with it.
  it("COST-16 guest conversions have their own share of the container seconds", async () => {
    // Created while the share still has room: with it spent, a create of a deck is refused.
    const { pid } = await live("guest");
    const sendRest = await createdDeck(pid);
    await capped({ guest_container_seconds_day: 0 }, async () => {
      // Earlier cases spend this network's daily decks, which holds a deck as well (`daily_limit`).
      await runInDurableObject(spendStub(env as never) as never, (_, state: DurableObjectState) => {
        state.storage.sql.exec("DELETE FROM counter WHERE meter = 'convert_guest'");
      });
      // An earlier case's run gives seconds back when it ends.
      await vi.waitFor(
        async () => expect((await spendStub(env as never).snapshot()).pools.convert_public.live).toBe(0),
        { timeout: 20_000 },
      );
      const before = await used("container_seconds");
      await withConvertOn(async () => {
        const fileId = await sendRest();
        expect((await approve(pid, [], [fileId])).status).toBe(200);
        await runAsked(fileId);
        await vi.waitFor(
          async () =>
            expect(await d1("SELECT error FROM derived WHERE file_id = ?", fileId)).toEqual([
              { error: "daily_budget" },
            ]),
          { timeout: 20_000 },
        );
      });
      // Not `toBe`: an earlier case's run frees its place first and gives its seconds back after.
      expect(await used("container_seconds")).toBeLessThanOrEqual(before);
    });
  });

  // Break: guests' uploads spend the operations that members' uploads need, and everyone's stop.
  it("COST-16 guests with their share of R2 operations spent are refused, and a member is not", async () => {
    await capped({ guest_r2_a_day: 0 }, async () => {
      const bytes = validPdf();
      const guest = await live("guest");
      const refused = await createStage(guest.pid, "a.pdf", bytes.length, `share-${guest.pid}`);
      expect([refused.status, refused.body.code]).toEqual([429, "rate_limited"]);
      const owner = await memberOwner();
      const mine = await stageAs(owner.pid, owner.m.sid, bytes);
      expect(mine.status, JSON.stringify(mine.body)).toBe(200);
    });
  });

  // Break: a network's files are not one count, or guests stop a signed-in member.
  it("DROP-05 guests are counted by network, an IPv6 /48 as one, a resume once, and a spent count never stops a member", async () => {
    const guard = spendStub(env as never);
    await guard.setOverrides({ guest_drop_net_day: 2 });
    try {
      const [a, b] = ["2001:db8:57:7::1", "2001:db8:57:8::2"];
      const { pid } = await live("guest");
      const bytes = validPdf();
      const add = (seed: string, ip: string) => createStage(pid, `${seed}.pdf`, bytes.length, `${seed}-${pid}`, { ip });
      expect([(await add("one", a)).status, (await add("one", b)).status]).toEqual([201, 200]);
      expect((await add("two", b)).status).toBe(201);
      const third = await add("three", a);
      expect([third.status, third.body.code]).toEqual([429, "rate_limited"]);
      expect((await view(pid)).staged).toHaveLength(2);

      const owner = await memberOwner();
      const text = JSON.stringify({ name: "m.pdf", bytes: bytes.length, fingerprint: await hex(`m-${owner.pid}`) });
      const made = await api(
        "/api/stage",
        as(owner.m.sid, {
          body: text,
          auth: owner.pid,
          ip: a,
          headers: { "Content-Length": String(new TextEncoder().encode(text).length) },
        }),
      );
      expect(made.status).toBe(201);
    } finally {
      await guard.setOverrides({});
    }
  });
});
