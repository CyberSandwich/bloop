// The */5 sweep. For each live row nobody has touched, it asks the row's Converter what is going on: it re-arms a stopped
// alarm, ends an overdue run, and fails a row whose Converter has no record. Then it hands every library version whose
// conversion stopped for a reason that has passed (a full queue, a switch, a type now supported) back to `startConversion`.

import { DAY_MS, MINUTE_MS } from "../../../public/js/shared/units.js";
import { isExt, KIND_BY_EXT } from "./contract.ts";
import type { ConvertDeps } from "./deps-types.ts";
import { markFailed, retryable, settlePreview, staleRuns } from "./results.ts";
import { startConversion } from "./start.ts";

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
  for (const run of await staleRuns(deps.db, deps.now() - STALE_AFTER_MS)) {
    out.checked++;
    try {
      const state = await deps.converter(run.fileId, run.version).check(run.runId);
      if (state === "lost") {
        out.lost++;
        // A ready720 row is playable: its 720p stands, so only the full encode is lost.
        if (!(await settlePreview(deps.db, run, deps.now()))) await markFailed(deps.db, run, "interrupted", deps.now());
      } else if (state === "expired") out.expired++;
      else if (state === "rearmed") out.rearmed++;
    } catch (e) {
      deps.log(JSON.stringify({ evt: "convert_sweep_error", error: e instanceof Error ? e.message : "unknown" }));
    }
  }
  out.retried = await retryStopped(deps);
  return out;
}

/** Rows `startConversion` accepts and queues count; one it refuses again is written back as skipped and tried later. */
async function retryStopped(deps: ConvertDeps): Promise<number> {
  try {
    if ((await deps.gates()).mode === "off") return 0;
    let queued = 0;
    const now = deps.now();
    for (const r of await retryable(deps.db, {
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
      });
      if (started.state === "queued") queued++;
    }
    return queued;
  } catch (e) {
    deps.log(JSON.stringify({ evt: "convert_retry_error", error: e instanceof Error ? e.message : "unknown" }));
    return 0;
  }
}
