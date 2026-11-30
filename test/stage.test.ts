// Add a File over HTTP: a phone stages files by multipart under /api/stage, the owner's phone approves them (listed and
// staged together), a guest's screen tap approves its own, and every end of a session purges them. Each case names the
// break that must turn it red.
import { runInDurableObject } from "cloudflare:test";
import { env, exports } from "cloudflare:workers";
import { describe, expect, it, vi } from "vitest";
import { convertDepsFor } from "../src/worker/convert/deps.ts";
import { startConversion } from "../src/worker/convert/start.ts";
import {
  api,
  claim,
  d1,
  hex,
  member,
  ORIGIN,
  pair,
  r2Has,
  type Sock,
  screen,
  screenObject,
  screenSocket,
  stagePut,
  withConvertOn,
} from "./harness.ts";
import { as, libraryFile, listed, pairedMember } from "./library-live.ts";
import { validDeck, validJpeg, validPdf } from "./zip-builder.ts";

const OFF = env.GUEST_DROP === "off";

interface Made {
  uploadId: string;
  fileId: string;
}
const createStage = async (pid: string, name: string, bytes: number, seed: string, extra: object = {}) =>
  api<Made & { code?: string }>("/api/stage", {
    body: { name, bytes, fingerprint: await hex(seed), ...extra },
    auth: pid,
  });
const putPart = async (pid: string, id: string, bytes: Uint8Array) => {
  const res = await exports.default.fetch(
    new Request(`${ORIGIN}/api/stage/${id}/parts/1`, {
      method: "PUT",
      headers: { Origin: ORIGIN, Authorization: `Bearer ${pid}`, "Content-Type": "application/octet-stream" },
      body: bytes,
    }),
  );
  await res.text();
  return res.status;
};
const complete = (pid: string, id: string) =>
  api<{ state: string }>(`/api/stage/${id}/complete`, { body: {}, auth: pid });
/** A create under changed Worker vars: a request handed straight to the Worker carries no Content-Length of its own. */
const createWith = async (pid: string, name: string, bytes: number, seed: string, vars: Record<string, string>) => {
  const body = JSON.stringify({ name, bytes, fingerprint: await hex(seed) });
  return api<Made & { code?: string }>("/api/stage", {
    body,
    auth: pid,
    vars,
    headers: { "Content-Length": String(new TextEncoder().encode(body).length) },
  });
};
let seq = 0;
/** One file staged to the ready state. */
async function stage(pid: string, name = "a.pdf", bytes: Uint8Array = validPdf()) {
  const made = await createStage(pid, name, bytes.length, `stage-${++seq}-${crypto.randomUUID()}`);
  expect(made.status, JSON.stringify(made.body)).toBe(201);
  expect(await putPart(pid, made.body.uploadId, bytes)).toBe(200);
  const done = await complete(pid, made.body.uploadId);
  expect([done.status, done.body.state]).toEqual([200, "ready"]);
  return made.body;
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
/** A signed-in member's phone paired as owner on a live screen, on the library source. */
const memberOwner = async () => {
  const paired = await pairedMember();
  return { ...paired, sock: await screenSocket(paired.scr.sid) };
};
const approveStaged = (pid: string, sid: string, ids: string[], staged: string[]) =>
  api("/api/approve", as(sid, { body: { ids, staged }, auth: pid }));
const frames = (sock: Sock) => JSON.stringify(sock.frames);

describe.skipIf(OFF)("Add a File", () => {
  it("DROP-05 a session's staged bytes stop at the session cap, and the refusal leaves nothing behind", async () => {
    const { pid } = await live("guest");
    const bytes = validPdf();
    const vars = { GUEST_SESSION_MAX_BYTES: String(bytes.length * 2 + 1) };
    const sent = (n: number) => createWith(pid, `c${n}.pdf`, bytes.length, `cap-${pid}-${n}`, vars);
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

  // Break: the item cap is read before the add and written after it, so parallel creates pass it together.
  it("DROP-05 fifteen creates at once leave exactly twelve staged", async () => {
    const { pid } = await live("guest");
    const made = await Promise.all(
      Array.from({ length: 15 }, (_, i) => createStage(pid, `p${i}.pdf`, 20, `race-${pid}-${i}`)),
    );
    expect(made.filter((r) => r.status === 201)).toHaveLength(12);
    expect((await view(pid)).staged).toHaveLength(12);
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
    const claimed = await claim(scr.code, "owner", as(m.sid));
    expect(claimed.status).toBe(200);
    const direct = await screenObject(scr.ref).approve(claimed.body.pid, [], m.id, undefined, ["any"]);
    expect(direct).toEqual({ ok: false, error: "wrong_state" });
  });

  it("DROP-06 a second phone cannot take over the owner pairing", async () => {
    const { scr } = await memberOwner();
    expect((await claim(scr.code, "owner")).status).toBeGreaterThanOrEqual(400);
  });

  it("DROP-06 a confirmed owner on a demo screen, signed out, approves its own staged ids with no tap", async () => {
    const { pid, sock } = await live("demo-owner");
    const one = await stage(pid);
    const ok = await api("/api/approve", { body: { ids: [], staged: [one.fileId] }, auth: pid });
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
    expect((await sock.waitFor((f) => f.t === "open")).t).toBe("open");
  });

  it("DROP-06 a member owner's phone approves its own staged ids, with no tap", async () => {
    const { pid, m, sock } = await memberOwner();
    const one = await stage(pid);
    const ok = await approveStaged(pid, m.sid, [], [one.fileId]);
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
    expect((await sock.waitFor((f) => f.t === "open")).t).toBe("open");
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

  // Break: the create takes a guest's deck whatever the convert switch says.
  it("a guest's deck is refused at create with its reason while conversion is not open to guests, and leaves no row", async () => {
    const { pid } = await live("guest");
    const refused = await createStage(pid, "d.pptx", validDeck().length, `deck-${pid}`);
    expect([refused.status, refused.body.code]).toEqual([415, "file_type_refused"]);
    expect((await view(pid)).staged).toEqual([]);
    const owner = await live("demo-owner");
    const made = await createStage(owner.pid, "d.pptx", validDeck().length, `deck-${owner.pid}`);
    expect(made.status, "an owner's deck converts under account_only").toBe(201);
  });

  // Break: the approve body leaves the staged ids out (the demo flow's whole path).
  it("DEMO a signed-out owner on a demo screen adds an image and a PDF, approves with the list, and opens on it", async () => {
    const { pid, sock } = await live("demo-owner");
    const photo = await stagePut(pid, validJpeg(), { name: "Site Photo.jpg" });
    const pdf = await stagePut(pid, validPdf(), { name: "Handout.pdf" });
    expect([photo.body.state, pdf.body.state]).toEqual(["ready", "ready"]);
    const rows = (await view(pid)).staged as { id: string; ready: boolean }[];
    expect(rows.map((r) => [r.id, r.ready]).sort()).toEqual(
      [
        [photo.fileId, true],
        [pdf.fileId, true],
      ].sort(),
    );
    const ok = await api("/api/approve", { body: { ids: [], staged: [photo.fileId, pdf.fileId] }, auth: pid });
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
    expect((await sock.waitFor((f) => f.t === "open")).t).toBe("open");
    const after = (await api<{ state: string; items: { name: string }[] }>("/api/pair/state", { auth: pid })).body;
    expect(after.items.map((i) => i.name).sort()).toEqual(["Handout.pdf", "Site Photo.jpg"]);
  });

  // Break: DELETE answers only to an upload id, so a removed row of the phone's view stays on the server.
  it("DELETE by the staged row's file id removes the row and its bytes", async () => {
    const { pid } = await live("guest");
    const one = await stagePut(pid, validPdf(), { name: "a.pdf" });
    const gone = await api(`/api/stage/${one.fileId}`, { method: "DELETE", auth: pid });
    expect(gone.status).toBe(204);
    expect((await view(pid)).staged).toEqual([]);
  });

  // Break: a repeated approve writes a second derived row. The default switch refuses before any take, so a refusal
  // spends nothing; a live run is claimed before its take (convert/start.ts), so it is `exists` and spends nothing either.
  it("CONV a repeated approve of a staged deck leaves one derived row and takes nothing", async () => {
    const { pid, m } = await memberOwner();
    const deck = await stage(pid, "d.pptx", validDeck());
    for (let i = 0; i < 2; i++) expect((await approveStaged(pid, m.sid, [], [deck.fileId])).status).toBe(200);
    await vi.waitFor(async () =>
      expect(await d1("SELECT count(*) AS n FROM derived WHERE file_id = ?", deck.fileId)).toEqual([{ n: 1 }]),
    );
    const again = await startConversion(convertDepsFor(env), {
      ownerKind: "guest",
      fileId: deck.fileId,
      version: 1,
      profile: "full",
      scope: "x",
      target: { kind: "guest", screenRef: "x" },
    });
    expect(again).toEqual({ state: "skipped", code: "account_only" });
    expect(await d1("SELECT count(*) AS n FROM derived WHERE file_id = ?", deck.fileId)).toEqual([{ n: 1 }]);
  });

  it("DROP-17 nothing staged reaches the screen: its view holds a count of ready files and no name, id or type", async () => {
    const { pid, sock, scr } = await live("guest");
    const one = await stage(pid, "secret-name.pdf");
    const poll = await api<Record<string, unknown>>("/api/screen/state", { auth: scr.sid });
    expect(poll.body.stagedCount).toBe(1);
    sock.send({ t: "ping" });
    const text = `${JSON.stringify(poll.body)}${frames(sock)}`;
    for (const secret of ["secret-name", one.fileId, one.uploadId, "g/"]) expect(text, secret).not.toContain(secret);
  });

  it("DROP-18 a client-made thumbnail is refused at create, and the phone's staged view holds only the named keys", async () => {
    const { pid } = await live("guest");
    const made = await createStage(pid, "t.pdf", validPdf().length, `thumb-${pid}`, {
      thumbnail: "data:image/png;base64,AAAA",
    });
    expect([made.status, made.body.code]).toEqual([400, "bad_request"]);
    await stage(pid);
    const staged = (await api<{ staged: object[] }>("/api/pair/state", { auth: pid })).body.staged;
    expect(Object.keys(staged[0] as object).sort()).toEqual(["id", "name", "ready", "size", "type"]);
  });

  it("D10 an owner approves listed and staged files together, and an uploading file is wrong_state", async () => {
    const { pid, m, sock } = await memberOwner();
    const file = await libraryFile(m.id);
    const items = (await listed(pid, m.sid)).body.items;
    expect(items.map((i) => i.name)).toContain(file.name);
    const ready = await stage(pid);
    const bytes = validPdf();
    const pending = await createStage(pid, "p.pdf", bytes.length, `pending-${pid}`);
    expect(pending.status).toBe(201);
    const early = await approveStaged(pid, m.sid, [], [pending.body.fileId]);
    expect([early.status, early.body.code]).toEqual([409, "wrong_state"]);
    const listedId = items.find((i) => i.name === file.name)?.id as string;
    const ok = await approveStaged(pid, m.sid, [listedId], [ready.fileId]);
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
    await sock.waitFor((f) => f.t === "open");
  });

  it("DROP-07 Cancel, and an unchecked file at approve, purge the row and the bytes", async () => {
    const { pid, m } = await memberOwner();
    const [keep, unchecked, cancelled] = [
      await stage(pid, "k.pdf"),
      await stage(pid, "u.pdf"),
      await stage(pid, "c.pdf"),
    ];
    const key = async (id: string) => String((await guestRows(id))[0]?.r2_key);
    const keys = {
      keep: await key(keep.fileId),
      unchecked: await key(unchecked.fileId),
      cancelled: await key(cancelled.fileId),
    };
    expect((await api(`/api/stage/${cancelled.uploadId}`, { method: "DELETE", auth: pid })).status).toBe(204);
    expect((await guestRows(cancelled.fileId))[0]?.deleted_at).not.toBeNull();
    expect(await r2Has("GUEST_FILES", keys.cancelled)).toBe(false);
    const ok = await approveStaged(pid, m.sid, [], [keep.fileId]);
    expect(ok.status).toBe(200);
    expect((await guestRows(unchecked.fileId))[0]?.deleted_at).not.toBeNull();
    expect(await r2Has("GUEST_FILES", keys.unchecked)).toBe(false);
    expect((await guestRows(keep.fileId))[0]?.deleted_at).toBeNull();
    expect(await r2Has("GUEST_FILES", keys.keep)).toBe(true);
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
    const budget = String(bytes.length + 5);
    await d1(
      "INSERT INTO guest_file (session_id, r2_key, bytes, type, sha256, name, created_at) VALUES ('legacy-1', 'g/legacy-1', ?, 'pdf', '', 'f.pdf', ?)",
      bytes.length,
      Date.now(),
    );
    try {
      const res = await createWith(pid, "b.pdf", bytes.length, `budget-${pid}`, { GUEST_STORAGE_BUDGET_BYTES: budget });
      expect([res.status, res.body.code]).toEqual([507, "storage_full"]);
    } finally {
      await d1("DELETE FROM guest_file WHERE session_id = 'legacy-1'");
    }
  });
});
