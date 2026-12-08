// A library file that turns `ready` starts its conversion (seam: convert): after the response when there is a
// request (`ctx`), inline in the sweep. Nothing here can fail the upload: the file is already ready.
import { dbOf } from "../auth/db.ts";
import { convertDepsFor } from "../convert/deps.ts";
import { readRun } from "../convert/results.ts";
import { type StartResult, startConversion } from "../convert/start.ts";
import type { Env } from "../env.ts";
import { kindOf } from "../items.ts";
import { screenStub } from "../stubs.ts";
import type { Deps } from "./pipeline.ts";

/**
 * The approved guest decks (Add a File) ask to start, after the response. A guest's deck converts only where the
 * convert switch allows it, and a signed-in owner phone's under `account_only` too (`accountId`, the pairing's, as stage.ts
 * admitted it): otherwise `startConversion` records the refusal on the file's row and the session shows the deck as the
 * original. `scope` is what a guest's per-day take counts (the IP hash); an `accountId` is counted instead.
 */
export async function convertGuestDecks(
  env: Env,
  ctx: Pick<ExecutionContext, "waitUntil">,
  a: { ids: readonly string[]; screenRef: string; scope: string; accountId: string | null },
): Promise<void> {
  const { results } = await dbOf(env.DB)
    .prepare(
      "SELECT id, type, r2_key FROM guest_item WHERE deleted_at IS NULL AND id IN (SELECT value FROM json_each(?))",
    )
    .bind(JSON.stringify(a.ids))
    .all<{ id: string; type: string; r2_key: string }>();
  // A file the page shows as a deck holds its place as "Preparing" (`converting`), so exactly those start: a Word file
  // as much as a PowerPoint.
  for (const { id, r2_key } of results.filter((r) => kindOf(r.type) === "deck")) {
    const start = (async () => {
      // startConversion catches its own errors, not those of building its deps.
      const r = await (async () =>
        startConversion(convertDepsFor(env), {
          ownerKind: "guest",
          fileId: id,
          version: 1,
          profile: "full",
          scope: a.scope,
          target: { kind: "guest", screenRef: a.screenRef },
          accountId: a.accountId,
        }))().catch((e): StartResult => {
        console.error(JSON.stringify({ evt: "convert_start_error", error: String(e) }));
        return { state: "skipped", code: "start_failed" };
      });
      // A refusal is told here, or the session waits on "Preparing" for good (the sweep retries only `busy`). A run's own
      // end is told by convert/notify.ts; a run that is live or done is not told, only a version that cannot run again.
      const code = r.state === "skipped" ? r.code : r.state === "exists" ? await endedCode(env, id) : null;
      if (code) await screenStub(env, a.screenRef).derivedHeld(r2_key, code);
    })().catch((e) => console.error(JSON.stringify({ evt: "convert_held_error", error: String(e) })));
    ctx.waitUntil(start);
  }
}

/** Why a version that `startConversion` found taken ended with no result, or null while its run is live or done. */
async function endedCode(env: Env, id: string): Promise<string | null> {
  const row = await readRun(dbOf(env.DB), id, 1, "guest");
  return row?.status === "failed" || row?.status === "skipped" ? (row.error ?? row.status) : null;
}

/** The owner comes from the file's row, so `scope` and `target` only fill the type. */
export const convertWhenReady =
  (
    env: Env,
    ctx: Pick<ExecutionContext, "waitUntil"> | null,
    /** Where no request waits: told once a run was queued, since no route answered for it. */
    queued?: (userId: string) => Promise<void>,
  ): NonNullable<Deps["afterReady"]> =>
  async ({ id, userId, version }) => {
    // startConversion catches its own errors, not those of building its deps.
    const start = (async () =>
      startConversion(convertDepsFor(env), {
        ownerKind: "library",
        fileId: id,
        version,
        profile: "full",
        scope: userId,
        target: { kind: "library", userId },
      }))().catch((e) => console.error(JSON.stringify({ evt: "convert_start_error", error: String(e) })));
    if (ctx) ctx.waitUntil(start);
    else if ((await start)?.state === "queued") await queued?.(userId);
  };
