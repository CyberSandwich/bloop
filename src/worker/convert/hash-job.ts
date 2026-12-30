// The hash job: for a file shown publicly, one container reads its stored PDF (of a picture, the converted JPEG) and
// makes the hashes the checks compare (`c/check.json`) and, where the owner lets them out, the pages' words
// (`c/text.json`). It is no conversion: it has a row, a record and a container of its own, reads `derived` and writes
// nothing the conversion made. The two objects are the truth, the row (`hash_job`) only tells about runs. Whatever goes
// wrong, the file's hashes stay "unknown", which keeps it closed.
import { z } from "zod";
import { DAY_MS, HOUR_MS, MIB, MINUTE_MS, secToMs } from "../../../public/js/shared/units.js";
import { type PublicKind, slideText } from "../../shared/public/manifest.ts";
import type { BatchDb } from "../auth/db.ts";
import type { Store } from "../do/converter-schema.ts";
import { sha256Hex } from "../ids.ts";
import type { LibraryBucket } from "../library/bucket.ts";
import type { FileChecks } from "../public/checks.ts";
import { ITEM_FROM, mayShow } from "../public/rule.ts";
import { textMade } from "../public/store.ts";
import { int, sha } from "../shapes.ts";
import { msToPeriodEnd } from "../spend/caps.ts";
import {
  CHUNK_BYTES,
  isExt,
  KIND_BY_EXT,
  type Kind,
  manifestSchema,
  OUTPUT_CAPS,
  type StartBody,
  statusSchema,
  wordsSchema,
} from "./contract.ts";
import { ContainerFault, Courier, FILE_CALL_MS } from "./courier.ts";
import { checkKey, outputKey, prefixOf, wordsKey } from "./keys.ts";
import { checkHashes, collect, hashesOf } from "./outputs.ts";
import type { ContainerPort } from "./port.ts";
import { containerEnv, PROFILES } from "./profile.ts";
import { type Outputs, outputsSchema } from "./results.ts";

/** Runs that may fail before the file is left alone. */
const MAX_ATTEMPTS = 3;
/** A run that has not touched its row for this long is lost. */
const LOST_MS = 10 * MINUTE_MS;
/** Files asked for their words in one go. */
const WORDS_BATCH = 20;

/** The bucket without a delete: this job takes nothing away. */
type JobBucket = Pick<LibraryBucket, "get" | "put">;
type Kinds = readonly PublicKind[];
type FileRef = Parameters<FileChecks["askForHashes"]>[0];

// ---------------------------------------------------------------- the rows

/** SQL true for a converted file version that visitors may be shown now, an open kind and nothing against it. */
const shownSql = (kinds: Kinds, file: string, version: string): string =>
  `EXISTS (SELECT 1 FROM library_file x JOIN derived d ON d.file_id = x.id AND d.version = x.version
     AND d.owner_kind = 'library' AND d.status = 'done'
   WHERE x.id = ${file} AND x.version = ${version}
     AND EXISTS (SELECT 1 FROM ${ITEM_FROM} WHERE i.file_id = x.id AND ${mayShow(kinds)}))`;
/** SQL true where an item that may be shown wants the words of file `file`, and no run has ended with them. */
const wantsWordsSql = (kinds: Kinds, file: string): string =>
  `EXISTS (SELECT 1 FROM ${ITEM_FROM}
   WHERE i.file_id = ${file} AND i.text = 1 AND i.text_state IS NULL AND ${mayShow(kinds)})`;

const LIVE = "hash_job.status IN ('queued', 'running')";
/** One more failed run: it is asked again after an hour, then after a day, then never. */
const FAILED_SQL = `attempts = attempts + 1, run_id = NULL,
  status = CASE WHEN attempts + 1 >= ${MAX_ATTEMPTS} THEN 'failed' ELSE 'waiting' END`;

interface Shown {
  userId: string;
  prefix: string;
  kind: Kind;
  outputs: Outputs;
  wantsWords: boolean;
}

/** What a run needs of a file that may be shown; null for any other. */
async function shownFile(db: BatchDb, kinds: Kinds, file: FileRef): Promise<Shown | null> {
  const row = await db
    .prepare(
      `SELECT f.user_id, f.r2_key, f.ext, d.outputs, ${wantsWordsSql(kinds, "?1")} AS words
       FROM library_file f JOIN derived d ON d.file_id = f.id AND d.version = f.version
       WHERE f.id = ?1 AND f.version = ?2 AND ${shownSql(kinds, "?1", "?2")}`,
    )
    .bind(file.fileId, file.version)
    .first<{ user_id: string; r2_key: string; ext: string; outputs: string; words: number }>();
  if (!row || !isExt(row.ext)) return null;
  return {
    userId: row.user_id,
    prefix: prefixOf(row.r2_key),
    kind: KIND_BY_EXT[row.ext],
    outputs: outputsSchema.parse(JSON.parse(row.outputs)),
    wantsWords: row.words === 1,
  };
}

/** The one stored output the container reads; null where no job could cover the whole file. */
function inputOf({ kind, outputs }: Shown): Outputs["files"][number] | null {
  if (kind !== "image" && (outputs.rendered < 1 || outputs.total !== outputs.rendered)) return null;
  const path = kind === "video" ? null : kind === "image" ? "i/1920.jpg" : "doc.pdf";
  return outputs.files.find((f) => f.path === path) ?? null;
}

const parsed = (text: string | undefined): unknown => {
  try {
    return JSON.parse(text ?? "");
  } catch {
    return undefined;
  }
};
const read = async (bucket: JobBucket, key: string) => (await bucket.get(key))?.text();

/** The words as `textMade` takes them: a file without any has an object all the same, so nobody asks again. */
const wordsState = async (object: string, pages: number) =>
  pages > 0 ? { state: "made" as const, hash: await sha256Hex(object) } : { state: "none" as const, hash: null };

// ---------------------------------------------------------------- asking

export interface HashJobDeps {
  db: BatchDb;
  bucket: JobBucket;
  /** The kinds that are open (the setting). */
  kinds: Kinds;
  /** Hands a run to the file's own Converter (`HashRunner.enqueue`), another one than its conversion's. */
  enqueue(spec: HashSpec): Promise<void>;
  now(): number;
  newRunId(): string;
  log(line: string): void;
}

/** What the checks hold: `hashes` and `askForHashes` are `FileChecks`' own, `askForWords` goes beside them in each run. */
export function hashJobs(
  d: HashJobDeps,
): Pick<FileChecks, "hashes" | "askForHashes"> & { askForWords(): Promise<void> } {
  const { db, bucket, kinds } = d;

  /** Starts a run for what is needed and not there. Safe to call at any time and twice at once: the claim has one winner. */
  async function ask(file: FileRef): Promise<void> {
    const { fileId, version } = file;
    const shown = await shownFile(db, kinds, file);
    if (!shown) return;
    const now = d.now();
    const { prefix, kind, outputs } = shown;
    let words = shown.wantsWords;
    if (words) {
      const object = await read(bucket, wordsKey(prefix));
      const there = slideText.safeParse(parsed(object));
      if (object !== undefined && there.success) {
        // A run ended between its object and the row, or the file came back to the page.
        const { state, hash } = await wordsState(object, there.data.pages.length);
        await db.batch(textMade(db, fileId, state, hash, now));
        words = false;
      }
    }
    const hashes = !checkHashes(parsed(await read(bucket, checkKey(prefix))), { kind, rendered: outputs.rendered });
    if (!hashes && !words) return;
    const noWords = () => db.batch(textMade(db, fileId, "failed", null, now));
    const input = inputOf(shown);
    if (!input) {
      if (words) await noWords();
      return;
    }

    await db
      .prepare(
        `UPDATE hash_job SET ${FAILED_SQL}, error = 'lost', next_at = ?3, updated_at = ?3
         WHERE file_id = ?1 AND version = ?2 AND ${LIVE} AND updated_at <= ?4`,
      )
      .bind(fileId, version, now, now - LOST_MS)
      .run();
    const runId = d.newRunId();
    const claimed = await db
      .prepare(
        `INSERT INTO hash_job (file_id, version, status, run_id, created_at, updated_at)
         SELECT ?1, ?2, 'queued', ?3, ?4, ?4 WHERE ${shownSql(kinds, "?1", "?2")}
         ON CONFLICT (file_id, version) DO UPDATE SET status = 'queued', error = NULL, run_id = ?3, updated_at = ?4
         WHERE hash_job.status IN ('done', 'cancelled') OR (hash_job.status = 'waiting' AND hash_job.next_at <= ?4)`,
      )
      .bind(fileId, version, runId, now)
      .run();
    if (claimed.meta.changes !== 1) {
      const row = await db
        .prepare("SELECT status FROM hash_job WHERE file_id = ?1 AND version = ?2")
        .bind(fileId, version)
        .first<{ status: string }>();
      if (words && row?.status === "failed") await noWords();
      return;
    }
    try {
      await d.enqueue({
        runId,
        fileId,
        version,
        userId: shown.userId,
        prefix,
        kind,
        rendered: outputs.rendered,
        input,
        want: { hashes, words },
      });
    } catch {
      d.log(JSON.stringify({ evt: "hash_enqueue_failed" }));
      // Should the call have arrived all the same, that run finds its row gone and ends.
      await db
        .prepare(
          `UPDATE hash_job SET status = 'waiting', error = 'busy', run_id = NULL, next_at = ?2, updated_at = ?3
           WHERE run_id = ?1 AND ${LIVE}`,
        )
        .bind(runId, now + 5 * MINUTE_MS, now)
        .run();
    }
  }

  return {
    /** Every hash of a file that may be shown. "incomplete": no job will ever cover it; "unknown": one may. */
    async hashes(file) {
      const shown = await shownFile(db, kinds, file);
      if (!shown) return "unknown";
      if (!inputOf(shown)) return "incomplete";
      const ctx = { kind: shown.kind, rendered: shown.outputs.rendered, total: shown.outputs.total };
      const raw = parsed(await read(bucket, checkKey(shown.prefix)));
      const all = hashesOf(raw, ctx);
      return all === "unknown" && checkHashes(raw, ctx) ? "incomplete" : all;
    },
    askForHashes: ask,
    /** The files whose owner lets the words out and that have none yet, those with their hashes too. */
    async askForWords() {
      const now = d.now();
      const { results } = await db
        .prepare(
          `SELECT f.id AS fileId, f.version, f.user_id AS userId FROM library_file f
           LEFT JOIN hash_job ON hash_job.file_id = f.id AND hash_job.version = f.version
           WHERE f.id IN (SELECT file_id FROM public_item WHERE text = 1 AND text_state IS NULL)
             AND ${wantsWordsSql(kinds, "f.id")} AND ${shownSql(kinds, "f.id", "f.version")}
             AND NOT (hash_job.file_id IS NOT NULL
               AND ((hash_job.status = 'waiting' AND hash_job.next_at > ?1) OR (${LIVE} AND hash_job.updated_at > ?2)))
           LIMIT ${WORDS_BATCH}`,
        )
        .bind(now, now - LOST_MS)
        .all<FileRef>();
      for (const file of results) {
        await ask(file).catch(() => d.log(JSON.stringify({ evt: "hash_ask_failed", fileId: file.fileId })));
      }
    },
  };
}

// ---------------------------------------------------------------- the run

const specSchema = z.strictObject({
  runId: z.string().min(1).max(64),
  fileId: z.string(),
  version: z.number().int().positive(),
  userId: z.string(),
  prefix: z.string(),
  kind: manifestSchema.shape.kind,
  rendered: int,
  input: z.strictObject({ path: z.string(), size: z.number().int().positive(), sha256: sha }),
  want: z.strictObject({ hashes: z.boolean(), words: z.boolean() }),
});
export type HashSpec = z.infer<typeof specSchema>;

/** How a run ends: `error` null is done, `at` is when to ask again without counting it, and without `at` it counts. */
const endSchema = z.strictObject({
  error: z.string().nullable(),
  at: int.optional(),
  words: z.strictObject({ state: z.enum(["made", "none"]), hash: sha.nullable() }).optional(),
});
type End = z.infer<typeof endSchema>;

/** The run's one stored record, under a key no conversion uses. */
const recordSchema = specSchema.extend({
  v: z.literal(1),
  phase: z.enum(["lease", "start", "health", "input", "run", "store"]),
  /** What `HashShare.hold` handed out; its shape is the share's own. */
  held: z.record(z.string(), z.unknown()).nullable(),
  startedAt: int,
  deadline: int,
  inputDone: int,
  /** Alarms in a row that ended in no step. */
  faults: int,
  end: endSchema.nullable(),
});
type HashRecord = z.infer<typeof recordSchema>;
const KEY = "hash";

/**
 * What a run may cost: the one joint for the day's caps, the job's own share, the pool of one and the member's count.
 * No run gets a container without it. `until`: when to ask again, `soon` for a full pool or a guard that cannot be
 * reached, `tomorrow` for a cap that is spent. What `hold` hands out is kept in the run's record.
 */
export interface HashShare {
  hold(
    userId: string,
    seconds: number,
  ): Promise<{ ok: true; held: Record<string, unknown> } | { ok: false; until: "soon" | "tomorrow" }>;
  /** `usedSeconds` 0: no container ever started, so the member's count goes back too. May be called twice. */
  giveBack(held: Record<string, unknown>, usedSeconds: number): Promise<void>;
}

export interface HashRunnerDeps {
  store: Store;
  port: ContainerPort;
  share: HashShare;
  db: BatchDb;
  bucket: JobBucket;
  /** The open kinds and the switches, read anew at each step. */
  kinds(): Promise<Kinds>;
  gates(): Promise<{ mode: "off" | "stub" | "on"; convert: string }>;
  now(): number;
  sleep(ms: number): Promise<void>;
  /** A transform that errors unless exactly `size` bytes pass. */
  lengthStream(size: number): TransformStream<Uint8Array, Uint8Array>;
  log(line: string): void;
}

const BOOT_S = 90;
const HASH_S = 300;
/** Boot, the input at 4 MiB a second, the container's own limit for the work, and slack. */
const jobSeconds = (bytes: number): number => BOOT_S + 30 + Math.ceil(bytes / (4 * MIB)) + HASH_S + 60;
const HEALTH_WINDOW_MS = 10_000;
const POLL_WINDOW_MS = 25_000;
const CHUNKS_PER_ALARM = 4;
const MAX_FAULTS = 6;

type Next = HashRecord["phase"] | End | "cancelled";
/** Another run holds the record now, so this one says and does nothing more. */
class Superseded extends Error {}

const resultSchema = z.strictObject({ v: z.literal(1), jobId: z.string(), check: z.unknown(), text: z.unknown() });

/** The alarm machine of one run, over injected dependencies like the conversion's (runner.ts). One alarm does one step. */
export class HashRunner {
  private readonly courier: Courier;

  constructor(private readonly d: HashRunnerDeps) {
    this.courier = new Courier(d.port, d.now);
  }

  /** On each wake of the object: a container that still works for a run keeps its stop. */
  async boot(): Promise<void> {
    const j = await this.record();
    if (j && !j.end && j.startedAt > 0 && this.d.port.running())
      await this.d.port.setInactivity(Math.max(1000, j.deadline - this.d.now()));
  }

  /** A run that is still here lost its row: its container goes first, so there is never a second one. */
  async enqueue(raw: HashSpec): Promise<void> {
    const spec = specSchema.parse(raw);
    const old = await this.record();
    if (old?.runId === spec.runId) return;
    if (old) {
      await this.d.port.destroy();
      await this.giveBack(old);
    }
    await this.d.store.put(KEY, {
      ...spec,
      v: 1,
      phase: "lease",
      held: null,
      startedAt: 0,
      deadline: 0,
      inputDone: 0,
      faults: 0,
      end: null,
    } satisfies HashRecord);
    await this.d.store.setAlarm(this.d.now());
  }

  /** False when this object holds no hash job, so the alarm is a conversion's. */
  async alarm(): Promise<boolean> {
    const j = await this.record();
    if (!j) return false;
    try {
      const next = j.end ?? (await this.step(j));
      if (typeof next === "string" && next !== "cancelled") {
        await this.save(Object.assign(j, { phase: next, faults: 0 }));
        await this.d.store.setAlarm(this.d.now());
      } else await this.finish(j, next);
    } catch (e) {
      if (!(e instanceof Superseded)) throw e;
    }
    return true;
  }

  /** The stored record; one that cannot be read is dropped with its container, and the row is taken as lost. */
  private async record(): Promise<HashRecord | null> {
    const raw = await this.d.store.get(KEY);
    if (raw === undefined) return null;
    const r = recordSchema.safeParse(raw);
    if (r.success) return r.data;
    this.d.log(JSON.stringify({ evt: "hash_record_unreadable" }));
    await this.d.port.destroy();
    await this.d.store.deleteAll();
    return null;
  }

  private async save(j: HashRecord): Promise<void> {
    if ((await this.record())?.runId !== j.runId) throw new Superseded();
    await this.d.store.put(KEY, j);
  }

  /** Still this run's row, and the file may still be shown. Also the sign of life that keeps the row from being lost. */
  private async mine(j: HashRecord): Promise<boolean> {
    const r = await this.d.db
      .prepare(
        `UPDATE hash_job SET status = 'running', updated_at = ?2
         WHERE run_id = ?1 AND ${LIVE} AND ${shownSql(await this.d.kinds(), "hash_job.file_id", "hash_job.version")}`,
      )
      .bind(j.runId, this.d.now())
      .run();
    return r.meta.changes === 1;
  }

  private async step(j: HashRecord): Promise<Next> {
    await this.save(Object.assign(j, { faults: j.faults + 1 }));
    if (j.faults > MAX_FAULTS) return { error: "interrupted" };
    if (j.deadline > 0 && this.d.now() >= j.deadline) return { error: "deadline" };
    if (!(await this.mine(j))) return "cancelled";
    this.courier.limitAt = j.deadline || null;
    try {
      return await this[j.phase](j);
    } catch (e) {
      if (e instanceof ContainerFault) return { error: e.code };
      throw e;
    }
  }

  private async lease(j: HashRecord): Promise<Next> {
    const now = this.d.now();
    const gates = await this.d.gates();
    if (gates.mode === "off" || gates.convert === "off") return { error: "off", at: now + HOUR_MS };
    const seconds = jobSeconds(j.input.size);
    const got = await this.d.share.hold(j.userId, seconds);
    if (!got.ok)
      return got.until === "soon"
        ? { error: "busy", at: now + 5 * MINUTE_MS }
        : { error: "daily_limit", at: now + msToPeriodEnd("day", now) };
    try {
      await this.save(Object.assign(j, { held: got.held, deadline: now + secToMs(seconds) }));
    } catch (e) {
      await this.d.share.giveBack(got.held, 0);
      throw e;
    }
    return "start";
  }

  private async start(j: HashRecord): Promise<Next> {
    if (this.d.port.running()) await this.d.port.destroy();
    await this.save(Object.assign(j, { startedAt: this.d.now() }));
    try {
      this.d.port.start(containerEnv(PROFILES.full, j.input.size), "standard-2");
      await this.d.port.setInactivity(Math.max(1000, j.deadline - this.d.now()));
    } catch {
      return { error: "start_failed" };
    }
    return "health";
  }

  private async health(j: HashRecord): Promise<Next> {
    const until = this.d.now() + HEALTH_WINDOW_MS;
    while (!(await this.answers("/healthz"))) {
      if (this.d.now() - j.startedAt > secToMs(BOOT_S)) return { error: "start_failed" };
      if (this.d.now() >= until) return "health";
      await this.d.sleep(500);
    }
    // Asked before a byte is sent: an image from before this job has no such route.
    const res = await this.courier.call("GET", "/hash");
    const said = z.looseObject({ v: z.literal(1) }).safeParse(parsed(await this.courier.drain(res)));
    if (res.status === 404) return { error: "old_image", at: this.d.now() + DAY_MS };
    return res.ok && said.success ? "input" : { error: "output_invalid" };
  }

  private async answers(path: string): Promise<boolean> {
    try {
      const res = await this.courier.call("GET", path);
      await this.courier.drain(res);
      return res.ok;
    } catch {
      return false;
    }
  }

  private async input(j: HashRecord): Promise<Next> {
    const { path, size, sha256 } = j.input;
    const chunks = Math.ceil(size / CHUNK_BYTES);
    for (let sent = 0; j.inputDone < chunks; sent++) {
      if (sent === CHUNKS_PER_ALARM) return "input";
      if (sent > 0 && !(await this.mine(j))) return "cancelled";
      const offset = j.inputDone * CHUNK_BYTES;
      const length = Math.min(CHUNK_BYTES, size - offset);
      const object = await this.d.bucket.get(outputKey(j.prefix, path), { range: { offset, length } });
      if (!object) return { error: "input_missing" };
      const res = await this.courier.call("PUT", `/job/input/${j.inputDone}`, {
        body: object.body.pipeThrough(this.d.lengthStream(length)),
        headers: { "content-length": String(length) },
        timeoutMs: FILE_CALL_MS * 2,
      });
      await this.courier.drain(res);
      if (!res.ok) return { error: "input_refused" };
      await this.save(Object.assign(j, { inputDone: j.inputDone + 1 }));
    }
    const ext = path.slice(path.lastIndexOf(".") + 1);
    const body: StartBody & { hashes: boolean; text: boolean } = {
      jobId: j.runId,
      ext,
      size,
      sha256,
      chunks,
      hashes: j.want.hashes,
      text: j.want.words,
    };
    const res = await this.courier.call("POST", "/hash/start", {
      body: JSON.stringify(body),
      headers: { "content-type": "application/json" },
    });
    await this.courier.drain(res);
    // 409: this step ran before and its answer was lost.
    return res.status === 202 || res.status === 409 ? "run" : { error: "input_refused" };
  }

  private async run(): Promise<Next> {
    const stop = this.d.now() + POLL_WINDOW_MS;
    for (;;) {
      const status = statusSchema.safeParse(await this.courier.getJson("/job/status"));
      if (!status.success || status.data.state === "idle") return { error: "interrupted" };
      if (status.data.state === "failed") return { error: status.data.error ?? "internal" };
      if (status.data.state === "done") return "store";
      if (this.d.now() >= stop) return "run";
      await this.d.sleep(1000);
    }
  }

  /** Each part is taken or refused alone, and written only while the file may still be shown. */
  private async store(j: HashRecord): Promise<Next> {
    const res = await this.courier.call("GET", "/hash/result", { timeoutMs: FILE_CALL_MS });
    if (!res.ok || !res.body) {
      await this.courier.drain(res);
      return { error: "output_invalid" };
    }
    const text = await collect(res.body, OUTPUT_CAPS.json).then(
      (bytes) => new TextDecoder().decode(bytes),
      () => undefined,
    );
    const result = resultSchema.safeParse(parsed(text));
    if (!result.success || result.data.jobId !== j.runId) return { error: "output_invalid" };

    let missing = false;
    if (j.want.hashes) {
      const check = checkHashes(result.data.check, j);
      if (!(await this.mine(j))) return "cancelled";
      if (check) await this.d.bucket.put(checkKey(j.prefix), JSON.stringify(check));
      else missing = true;
    }
    let words: End["words"];
    if (j.want.words && (await this.wantsWords(j))) {
      const checked = wordsSchema.safeParse(result.data.text);
      if (!(await this.mine(j))) return "cancelled";
      if (checked.success && checked.data.pages.every((p) => p.n <= j.rendered)) {
        const pages = checked.data.pages.filter((p) => p.cut || p.text.trim() !== "");
        const object = JSON.stringify({ v: 1, pages });
        await this.d.bucket.put(wordsKey(j.prefix), object);
        words = await wordsState(object, pages.length);
      } else missing = true;
    }
    return { error: missing ? "output_invalid" : null, ...(words && { words }) };
  }

  /** The owner may have changed the answer since the run began. */
  private async wantsWords(j: HashRecord): Promise<boolean> {
    const row = await this.d.db
      .prepare(`SELECT ${wantsWordsSql(await this.d.kinds(), "?1")} AS yes`)
      .bind(j.fileId)
      .first<{ yes: number }>();
    return row?.yes === 1;
  }

  /** The one end. Each part may run again: a record is only gone once the container is. */
  private async finish(j: HashRecord, end: End | "cancelled"): Promise<void> {
    if (end !== "cancelled") await this.save(Object.assign(j, { end }));
    let stuck: unknown;
    await this.d.port.destroy().catch((e: unknown) => {
      stuck = e ?? new Error("destroy");
    });
    await this.giveBack(j);
    await this.save(Object.assign(j, { held: null }));
    await this.settle(j, end);
    // Its alarm comes again for the container.
    if (stuck) throw stuck;
    if ((await this.record())?.runId === j.runId) await this.d.store.deleteAll();
  }

  private async giveBack(j: HashRecord): Promise<void> {
    if (!j.held) return;
    const used = j.startedAt === 0 ? 0 : Math.max(1, Math.ceil((this.d.now() - j.startedAt) / 1000));
    await this.d.share.giveBack(j.held, used);
  }

  /** The row, only while it is this run's, and the words in the same batch. */
  private async settle(j: HashRecord, end: End | "cancelled"): Promise<void> {
    const { db } = this.d;
    const now = this.d.now();
    const row = (set: string, ...values: (string | number | null)[]) =>
      db
        .prepare(`UPDATE hash_job SET ${set}, updated_at = ?2 WHERE run_id = ?1 AND ${LIVE}`)
        .bind(j.runId, now, ...values);
    if (end === "cancelled") {
      await row("status = 'cancelled', error = NULL, run_id = NULL").run();
      return;
    }
    const { error, at, words } = end;
    const update =
      error === null
        ? row("status = 'done', error = NULL, attempts = 0, run_id = NULL")
        : at !== undefined
          ? row("status = 'waiting', error = ?3, next_at = ?4, run_id = NULL", error, at)
          : row(
              `${FAILED_SQL}, error = ?3, next_at = ?2 + CASE attempts WHEN 0 THEN ${HOUR_MS} ELSE ${DAY_MS} END`,
              error,
            );
    if (error !== null) this.d.log(JSON.stringify({ evt: "hash_job_ended", code: error }));
    await db.batch([...(words ? textMade(db, j.fileId, words.state, words.hash, now) : []), update]);
  }
}
