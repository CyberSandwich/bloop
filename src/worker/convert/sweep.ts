// The */5 sweep. For each live row nobody has touched, it asks the row's Converter what is going on: it re-arms a stopped
// alarm, ends an overdue run, and fails a row whose Converter has no record. Then it hands every library version whose
// conversion stopped for a reason that has passed (a full queue, a switch, a type now supported, a converter that did not
// start) back to `startConversion`.

import { DAY_MS, MINUTE_MS } from "../../../public/js/shared/units.js";
import { errorName, Tally } from "../cron.ts";
import { isExt, KIND_BY_EXT } from "./contract.ts";
import type { ConvertDeps } from "./deps-types.ts";
import {
  converterBack,
  giveUpStarts,
  markFailed,
  retryable,
  retryableGuests,
  settlePreview,
  staleRuns,
} from "./results.ts";
import { queueFull, type StartRequest, startConversion } from "./start.ts";

/** A live row is touched at least every minute (heartbeat) or every wait cycle (lease), so this is generous. */
const STALE_AFTER_MS = 10 * MINUTE_MS;
/** A stopped row waits this long after its last write before a retry, so a full queue is not asked again at once. */
const RETRY_AFTER_MS = 5 * MINUTE_MS;
/** One run restarts this many rows; the oldest go first, and a row refused again moves to the back. */
const RETRIES_PER_SWEEP = 20;
const RETRIES_PER_USER = 5;

export interface SweepResult {
  checked: number;
  lost: number;
  expired: number;
  rearmed: number;
  retried: number;
}

export async function sweepConversions(deps: ConvertDeps): Promise<SweepResult> {
  const out: SweepResult = { checked: 0, lost: 0, expired: 0, rearmed: 0, retried: 0 };
  const tally = new Tally();
  for (const run of await staleRuns(deps.db, deps.now() - STALE_AFTER_MS)) {
    out.checked++;
    try {
      const state = await deps.converter(run.fileId, run.version).check(run.runId);
      if (state === "lost") {
        out.lost++;
        // A ready720 row is playable: its 720p stands, so only the full encode is lost.
        // A guest's screen is told, or its file reads "Preparing" for good (a library page reads D1 on reconnect).
        if (
          !(await settlePreview(deps.db, run, deps.now())) &&
          (await markFailed(deps.db, run, "interrupted", deps.now()))
        ) {
          if (run.guestScreen) await deps.guestEnded(run.guestScreen, run.fileId, run.version, "interrupted");
        }
      } else if (state === "expired") out.expired++;
      else if (state === "rearmed") out.rearmed++;
      tally.ok();
    } catch (e) {
      const stuck = tally.fail(run.updatedAt, deps.now());
      deps.log(
        JSON.stringify({
          evt: "convert_sweep_error",
          id: run.fileId,
          error: errorName(e),
          ...(stuck ? { stuck } : {}),
        }),
      );
    }
  }
  out.retried = await retryStopped(deps, tally);
  tally.end();
  return out;
}

/** Rows `startConversion` accepts and queues count; one it refuses again is written back as skipped and tried later. */
async function retryStopped(deps: ConvertDeps, tally: Tally): Promise<number> {
  if ((await deps.gates()).mode === "off") return 0;
  let queued = 0;
  const now = deps.now();
  await giveUpStarts(deps.db, now);
  // Until a conversion has finished since the last failed start, one such file a sweep asks whether the converter is
  // back: a boot that hangs holds its container seconds, and a day's worth of them would leave none for anyone.
  let starts = (await converterBack(deps.db)) ? RETRIES_PER_SWEEP : 1;
  for (const r of await retryable(deps.db, {
    starts,
    now,
    before: now - RETRY_AFTER_MS,
    dayStart: now - (now % DAY_MS),
    // The exact test `startConversion` applies before it starts a container.
    exts: Object.keys(KIND_BY_EXT).filter(isExt),
    limit: RETRIES_PER_SWEEP,
    perUser: RETRIES_PER_USER,
  })) {
    const started = await startConversion(deps, {
      ownerKind: "library",
      fileId: r.fileId,
      version: r.version,
      profile: "full",
      scope: r.userId,
      target: { kind: "library", userId: r.userId },
      paid: !!r.paid,
    });
    if (started.state === "queued") queued++;
    // A single probe is the whole sweep's, guests included.
    if (r.paid && starts === 1) starts = 0;
  }
  return queued + (await retryGuests(deps, now, tally, starts));
}

/**
 * A guest file that `busy`, a full queue or a failed converter start stopped starts again on its screen's scope, and on its owner's account when it has one (as the
 * first start did). The screen drops its hold first and is told again of any refusal. A screen that cannot be told holds
 * up no other; its file leaves the list with its session, within hours, so it is never stuck.
 */
async function retryGuests(deps: ConvertDeps, now: number, tally: Tally, starts: number): Promise<number> {
  let queued = 0;
  for (const r of await retryableGuests(deps.db, {
    starts,
    now,
    before: now - RETRY_AFTER_MS,
    limit: RETRIES_PER_SWEEP,
    perScope: RETRIES_PER_USER,
  })) {
    try {
      const req: StartRequest = {
        ownerKind: "guest",
        fileId: r.fileId,
        version: r.version,
        profile: "full",
        scope: r.scope,
        target: { kind: "guest", screenRef: r.screenRef },
        accountId: r.accountId,
        paid: r.paid,
      };
      // Of a queue still full it only asks: no row is written, and the screen hears nothing.
      if (r.full && (await queueFull(deps, req))) continue;
      // Told before the start, so a run that ends at once is never overtaken by this notice; a refusal re-holds it below.
      await deps.guestQueued(r.screenRef, r.fileId);
      const started = await startConversion(deps, req);
      // A refusal is no success: it is also what a start answers when no Converter does.
      if (started.state === "queued") {
        queued++;
        tally.ok();
      } else if (started.state === "skipped") await deps.guestEnded(r.screenRef, r.fileId, r.version, started.code);
    } catch (e) {
      tally.fail(now, now);
      deps.log(JSON.stringify({ evt: "convert_retry_error", id: r.fileId, error: errorName(e) }));
    }
  }
  return queued;
}
