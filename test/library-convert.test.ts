// Conversion reliability and library writes through the public routes and jobs: stopped conversions restart on the
// sweep, a trash or purge stops a running one, the Sample Deck is saved like an upload, the switches and the export cap
// bind, a trashed folder leaves with its files, and a write tells the user's open pages and Try Again starts a run.
// Rows are written through env.DB. Project `worker`.
import { runDurableObjectAlarm, runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { dbOf } from "../src/worker/auth/db.ts";
import { configFor } from "../src/worker/config.ts";
import { convertDepsFor } from "../src/worker/convert/deps.ts";
import type { ConvertDeps } from "../src/worker/convert/deps-types.ts";
import { startConversion, startNextQueued } from "../src/worker/convert/start.ts";
import { sweepConversions } from "../src/worker/convert/sweep.ts";
import { LATE_WRITE_WINDOW_MS, purgeDueFiles } from "../src/worker/library/purge.ts";
import { addSample } from "../src/worker/library/sample.ts";
import { fileRow } from "../src/worker/library/store.ts";
import { purgeDepsFor } from "../src/worker/library/wiring.ts";
import { spendFor } from "../src/worker/spend/guard.ts";
import { userLibraryStub } from "../src/worker/stubs.ts";
import { uploadDepsFor } from "../src/worker/uploads/deps.ts";
import { abortAllFor } from "../src/worker/uploads/pipeline.ts";
import { api, cookie, d1, hex, member, openSocket } from "./harness.ts";
import { asMember, libraryFile, type Who } from "./library-live.ts";

// biome-ignore lint/suspicious/noExplicitAny: library pages are read by field
type Body = Record<string, any>;
/** `vars: {}` makes the call wait for the work the route leaves to `waitUntil`. */
const post = (m: Who, path: string, body: unknown = {}, headers: Record<string, string> = {}) =>
  api<Body>(path, { headers: { ...cookie(m.sid).headers, ...headers }, body, vars: {} });
const get = (m: Who, path: string, vars?: Record<string, string>) =>
  api<Body>(path, { ...cookie(m.sid), ...(vars ? { vars } : {}) });
const call = (m: Who, method: string, path: string, body: unknown = {}) =>
  asMember<Body>(m, path, body, { method, vars: {} });
const socketOf = (m: Who) => openSocket("/api/library/ws", { headers: cookie(m.sid).headers });
const derivedOf = async (fileId: string) => (await d1("SELECT * FROM derived WHERE file_id = ?", fileId))[0];
const setSwitch = (key: string, value: string) =>
  d1("INSERT OR REPLACE INTO setting (key, value, updated_at) VALUES (?, ?, 0)", key, value);
const clearSwitch = (key: string) => d1("DELETE FROM setting WHERE key = ?", key);
/** A derived row as a past run left it. */
// The day-limit cases run at a fixed noon: near UTC midnight a row written at the day's start is also "a moment ago".
const DAY_START = Date.UTC(2026, 5, 15);
const sweepAtNoon = () => sweepConversions({ ...convertDepsFor(env), now: () => DAY_START + 12 * 3_600_000 });
const planted = (
  fileId: string,
  o: { status: string; error?: string | null; runId?: string | null; at?: number; created?: number },
) =>
  d1(
    `INSERT INTO derived (file_id, version, owner_kind, status, error, attempts, run_id, created_at, updated_at)
     VALUES (?, 1, 'library', ?, ?, 0, ?, ?, ?)`,
    fileId,
    o.status,
    o.error ?? null,
    o.runId === undefined ? "old-run" : o.runId,
    o.created ?? 1,
    o.at ?? 1,
  );

describe("the convert sweep restarts what stopped for a reason that has passed", () => {
  // CONV-11 queue exhaustion: a refusal is a wait, not an end.
  it.each([
    ["a full queue", { ext: "pptx" }, { status: "skipped", error: "queue_full" }],
    ["a switch that was off", { ext: "pptx" }, { status: "skipped", error: "off" }],
    ["a type that had no converter", { ext: "gif" }, { status: "failed", error: "unsupported" }],
    ["a Sample row queued with no run", { ext: "pptx" }, { status: "queued", error: null, runId: null }],
  ])("CONV-11 %s: one sweep starts a new run", async (_name, file, row) => {
    const m = await member();
    const f = await libraryFile(m.id, file);
    await planted(f.id, row);
    const swept = await sweepConversions(convertDepsFor(env));
    expect(swept.retried).toBeGreaterThanOrEqual(1);
    const after = await derivedOf(f.id);
    expect(after?.run_id).toEqual(expect.any(String));
    expect(after?.run_id).not.toBe("old-run");
    expect(after?.status).not.toBe("skipped");
  });

  // CONV-08 cost amplification: only a row that can run is started, and a done run is never touched.
  it.each([
    [
      "a trashed file",
      { ext: "pptx", trashed_at: 1, purge_after: Date.now() + 1e9 },
      { status: "skipped", error: "off" },
    ],
    ["a type still unsupported", { ext: "xyz" }, { status: "failed", error: "unsupported" }],
    ["a skip written a moment ago", { ext: "pptx" }, { status: "skipped", error: "queue_full", at: Date.now() }],
    ["a finished run", { ext: "pptx" }, { status: "done", error: null }],
    ["a final failure", { ext: "pptx" }, { status: "failed", error: "too_large" }],
    ["a file of a suspended user", { ext: "pptx" }, { status: "skipped", error: "off" }, { suspended_at: 1 }],
  ])("CONV-08 %s is left as it is", async (_name, file, row, user: Record<string, number> = {}) => {
    const m = await member(undefined, user);
    const f = await libraryFile(m.id, file);
    await planted(f.id, row);
    await sweepConversions(convertDepsFor(env));
    const after = await derivedOf(f.id);
    expect([after?.status, after?.run_id]).toEqual([row.status, "old-run"]);
  });

  // The day's take is spent per start: retrying a skip that followed one would burn the allowance for no work.
  it("CONV-08 a skip after today's take is left as it is", async () => {
    const f = await libraryFile((await member()).id);
    await planted(f.id, { status: "skipped", error: "daily_limit", at: DAY_START });
    await sweepAtNoon();
    expect([(await derivedOf(f.id))?.status, (await derivedOf(f.id))?.run_id]).toEqual(["skipped", "old-run"]);
  });

  // Break: a start the Converter never takes keeps its unit, so each 5-minute retry spends the day's allowance again.
  it.each([
    ["a Converter that holds another run", async () => "busy"],
    [
      "an enqueue that throws",
      async () => {
        throw new Error("unreachable");
      },
    ],
  ])("CONV-08 %s gives back the day's unit the start took", async (_name, enqueue) => {
    const m = await member();
    const f = await libraryFile(m.id, { ext: "pptx" });
    const deps = { ...convertDepsFor(env), converter: () => ({ enqueue }) } as unknown as ConvertDeps;
    const start = { ownerKind: "library", fileId: f.id, version: 1, profile: "full", scope: m.id } as const;
    expect(await startConversion(deps, { ...start, target: { kind: "library", userId: m.id } })).toEqual({
      state: "skipped",
      code: "busy",
    });
    expect((await spendFor(env, () => ({})).take("convert_user", 40, m.id)).ok).toBe(true);
  });

  it("CONV-11 a skip after yesterday's take is retried, a restored file's cancelled run converts", async () => {
    const m = await member();
    const yesterday = await libraryFile(m.id);
    await planted(yesterday.id, { status: "skipped", error: "daily_limit", at: DAY_START - 1 });
    const restored = await libraryFile(m.id);
    await planted(restored.id, { status: "running", runId: "live", at: Date.now() });
    expect((await post(m, `/api/library/${restored.id}/trash`)).status).toBe(200);
    expect((await post(m, `/api/library/${restored.id}/restore`)).status).toBe(200);
    await d1("UPDATE derived SET updated_at = 1 WHERE file_id = ?", restored.id);
    await sweepAtNoon();
    for (const f of [yesterday, restored]) expect((await derivedOf(f.id))?.run_id).not.toMatch(/^(old-run|live)$/);
  });

  it("CONV-11 one user's backlog takes 5 rows of a sweep, so another user's stopped file still converts", async () => {
    const [busy, other] = [await member(), await member()];
    for (let i = 0; i < 7; i++)
      await planted((await libraryFile(busy.id)).id, { status: "skipped", error: "off", at: 1 + i });
    const f = await libraryFile(other.id);
    await planted(f.id, { status: "skipped", error: "off", at: 100 });
    await sweepConversions(convertDepsFor(env));
    const untouched = (
      await d1(
        "SELECT file_id FROM derived WHERE error = 'off' AND file_id IN (SELECT id FROM library_file WHERE user_id = ?)",
        busy.id,
      )
    ).length;
    expect(untouched).toBe(2);
    expect((await derivedOf(f.id))?.run_id).not.toBe("old-run");
  });

  it("CONV-11 a Sample row with no run holds no queue slot, so five of a user's live runs still leave it room", async () => {
    const m = await member();
    for (let i = 0; i < 5; i++)
      await planted((await libraryFile(m.id)).id, { status: "running", runId: `r${i}`, at: Date.now() });
    const f = await libraryFile(m.id);
    await planted(f.id, { status: "queued", runId: null });
    await sweepConversions(convertDepsFor(env));
    // Five live runs fill the user's queue: the Sample row is skipped as a full queue, not left holding a slot.
    expect(await derivedOf(f.id)).toMatchObject({ status: "skipped", error: "queue_full" });
  });
});

describe("a finished run frees its slot for the user's waiting file", () => {
  it("CONV-11 a sixth upload waits as preparing; ended runs free slots the waiting files fill, never past five", async () => {
    const m = await member();
    const live: string[] = [];
    for (let i = 0; i < 5; i++) {
      const f = await libraryFile(m.id);
      await planted(f.id, { status: "running", runId: `r${i}`, at: Date.now() });
      live.push(f.id);
    }
    const waiting: string[] = [];
    for (let i = 0; i < 4; i++) {
      const f = await libraryFile(m.id);
      await planted(f.id, { status: "skipped", error: "queue_full", at: Date.now() + i });
      waiting.push(f.id);
    }
    expect((await fileRow(dbOf(env.DB), m.id, waiting[0] as string))?.derived.state).toBe("preparing");
    const byStatus = async () =>
      (
        await d1(
          "SELECT CASE WHEN status = 'skipped' THEN 'waiting' ELSE 'live' END AS s, count(*) AS n FROM derived WHERE file_id IN (SELECT id FROM library_file WHERE user_id = ?) AND status != 'done' GROUP BY s ORDER BY s",
          m.id,
        )
      ).map((r) => [r.s, r.n]);

    await startNextQueued(convertDepsFor(env), m.id);
    expect(await byStatus()).toEqual([
      ["live", 5],
      ["waiting", 4],
    ]);

    // Three runs ended since the last drain: two drains fill all three slots.
    await d1("UPDATE derived SET status = 'done' WHERE file_id IN (?, ?, ?)", live[0], live[1], live[2]);
    await Promise.all([startNextQueued(convertDepsFor(env), m.id), startNextQueued(convertDepsFor(env), m.id)]);
    expect(await byStatus()).toEqual([
      ["live", 5],
      ["waiting", 1],
    ]);
  });
});

describe("the queue cap holds under racing starts", () => {
  it("CONV-11 six starts at once on a user with room for five leave five running and one waiting", async () => {
    const m = await member();
    const files = await Promise.all(Array.from({ length: 6 }, () => libraryFile(m.id, { ext: "pptx" })));
    await Promise.all(
      files.map((f) =>
        startConversion(convertDepsFor(env), {
          ownerKind: "library",
          fileId: f.id,
          version: 1,
          profile: "full",
          scope: m.id,
          target: { kind: "library", userId: m.id },
        }),
      ),
    );
    const rows = await d1(
      "SELECT status, count(*) AS n FROM derived WHERE file_id IN (SELECT id FROM library_file WHERE user_id = ?) GROUP BY status ORDER BY status",
      m.id,
    );
    expect(rows.map((r) => [r.status, r.n])).toEqual([
      ["queued", 5],
      ["skipped", 1],
    ]);
  });

  it("CONV-11 a refused restart leaves the oldest waiting file first in line", async () => {
    const m = await member();
    for (let i = 0; i < 5; i++)
      await planted((await libraryFile(m.id)).id, { status: "running", runId: `r${i}`, at: Date.now() });
    const oldest = await libraryFile(m.id);
    await planted(oldest.id, { status: "skipped", error: "queue_full", created: 10, at: 10 });
    await planted((await libraryFile(m.id)).id, { status: "skipped", error: "queue_full", created: 20, at: 20 });
    await startNextQueued(convertDepsFor(env), m.id);
    await d1("UPDATE derived SET status = 'done' WHERE run_id = 'r0'");
    await startNextQueued(convertDepsFor(env), m.id);
    expect((await derivedOf(oldest.id))?.status).toBe("queued");
  });
});

describe("a trash or a purge stops a running conversion", () => {
  const running = async (m: Who, over: Record<string, string | number | null> = {}) => {
    const f = await libraryFile(m.id, over);
    await planted(f.id, { status: "running", runId: "live", at: Date.now() });
    return f;
  };

  // CONV-12 work continues after delete.
  it("CONV-12 trashing a file cancels its run", async () => {
    const m = await member();
    const f = await running(m);
    expect((await post(m, `/api/library/${f.id}/trash`)).status).toBe(200);
    expect(await derivedOf(f.id)).toMatchObject({ status: "cancelled" });
  });

  it("CONV-12 trashing a folder cancels the runs of the files inside it, and no one else's", async () => {
    const [m, other] = [await member(), await member()];
    const folder = (await post(m, "/api/library/folders", { name: "Course" })).body.id as string;
    const [inside, outside, theirs] = [await running(m, { folder_id: folder }), await running(m), await running(other)];
    expect((await post(m, "/api/library/trash", { folders: [folder] })).status).toBe(200);
    const status = async (f: { id: string }) => (await derivedOf(f.id))?.status;
    expect([await status(inside), await status(outside), await status(theirs)]).toEqual([
      "cancelled",
      "running",
      "running",
    ]);
  });

  it("LIB-08 a purge alarm that finished pass 1 arms the next alarm for pass 2", async () => {
    const m = await member();
    const f = await libraryFile(m.id, { trashed_at: 1, purge_after: 1 });
    const stub = userLibraryStub(env, m.id);
    await stub.kickPurge(m.id);
    await runDurableObjectAlarm(stub);
    expect((await d1("SELECT status FROM library_file WHERE id = ?", f.id))[0]?.status).toBe("purged");
    const next = await runInDurableObject(stub, (_o, state) => state.storage.getAlarm());
    expect(next).toBeGreaterThan(Date.now() + 1_860_000 - 60_000);
  });

  it("CONV-12 the purge of a due file cancels its run before the bytes go", async () => {
    const m = await member();
    const f = await running(m, { trashed_at: 1, purge_after: 1 });
    await purgeDueFiles(env, { userId: m.id, budget: { rounds: 5 } }, { ...purgeDepsFor(env), now: () => Date.now() });
    expect(await derivedOf(f.id)).toMatchObject({ status: "cancelled" });
  });

  // LIB-09 / LIB-08: an account's open uploads end before its bytes are deleted.
  it("LIB-08 the account purge aborts every open upload and answers true while a claimed one is left", async () => {
    const m = await member();
    const open = async (seed: string) =>
      (
        await api<Body>("/api/uploads", {
          ...cookie(m.sid),
          body: { name: `${seed}.pptx`, bytes: 10, fingerprint: await hex(seed) },
        })
      ).body.uploadId as string;
    const [a, b] = [await open("a"), await open("b")];
    await d1("UPDATE upload SET completing_at = ? WHERE id = ?", Date.now(), b);
    const config = configFor(env);
    if (!config.ok) throw new Error("config");
    const deps = await uploadDepsFor(env, config.config);
    expect(await abortAllFor(deps, m.id)).toBe(true);
    expect((await d1("SELECT aborted_at FROM upload WHERE id = ?", a))[0]?.aborted_at).not.toBeNull();
    expect((await d1("SELECT aborted_at FROM upload WHERE id = ?", b))[0]?.aborted_at).toBeNull();
    await d1("UPDATE upload SET completing_at = ? WHERE id = ?", 1, b);
    expect(await abortAllFor(deps, m.id)).toBe(false);
    expect((await d1("SELECT reserved_bytes FROM app_user WHERE id = ?", m.id))[0]?.reserved_bytes).toBe(0);
  });
});

describe("the Sample Deck", () => {
  const sample = (m: Who, vars: Record<string, string> = {}) =>
    api<Body>("/api/library/sample", {
      headers: { ...cookie(m.sid).headers, "Idempotency-Key": crypto.randomUUID() },
      body: {},
      vars,
    });

  // LIB-02 quota races: the row and the quota move together, before any byte is stored.
  it("LIB-02 CONV-11 is saved as a ready file, charged to the quota, numbered like any twin, and queued for conversion", async () => {
    const m = await member();
    const [first, second] = [await sample(m), await sample(m)];
    expect([first.status, second.status]).toEqual([201, 201]);
    const names = (await d1("SELECT name FROM library_file WHERE user_id = ? ORDER BY name", m.id)).map((r) => r.name);
    expect(names).toEqual(["Deck 2.pptx", "Deck.pptx"]);
    const files = await d1("SELECT id, status, bytes, sha256, r2_key FROM library_file WHERE user_id = ?", m.id);
    for (const f of files) {
      expect(f.status).toBe("ready");
      expect(f.sha256).toMatch(/^[0-9a-f]{64}$/);
      expect(await env.LIBRARY.head(f.r2_key as string)).not.toBeNull();
      expect((await derivedOf(f.id as string))?.run_id).toEqual(expect.any(String));
    }
    const used = (await d1("SELECT used_bytes FROM app_user WHERE id = ?", m.id))[0]?.used_bytes;
    expect(used).toBe(files.reduce((n, f) => n + (f.bytes as number), 0));
  });

  it("LIB-02 a put that fails takes the row and the charge back and rethrows", async () => {
    const m = await member();
    const broken = { DB: env.DB, LIBRARY: { put: async () => Promise.reject(new Error("r2 down")) } };
    const limits = { quotaBytes: 1e9, maxFiles: 10 };
    await expect(addSample(broken, m.id, new Uint8Array(10), limits, "samplerollback", Date.now())).rejects.toThrow(
      "r2 down",
    );
    expect(await d1("SELECT id FROM library_file WHERE user_id = ?", m.id)).toEqual([]);
    expect((await d1("SELECT used_bytes FROM app_user WHERE id = ?", m.id))[0]?.used_bytes).toBe(0);
  });

  it.each([
    ["the quota", { LIBRARY_QUOTA_BYTES: "1000" }, "quota_exceeded"],
    ["the file count", { LIBRARY_MAX_FILES: "1" }, "library_full"],
  ])("LIB-02 a Sample over %s is refused and leaves no row, no bytes and no conversion", async (_name, vars, code) => {
    const m = await member();
    // One file already: the count case is full, and the quota case is refused on size alone.
    const held = await libraryFile(m.id);
    const refused = await sample(m, vars);
    expect([refused.status >= 400, refused.body.code]).toEqual([true, code]);
    expect((await d1("SELECT id FROM library_file WHERE user_id = ?", m.id)).map((r) => r.id)).toEqual([held.id]);
    expect((await env.LIBRARY.list({ prefix: `u/${m.id}/` })).objects.map((o) => o.key)).toEqual([held.key]);
  });
});

describe("the page's wire", () => {
  // The thumbnail needs a stored bundle: a video that ends at its 720p has one.
  it.each([
    ["done", true],
    ["ready720", true],
    ["running", false],
    ["failed", false],
  ])("a %s conversion gives the row a thumbnail link: %s", async (status, thumbs) => {
    const m = await member();
    const f = await libraryFile(m.id, { ext: "mp4" });
    await planted(f.id, { status, runId: "r", at: Date.now() });
    const row = (await get(m, "/api/library")).body.files.find((x: Body) => x.id === f.id);
    expect(row.thumb !== undefined).toBe(thumbs);
    if (thumbs) expect(row.thumb).toMatch(/\/p\/[^/]+\/t\.webp$/);
  });

  it.each([
    ["pptx", "failed", "start_failed", "failed", "start_failed"],
    ["pptx", "failed", "container exploded at /srv/x", "failed", "internal"],
    // A skip held to the next UTC day heals itself: a file shown as itself keeps its original, any other reads preparing,
    // both with the code. One a switch made leaves the original shown with no code.
    ["pptx", "skipped", "daily_limit", "preparing", "daily_limit"],
    ["jpg", "skipped", "daily_limit", "none", "daily_limit"],
    ["pptx", "skipped", "video_off", "none", undefined],
  ])(
    "CONV-11 a %s file's %s conversion with code %s reaches the row as %s with %s, a code the page words as it is, any other as internal",
    async (ext, status, error, state, code) => {
      const m = await member();
      const f = await libraryFile(m.id, { ext });
      await planted(f.id, { status, error });
      const row = (await get(m, "/api/library")).body.files.find((x: Body) => x.id === f.id);
      expect([row.derived.state, row.derived.code]).toEqual([state, code]);
    },
  );

  it("LIB-01 the 13th tick is refused as up_next_full and the twelve keep their place", async () => {
    const m = await member();
    const made = [];
    for (let i = 0; i < 13; i++) made.push(await libraryFile(m.id, { updated_at: 10 + i }));
    const tick = (f: { id: string }) =>
      api<Body>(`/api/library/${f.id}`, { ...cookie(m.sid), method: "PATCH", body: { selected: true } });
    for (const f of made.slice(0, 12)) expect((await tick(f)).status).toBe(200);
    const refused = await tick(made[12] as { id: string });
    expect([refused.status >= 400, refused.body.code]).toEqual([true, "up_next_full"]);
    expect((await get(m, "/api/library")).body.upNext).toEqual(made.slice(0, 12).map((f) => f.id));
  });

  it("a long folder pages by cursor: 200 rows, then the rest, none twice", async () => {
    const m = await member();
    await d1(
      `WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 205)
       INSERT INTO library_file (id, user_id, name, ext, bytes, version, r2_key, status, created_at, updated_at)
       SELECT 'p' || i, ?1, 'f' || i || '.pptx', 'pptx', 1, 1, 'k' || i, 'ready', 1, i FROM n`,
      m.id,
    );
    const one = (await get(m, "/api/library")).body;
    const two = (await get(m, `/api/library?cursor=${encodeURIComponent(one.next)}`)).body;
    expect([one.files.length, two.files.length, two.next]).toEqual([200, 5, null]);
    expect(new Set([...one.files, ...two.files].map((f: Body) => f.id)).size).toBe(205);
  });

  it("LIB-13 a progress frame reaches the open page, and a preparing row carries its counts", async () => {
    const m = await member();
    const f = await libraryFile(m.id);
    await planted(f.id, { status: "running", runId: "r", at: Date.now() });
    const sock = await openSocket("/api/library/ws", { headers: cookie(m.sid).headers });
    await userLibraryStub(env, m.id).progress(f.id, 1, "rasterize", 3, 10);
    expect(await sock.waitFor((x) => x.t === "progress")).toMatchObject({ id: f.id, done: 3, total: 10 });
    const row = (await get(m, "/api/library")).body.files.find((x: Body) => x.id === f.id);
    expect(row.derived).toMatchObject({ state: "preparing", done: 3, total: 10 });
    sock.close();
  });
});

describe("the switches bind the library routes", () => {
  // COST-01: a switch that is off stops the work it names.
  it("COST-01 uploads off refuses the Sample, previews off hides thumbnails and refuses a preview, export off pauses the export", async () => {
    const m = await member();
    const f = await libraryFile(m.id, { ext: "mp4" });
    await planted(f.id, { status: "done", runId: "r", at: Date.now() });
    expect((await get(m, "/api/library")).body.files[0].thumb).toBeDefined();
    try {
      for (const key of ["uploads", "previews", "export"]) await setSwitch(key, "off");
      const page = (await get(m, "/api/library")).body;
      expect([page.switches.uploads, page.switches.previews, page.switches.export]).toEqual(["off", "off", "off"]);
      expect(page.files[0].thumb).toBeUndefined();
      expect((await post(m, "/api/library/sample")).body.code).toBe("service_busy");
      expect((await post(m, `/api/library/${f.id}/preview`, { asset: "original" })).body.code).toBe("service_busy");
      const exported = await api<Body>(`/api/me/export.zip?k=key-${crypto.randomUUID()}`, {
        headers: { ...cookie(m.sid).headers, "Sec-Fetch-Site": "same-origin" },
      });
      expect(exported.body.code).toBe("export_paused");
    } finally {
      for (const key of ["uploads", "previews", "export"]) await clearSwitch(key);
    }
  });

  it("LIB-10 the fourth export start of a day is refused by the spend guard", async () => {
    const m = await member();
    const start = async () => {
      const res = await api<Body>(`/api/me/export.zip?k=key-${crypto.randomUUID()}`, {
        headers: { ...cookie(m.sid).headers, "Sec-Fetch-Site": "same-origin" },
      });
      return res.status === 200 ? "ok" : res.body.code;
    };
    expect([await start(), await start(), await start(), await start()]).toEqual(["ok", "ok", "ok", "export_limit"]);
  });
});

describe("a trashed folder leaves with its files", () => {
  const NOW = Date.now();
  const trashedFolder = async (m: Who) => {
    const id = (await post(m, "/api/library/folders", { name: "Old Course" })).body.id as string;
    const f = await libraryFile(m.id, { folder_id: id });
    expect((await post(m, "/api/library/trash", { folders: [id] })).status).toBe(200);
    return { id, f };
  };

  // LIB-12 restore and purge never overlap.
  it("LIB-12 a folder made due is gone from the trash list and cannot be restored", async () => {
    const m = await member();
    const { id } = await trashedFolder(m);
    expect((await get(m, "/api/library?view=trash")).body.folders.map((f: Body) => f.id)).toEqual([id]);
    await post(m, "/api/library/trash/delete", { folders: [id] });
    expect((await get(m, "/api/library?view=trash")).body.folders).toEqual([]);
    expect((await post(m, "/api/library/restore", { folders: [id] })).status).toBe(404);
    expect((await d1("SELECT trashed_at FROM library_folder WHERE id = ?", id))[0]?.trashed_at).not.toBeNull();
  });

  it("LIB-08 the folder outlives pass 1 of its files, the run says when pass 2 is due, and pass 2 removes it", async () => {
    const m = await member();
    const { id, f } = await trashedFolder(m);
    await d1("UPDATE library_file SET purge_after = 1 WHERE id = ?", f.id);
    await d1("UPDATE library_folder SET purge_after = 1 WHERE id = ?", id);
    const deps = (now: number) => ({ ...purgeDepsFor(env), now: () => now });
    const first = await purgeDueFiles(env, { userId: m.id, budget: { rounds: 5 } }, deps(NOW));
    expect(first.nextPass2).toBe(NOW + 1_860_000);
    expect((await d1("SELECT id FROM library_folder WHERE id = ?", id)).length).toBe(1);
    const second = await purgeDueFiles(
      env,
      { userId: m.id, budget: { rounds: 5 } },
      deps(NOW + LATE_WRITE_WINDOW_MS + 1),
    );
    expect(second.nextPass2).toBeNull();
    expect(await d1("SELECT id FROM library_folder WHERE id = ?", id)).toEqual([]);
    expect(await d1("SELECT id FROM library_file WHERE id = ?", f.id)).toEqual([]);
  });
});

describe("an admin converts under its own daily cap", () => {
  it("COST-03 an account in ADMIN_EMAILS that spent the member's 40 a day still starts", async () => {
    const m = await member("admin@example.test");
    await spendFor(env, () => ({})).take("convert_user", 40, m.id);
    const start = async () =>
      startConversion(convertDepsFor(env), {
        ownerKind: "library",
        fileId: (await libraryFile(m.id, { ext: "pptx" })).id,
        version: 1,
        profile: "full",
        scope: m.id,
        target: { kind: "library", userId: m.id },
      });
    expect((await start()).state).toBe("queued");
    await spendFor(env, () => ({})).take("convert_user", 59, m.id, true);
    expect(await start()).toMatchObject({ state: "skipped", code: "daily_limit" });
  });
});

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
    await planted(f.id, { status: "failed", error: "interrupted" });
    const res = await call(m, "POST", `/api/library/${f.id}/retry`);
    expect(res.status).toBe(202);
    expect(res.body.derived.state).toBe("preparing");
    expect((await derivedOf(f.id))?.run_id).not.toBe("old-run");
  });

  // LIB-01: a foreign id answers as an unknown one, and its run is untouched.
  it("LIB-01 another user's file is not_found and its run is left alone", async () => {
    const [a, b] = [await member(), await member()];
    const f = await libraryFile(a.id);
    await planted(f.id, { status: "failed", error: "interrupted" });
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
    await planted(f.id, { status });
    const res = await call(m, "POST", `/api/library/${f.id}/retry`);
    expect([res.status, res.body.code]).toEqual([400, "bad_request"]);
    expect([(await derivedOf(f.id))?.status, (await derivedOf(f.id))?.run_id]).toEqual([status, "old-run"]);
  });

  it("refuses a failure that may not run again", async () => {
    const m = await member();
    const f = await libraryFile(m.id);
    await planted(f.id, { status: "failed", error: "too_large" });
    expect((await call(m, "POST", `/api/library/${f.id}/retry`)).status).toBe(400);
    expect((await derivedOf(f.id))?.run_id).toBe("old-run");
  });

  // COST-03: a retry counts like a start; past the day's take it starts nothing.
  it("COST-03 past the per-day cap it is refused and starts nothing", async () => {
    const m = await member();
    const f = await libraryFile(m.id);
    await planted(f.id, { status: "failed", error: "interrupted" });
    // The account's day holds 40 starts: spend them all.
    expect((await spendFor(env, () => ({})).take("convert_user", 40, m.id)).ok).toBe(true);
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
    await planted(f.id, { status: "failed", error: "interrupted" });
    for (let i = 0; i < queued; i++) await planted((await libraryFile(m.id)).id, { status: "queued" });
    if (key) await setSwitch(key, value);
    try {
      const res = await call(m, "POST", `/api/library/${f.id}/retry`);
      expect([res.status, res.body.code]).toEqual([503, "convert_unavailable"]);
      expect([(await derivedOf(f.id))?.status, (await derivedOf(f.id))?.run_id]).toEqual(["failed", "old-run"]);
    } finally {
      if (key) await clearSwitch(key);
    }
  });
});
