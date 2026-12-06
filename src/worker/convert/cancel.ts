// Ends a version's live conversion: trash, purge, disable, a guest's end. The row first (so nothing new publishes), then
// the Converter (so the container dies and the lease frees). Idempotent; a Converter that cannot be reached is left to
// its deadline and the sweep, and its writes are already refused by the row.
import type { ConvertDeps } from "./deps-types.ts";
import { liveTrashed, liveVersions, markCancelled } from "./results.ts";

export async function cancelConversion(
  deps: ConvertDeps,
  fileId: string,
  version: number,
  reason: string,
): Promise<void> {
  const runId = await markCancelled(deps.db, fileId, version, deps.now());
  if (!runId) return;
  try {
    await deps.converter(fileId, version).cancel(runId);
  } catch (e) {
    deps.log(
      JSON.stringify({ evt: "convert_cancel_failed", reason, error: e instanceof Error ? e.message : "unknown" }),
    );
  }
}

/** Every live version of a library file: a purge names the file, not a version. */
export async function cancelFile(deps: ConvertDeps, fileId: string, reason: string): Promise<void> {
  for (const version of await liveVersions(deps.db, fileId)) await cancelConversion(deps, fileId, version, reason);
}

/** Every live run on the user's trashed files: a trash request may have taken a folder's whole subtree. */
export async function cancelTrashed(deps: ConvertDeps, userId: string): Promise<void> {
  for (const f of await liveTrashed(deps.db, userId)) await cancelConversion(deps, f.fileId, f.version, "trash");
}
