// The library's live-change frame and Try Again: an accepted write tells the writer's own sockets and nobody else's,
// and a retry starts through the one conversion path with its meter. Rows are written through env.DB. Project `worker`.
import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { spendFor } from "../src/worker/spend/guard.ts";
import { userLibraryStub } from "../src/worker/stubs.ts";
import { api, cookie, d1, hex, member, openSocket } from "./harness.ts";
import { libraryFile } from "./library-live.ts";

type Who = Awaited<ReturnType<typeof member>>;
// biome-ignore lint/suspicious/noExplicitAny: library pages are read by field
type Body = Record<string, any>;
/** `vars: {}` makes the call wait for the work the route leaves to `waitUntil`. */
const call = (m: Who, method: string, path: string, body: unknown = {}) =>
  api<Body>(path, { method, headers: cookie(m.sid).headers, body, vars: {} });
const socketOf = (m: Who) => openSocket("/api/library/ws", { headers: cookie(m.sid).headers });
const derived = (fileId: string, status: string, error: string | null = null) =>
  d1(
    `INSERT INTO derived (file_id, version, owner_kind, status, error, attempts, run_id, created_at, updated_at)
     VALUES (?, 1, 'library', ?, ?, 0, 'old-run', 1, ?)`,
    fileId,
    status,
    error,
    Date.now(),
  );
const derivedOf = async (fileId: string) => (await d1("SELECT * FROM derived WHERE file_id = ?", fileId))[0];

describe("a library write tells the user's open pages", () => {
  // LIB-16: the frame is the user object's, and says nothing but that the list changed.
  it.each([
    ["a rename", "PATCH", (id: string) => `/api/library/${id}`, { name: "Renamed" }],
    ["a move to the trash", "POST", (id: string) => `/api/library/${id}/trash`, {}],
  ])("LIB-16 %s reaches the writer's socket, and not another user's", async (_name, method, path, body) => {
    const [a, b] = [await member(), await member()];
    const f = await libraryFile(a.id);
    const [mine, theirs] = [await socketOf(a), await socketOf(b)];
    expect((await call(a, method, path(f.id), body)).status).toBe(200);
    expect(await mine.waitFor((x) => x.t === "changed")).toEqual({ t: "changed" });
    // Frames reach a socket in the order its object sent them, so B's own quota frame is the barrier.
    await userLibraryStub(env, b.id).quota();
    await theirs.waitFor((x) => x.t === "quota");
    expect(theirs.frames.map((x) => x.t)).not.toContain("changed");
    mine.close();
    theirs.close();
  });

  // The page that is not uploading sees the upload come and go without a reload.
  it("LIB-16 an upload's start and its cancel reach the user's other open page", async () => {
    const m = await member();
    const other = await socketOf(m);
    const created = await api<Body>("/api/uploads", {
      body: { name: "deck.pptx", bytes: 1000, fingerprint: await hex("frames") },
      ...cookie(m.sid),
    });
    expect(created.status).toBe(201);
    await other.waitFor((x) => x.t === "changed");
    const seen = other.frames.length;
    const gone = await api<Body>(`/api/uploads/${created.body.uploadId}`, { method: "DELETE", ...cookie(m.sid) });
    expect(gone.status).toBe(204);
    await other.waitFor((x) => x.t === "changed", 5000, seen);
    other.close();
  });

  it.each([
    ["a rename to an empty name", "PATCH", (id: string) => `/api/library/${id}`, { name: "" }],
    ["a rename of a foreign file", "PATCH", (_id: string) => "/api/library/nobody", { name: "x" }],
    ["a retry of a file that is not failed", "POST", (id: string) => `/api/library/${id}/retry`, {}],
  ])("LIB-16 %s is refused and sends no frame", async (_name, method, path, body) => {
    const m = await member();
    const f = await libraryFile(m.id);
    const sock = await socketOf(m);
    expect((await call(m, method, path(f.id), body)).status).toBeGreaterThanOrEqual(400);
    await userLibraryStub(env, m.id).quota();
    await sock.waitFor((x) => x.t === "quota");
    expect(sock.frames.map((x) => x.t)).not.toContain("changed");
    sock.close();
  });
});

describe("Try Again on a failed conversion", () => {
  it("starts a new run through the conversion path", async () => {
    const m = await member();
    const f = await libraryFile(m.id);
    await derived(f.id, "failed", "interrupted");
    const res = await call(m, "POST", `/api/library/${f.id}/retry`);
    expect(res.status).toBe(202);
    expect(res.body.derived.state).toBe("preparing");
    expect((await derivedOf(f.id))?.run_id).not.toBe("old-run");
  });

  // LIB-01: a foreign id answers as an unknown one, and its run is untouched.
  it("LIB-01 another user's file is not_found and its run is left alone", async () => {
    const [a, b] = [await member(), await member()];
    const f = await libraryFile(a.id);
    await derived(f.id, "failed", "interrupted");
    const res = await call(b, "POST", `/api/library/${f.id}/retry`);
    expect([res.status, res.body.code]).toEqual([404, "not_found"]);
    expect((await derivedOf(f.id))?.run_id).toBe("old-run");
  });

  it.each([
    ["a finished run", "done"],
    ["a run still going", "running"],
  ])("refuses %s and leaves the run as it is", async (_name, status) => {
    const m = await member();
    const f = await libraryFile(m.id);
    await derived(f.id, status);
    const res = await call(m, "POST", `/api/library/${f.id}/retry`);
    expect([res.status, res.body.code]).toEqual([400, "bad_request"]);
    expect([(await derivedOf(f.id))?.status, (await derivedOf(f.id))?.run_id]).toEqual([status, "old-run"]);
  });

  it("refuses a failure that may not run again", async () => {
    const m = await member();
    const f = await libraryFile(m.id);
    await derived(f.id, "failed", "too_large");
    expect((await call(m, "POST", `/api/library/${f.id}/retry`)).status).toBe(400);
    expect((await derivedOf(f.id))?.run_id).toBe("old-run");
  });

  // COST-03: a retry counts like a start; past the day's take it starts nothing.
  it("COST-03 past the per-day cap it is refused and starts nothing", async () => {
    const m = await member();
    const f = await libraryFile(m.id);
    await derived(f.id, "failed", "interrupted");
    // The account's day holds 20 starts: spend them all.
    expect((await spendFor(env, () => ({})).take("convert_user", 20, m.id)).ok).toBe(true);
    const res = await call(m, "POST", `/api/library/${f.id}/retry`);
    expect([res.status, res.body.code]).toEqual([429, "rate_limited"]);
    expect((await derivedOf(f.id))?.status).toBe("skipped");
  });

  // A refusal before the take leaves the failed row failed, so Try Again stays on the file.
  it.each([
    ["conversion off", { ext: "pptx" }, "convert", "off", 0],
    ["video conversion off", { ext: "mp4" }, "convert_video", "off", 0],
    ["a full queue", { ext: "pptx" }, null, "", 5],
  ])("COST-03 %s is convert_unavailable and the failed row stays failed", async (_name, file, key, value, queued) => {
    const m = await member();
    const f = await libraryFile(m.id, file);
    await derived(f.id, "failed", "interrupted");
    for (let i = 0; i < queued; i++) await derived((await libraryFile(m.id)).id, "queued");
    if (key) await d1("INSERT OR REPLACE INTO setting (key, value, updated_at) VALUES (?, ?, 0)", key, value);
    try {
      const res = await call(m, "POST", `/api/library/${f.id}/retry`);
      expect([res.status, res.body.code]).toEqual([503, "convert_unavailable"]);
      expect([(await derivedOf(f.id))?.status, (await derivedOf(f.id))?.run_id]).toEqual(["failed", "old-run"]);
    } finally {
      if (key) await d1("DELETE FROM setting WHERE key = ?", key);
    }
  });
});
