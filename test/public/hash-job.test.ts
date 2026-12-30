// The hash job over the real tables and bucket, with a stand-in for the container. Run by vitest.public.config.ts.
import { runDurableObjectAlarm, runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { afterEach, describe, expect, it, vi } from "vitest";
import messages from "../../container/fixtures/hash-job.json";
import { DAY_MS, HOUR_MS, MINUTE_MS } from "../../public/js/shared/units.js";
import { PUBLIC_KINDS } from "../../src/shared/public/manifest.ts";
import { hashJobsFor } from "../../src/worker/convert/deps.ts";
import { type HashJobDeps, HashRunner, type HashShare, hashJobs } from "../../src/worker/convert/hash-job.ts";
import { hashesOf } from "../../src/worker/convert/outputs.ts";
import { sha256Hex } from "../../src/worker/ids.ts";
import { bucketOf } from "../../src/worker/library/bucket.ts";
import { missingFor } from "../../src/worker/public/gate.ts";
import { setupOf } from "../../src/worker/public/project.ts";
import { changeItem, changeSource, claimName, itemIn, readRows, showItems } from "../../src/worker/public/store.ts";
import { spendStub } from "../../src/worker/spend/guard.ts";
import { converterStub } from "../../src/worker/stubs.ts";
import { call, d1, links, member } from "../harness.ts";
import { approveAs, LIBRARY, libraryFile, listed, pairedMember } from "../library-live.ts";

/** As the stub's conversion writes it, so that its hash job knows the pages. */
const PDF = "%PDF-1.7\n% stub, 2 pages\n";
const { db } = setupOf({ ...env, PUBLIC_PAGES: {} }, { kinds: PUBLIC_KINDS, origin: "" }) as NonNullable<
  ReturnType<typeof setupOf>
>;
/** A hash of a page, or with `turned` of a picture inside it; the lookups it stands for are `asked`. */
const entry = (digit: string, turned: string[] = []) => ({
  hash: digit.repeat(64),
  quality: 80,
  turned: turned.map((d) => d.repeat(64)),
});
const asked = (...digits: string[]) => digits.map((d) => ({ hash: d.repeat(64), quality: 80 }));
const CHECK = {
  v: 1,
  pages: [entry("1"), entry("2")],
  pictures: { found: 1, hashed: 1, skipped: 0, hashes: [entry("3", ["a", "b"])] },
};
const page = (n: number, text: string) => ({ n, text, cut: false });
const TEXT = { v: 1, pages: [page(1, "First\nline"), page(2, "Zweite Folie äöü 👋")] };
const ALL = asked("1", "2", "3", "a", "b");

/** A finished conversion of two pages with everything it stored. */
async function converted(userId: string, ext = "pptx", counts = { total: 2, rendered: 2 }) {
  const file = await libraryFile(userId, { ext, name: `a.${ext}` });
  const image = ext === "jpg";
  const bodies = image
    ? { "t.webp": "thumb", "i/1920.jpg": "jpeg" }
    : { "t.webp": "thumb", "s/480.pack": "pages", "doc.pdf": PDF };
  const files = [];
  for (const [path, body] of Object.entries(bodies)) {
    await env.LIBRARY.put(`u/${userId}/${file.id}/v1/d/${path}`, body);
    files.push({ path, size: body.length, sha256: await sha256Hex(body) });
  }
  const groups = { slides: !image, pdf: !image, notes: false, media: false, image };
  const outputs = { v: 1, groups, ...(image ? { total: 0, rendered: 0 } : counts), files, packs: {} };
  await d1(
    `INSERT INTO derived (file_id, version, owner_kind, status, outputs, attempts, created_at, updated_at)
     VALUES (?1, 1, 'library', 'done', ?2, 1, 1, 1)`,
    file.id,
    JSON.stringify(outputs),
  );
  return file.id;
}

let seq = 0;
/** A member's file shown by link, with the owner's answer about its words. */
async function shown(o: { ext?: string; text?: boolean; counts?: { total: number; rendered: number } } = {}) {
  const m = await member();
  const letters = "abcdefghjkmnpqrstuwxyz";
  const name = `hash-${letters[seq % 21]}${letters[Math.floor(seq++ / 21)]}`;
  expect(await claimName(db, m.id, name, Date.now(), "pepper")).toBe("yours");
  const fileId = await converted(m.id, o.ext, o.counts);
  const ask = { visibility: "link" as const, section: null, pdf: false, text: o.text ?? true, files: [fileId] };
  const done = await showItems(db, m.id, (await readRows(db, m.id, PUBLIC_KINDS)) as never, ask, PUBLIC_KINDS, 1);
  expect(done).toMatchObject({ ok: true });
  return { userId: m.id, fileId, prefix: `u/${m.id}/${fileId}/v1` };
}
type Shown = Awaited<ReturnType<typeof shown>>;

const refOf = (s: Shown) => ({ fileId: s.fileId, version: 1, userId: s.userId });
const rowOf = async (s: Shown) => (await d1("SELECT * FROM hash_job WHERE file_id = ?1", s.fileId))[0];
const itemOf = async (s: Shown) =>
  (await d1("SELECT text_state, text_hash FROM public_item WHERE file_id = ?1", s.fileId))[0];
const stored = async (s: Shown, name: string) => (await env.LIBRARY.get(`${s.prefix}/c/${name}`))?.text();
const hide = (s: Shown) => d1("UPDATE public_item SET visibility = 'me' WHERE file_id = ?1", s.fileId);

/** Everything of the file the job must leave alone: each other object, and the conversion's row. */
async function untouched(s: Shown) {
  const { objects } = await env.LIBRARY.list({ prefix: `u/${s.userId}/` });
  const rest = objects.filter((o) => !o.key.startsWith(`${s.prefix}/c/`)).map((o) => [o.key, o.etag, o.uploaded]);
  return JSON.stringify([rest, await d1("SELECT * FROM derived WHERE file_id = ?1", s.fileId)]);
}

type Answer = (path: string, method: string) => Response | undefined | Promise<Response | undefined>;

/** The file's own Converter with its container, on a clock of its own. `answer` stands in front of the good answers. */
function rig(
  o: {
    bucket?: HashJobDeps["bucket"];
    answer?: Answer;
    share?: HashShare;
    kinds?: typeof PUBLIC_KINDS | ["link"];
  } = {},
) {
  const at = { now: Date.UTC(2026, 11, 22, 12) };
  const log: string[] = [];
  const got: string[] = [];
  const held: string[] = [];
  const records = new Map<string, unknown>();
  const clock: { alarm: number | null } = { alarm: null };
  let up = false;
  let job: { jobId: string; hashes: boolean; text: boolean } | null = null;
  const good = async (path: string, init: RequestInit): Promise<Response> => {
    if (path === "/healthz") return new Response("ok");
    if (path === "/hash") return Response.json({ v: 1 });
    if (path.startsWith("/job/input/")) {
      got.push(await new Response(init.body as never).text());
      return Response.json({});
    }
    if (path === "/hash/start") {
      job = JSON.parse(String(init.body));
      return Response.json({}, { status: 202 });
    }
    if (path === "/job/status")
      return Response.json({ state: "done", stage: "done", pct: 100, error: null, pages: null, ready: [] });
    if (path === "/hash/result")
      return Response.json({
        v: 1,
        jobId: job?.jobId,
        check: job?.hashes ? CHECK : null,
        text: job?.text ? TEXT : null,
      });
    return new Response("none", { status: 404 });
  };
  const runner = new HashRunner({
    store: {
      get: async <T>(key: string) => structuredClone(records.get(key)) as T | undefined,
      put: async (key, value) => void records.set(key, structuredClone(value)),
      deleteAll: async () => records.clear(),
      setAlarm: async (when) => void Object.assign(clock, { alarm: when }),
      getAlarm: async () => clock.alarm,
      deleteAlarm: async () => void Object.assign(clock, { alarm: null }),
    },
    port: {
      start: () => {
        expect(up, "one container at a time").toBe(false);
        up = true;
        log.push("start");
      },
      running: () => up,
      destroy: async () => {
        if (up) log.push("destroy");
        up = false;
      },
      setInactivity: async () => undefined,
      fetch: async (path, init) => {
        if (!up) throw new Error("no container");
        log.push(path);
        return (await o.answer?.(path, init.method ?? "GET")) ?? good(path, init);
      },
    },
    share: o.share ?? {
      hold: async (userId) => {
        held.push(`hold ${userId}`);
        return { ok: true, held: { id: held.length } };
      },
      giveBack: async (_held, used) => void held.push(used === 0 ? "all back" : "back"),
    },
    db,
    bucket: o.bucket ?? bucketOf(env.LIBRARY),
    kinds: async () => o.kinds ?? PUBLIC_KINDS,
    gates: async () => ({ mode: "on", convert: "on" }),
    now: () => at.now,
    sleep: async (ms) => {
      at.now += ms;
    },
    lengthStream: (size) => new FixedLengthStream(size),
    log: () => undefined,
  });
  const deps: HashJobDeps = {
    db,
    bucket: bucketOf(env.LIBRARY),
    kinds: o.kinds ?? PUBLIC_KINDS,
    enqueue: (spec) => runner.enqueue(spec),
    now: () => at.now,
    newRunId: () => crypto.randomUUID(),
    log: () => undefined,
  };
  const step = async () => {
    if (clock.alarm === null) return false;
    clock.alarm = null;
    return runner.alarm();
  };
  const jobs = hashJobs(deps);
  return {
    ...{ at, log, got, held, runner, deps, jobs, step },
    job: () => job,
    idle: () => records.size === 0 && !up,
    /** Asks, then runs every alarm to the end. */
    async go(s: Shown) {
      await jobs.askForHashes(refOf(s));
      for (let n = 0; await step(); n++) expect(n).toBeLessThan(40);
    },
  };
}

// `askForWords` looks at every member's files.
afterEach(() => d1("UPDATE public_item SET visibility = 'me'"));

describe("a file that is shown", () => {
  it("gets its hashes and its words from the stored PDF, and nothing the conversion made changes", async () => {
    const s = await shown();
    const before = await untouched(s);
    const r = rig();
    expect(await r.jobs.hashes(refOf(s))).toBe("unknown");
    await r.go(s);
    expect(r.got).toEqual([PDF]);
    expect(await r.jobs.hashes(refOf(s))).toEqual(ALL);
    const text = (await stored(s, "text.json")) as string;
    expect(JSON.parse(text)).toEqual(TEXT);
    expect(await itemOf(s)).toEqual({ text_state: "made", text_hash: await sha256Hex(text) });
    expect(await rowOf(s)).toMatchObject({ status: "done", attempts: 0, error: null });
    expect(await untouched(s)).toBe(before);
    expect([r.idle(), r.held]).toEqual([true, [`hold ${s.userId}`, "back"]]);
    // Asked again, nothing starts.
    await r.go(s);
    expect(r.log.filter((l) => l === "start")).toHaveLength(1);
  });

  it("a picture is read from its converted JPEG and has no words", async () => {
    const s = await shown({ ext: "jpg" });
    const check = { v: 1, pages: [entry("4")], pictures: { found: 0, hashed: 0, skipped: 0, hashes: [] } };
    const r = rig({
      answer: (path) =>
        path === "/hash/result" ? Response.json({ v: 1, jobId: r.job()?.jobId, check, text: null }) : undefined,
    });
    await r.go(s);
    expect([r.got, r.job()?.text]).toEqual([["jpeg"], false]);
    expect(await r.jobs.hashes(refOf(s))).toEqual(asked("4"));
  });

  it("words are made for Yes and Text alone, also for a file that has its hashes, which are not made again", async () => {
    const s = await shown({ text: false });
    const r = rig();
    await r.go(s);
    await r.jobs.askForWords();
    expect([r.job()?.text, await stored(s, "text.json"), await itemOf(s)]).toEqual([
      false,
      undefined,
      { text_state: null, text_hash: null },
    ]);
    const check = await env.LIBRARY.head(`${s.prefix}/c/check.json`);

    const rows = await readRows(db, s.userId, PUBLIC_KINDS);
    const item = itemIn(rows, rows?.items[0]?.id ?? "");
    if (!item) throw new Error("no item");
    await changeItem(db, s.userId, item, { text: true }, Date.now());
    await r.jobs.askForWords();
    while (await r.step());
    expect(r.job()).toMatchObject({ hashes: false, text: true });
    expect(await itemOf(s)).toMatchObject({ text_state: "made" });
    expect((await env.LIBRARY.head(`${s.prefix}/c/check.json`))?.uploaded).toEqual(check?.uploaded);
  });

  it("an answer changed to No while the job runs is kept to", async () => {
    const s = await shown();
    const r = rig({
      answer: async (path) => {
        if (path === "/hash/result") await d1("UPDATE public_item SET text = 0 WHERE file_id = ?1", s.fileId);
        return undefined;
      },
    });
    await r.go(s);
    expect([await stored(s, "text.json"), await r.jobs.hashes(refOf(s))]).toEqual([undefined, ALL]);
  });

  it("words that lie there but are not on the row are taken from the object, with no container", async () => {
    const s = await shown();
    const r = rig();
    await r.go(s);
    const made = await itemOf(s);
    await d1("UPDATE public_item SET text_state = NULL, text_hash = NULL WHERE file_id = ?1", s.fileId);
    const other = rig();
    await other.jobs.askForWords();
    expect([await itemOf(s), other.log]).toEqual([made, []]);
  });

  it("a page whose words did not fit any more says that it was cut, not that it has none", async () => {
    const s = await shown();
    const pages = [page(1, "a"), { n: 2, text: "", cut: true }];
    const r = rig({
      answer: (path) =>
        path === "/hash/result"
          ? Response.json({ v: 1, jobId: r.job()?.jobId, check: CHECK, text: { v: 1, pages } })
          : undefined,
    });
    await r.go(s);
    expect(JSON.parse((await stored(s, "text.json")) as string).pages).toEqual(pages);
  });

  it("a file without words says so and is not asked again", async () => {
    const s = await shown();
    const r = rig({
      answer: (path) =>
        path === "/hash/result"
          ? Response.json({ v: 1, jobId: r.job()?.jobId, check: CHECK, text: { v: 1, pages: [page(1, " \n")] } })
          : undefined,
    });
    await r.go(s);
    expect(await itemOf(s)).toEqual({ text_state: "none", text_hash: null });
    await d1("UPDATE public_item SET text_state = NULL WHERE file_id = ?1", s.fileId);
    await r.go(s);
    expect([await itemOf(s), r.log.filter((l) => l === "start").length]).toEqual([
      { text_state: "none", text_hash: null },
      1,
    ]);
  });
});

describe("a file that gets no job", () => {
  it.each([
    ["it is private", (s: Shown) => hide(s)],
    ["it was taken down", (s: Shown) => d1("UPDATE public_item SET hidden_at = 1 WHERE file_id = ?1", s.fileId)],
    ["it is in the trash", (s: Shown) => d1("UPDATE library_file SET trashed_at = 1 WHERE id = ?1", s.fileId)],
    [
      "its conversion is not done",
      (s: Shown) => d1("UPDATE derived SET status = 'failed' WHERE file_id = ?1", s.fileId),
    ],
  ])("%s", async (_why, make) => {
    const s = await shown();
    await make(s);
    const r = rig();
    await r.go(s);
    await r.jobs.askForWords();
    expect([await rowOf(s), await r.jobs.hashes(refOf(s)), r.log]).toEqual([undefined, "unknown", []]);
  });

  it("its kind is closed", async () => {
    const s = await shown();
    const r = rig({ kinds: ["link"] });
    await r.go(s);
    expect([await rowOf(s), r.log]).toEqual([undefined, []]);
  });

  it("not all of its pages were made: its hashes can never be complete, and its words are not made", async () => {
    const s = await shown({ counts: { total: 3, rendered: 2 } });
    const r = rig();
    await r.go(s);
    expect([await r.jobs.hashes(refOf(s)), await itemOf(s), r.log]).toEqual([
      "incomplete",
      { text_state: "failed", text_hash: null },
      [],
    ]);
  });
});

describe("a container that does not do its work", () => {
  const result = (over: object) => (r: ReturnType<typeof rig>) =>
    Response.json({ v: 1, jobId: r.job()?.jobId, check: CHECK, text: TEXT, ...over });
  const status = (over: object) => () =>
    Response.json({ state: "done", stage: "done", pct: 100, error: null, pages: null, ready: [], ...over });
  it.each<[string, string, (r: ReturnType<typeof rig>) => Response]>([
    ["never answers", "/healthz", () => new Response("no", { status: 500 })],
    ["says nonsense about itself", "/hash", () => new Response("<html>")],
    ["refuses the input", "/job/input/0", () => new Response("no", { status: 413 })],
    ["refuses the start", "/hash/start", () => new Response("no", { status: 422 })],
    ["breaks the line", "/hash/start", () => Response.error()],
    ["forgets the job", "/job/status", status({ state: "idle" })],
    ["fails the job", "/job/status", status({ state: "failed", error: "timeout" })],
    ["never finishes", "/job/status", status({ state: "running", stage: "hash" })],
    ["has a status nobody can read", "/job/status", () => Response.json({ state: "ok" })],
    ["has no result", "/hash/result", () => new Response("no", { status: 409 })],
    ["sends no JSON", "/hash/result", () => new Response('{"v":1,')],
    ["sends too much", "/hash/result", () => new Response("x".repeat(6 * 1024 * 1024))],
    ["sends the result of another job", "/hash/result", result({ jobId: "other" })],
    ["sends nothing", "/hash/result", result({ check: null, text: null })],
    ["sends empty hashes", "/hash/result", result({ check: { ...CHECK, pages: [] }, text: null })],
  ])("%s: nothing is stored, the file stays unknown, and after three runs it is left alone", async (_why, at, bad) => {
    const s = await shown();
    const before = await untouched(s);
    const r = rig({ answer: (path) => (path === at ? bad(r) : undefined) });
    for (const [attempts, wait] of [
      [1, HOUR_MS],
      [2, DAY_MS],
    ] as const) {
      await r.go(s);
      const row = await rowOf(s);
      expect(row).toMatchObject({ status: "waiting", attempts, run_id: null });
      expect(Number(row?.next_at)).toBe(Number(row?.updated_at) + wait);
      expect(r.idle()).toBe(true);
      // Not before its time.
      const starts = r.log.length;
      await r.go(s);
      expect(r.log).toHaveLength(starts);
      r.at.now += wait;
    }
    await r.go(s);
    expect(await rowOf(s)).toMatchObject({ status: "failed", attempts: 3 });
    r.at.now += 30 * DAY_MS;
    const starts = r.log.length;
    await r.jobs.askForWords();
    await r.go(s);
    expect(r.log).toHaveLength(starts);
    expect(await itemOf(s)).toEqual({ text_state: "failed", text_hash: null });
    expect([await stored(s, "check.json"), await stored(s, "text.json")]).toEqual([undefined, undefined]);
    expect(await r.jobs.hashes(refOf(s))).toBe("unknown");
    expect(await untouched(s)).toBe(before);
    expect(r.held.filter((h) => h === "back")).toHaveLength(3);
  });

  it.each<[string, object, "check" | "text"]>([
    ["a word list out of order", { text: { v: 1, pages: [page(2, "b"), page(1, "a")] } }, "text"],
    ["words of a page that is not there", { text: { v: 1, pages: [page(3, "c")] } }, "text"],
    ["a control character", { text: { v: 1, pages: [page(1, "a\u0000b")] } }, "text"],
    ["a page that is too long", { text: { v: 1, pages: [page(1, "a".repeat(4001))] } }, "text"],
    ["hashes that do not add up", { check: { ...CHECK, pictures: { ...CHECK.pictures, found: 2 } } }, "check"],
  ])("%s costs only its own half, which the next run makes alone", async (_why, over, half) => {
    const s = await shown();
    let good = false;
    const r = rig({ answer: (path) => (path === "/hash/result" && !good ? result(over)(r) : undefined) });
    await r.go(s);
    expect((await stored(s, "check.json")) === undefined).toBe(half === "check");
    expect((await stored(s, "text.json")) === undefined).toBe(half === "text");
    expect(await rowOf(s)).toMatchObject({ status: "waiting", attempts: 1 });
    good = true;
    r.at.now += HOUR_MS;
    await r.go(s);
    expect(r.job()).toMatchObject({ hashes: half === "check", text: half === "text" });
    expect([await r.jobs.hashes(refOf(s)), (await itemOf(s))?.text_state]).toEqual([ALL, "made"]);
    expect(await rowOf(s)).toMatchObject({ status: "done", attempts: 0 });
  });

  it("one picture without a hash: the list is kept, never read as whole, and not made again", async () => {
    const s = await shown({ text: false });
    const check = { ...CHECK, pictures: { ...CHECK.pictures, found: 2, skipped: 1 } };
    const r = rig({ answer: (path) => (path === "/hash/result" ? result({ check, text: null })(r) : undefined) });
    await r.go(s);
    await r.go(s);
    expect(await r.jobs.hashes(refOf(s))).toBe("incomplete");
    expect(r.log.filter((l) => l === "start")).toHaveLength(1);
  });

  it("an image from before this job gets no byte, and it is asked again in a day at no cost", async () => {
    const s = await shown();
    const r = rig({ answer: (path) => (path === "/hash" ? new Response("no", { status: 404 }) : undefined) });
    await r.go(s);
    expect(r.got).toEqual([]);
    expect(await rowOf(s)).toMatchObject({ status: "waiting", error: "old_image", attempts: 0 });
    r.at.now += DAY_MS;
    await r.go(s);
    expect(r.log.filter((l) => l === "start")).toHaveLength(2);
  });
});

describe("the messages the container's own tests hold it to", () => {
  /** A whole run in which the container answers as the fixture does. */
  const answered = async (s: Shown, result: object) => {
    const r = rig({
      answer: (path) =>
        path === "/hash"
          ? Response.json(messages.hash)
          : path === "/hash/result"
            ? Response.json({ ...result, jobId: r.job()?.jobId })
            : undefined,
    });
    await r.go(s);
    return r;
  };
  const shapeOf = (body: object | null) =>
    Object.fromEntries(Object.entries(body ?? {}).map(([k, v]) => [k, typeof v]));

  it.each(["document", "picture"] as const)(
    "a %s: started as it expects, and what it sends is stored whole",
    async (of) => {
      const { start, result, pages } = messages[of];
      const s = await shown(of === "picture" ? { ext: "jpg" } : { counts: { total: pages, rendered: pages } });
      const r = await answered(s, result);
      expect(shapeOf(r.job())).toEqual(shapeOf(start));
      expect(r.job()).toMatchObject({ ext: start.ext, hashes: start.hashes, text: start.text });
      expect(await rowOf(s)).toMatchObject({ status: "done", error: null });
      expect(JSON.parse((await stored(s, "check.json")) as string)).toEqual(result.check);
      const text = await stored(s, "text.json");
      expect(text === undefined ? null : JSON.parse(text)).toEqual(result.text);
    },
  );

  it("nothing made is a failed run", async () => {
    const s = await shown();
    await answered(s, messages.nothingMade);
    expect(await rowOf(s)).toMatchObject({ status: "waiting", error: "output_invalid", attempts: 1 });
    expect([await stored(s, "check.json"), await stored(s, "text.json")]).toEqual([undefined, undefined]);
  });
});

it("without a share of the day no container starts, and it is asked again when there may be one", async () => {
  for (const [until, wait] of [
    ["soon", 5 * MINUTE_MS],
    ["tomorrow", 12 * HOUR_MS],
  ] as const) {
    const s = await shown();
    const r = rig({ share: { hold: async () => ({ ok: false, until }), giveBack: async () => undefined } });
    const from = r.at.now;
    await r.go(s);
    expect(r.log).toEqual([]);
    expect(await rowOf(s)).toMatchObject({ status: "waiting", attempts: 0, next_at: from + wait });
  }
});

it("a write that fails is tried again by the same run, with the same container", async () => {
  const s = await shown();
  const real = bucketOf(env.LIBRARY);
  let down = true;
  const r = rig({
    bucket: {
      get: (key, options) => real.get(key, options),
      put: (key, value) => (down && key.endsWith("text.json") ? Promise.reject(new Error("R2")) : real.put(key, value)),
    },
  });
  await expect(r.go(s)).rejects.toThrow("R2");
  expect([await itemOf(s), (await rowOf(s))?.status]).toEqual([{ text_state: null, text_hash: null }, "running"]);
  down = false;
  await r.runner.alarm();
  while (await r.step());
  expect([await r.jobs.hashes(refOf(s)), (await itemOf(s))?.text_state]).toEqual([ALL, "made"]);
  expect(r.log.filter((l) => l === "start")).toHaveLength(1);
});

describe("a file that changes while its job runs", () => {
  /** Runs the job and does `change` when the container is asked for `at`. */
  const during = async (at: string, change: (s: Shown) => Promise<unknown>) => {
    const s = await shown();
    const before = await untouched(s);
    let done = false;
    const r = rig({
      answer: async (path) => {
        if (path === at && !done) await change(s);
        done ||= path === at;
        return undefined;
      },
    });
    await r.go(s);
    return { s, r, before };
  };

  it.each(["/healthz", "/hash", "/job/input/0", "/hash/start", "/job/status", "/hash/result"])(
    "hidden at %s: nothing is written, and shown again it starts at once",
    async (at) => {
      const { s, r, before } = await during(at, hide);
      expect(await rowOf(s)).toMatchObject({ status: "cancelled", attempts: 0 });
      expect([await stored(s, "check.json"), await stored(s, "text.json"), r.idle()]).toEqual([
        undefined,
        undefined,
        true,
      ]);
      expect(await untouched(s)).toBe(before);
      await d1("UPDATE public_item SET visibility = 'link' WHERE file_id = ?1", s.fileId);
      await r.go(s);
      expect(await r.jobs.hashes(refOf(s))).toEqual(ALL);
    },
  );

  it("replaced: the old file's job ends without a word about the new one, which gets its own", async () => {
    let next = "";
    const { s, r } = await during("/hash/result", async (s) => {
      next = await converted(s.userId);
      await db.batch(changeSource(db, s.userId, s.fileId, next, Date.now()));
      await d1("UPDATE library_file SET trashed_at = 1 WHERE id = ?1", s.fileId);
    });
    const now: Shown = { ...s, fileId: next, prefix: `u/${s.userId}/${next}/v1` };
    expect(await rowOf(s)).toMatchObject({ status: "cancelled" });
    expect([await stored(s, "check.json"), await itemOf(now)]).toEqual([
      undefined,
      { text_state: null, text_hash: null },
    ]);
    await d1("UPDATE public_item SET visibility = 'link' WHERE file_id = ?1", next);
    await r.go(now);
    expect([await r.jobs.hashes(refOf(now)), (await itemOf(now))?.text_state]).toEqual([ALL, "made"]);
  });
});

describe("a job that is asked for twice or gets lost", () => {
  it("two asks at once start one run", async () => {
    const s = await shown();
    const r = rig();
    await Promise.all([r.jobs.askForHashes(refOf(s)), r.jobs.askForHashes(refOf(s)), r.jobs.askForWords()]);
    while (await r.step());
    expect(r.log.filter((l) => l === "start")).toHaveLength(1);
  });

  it("a run that stopped is taken over after ten minutes: its container goes first, and its late step does nothing", async () => {
    const s = await shown();
    const before = await untouched(s);
    let late: (() => void) | undefined;
    let stuck = () => {};
    const reached = new Promise<void>((resolve) => {
      stuck = resolve;
    });
    const r = rig({
      answer: (path) =>
        path === "/hash/result" && !late
          ? new Promise((resolve) => {
              stuck();
              late = () => resolve(Response.json({ v: 1, jobId: first, check: { ...CHECK, pages: [] }, text: null }));
            })
          : undefined,
    });
    await r.jobs.askForHashes(refOf(s));
    const first = (await rowOf(s))?.run_id;
    let stalled: Promise<boolean> | undefined;
    for (let n = 0; !late && n < 20; n++) {
      stalled = r.step();
      await Promise.race([stalled, reached]);
    }
    r.at.now += 9 * MINUTE_MS;
    await r.jobs.askForHashes(refOf(s));
    expect((await rowOf(s))?.run_id).toBe(first);
    r.at.now += 2 * MINUTE_MS;
    await r.jobs.askForHashes(refOf(s));
    expect(await rowOf(s)).toMatchObject({ status: "queued", attempts: 1 });
    expect(r.log.at(-1)).toBe("destroy");
    late?.();
    await stalled;
    expect((await rowOf(s))?.status).toBe("queued");
    while (await r.step());
    expect(await r.jobs.hashes(refOf(s))).toEqual(ALL);
    expect(r.log.filter((l) => l === "start" || l === "destroy")).toEqual(["start", "destroy", "start", "destroy"]);
    expect(await untouched(s)).toBe(before);
  });

  it("a run whose hand-over failed is asked again, and a late arrival of it ends by itself", async () => {
    const s = await shown();
    const r = rig();
    const jobs = hashJobs({
      ...r.deps,
      enqueue: async (spec) => {
        await r.runner.enqueue(spec);
        throw new Error("the answer was lost");
      },
    });
    await jobs.askForHashes(refOf(s));
    expect(await rowOf(s)).toMatchObject({ status: "waiting", attempts: 0 });
    while (await r.step());
    expect([r.log, r.idle(), (await rowOf(s))?.status]).toEqual([[], true, "waiting"]);
    r.at.now += 5 * MINUTE_MS;
    await r.go(s);
    expect(await r.jobs.hashes(refOf(s))).toEqual(ALL);
  });

  it("a record nobody can read is dropped, and the row is taken over", async () => {
    const s = await shown();
    const r = rig();
    await r.jobs.askForHashes(refOf(s));
    await (r.runner as unknown as { d: { store: { put(k: string, v: unknown): Promise<void> } } }).d.store.put("hash", {
      v: 9,
    });
    expect(await r.step()).toBe(false);
    r.at.now += 11 * MINUTE_MS;
    await r.go(s);
    expect(await r.jobs.hashes(refOf(s))).toEqual(ALL);
  });
});

it("hashes are known only when every page and picture has one", () => {
  const two = { kind: "deck", rendered: 2, total: 2 } as const;
  const picture = { kind: "image", rendered: 0, total: 0 } as const;
  const alone = { v: 1, pages: [entry("4")], pictures: { found: 0, hashed: 0, skipped: 0, hashes: [] } };
  expect(hashesOf(alone, picture)).toEqual(asked("4"));
  expect(hashesOf(CHECK, two)).toEqual(ALL);
  const pictures = (over: object) => ({ ...CHECK, pictures: { ...CHECK.pictures, ...over } });
  for (const [why, raw, ctx] of [
    ["nothing", undefined, two],
    ["a skipped picture", pictures({ found: 2, skipped: 1 }), two],
    ["a found picture in neither count", pictures({ found: 2 }), two],
    ["fewer hashes than counted", pictures({ hashes: [] }), two],
    ["more ways to turn a picture than there are", pictures({ hashes: [entry("3", [..."456789ab"])] }), two],
    ["a picture that says nothing of its turned hashes", pictures({ hashes: asked("3") }), two],
    ["a page without a hash", { ...CHECK, pages: [entry("1")] }, two],
    ["a hash that is not 64 hex digits", { ...CHECK, pages: [entry("1"), entry("Z")] }, two],
    ["pages past the page cap", CHECK, { ...two, total: 3 }],
    ["no pages at all", { ...CHECK, pages: [] }, { ...two, rendered: 0, total: 0 }],
    ["a picture file without its hash", { ...alone, pages: [] }, picture],
    ["a video", { ...alone, pages: [] }, { ...picture, kind: "video" }],
  ] as const)
    expect(hashesOf(raw, ctx), why).toBe("unknown");
});

it("the hashes of a file are given whole or not at all, and no new job starts for them", async () => {
  const many = (n: number) => ({
    ...CHECK,
    pictures: { found: n, hashed: n, skipped: 0, hashes: Array(n).fill(entry("3", [..."456789a"])) },
  });
  const two = { kind: "deck", rendered: 2, total: 2 } as const;
  expect(hashesOf(many(499), two)).toHaveLength(3994);
  expect(hashesOf(many(500), two)).toBe("unknown");
  const s = await shown({ text: false });
  const r = rig({
    answer: (path) =>
      path === "/hash/result"
        ? Response.json({ v: 1, jobId: r.job()?.jobId, check: many(500), text: null })
        : undefined,
  });
  await r.go(s);
  await r.go(s);
  expect(await r.jobs.hashes(refOf(s))).toBe("incomplete");
  expect(r.log.filter((l) => l === "start")).toHaveLength(1);
});

it("no bundle link serves the job's two objects", async () => {
  const { m, scr, pid } = await pairedMember();
  const id = await converted(m.id);
  for (const name of ["check.json", "text.json"]) await env.LIBRARY.put(`u/${m.id}/${id}/v1/c/${name}`, "{}");
  await listed(pid, m.sid);
  expect((await approveAs(pid, m.sid, [`${id}:1`])).status).toBe(200);
  const bundle = (await links(scr.sid, "bundle", 0)).body.links.bundle ?? "";
  const statusOf = async (rel: string) => (await call(new Request(`${bundle}${rel}`), LIBRARY)).status;
  expect(await statusOf("t.webp")).toBe(200);
  for (const name of ["check.json", "text.json"])
    for (const rel of [name, `c/${name}`, `..%2Fc%2F${name}`]) expect(await statusOf(rel), rel).toBe(404);
});

describe("in the Converter object, with the stub's container", () => {
  /** Runs the hash object's alarms until the file's row matches. */
  const until = (s: Shown, want: object) =>
    vi.waitFor(
      async () => {
        await runDurableObjectAlarm(converterStub(env, s.fileId, 1, "hash"));
        expect(await rowOf(s)).toMatchObject(want);
      },
      { timeout: 10_000, interval: 50 },
    );
  const kept = (s: Shown, job: "convert" | "hash") =>
    runInDurableObject(converterStub(env, s.fileId, 1, job), async (_i, state) => (await state.storage.list()).size);

  it("while files may be public a file gets its hashes and words, apart from its conversion; otherwise no container starts", async () => {
    const jobs = hashJobsFor(env, PUBLIC_KINDS);
    const guard = spendStub(env as never);
    const shut = await shown();
    await jobs.askForHashes(refOf(shut));
    await until(shut, { status: "cancelled" });
    expect((await guard.snapshot()).counters.hash_user.day).toBe(0);

    for (const key of missingFor("files", {}, Date.now()))
      await d1("INSERT INTO setting (key, value, updated_at) VALUES (?1, '2026-01-01', 0)", key);
    await d1("INSERT INTO setting (key, value, updated_at) VALUES ('public_files', 'on', 0)");
    try {
      const s = await shown();
      await jobs.askForHashes(refOf(s));
      expect([await kept(s, "hash"), await kept(s, "convert")]).toEqual([expect.any(Number), 0]);
      await until(s, { status: "done", error: null });
      expect(await jobs.hashes(refOf(s))).toHaveLength(2);
      expect(await itemOf(s)).toMatchObject({ text_state: "made" });
      // The record goes right after the row.
      await vi.waitFor(async () => expect([await kept(s, "hash"), await kept(s, "convert")]).toEqual([0, 0]));
      const { counters, pools } = await guard.snapshot();
      expect([counters.hash_user.day, pools.hash.live, counters.convert_user.day]).toEqual([1, 0, 0]);
      expect(counters.hash_container_seconds.day).toBeGreaterThan(0);
      expect(counters.hash_container_seconds.day).toBeLessThan(60);
      expect(counters.container_seconds.day).toBe(counters.hash_container_seconds.day);
    } finally {
      await d1("DELETE FROM setting WHERE key LIKE 'gate.files.%' OR key = 'public_files'");
    }
  });
});
