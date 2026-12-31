// Conversion reliability and library writes through the public routes and jobs: stopped conversions restart on the
// sweep, a trash or purge stops a running one, the switches and the export cap bind, a trashed folder leaves with its
// files, and Try Again starts a run.
// Rows are written through env.DB. Project `worker`.
import { runDurableObjectAlarm, runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { configFor } from "../src/worker/config.ts";
import { convertDepsFor } from "../src/worker/convert/deps.ts";
import type { ConvertDeps } from "../src/worker/convert/deps-types.ts";
import { JobRunner, type RunnerDeps } from "../src/worker/convert/runner.ts";
import { startConversion } from "../src/worker/convert/start.ts";
import { sweepConversions } from "../src/worker/convert/sweep.ts";
import type { Store } from "../src/worker/do/converter-schema.ts";
import type { UserLibrary } from "../src/worker/do/user-library.ts";
import { LATE_WRITE_WINDOW_MS, purgeDueFiles } from "../src/worker/library/purge.ts";
import { purgeDepsFor } from "../src/worker/library/wiring.ts";
import { once } from "../src/worker/routes/library-front.ts";
import { CAPS, CRASH_UNITS, PRICED, TRIPS } from "../src/worker/spend/caps.ts";
import { runSpendBreaker, spendFor, spendStub } from "../src/worker/spend/guard.ts";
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
});

describe("a trash or a purge stops a running conversion", () => {
  const running = async (m: Who, over: Record<string, string | number | null> = {}) => {
    const f = await libraryFile(m.id, over);
    await planted(f.id, { status: "running", runId: "live", at: Date.now() });
    return f;
  };

  it("CONV-12 trashing a folder cancels the runs of the files inside it, and no one else's", async () => {
    const [m, other] = [await member(), await member()];
    const folder = (await post(m, "/api/library/folders", { name: "Course" })).body.id as string;
    const [inside, outside, theirs] = [await running(m, { folder_id: folder }), await running(m), await running(other)];
    const single = await running(m);
    expect((await post(m, "/api/library/trash", { folders: [folder], files: [single.id] })).status).toBe(200);
    const status = async (f: { id: string }) => (await derivedOf(f.id))?.status;
    expect([await status(single), await status(inside), await status(outside), await status(theirs)]).toEqual([
      "cancelled",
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
  it.each([["pptx", "failed", "container exploded at /srv/x", "failed", "internal"]])(
    "CONV-11 a %s file's %s conversion with code %s reaches the row as %s with %s, a code the page words as it is, any other as internal",
    async (ext, status, error, state, code) => {
      const m = await member();
      const f = await libraryFile(m.id, { ext });
      await planted(f.id, { status, error });
      const row = (await tree(m)).files.find((x: Body) => x.id === f.id);
      expect([row.derived.state, row.derived.code]).toEqual([state, code]);
    },
  );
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

  // Break: a file loses its picture in the Trash, or the picture's address opens more of a trashed file than that.
  it("LIB-03 a file keeps its small picture in the Trash, whose address opens nothing else, and nothing at all once the file or the sign-in ends", async () => {
    const m = await member();
    const f = await libraryFile(m.id);
    await converted(m.id, f);
    const { thumb } = (await tree(m)).files[0];
    expect((await fetchLink(thumb)).headers.get("Content-Type")).toBe("image/webp");
    expect((await post(m, "/api/library/trash", { files: [f.id] })).status).toBe(200);
    const trashed = (await tree(m)).trash.files[0].thumb;
    const status = async (url: string) => (await fetchLink(url)).status;
    const other = (name: string) => trashed.replace("t.webp", name);
    expect([await status(thumb), await status(trashed)]).toEqual([200, 200]);
    expect([await status(other("doc.pdf")), await status(other("s/1/480.webp"))]).toEqual([404, 404]);
    expect((await post(m, `/api/library/${f.id}/preview`, { asset: "bundle" })).status).toBe(404);
    // Due, as Delete Now leaves the row until the purge comes.
    const dueAt = (at: number) => d1("UPDATE library_file SET purge_after = ? WHERE id = ?", at, f.id);
    await dueAt(Date.now() - 1);
    expect(await status(trashed)).toBe(404);
    await dueAt(Date.now() + 1e9);
    const suspendedAt = (at: number | null) => d1("UPDATE app_user SET suspended_at = ? WHERE id = ?", at, m.id);
    await suspendedAt(1);
    expect(await status(trashed)).toBe(404);
    await suspendedAt(null);
    const disabledAt = (at: number | null) => d1("UPDATE library_file SET disabled_at = ? WHERE id = ?", at, f.id);
    await disabledAt(1);
    expect(await status(trashed)).toBe(404);
    await disabledAt(null);
    expect(await status(trashed)).toBe(200);
    await d1("DELETE FROM phone_session WHERE user_id = ?", m.id);
    expect(await status(trashed)).toBe(404);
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
    // Opened as a page, a refusal leads to Account instead of raw JSON.
    const page = await fetchLink(`http://localhost:8787/api/me/export.zip?k=key-${crypto.randomUUID()}`, {
      headers: { ...cookie(m.sid).headers, "Sec-Fetch-Site": "same-origin", "Sec-Fetch-Mode": "navigate" },
    });
    expect([page.status, page.headers.get("Location")]).toEqual([302, "/settings#export=limit"]);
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

describe("a keyed call that outlasts its claim", () => {
  const CLAIM_MS = 300;
  // The clock stands still but for `outlast`, so a slow machine lets no claim run out.
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"] });
  });
  afterEach(() => {
    vi.useRealTimers();
  });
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
        CLAIM_MS,
      ).then((r) => r.json());
  };
  const claimEnds = (userId: string) =>
    runInDurableObject(
      userLibraryStub(env, userId),
      (_o, state) => state.storage.sql.exec("SELECT expires_at AS at FROM lease").one().at as number,
    );
  /** Work of three claims' length: each half of one goes by only when the call has renewed the claim since the last. */
  const outlast = async (userId: string) => {
    for (let half = 0; half < 6; half++) {
      const ends = await claimEnds(userId);
      vi.setSystemTime(Date.now() + CLAIM_MS / 2);
      while ((await claimEnds(userId)) === ends) await new Promise((resolve) => setTimeout(resolve, 10));
    }
  };

  // Fault: a long copy loses its claim while it works, so the same key runs it a second time; a phone that dropped takes
  // the work with it; the answer's one lost write, or a restart of the member's object, has the work done again.
  it("runs once however long it takes, and is left to finish without its caller", async () => {
    const m = await member();
    const real = env.USER_LIBRARY as DurableObjectNamespace<UserLibrary>;
    let lost = 0;
    const flaky = {
      idFromName: (name: string) => real.idFromName(name),
      get: (id: DurableObjectId) => {
        const stub = real.get(id);
        return {
          idemGet: (k: string) => stub.idemGet(k),
          idemPut: async (k: string, h: string, a: string) => {
            if (lost++ === 0) throw new Error("Network connection lost.");
            return stub.idemPut(k, h, a);
          },
          claim: (n: string, h: string, ms: number) => stub.claim(n, h, ms),
          release: (n: string, h: string) => stub.release(n, h),
        };
      },
    };
    const held: Promise<unknown>[] = [];
    let runs = 0;
    const work = async () => {
      runs++;
      await runInDurableObject(userLibraryStub(env, m.id), (_o, state) => state.abort()).catch(() => {});
      await outlast(m.id);
      return { runs };
    };
    const call = keyed(m.id, work, { env: { ...env, USER_LIBRARY: flaky } }, held);
    expect(await Promise.all([call(), call()])).toEqual([{ runs: 1 }, { runs: 1 }]);
    expect([runs, held.length]).toEqual([1, 2]);
    expect([await call(), runs]).toEqual([{ runs: 1 }, 1]);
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

describe("a trash of files on a screen", () => {
  // Fault: a Replace, or a trash of many, says nothing about the screens that go on showing what it trashed.
  it("names the screens that still show one, also for a file inside a trashed folder or replaced by a move", async () => {
    const m = await member();
    const { pid } = await pairedMember(m);
    const folder = (await post(m, "/api/library/folders", { name: "Talks" })).body.id as string;
    const shown = await libraryFile(m.id, { folder_id: folder });
    const other = await libraryFile(m.id);
    const notes = (await post(m, "/api/library/folders", { name: "Notes" })).body.id as string;
    const replaced = await libraryFile(m.id, { folder_id: notes, name: "Same.pptx" });
    const incoming = await libraryFile(m.id, { name: "Same.pptx" });
    await listed(pid, m.sid);
    expect((await approveAs(pid, m.sid, [shown.ref, replaced.ref])).status).toBe(200);
    const moved = await post(m, "/api/library/move", { files: [incoming.id], to: notes, onClash: "replace" });
    expect([moved.status, moved.body.leftScreens]).toEqual([200, ["a screen"]]);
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
    await start();
    await spendFor(env, () => ({})).take("convert_user", 59, m.id, true);
    expect(await start()).toMatchObject({ state: "skipped", code: "daily_limit" });
  });
});

/**
 * One run of the real alarm machine over a container that does not do its part: absent, or answering 500 to the job's
 * start, never answering its health check, or up and then gone with the file in it.
 */
async function brokenRun(
  m: Who,
  fileId: string,
  how: "absent" | "500" | "hangs" | "crashes",
  afterAlarm?: (alarms: number) => Promise<void>,
) {
  const kept = new Map<string, unknown>();
  const store: Store = {
    get: async <T>(key: string) => structuredClone(kept.get(key)) as T | undefined,
    put: async (key, value) => void kept.set(key, structuredClone(value)),
    deleteAll: async () => kept.clear(),
    setAlarm: async () => {},
    getAlarm: async () => null,
    deleteAlarm: async () => {},
  };
  const gone = how === "crashes";
  let up = false;
  const real = convertDepsFor(env);
  // A boot that never answers ends by the clock, so each wait moves it.
  let waited = 0;
  const runner = new JobRunner({
    store,
    port: {
      start() {
        if (how === "absent") throw new Error("no container");
        up = true;
      },
      running: () => up && !gone,
      destroy: async () => {
        up = false;
      },
      setInactivity: async () => {},
      fetch: async (path: string) =>
        new Response(null, { status: how === "hangs" ? 503 : path === "/job/start" ? 500 : 200 }),
    },
    spend: real.spend,
    db: real.db,
    bucket: () => env.LIBRARY as never,
    notify: { terminal: async () => {}, progress: async () => {}, guestQueued: async () => {} },
    gates: real.gates,
    leaseMaxSeconds: real.leaseMaxSeconds,
    now: () => Date.now() + waited,
    jitterMs: () => 0,
    sleep: async (ms: number) => {
      waited += ms;
    },
    lengthStream: (size) => new FixedLengthStream(size),
    log: () => {},
  } as RunnerDeps);
  const started = await startConversion(
    { ...real, converter: () => runner },
    {
      ownerKind: "library",
      fileId,
      version: 1,
      profile: "full",
      scope: m.id,
      target: { kind: "library", userId: m.id },
    },
  );
  // Two boots that hang are two windows of ten seconds nine times over.
  for (let i = 0; i < 60 && (await derivedOf(fileId))?.status !== "failed"; i++) {
    await runner.alarm();
    await afterAlarm?.(i + 1);
  }
  return started.state;
}

describe("a converter that does not start costs the file none of its tries", () => {
  const later = (ms: number) => sweepConversions({ ...convertDepsFor(env), now: () => Date.now() + ms });
  const MINUTE = 60_000;
  // Runs of earlier cases hold converter slots for a moment, and a run here would wait for one instead of starting.
  beforeAll(async () => {
    const spend = convertDepsFor(env).spend;
    await vi.waitFor(
      async () => {
        const got = await spend.acquire("convert", 60);
        expect(got.ok).toBe(true);
        if (got.ok) await spend.release(got.leaseId);
      },
      { timeout: 20_000 },
    );
  }, 25_000);
  const row = async (fileId: string) => {
    const d = await derivedOf(fileId);
    return [d?.status, d?.error, d?.attempts];
  };

  beforeEach(() => d1("DELETE FROM derived"));

  // Fault: each try of the sweep counted again, so a few waiting files turned conversion off for everyone.
  it("COST-03 a start the converter never took counts as failed, not toward the breaker's trip", async () => {
    const counts = async () => {
      const { counters: c } = await spendStub(env as never).snapshot();
      return [c.conversion_failed.day, c.conversion_fault.day] as const;
    };
    const m = await member();
    const f = await libraryFile(m.id, { ext: "pptx" });
    const [failed, fault] = await counts();
    await brokenRun(m, f.id, "absent");
    await vi.waitFor(async () => expect(await counts()).toEqual([failed + 1, fault]));
    // Nor against the account: after three of them its next file still starts.
    const run = async () => brokenRun(m, (await libraryFile(m.id, { ext: "pptx" })).id, "absent");
    await run();
    await run();
    expect(await run()).toBe("queued");
  });

  // Fault: two failed starts left the file on "Couldn't Prepare" for good.
  it.each(["500", "hangs"] as const)("CONV-11 (%s) a short outage heals by itself", async (how) => {
    const m = await member();
    const f = await libraryFile(m.id, { ext: "pptx" });
    expect(await brokenRun(m, f.id, how)).toBe("queued");
    expect(await row(f.id)).toEqual(["failed", "start_failed", 0]);
    const run = (await derivedOf(f.id))?.run_id;
    await later(MINUTE);
    expect((await derivedOf(f.id))?.run_id).toBe(run);
    // Past the boot's own ninety seconds, so a run that hung has waited as long as one that failed at once.
    await later(20 * MINUTE);
    const after = await derivedOf(f.id);
    expect(after?.run_id).not.toBe(run);
    expect(after?.status).not.toBe("failed");
  });

  // Fault: a converter that was down kept a member's picture off the screen, which shows the original.
  it.each([
    ["png", "start_failed", "none"],
    ["pdf", "start_failed", "none"],
    ["png", "bad_media", "failed"],
    ["pptx", "start_failed", "failed"],
  ])("CONV-11 a %s whose conversion ended in %s reads %s", async (ext, error, state) => {
    const m = await member();
    const f = await libraryFile(m.id, { ext });
    await planted(f.id, { status: "failed", error });
    const listedRow = (await tree(m)).files.find((r: Body) => r.id === f.id);
    expect(listedRow.derived.state).toBe(state);
  });

  it("CONV-11 the wait grows with how long the starts have failed, and after a week the sweep gives up", async () => {
    const m = await member();
    const f = await libraryFile(m.id, { ext: "pptx" });
    const at = Date.now() - 30 * MINUTE;
    await planted(f.id, { status: "failed", error: "start_failed", created: at - 60 * MINUTE, at });
    await later(0);
    expect((await derivedOf(f.id))?.run_id).toBe("old-run");
    await later(8 * 24 * 60 * MINUTE);
    expect(await row(f.id)).toEqual(["failed", "start_failed", 2]);
    expect((await derivedOf(f.id))?.run_id).toBe("old-run");
  });

  // Fault: twenty waiting files were retried at once into a converter still down, each holding its seconds.
  it("CONV-11 one failed start a sweep is tried until a conversion has finished since, then five a user", async () => {
    const m = await member();
    const at = Date.now() - 30 * MINUTE;
    const ids: string[] = [];
    for (let i = 0; i < 10; i++) {
      const f = await libraryFile(m.id, { ext: "pptx" });
      await planted(f.id, { status: "failed", error: "start_failed", created: at - MINUTE, at });
      ids.push(f.id);
    }
    const retried = async () => {
      let n = 0;
      for (const id of ids) if ((await derivedOf(id))?.run_id !== "old-run") n++;
      return n;
    };
    // A conversion that finished before the newest failed start says nothing.
    const done = await libraryFile(m.id, { ext: "pptx" });
    await planted(done.id, { status: "done", at: at - MINUTE });
    await later(0);
    expect(await retried()).toBe(1);
    // The probe's row has left its run behind; a queue with room again, and a conversion finished since.
    await d1("UPDATE derived SET status = 'done', updated_at = ? WHERE run_id != 'old-run'", Date.now());
    await later(0);
    expect(await retried()).toBe(1 + 5);
  });

  it("CONV-08 a file that brings its converter down stops after two starts, and the sweep leaves it", async () => {
    const m = await member();
    const f = await libraryFile(m.id, { ext: "pptx" });
    await brokenRun(m, f.id, "crashes");
    const spent = await row(f.id);
    expect([spent[0], spent[2]]).toEqual(["failed", 2]);
    const run = (await derivedOf(f.id))?.run_id;
    await later(24 * 60 * MINUTE);
    expect([(await derivedOf(f.id))?.run_id, await row(f.id)]).toEqual([run, spent]);
  });

  // COST-03: a fresh count is still a start of the day's conversions.
  it("COST-03 Try Again takes one of the day's conversions each time and ends with them", async () => {
    const m = await member();
    const f = await libraryFile(m.id, { ext: "pptx" });
    const failed = () =>
      d1("UPDATE derived SET status = 'failed', error = 'interrupted', attempts = 2 WHERE file_id = ?", f.id);
    await planted(f.id, { status: "failed", error: "interrupted" });
    expect((await spendFor(env, () => ({})).take("convert_user", 39, m.id)).ok).toBe(true);
    await failed();
    expect((await call(m, "POST", `/api/library/${f.id}/retry`)).status).toBe(202);
    await failed();
    expect((await call(m, "POST", `/api/library/${f.id}/retry`)).status).toBe(429);
  });
});

describe("one account's crashing conversions", () => {
  const start = async (m: Who, fileId: string) =>
    startConversion(convertDepsFor(env), {
      ownerKind: "library",
      fileId,
      version: 1,
      profile: "full",
      scope: m.id,
      target: { kind: "library", userId: m.id },
    });
  const deck = async (m: Who) => (await libraryFile(m.id, { ext: "pptx" })).id;
  const crash = async (m: Who) => brokenRun(m, await deck(m), "crashes");
  const faults = async () => (await spendStub(env as never).snapshot()).counters.conversion_fault.day;
  const convertOff = async () => {
    await runSpendBreaker(env as never, async () => {});
    return (await d1("SELECT value FROM setting WHERE key = 'convert'"))[0]?.value === "off";
  };

  // The breaker reads every counter of the day, so each case starts from none.
  beforeEach(async () => {
    await d1("DELETE FROM derived");
    await d1("DELETE FROM setting");
    await runInDurableObject(spendStub(env as never) as never, (_: unknown, state: DurableObjectState) => {
      state.storage.sql.exec("DELETE FROM counter");
      state.storage.sql.exec("DELETE FROM taken");
      state.storage.sql.exec("DELETE FROM trip");
    });
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  // Fault: ten presses of one person on a crashing file turned conversion off for everyone.
  it("COST-03 one account pressing without end waits after two crashes and never trips the breaker", async () => {
    await spendFor(env, () => ({})).record("conversion_done", 8);
    const m = await member();
    const first = await deck(m);
    await brokenRun(m, first, "crashes");
    await crash(m);
    // The first press is told to wait; the row then reads as waiting, so later presses answer with it.
    const press = async () => (await call(m, "POST", `/api/library/${first}/retry`)).status;
    expect(await press()).toBe(429);
    for (let i = 0; i < 10; i++) {
      expect(await start(m, await deck(m))).toMatchObject({ state: "skipped", code: "crash_limit" });
      expect(await press()).toBe(202);
    }
    expect(await faults()).toBe(2);
    expect(await convertOff()).toBe(false);
    // A run that ends after its account's second crash counts for the account, not toward the breaker: its last
    // start has its slot, and nothing asks the account's crashes again before the end.
    const late = await member();
    const twice = () => spendFor(env, () => ({})).record("convert_user_fault", 2 * CRASH_UNITS, late.id);
    let done = false;
    const f = await deck(late);
    await brokenRun(late, f, "crashes", async () => {
      const d = await derivedOf(f);
      if (done || d?.status === "failed" || d?.attempts !== 2) return;
      await twice();
      done = true;
    });
    expect([(await derivedOf(f))?.status, done, await faults()]).toEqual(["failed", true, 2]);
  });

  it("COST-03 three accounts with crashes still trip the breaker", async () => {
    await spendFor(env, () => ({})).record("conversion_done", 4);
    for (let i = 0; i < 3; i++) {
      const m = await member();
      await crash(m);
      await crash(m);
    }
    expect(await faults()).toBe(6);
    expect(await convertOff()).toBe(true);
  });

  it("Settings reads the account's own conversions of the day, and no other page load asks the guard", async () => {
    const [m, other] = [await member(), await member()];
    const spend = spendFor(env, () => ({}));
    await spend.take("convert_user", 1, m.id);
    await spend.take("convert_user", 1, m.id);
    const used = async (who: Who, path: string) => (await get(who, path)).body.limits.decksUsed;
    expect([await used(m, "/api/me?today"), await used(other, "/api/me?today")]).toEqual([2, 0]);
    expect(await used(m, "/api/me")).toBeUndefined();
  });

  // Fault: one account's long files took the whole day's conversion time, and everyone else waited for the next day.
  it("COST-03 an account past its share of the day waits, and another account's file runs", async () => {
    const spend = spendFor(env, () => ({}));
    const [heavy, other] = [await member(), await member()];
    // An honest full day fits: every conversion an account has, at two minutes each.
    expect(CAPS.convert_user_day.default * 120).toBeLessThan(CAPS.container_seconds_user_day.default);
    await spend.record("container_seconds", CAPS.container_seconds_user_day.default, heavy.id);
    const [held, runs] = [await deck(heavy), await deck(other)];
    await brokenRun(heavy, held, "crashes");
    await brokenRun(other, runs, "crashes");
    const ends = [await derivedOf(held), await derivedOf(runs)].map((d) => [d?.status, d?.error, d?.attempts]);
    // The other's ran as far as this converter lets any file come.
    expect(ends).toEqual([
      ["skipped", "daily_budget", 0],
      ["failed", "interrupted", 2],
    ]);
  });

  // Fault: the copies of one account's files fill the storage everyone shares, and uploads stop for all.
  it("COST-03 an account whose converted copies reach three times its limit waits; another's file runs, and its own does once some are deleted", async () => {
    const [heavy, other] = [await member(), await member()];
    const [kept, next, theirs] = [await deck(heavy), await deck(heavy), await deck(other)];
    const stored = (gib: number) => d1("UPDATE derived SET bytes = ? WHERE file_id = ?", gib * 1024 ** 3, kept);
    await planted(kept, { status: "done" });
    await stored(15);
    expect(await start(heavy, next)).toEqual({ state: "skipped", code: "copies_full" });
    expect((await tree(heavy)).files.find((x: { id: string }) => x.id === next)?.derived).toMatchObject({
      code: "copies_full",
    });
    expect((await start(other, theirs)).state).toBe("queued");
    // A limit an admin raised raises this one with it.
    await d1("UPDATE app_user SET quota_bytes = ? WHERE id = ?", 6 * 1024 ** 3, heavy.id);
    expect((await start(heavy, next)).state).toBe("queued");
    await d1("UPDATE app_user SET quota_bytes = NULL WHERE id = ?", heavy.id);
    await stored(14);
    expect((await start(heavy, await deck(heavy))).state).toBe("queued");
  });

  // Fault: conversion ran on into the month's budget, whose stop turns off uploads and joining as well.
  it("COST-03 the month's conversion time ends conversion alone, before the budget's stop", async () => {
    await spendFor(env, () => ({})).record("container_seconds", CAPS.container_seconds_month.default);
    vi.useFakeTimers({ toFake: ["Date"] });
    // The next day of the same month, so the month's number refuses and not the day's.
    const next = new Date();
    next.setUTCDate(next.getUTCDate() === 1 ? 2 : 1);
    vi.setSystemTime(next);
    const m = await member();
    const f = await deck(m);
    await brokenRun(m, f, "crashes");
    expect([(await derivedOf(f))?.status, (await derivedOf(f))?.error]).toEqual(["skipped", "month_budget"]);
    expect((await tree(m)).files.find((x: { id: string }) => x.id === f)?.derived).toMatchObject({
      code: "month_budget",
    });
    const told: string[] = [];
    await runSpendBreaker(env as never, async (_message, key) => void told.push(key));
    expect(told.join()).toContain("container_seconds_month");
    expect(await d1("SELECT key, value FROM setting WHERE key IN ('convert', 'uploads', 'crowd')")).toEqual([]);
    const { unitUsd } = PRICED.container_seconds;
    const stop = TRIPS.budget_month_usd.default - TRIPS.storage_month_usd.default;
    expect(CAPS.container_seconds_month.default * unitUsd).toBeLessThan(stop);
  });

  // Fault: files queued before the crashes ran after them, those waiting for a slot included.
  it.each(["waiting for a slot"])("COST-03 a file %s at the account's last crash waits too", async (when) => {
    const m = await member();
    const f = await deck(m);
    const kept = new Map<string, unknown>();
    const real = convertDepsFor(env);
    // A start that throws is retried, and the retry asks again, so the row alone would not show that one happened.
    const start = vi.fn();
    const runner = new JobRunner({
      store: {
        get: async <T>(key: string) => structuredClone(kept.get(key)) as T | undefined,
        put: async (key, value) => void kept.set(key, structuredClone(value)),
        deleteAll: async () => kept.clear(),
        setAlarm: async () => {},
        getAlarm: async () => null,
        deleteAlarm: async () => {},
      },
      port: {
        start,
        running: () => false,
        destroy: async () => {},
        setInactivity: async () => {},
        fetch: async () => new Response(null),
      },
      spend: real.spend,
      db: real.db,
      bucket: () => env.LIBRARY as never,
      notify: { terminal: async () => {}, progress: async () => {}, guestQueued: async () => {} },
      gates: real.gates,
      leaseMaxSeconds: real.leaseMaxSeconds,
      now: Date.now,
      jitterMs: () => 0,
      sleep: async () => {},
      lengthStream: (size) => new FixedLengthStream(size),
      log: () => {},
    } as RunnerDeps);
    const queued = await startConversion(
      { ...real, converter: () => runner },
      {
        ownerKind: "library",
        fileId: f,
        version: 1,
        profile: "full",
        scope: m.id,
        target: { kind: "library", userId: m.id },
      },
    );
    expect(queued.state).toBe("queued");
    const held: string[] = [];
    if (when === "waiting for a slot") {
      for (let got = await real.spend.acquire("convert", 60); got.ok; got = await real.spend.acquire("convert", 60))
        held.push(got.leaseId);
      // Admitted, then refused a slot.
      await runner.alarm();
      await runner.alarm();
      expect((await derivedOf(f))?.stage).toBe("waiting");
    }
    await spendFor(env, () => ({})).record("convert_user_fault", 2 * CRASH_UNITS, m.id);
    for (const id of held) await real.spend.release(id);
    for (let i = 0; i < 3; i++) await runner.alarm();
    const d = await derivedOf(f);
    expect([d?.status, d?.error]).toEqual(["skipped", "crash_limit"]);
    expect(start).not.toHaveBeenCalled();
  });
});

describe("Try Again on a failed conversion", () => {
  // Fault: a card gone stale answered 400, and the page told the person to upload a file that was converting.
  it.each([
    ["a finished run", "done", 200, "ready"],
    ["a run still going", "running", 202, "preparing"],
  ])("CONV-11 answers %s with the row and leaves the run as it is", async (_name, status, code, state) => {
    const m = await member();
    const f = await libraryFile(m.id);
    await planted(f.id, { status });
    // The day's conversions are spent: an answer that took one would be refused.
    expect((await spendFor(env, () => ({})).take("convert_user", 40, m.id)).ok).toBe(true);
    const res = await call(m, "POST", `/api/library/${f.id}/retry`);
    expect([res.status, res.body.derived.state]).toEqual([code, state]);
    expect([(await derivedOf(f.id))?.status, (await derivedOf(f.id))?.run_id]).toEqual([status, "old-run"]);
  });

  it("refuses a failure that may not run again", async () => {
    const m = await member();
    const f = await libraryFile(m.id);
    await planted(f.id, { status: "failed", error: "too_large" });
    expect((await call(m, "POST", `/api/library/${f.id}/retry`)).status).toBe(400);
    expect((await derivedOf(f.id))?.run_id).toBe("old-run");
  });

  // A refusal before the take leaves the failed row failed, so Try Again stays on the file.
  it("COST-03 conversion off is convert_unavailable and the failed row stays failed", async () => {
    const m = await member();
    const f = await libraryFile(m.id, { ext: "pptx" });
    await planted(f.id, { status: "failed", error: "interrupted" });
    await setSwitch("convert", "off");
    try {
      const res = await call(m, "POST", `/api/library/${f.id}/retry`);
      expect([res.status, res.body.code]).toEqual([503, "convert_unavailable"]);
      expect([(await derivedOf(f.id))?.status, (await derivedOf(f.id))?.run_id]).toEqual(["failed", "old-run"]);
    } finally {
      await clearSwitch("convert");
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
