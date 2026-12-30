// Conversion reliability and library writes through the public routes and jobs: stopped conversions restart on the
// sweep, a trash or purge stops a running one, the switches and the export cap bind, a trashed folder leaves with its
// files, and Try Again starts a run.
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
import type { UserLibrary } from "../src/worker/do/user-library.ts";
import { LATE_WRITE_WINDOW_MS, purgeDueFiles } from "../src/worker/library/purge.ts";
import { fileRow } from "../src/worker/library/store.ts";
import { purgeDepsFor } from "../src/worker/library/wiring.ts";
import { once } from "../src/worker/routes/library-front.ts";
import { spendFor } from "../src/worker/spend/guard.ts";
import { userLibraryStub } from "../src/worker/stubs.ts";
import { uploadDepsFor } from "../src/worker/uploads/deps.ts";
import { abortAllFor } from "../src/worker/uploads/pipeline.ts";
import { api, cookie, d1, fetchLink, hex, member } from "./harness.ts";
import { approveAs, asMember, converted, libraryFile, listed, pairedMember, type Who } from "./library-live.ts";

// biome-ignore lint/suspicious/noExplicitAny: library pages are read by field
type Body = Record<string, any>;
/** `vars: {}` makes the call wait for the work the route leaves to `waitUntil`. */
const post = (m: Who, path: string, body: unknown = {}, headers: Record<string, string> = {}) =>
  api<Body>(path, { headers: { ...cookie(m.sid).headers, ...headers }, body, vars: {} });
const get = (m: Who, path: string, vars?: Record<string, string>) =>
  api<Body>(path, { ...cookie(m.sid), ...(vars ? { vars } : {}) });
const call = (m: Who, method: string, path: string, body: unknown = {}) =>
  asMember<Body>(m, path, body, { method, vars: {} });
const tree = async (m: Who) => (await get(m, "/api/library/tree")).body;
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
    ["a row queued with no run", { ext: "pptx" }, { status: "queued", error: null, runId: null }],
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

  // Break: no Converter answers and the job counts as a success, or runs that can never settle fail it for good.
  it("CONV-11 a sweep in which every run fails is a failed job; runs untouched for more than a day no longer make it one", async () => {
    const m = await member();
    const HOUR = 3_600_000;
    const run = async (hoursAgo: number) => {
      const { id } = await libraryFile(m.id, { ext: "pptx" });
      await planted(id, { status: "running", at: Date.now() - hoursAgo * HOUR });
      return id;
    };
    const deps = {
      ...convertDepsFor(env),
      gates: async () => ({ ...(await convertDepsFor(env).gates()), mode: "off" as const }),
    };
    const sweep = (bad: string[]) =>
      sweepConversions({
        ...deps,
        converter: (id) =>
          ({
            check: async () => {
              if (bad.includes(id)) throw new Error("no converter");
              return "running";
            },
          }) as never,
      });
    const stuck = [await run(26)];
    expect(await sweep(stuck)).toMatchObject({ checked: 1 });
    stuck.push(await run(50));
    expect(await sweep(stuck)).toMatchObject({ checked: 2 });
    const fresh = await run(1);
    await expect(sweep([...stuck, fresh])).rejects.toThrow("every row failed");
    const good = await run(1);
    expect(await sweep([...stuck, fresh])).toMatchObject({ checked: 4 });
    const gates = async () => {
      throw new Error("no settings");
    };
    await expect(sweepConversions({ ...deps, gates })).rejects.toThrow("no settings");
    await d1("UPDATE derived SET status = 'done' WHERE file_id IN (?, ?, ?, ?)", ...stuck, fresh, good);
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
    expect((await post(m, "/api/library/trash", { files: [restored.id] })).status).toBe(200);
    expect((await post(m, "/api/library/restore", { files: [restored.id] })).status).toBe(200);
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

  it("CONV-11 a row with no run holds no queue slot, so five of a user's live runs still leave it room", async () => {
    const m = await member();
    for (let i = 0; i < 5; i++)
      await planted((await libraryFile(m.id)).id, { status: "running", runId: `r${i}`, at: Date.now() });
    const f = await libraryFile(m.id);
    await planted(f.id, { status: "queued", runId: null });
    await sweepConversions(convertDepsFor(env));
    // Five live runs fill the user's queue: the sixth row is skipped as a full queue, not left holding a slot.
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
    expect((await post(m, "/api/library/trash", { files: [f.id] })).status).toBe(200);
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
    const row = (await tree(m)).files.find((x: Body) => x.id === f.id);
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
      const row = (await tree(m)).files.find((x: Body) => x.id === f.id);
      expect([row.derived.state, row.derived.code]).toEqual([state, code]);
    },
  );

  it("LIB-13 a preparing row carries its counts", async () => {
    const m = await member();
    const f = await libraryFile(m.id);
    await planted(f.id, { status: "running", runId: "r", at: Date.now() });
    await userLibraryStub(env, m.id).progress(f.id, 1, "rasterize", 3, 10);
    const row = (await tree(m)).files.find((x: Body) => x.id === f.id);
    expect(row.derived).toMatchObject({ state: "preparing", done: 3, total: 10 });
  });
});

describe("a video that ends at its 720p", () => {
  // Fault: two rules for "shown", so a finished 720p is served but listed and approved as not converted; or one that a
  // full encode will replace is shown, and the file changes under the screen playing it. Only an HEVC .m4v gets one.
  it.each([
    ["is final", null, 200],
    ["has a full encode running", "video", 404],
  ])("is listed on the phone, and approved as playable only when it %s", async (_name, stage, status) => {
    const { m, scr, pid } = await pairedMember();
    const [f, other] = [await libraryFile(m.id, { ext: "m4v" }), await libraryFile(m.id)];
    await converted(m.id, f);
    await converted(m.id, other);
    await d1("UPDATE derived SET status = 'ready720', stage = ? WHERE file_id = ?", stage, f.id);
    const items = (await listed(pid, m.sid)).body.items as { id: string; preparing?: true }[];
    const row = items.find((i) => i.id === f.ref);
    expect([row?.id, row?.preparing]).toEqual([f.ref, status === 200 ? undefined : true]);
    expect((await approveAs(pid, m.sid, [f.ref])).status).toBe(status);
    const view = await api<Body>("/api/screen/state", { auth: scr.sid });
    expect(view.body.items?.[0]?.derived?.pages).toBe(status === 200 ? 2 : undefined);
    // Neither starts a second run.
    expect((await derivedOf(f.id))?.run_id).toBe("seeded");
  });
});

describe("the switches bind the library routes", () => {
  // COST-01: a switch that is off stops the work it names.
  it("COST-01 previews off hides thumbnails and refuses a preview, export off pauses the export", async () => {
    const m = await member();
    const f = await libraryFile(m.id, { ext: "mp4" });
    await planted(f.id, { status: "done", runId: "r", at: Date.now() });
    expect((await tree(m)).files[0].thumb).toBeDefined();
    try {
      for (const key of ["uploads", "previews", "export"]) await setSwitch(key, "off");
      const page = await tree(m);
      expect([page.switches.uploads, page.switches.previews, page.switches.export]).toEqual(["off", "off", "off"]);
      expect(page.files[0].thumb).toBeUndefined();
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

  // Fault: a person who opens the download and is refused is shown raw JSON.
  it("sends a refused export opened as a page to Account with its reason", async () => {
    const m = await member();
    const open = async (who = m) => {
      const res = await fetchLink(`http://localhost:8787/api/me/export.zip?k=key-${crypto.randomUUID()}`, {
        headers: { ...cookie(who.sid).headers, "Sec-Fetch-Site": "same-origin", "Sec-Fetch-Mode": "navigate" },
      });
      await res.arrayBuffer();
      return res.status === 200 ? "ok" : res.headers.get("Location");
    };
    await userLibraryStub(env, m.id).exportBegin("another");
    expect(await open()).toBe("/account#export=busy");
    await userLibraryStub(env, m.id).exportEnd("another");
    expect([await open(), await open(), await open(), await open()]).toEqual([
      "ok",
      "ok",
      "ok",
      "/account#export=limit",
    ]);
    // Any other refusal reads as failed: a proof grown old.
    await d1("UPDATE phone_session SET reauth_at = 0 WHERE user_id = ?", m.id);
    expect(await open()).toBe("/account#export=failed");
    // And so does a fault: a settled file with no checksum stops the archive.
    const broken = await member();
    await libraryFile(broken.id);
    expect(await open(broken)).toBe("/account#export=failed");
    await setSwitch("export", "off");
    try {
      expect(await open()).toBe("/account#export=paused");
    } finally {
      await clearSwitch("export");
    }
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
    expect((await tree(m)).trash.folders.map((f: Body) => f.id)).toEqual([id]);
    await post(m, "/api/library/trash/delete", { folders: [id] });
    expect((await tree(m)).trash.folders).toEqual([]);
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

describe("a folder made with a key", () => {
  // Fault: a create the network sends twice, at once or again, makes a second folder.
  it("is made once by two calls at once and answers both, and another body under the key is refused", async () => {
    const m = await member();
    const key = { "Idempotency-Key": crypto.randomUUID() };
    const make = (name: string) => post(m, "/api/library/folders", { name }, key);
    const [a, b] = await Promise.all([make("Week 1"), make("Week 1")]);
    expect([a.status, b.status, b.body.id]).toEqual([201, 201, a.body.id]);
    expect((await make("Week 1")).body.id).toBe(a.body.id);
    expect((await make("Week 2")).status).toBe(422);
    expect(await d1("SELECT name FROM library_folder WHERE user_id = ?", m.id)).toEqual([{ name: "Week 1" }]);
  });
});

describe("a keyed call that died", () => {
  // Fault: a first call that died keeps its key claimed, so its retry never goes ahead; or the retry does not wait at all.
  it("holds its twin back until the claim runs out, then the twin does the work", async () => {
    const m = await member();
    const f = await libraryFile(m.id);
    const key = crypto.randomUUID();
    const name = `trash:${await hex(key)}`;
    await runInDurableObject(userLibraryStub(env, m.id), (_o, state) => {
      state.storage.sql.exec("INSERT INTO lease VALUES (?, 'died', ?)", name, Date.now() + 500);
    });
    const from = Date.now();
    const res = await post(m, "/api/library/trash", { files: [f.id] }, { "Idempotency-Key": key });
    expect([res.status, res.body.done]).toEqual([200, [f.id]]);
    expect(Date.now() - from).toBeGreaterThanOrEqual(400);
  });
});

describe("a keyed call that outlasts its claim", () => {
  /** `once` itself, on work of the test's own; `held` takes what is left to the runtime. */
  const keyed = (userId: string, work: () => Promise<unknown>, over: object = {}, held: Promise<unknown>[] = []) => {
    const key = crypto.randomUUID();
    return () =>
      once(
        {
          request: new Request("http://localhost:8787/", { headers: { "Idempotency-Key": key } }),
          execution: { waitUntil: (p: Promise<unknown>) => void held.push(p) },
          env,
          member: { userId },
          now: Date.now(),
          ...over,
        } as unknown as Parameters<typeof once>[0],
        "slow",
        "{}",
        async () => new Response(JSON.stringify(await work()), { status: 200 }),
        300,
      ).then((r) => r.json());
  };
  const pause = () => new Promise((resolve) => setTimeout(resolve, 900));

  // Fault: a long copy loses its claim while it works, so the same key runs it a second time; or a phone that dropped
  // takes the work with it, and its retry waits for a claim nothing releases.
  it("runs once however long it takes, and is left to finish without its caller", async () => {
    const m = await member();
    const held: Promise<unknown>[] = [];
    let runs = 0;
    const work = async () => {
      runs++;
      await pause();
      return { runs };
    };
    const call = keyed(m.id, work, {}, held);
    expect(await Promise.all([call(), call()])).toEqual([{ runs: 1 }, { runs: 1 }]);
    expect([runs, held.length]).toEqual([1, 2]);
  });

  // Fault: a restart of the member's object breaks the stub the call holds, so the work is done and its answer lost.
  it("keeps its claim and its answer through a restart of the member's object", async () => {
    const m = await member();
    let runs = 0;
    const call = keyed(m.id, async () => {
      runs++;
      await runInDurableObject(userLibraryStub(env, m.id), (_o, state) => state.abort()).catch(() => {});
      await pause();
      return { runs };
    });
    const twins = await Promise.all([call(), call()]);
    expect([...twins, await call(), runs]).toEqual([{ runs: 1 }, { runs: 1 }, { runs: 1 }, 1]);
  });

  // Fault: an object still awake with the code before a deploy has no `claim`, and every keyed write answers 500.
  it("goes on without a claim where the member's object has none yet", async () => {
    const m = await member();
    const real = env.USER_LIBRARY as DurableObjectNamespace<UserLibrary>;
    const old = {
      idFromName: (name: string) => real.idFromName(name),
      get: (id: DurableObjectId) => {
        const stub = real.get(id);
        return {
          idemGet: (k: string) => stub.idemGet(k),
          idemPut: (k: string, h: string, a: string) => stub.idemPut(k, h, a),
          // The runtime's own refusal of a method the object lacks.
          claim: () => (stub as unknown as { notYet(): Promise<boolean> }).notYet(),
          release: () => (stub as unknown as { notYet(): Promise<void> }).notYet(),
        };
      },
    };
    let runs = 0;
    const call = keyed(m.id, async () => ({ runs: ++runs }), { env: { ...env, USER_LIBRARY: old } });
    expect([await call(), await call()]).toEqual([{ runs: 1 }, { runs: 1 }]);
  });
});

describe("a replacing move of a file on a screen", () => {
  // Fault: a Replace trashes a shown file and says nothing about the screen.
  it("names the screen that still shows what it replaced", async () => {
    const m = await member();
    const { pid } = await pairedMember(m);
    const folder = (await post(m, "/api/library/folders", { name: "Talks" })).body.id as string;
    const shown = await libraryFile(m.id, { folder_id: folder, name: "Same.pptx" });
    const incoming = await libraryFile(m.id, { name: "Same.pptx" });
    await listed(pid, m.sid);
    expect((await approveAs(pid, m.sid, [shown.ref])).status).toBe(200);
    const moved = await post(m, "/api/library/move", { files: [incoming.id], to: folder, onClash: "replace" });
    expect([moved.status, moved.body.leftScreens]).toEqual([200, ["a screen"]]);
  });
});

describe("a bulk trash of files on a screen", () => {
  // Fault: only the one-file trash says which screens go on showing what was trashed.
  it("names the screens that still show one, also for a file inside a trashed folder", async () => {
    const m = await member();
    const { pid } = await pairedMember(m);
    const folder = (await post(m, "/api/library/folders", { name: "Talks" })).body.id as string;
    const shown = await libraryFile(m.id, { folder_id: folder });
    const other = await libraryFile(m.id);
    await listed(pid, m.sid);
    expect((await approveAs(pid, m.sid, [shown.ref])).status).toBe(200);
    expect((await post(m, "/api/library/trash", { files: [other.id] })).body.leftScreens).toEqual([]);
    expect((await post(m, "/api/library/trash", { folders: [folder] })).body.leftScreens).toEqual(["a screen"]);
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

describe("the account export", () => {
  // Fault: a history longer than one page is read again from its start, so rows repeat and older ones are lost.
  it("writes each of 450 history rows once", async () => {
    const m = await member();
    await d1(
      `WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 450)
       INSERT INTO audit_event (session_id, at, actor, type, detail)
       SELECT ?1, 1700000000000 + i, 'system', 'grant.created', json_object('fileName', 'row' || i) FROM n`,
      `user:${m.id}`,
    );
    const res = await api<string>(`/api/me/export.zip?k=key-${crypto.randomUUID()}`, {
      headers: { ...cookie(m.sid).headers, "Sec-Fetch-Site": "same-origin" },
    });
    // data.json is the archive's last entry, stored as it is.
    const data = JSON.parse(res.body.slice(res.body.indexOf('{\n  "format"'), res.body.indexOf("\n}PK") + 2));
    const names = data.audit.map((r: Body) => r.file_name).filter(Boolean);
    expect([names.length, new Set(names).size]).toEqual([450, 450]);
  });
});
