// The upload state machine: a queue of files, each fingerprinted, opened with POST /api/uploads and sent as multipart
// parts (seam: uploads), one file at a time. It decides each file's state and the batch's snapshot; the wire is
// upload/transport.js, the page's effects upload/effects.js. No DOM: every browser effect comes through `deps`, so the
// unit tests drive it with fakes.
/** @import {Deps} from "./upload/deps.js" */
/** @import {Batch, Rec, State} from "./upload/rec.js" */
import { createApi } from "./api.js";
import { placeBody } from "./place.js";
import { browserDeps } from "./upload/deps.js";
import { createEffects } from "./upload/effects.js";
import { etaLeft, etaOf, etaStart } from "./upload/eta.js";
import { createFlow } from "./upload/flow.js";
import { fingerprint, loadNameRule, planParts } from "./upload/plan.js";
import { END, ended, inBatch, loadedOf, NOT_AGAIN, snap } from "./upload/rec.js";
import { backoff, codeOf, createTransport, PACE } from "./upload/transport.js";

const MAX_ROUNDS = 5;
// A complete may wait on the server's check.
const COMPLETE_MS = 120_000;
// The server's check ends within 90 s of complete's 120 s claim: complete is repeated until then has passed in its
// company (time out of reach does not count), and a request that hangs counts in full.
const CHECK_MS = 150_000;
const CHECK_WAIT_MS = 2000;
const CHECK_WAIT_MAX_MS = 10_000;

/**
 * @param {object} args
 * @param {(batch: Batch) => void} args.onChange a plain snapshot after every change
 * @param {Partial<Deps>} [args.deps] fakes, for the unit tests
 * @param {{pid: string} | null} [args.guest] the Add a File phone: the same run over /api/stage, every request to bloop
 *   under the phone's Bearer credential, and no list of open uploads (the page keeps those)
 */
export function createUploader({ onChange, deps, guest = null }) {
  const d = { ...browserDeps(), ...deps };
  const root = guest ? "/api/stage" : "/api/uploads";
  /** @type {Rec[]} */
  let records = [];
  let nextId = 1;
  let eta = etaStart();
  let shown = 0;
  let moving = false;
  let disposed = false;
  let draining = false;

  /** @param {Rec} r @param {State} state */
  const set = (r, state) => {
    r.state = state;
    emit();
  };
  /** @param {Rec} r @param {number} n */
  const span = (r, n) => {
    const [start, end] = /** @type {[number, number]} */ (r.plan[n - 1]);
    return end - start;
  };
  /** @param {Rec} r the fill: confirmed plus in flight, never going back (UP-11) */
  const bump = (r) => {
    let raw = 0;
    for (const n of r.done) raw += span(r, n);
    for (const bytes of r.inflight.values()) raw += bytes;
    r.shown = Math.max(r.shown, Math.min(raw, r.size));
    emit();
  };

  const fx = createEffects(d, {
    wake() {
      for (const r of records) for (const nudge of [...r.nudges]) nudge();
    },
    halt() {
      for (const r of records)
        if (r.state === "uploading") {
          r.halted = true;
          for (const x of r.xhrs) x.abort();
        }
    },
  });
  const flow = createFlow(d, set);
  const { finishRec, refuse, pause } = flow;
  const wire = createTransport({
    d,
    api: createApi({ fetch: d.fetch }),
    guest,
    root,
    flow,
    set,
    bump,
    outageBegan: () => {
      eta = etaStart();
    },
  });
  const { call, ask, failed, sync, outage, close } = wire;

  function emit() {
    if (disposed) return;
    const members = records.filter(inBatch);
    const total = members.reduce((sum, r) => sum + r.size, 0);
    const loaded = members.reduce((sum, r) => sum + loadedOf(r), 0);
    const active = !records.every(ended);
    const nowMoving = records.some((r) => r.state === "uploading");
    if (nowMoving) eta = etaOf(eta, loaded, total, d.now());
    for (const r of records) if (r.state === "uploading") r.eta = etaOf(r.eta, r.shown, r.size, d.now());
    if (nowMoving !== moving) {
      moving = nowMoving;
      fx.move(moving);
    }
    // A file leaving the batch shrinks its total; the fill still never goes back (UP-11).
    shown = active ? Math.max(shown, total ? Math.min(0.99, loaded / total) : 0) : 0;
    const fraction = active ? shown : total ? 1 : 0;
    onChange({
      files: records.map((r) => snap(r, d.now())),
      active,
      total,
      loaded,
      fraction,
      etaMs: moving ? etaLeft(eta, d.now()) : null,
    });
  }

  /** @param {Rec} r @returns {Promise<boolean>} true: complete answered; false: parts are missing, send the gaps */
  async function complete(r) {
    set(r, "checking");
    const began = d.now();
    const lost = r.lost;
    for (let again = 0; ; again++) {
      const body = r.onClash ? { onClash: r.onClash } : {};
      const res = await ask(r, () => call("POST", `${wire.base(r)}/complete`, body, {}, COMPLETE_MS));
      if (res.status === 400) {
        // The server does not hold the parts the page counted: ask which it has and let the gaps be sent.
        r.done.clear();
        if (!(await sync(r))) await outage(r);
        return false;
      }
      // Still checking, or another request holds the claim: the same complete again settles it (the check reruns
      // there; a read of the upload would not). Only the server's own refusal refuses a file.
      const b = res.body;
      if (res.status === 200 ? b?.state === "checking" : res.status === 409 && codeOf(res) === "upload_busy") {
        // Past the cap the file stays, unsettled: it is the server's, and Check Again repeats this.
        if (d.now() - began - (r.lost - lost) >= CHECK_MS) {
          finishRec(r, "unsettled");
          throw END;
        }
        await pause(r, backoff(res, Math.min(CHECK_WAIT_MAX_MS, CHECK_WAIT_MS * 2 ** again)));
        if (r.stopped) throw END;
        continue;
      }
      if (res.status !== 200) return failed(r, res);
      if (b?.state === "refused") return refuse(r, b.file?.refusal ?? "bad_structure");
      finishRec(r, "saved", {
        fileId: b?.file?.id ?? r.fileId,
        fileStatus: b?.file?.status ?? b?.state,
        ...(b?.library ? { library: b.library } : {}),
      });
      d.vibrate?.(12);
      return true;
    }
  }

  /** @param {Rec} r the create: the same Idempotency-Key on every retry, so a lost answer opens one upload */
  async function open(r) {
    const file = /** @type {NonNullable<Rec["file"]>} */ (r.file);
    set(r, "fingerprinting");
    // The rule is a chunk fetched on first use: a failed fetch is the network's, so the file can be added again.
    try {
      await loadNameRule();
    } catch {
      return refuse(r, "service_busy");
    }
    try {
      r.fp ??= await fingerprint(file, d.subtle);
    } catch {
      return refuse(r, "bad_request");
    }
    if (r.stopped) throw END;
    set(r, "starting");
    const res = await ask(
      r,
      () =>
        call(
          "POST",
          root,
          {
            name: r.name,
            bytes: r.size,
            fingerprint: r.fp,
            // "picture" is no folder: the page's own picture, in no list.
            ...(r.folder === "picture" ? { space: "picture" } : placeBody(r.folder || null, "folderId", true)),
            ...(r.keepBoth ? { allowDuplicate: true } : {}),
          },
          { "Idempotency-Key": r.key },
        ),
      true,
    );
    const b = res.body;
    // The owner already has this file saved: nothing was opened; the page asks Skip or Keep Both. `fileId` is the saved one.
    if (!r.stopped && res.status === 200 && typeof b?.duplicate?.fileId === "string") {
      finishRec(r, "duplicate", { fileId: b.duplicate.fileId, twinFolder: b.duplicate.folder ?? "" });
      throw END;
    }
    const made = (res.status === 200 || res.status === 201) && typeof b?.uploadId === "string" && b.uploadId;
    if (made) r.uploadId = b.uploadId;
    if (r.stopped) {
      // Canceled while the create was on the wire: it may have opened an upload, which is closed again.
      if (made) void call("DELETE", wire.base(r));
      throw END;
    }
    if (!made) return failed(r, res);
    const plan = planParts(r.size, b);
    if (!plan) return refuse(r, "service_down");
    r.plan = plan;
    for (const n of Array.isArray(b.done) ? b.done : [])
      if (Number.isInteger(n) && n >= 1 && n <= plan.length) r.done.add(n);
    // The page listed this upload as a paused row before the file was chosen again: that row is this file now.
    records = records.filter((x) => x === r || x.state !== "paused" || x.uploadId !== r.uploadId);
    if (typeof b.fileId === "string") r.fileId = b.fileId;
    wire.keepUrls(r, b.urls);
    // A different file chosen over a paused row: that row is closed, which frees its reserved bytes.
    if (r.pausedId && r.pausedId !== r.uploadId) void close(r.pausedId);
    bump(r);
  }

  /** @param {Rec} r */
  async function run(r) {
    try {
      if (r.size === 0) return refuse(r, "empty");
      await open(r);
      for (let again = 0; again < MAX_ROUNDS; again++) {
        await wire.sendParts(r);
        if (await complete(r)) return;
      }
      return refuse(r, "bad_request");
    } catch (e) {
      if (e !== END && !r.stopped) finishRec(r, "refused", { error: "internal" });
    }
  }

  async function drain() {
    if (draining) return;
    draining = true;
    try {
      for (
        let r = records.find((x) => x.state === "queued");
        r && !disposed;
        r = records.find((x) => x.state === "queued")
      )
        await run(r);
    } finally {
      draining = false;
    }
  }

  /** @param {Partial<Rec> & {name: string, size: number, state: State}} fields @returns {Rec} */
  function record(fields) {
    return {
      id: nextId++,
      file: null,
      key: d.uuid(),
      plan: [],
      done: new Set(),
      urls: new Map(),
      inflight: new Map(),
      sending: new Set(),
      xhrs: new Set(),
      pace: PACE,
      shown: 0,
      stopped: false,
      halted: false,
      userPaused: false,
      pauses: 0,
      unpark: null,
      outages: 0,
      nudges: new Set(),
      ends: new Set(),
      before: "queued",
      minting: null,
      lost: 0,
      eta: etaStart(),
      ...fields,
    };
  }

  /** The library's open uploads this page holds no file for, as paused rows. */
  async function loadPaused() {
    const res = await call("GET", "/api/uploads");
    if (disposed || res.status !== 200 || !Array.isArray(res.body?.uploads)) return;
    for (const u of res.body.uploads) {
      if (typeof u?.id !== "string" || typeof u.name !== "string" || !Number.isSafeInteger(u.bytes) || u.bytes < 1)
        continue;
      if (records.some((r) => r.uploadId === u.id)) continue;
      // The file id is the row the page lists it under, before and after a reload alike.
      const file = typeof u.fileId === "string" ? { fileId: u.fileId } : {};
      records.push(record({ name: u.name, size: u.bytes, state: "paused", uploadId: u.id, ...file }));
    }
    emit();
  }
  if (!guest) void loadPaused();

  /** @param {number} id @returns {Rec | undefined} */
  const find = (id) => records.find((r) => r.id === id);

  return {
    /**
     * Queues files, one upload at a time in the order given; a pick while a batch runs joins it.
     * @param {{name: string, size: number, slice: (s: number, e: number) => Blob}[]} files
     * @param {string} [folder] the library folder they are added to
     * @param {ReadonlySet<object>} [replacing] the files the person chose to Replace over a file of the same name (the
     *   page asked, with the library's clash dialog; a file it skipped is not passed)
     * @param {boolean} [twice] stored even where the owner already has these bytes, with no question
     * @returns {number[]} their ids
     */
    add(files, folder, replacing, twice) {
      // A batch that has ended is replaced by the new one; paused rows stay.
      if (records.every(ended)) {
        records = records.filter((r) => r.state === "paused" || r.state === "unsettled" || r.state === "duplicate");
        eta = etaStart();
        shown = 0;
      }
      const made = files.map((file) =>
        record({
          file,
          name: file.name,
          size: file.size,
          state: "queued",
          ...(folder ? { folder } : {}),
          ...(replacing?.has(file) ? { onClash: /** @type {const} */ ("replace") } : {}),
          ...(twice ? { keepBoth: true } : {}),
        }),
      );
      records.push(...made);
      emit();
      void drain();
      return made.map((r) => r.id);
    },
    /**
     * Ends a file now: its bytes stop and the upload is closed on the server. Too late once it is checking.
     * @param {number} id
     */
    cancel(id) {
      const r = find(id);
      if (!r || r.state === "checking" || (ended(r) && r.state !== "paused")) return;
      const open = r.uploadId;
      finishRec(r, "canceled");
      if (open) void close(open);
    },
    /**
     * Pauses a file that is uploading or waiting for the network: what is on the wire is cut, the parts the server holds
     * stay, and nothing is sent until `resumeUpload`.
     * @param {number} id
     */
    pauseUpload(id) {
      const r = find(id);
      if (!r || (r.state !== "uploading" && r.state !== "waiting")) return;
      r.userPaused = true;
      r.halted = true;
      r.pauses++;
      for (const x of r.xhrs) x.abort();
      set(r, "user-paused");
    },
    /** Goes on with a file the person paused: the gaps are sent, the done parts are not. @param {number} id */
    resumeUpload(id) {
      const r = find(id);
      if (r?.state !== "user-paused") return;
      r.userPaused = false;
      set(r, "uploading");
      r.unpark?.();
    },
    /**
     * The file chosen again for a paused row: the same fingerprint resumes its upload; another file closes the row and
     * starts fresh.
     * @param {number} id the paused row
     * @param {{name: string, size: number, slice: (s: number, e: number) => Blob}} file
     */
    async resume(id, file) {
      if (find(id)?.state !== "paused") return;
      // Without the rule the file cannot be told from the paused one: the row stays paused, and a later pick retries.
      const rule = await loadNameRule().catch(() => null);
      const r = find(id);
      if (disposed || rule === null || r?.state !== "paused") return;
      const paused = r.uploadId;
      const same = rule.cleanName(file.name) === r.name && file.size === r.size;
      const fields = { id: r.id, file, name: file.name, size: file.size, state: /** @type {const} */ ("queued") };
      records[records.indexOf(r)] = record(paused && same ? { ...fields, pausedId: paused } : fields);
      // A file that plainly is not the paused one frees the row before it asks for room of its own.
      if (paused && !same) void close(paused);
      emit();
      void drain();
    },
    /**
     * Retry on a refused file asking again can save: the file goes through the whole run once more, under a new key.
     * @param {number} id
     */
    retry(id) {
      const r = find(id);
      if (r?.state !== "refused" || !r.file || NOT_AGAIN.has(r.error ?? "")) return;
      records[records.indexOf(r)] = record({
        id: r.id,
        file: r.file,
        name: r.name,
        size: r.size,
        state: "queued",
        ...(r.folder ? { folder: r.folder } : {}),
        ...(r.onClash ? { onClash: r.onClash } : {}),
      });
      emit();
      void drain();
    },
    /**
     * Keep Both on a duplicate: the file goes through the whole run once more, with the server told to store a second
     * file (named " (2)" like any twin, unless it was to Replace one).
     * @param {number} id
     */
    keepBoth(id) {
      const r = find(id);
      if (r?.state !== "duplicate" || !r.file) return;
      const { file, name, size, fp } = r;
      records[records.indexOf(r)] = record({
        id: r.id,
        file,
        name,
        size,
        state: "queued",
        keepBoth: true,
        ...(r.folder ? { folder: r.folder } : {}),
        ...(r.onClash ? { onClash: r.onClash } : {}),
        ...(fp ? { fp } : {}),
      });
      emit();
      void drain();
    },
    /** Skip on a duplicate: the file is not added, and the row leaves with the next batch. @param {number} id */
    skip(id) {
      const r = find(id);
      if (r?.state === "duplicate") set(r, "skipped");
    },
    /**
     * Check Again on a file the server has not settled: the same complete, repeated for another stretch.
     * @param {number} id
     */
    recheck(id) {
      const r = find(id);
      if (r?.state !== "unsettled") return;
      r.stopped = false;
      void complete(r)
        .then((whole) => whole || run(r))
        .catch((e) => {
          if (e !== END && !r.stopped) finishRec(r, "refused", { error: "internal" });
        });
    },
    /** Stops everything the page holds (the uploads stay open on the server, for the paused row to finish). */
    dispose() {
      disposed = true;
      fx.dispose();
      for (const r of records) {
        r.stopped = true;
        for (const x of r.xhrs) x.abort();
        for (const end of [...r.ends]) end();
      }
    },
  };
}
