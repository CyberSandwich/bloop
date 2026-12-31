// A library file that turns `ready` starts its conversion (seam: convert): after the response when there is a
// request (`ctx`), inline in the sweep. Nothing here can fail the upload: the file is already ready.
import { isFormat, isText, presentable } from "../../../public/js/shared/formats.js";
import { dbOf } from "../auth/db.ts";
import { isExt } from "../convert/contract.ts";
import { convertDepsFor } from "../convert/deps.ts";
import { convertedOf, readRun } from "../convert/results.ts";
import { demoScope, type StartRequest, type StartResult, startAsked, startConversion } from "../convert/start.ts";
import { errorName } from "../cron.ts";
import type { Env } from "../env.ts";
import { screenStub } from "../stubs.ts";
import type { Deps } from "./pipeline.ts";

/** What a staged file's per-day take counts with no account: the network, a demo's apart. */
export const convertScope = (net: string, demo: boolean): string => (demo ? demoScope(net) : net);

/** What no browser shows as it is. A text needs no pages: the screen reads it itself. */
const needsConversion = (type: string): boolean => isFormat(type) && !presentable(type, false) && !isText(type);

/**
 * The files a phone added (Add a File) ask to start, after the response: each as it is added, so it is ready by the approval,
 * and every approved one again, so a session hears how it stands: one refused for a reason that still holds is told so and
 * not started (`startAsked`). A guest's converts only where the convert switch allows it, and a signed-in owner phone's
 * under `account_only` too (`accountId`, the pairing's, as stage.ts admitted it):
 * otherwise `startConversion` records the refusal on the file's row and the session shows the original. `scope` is what a
 * guest's per-day take counts (the IP hash); an `accountId` is counted instead.
 */
export async function convertAdded(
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
  for (const { id, r2_key } of results.filter((r) => needsConversion(r.type))) {
    const start = (async () => {
      const screen = screenStub(env, a.screenRef);
      const req: StartRequest = {
        ownerKind: "guest",
        fileId: id,
        version: 1,
        profile: "full",
        scope: a.scope,
        target: { kind: "guest", screenRef: a.screenRef },
        accountId: a.accountId,
      };
      // Told before the start, which takes back a refusal told before: a run that ends at once is never overtaken by it.
      const queued = () => screen.derivedQueued(r2_key).catch(() => console.error("convert_queued_untold"));
      // startConversion catches its own errors, not those of building its deps or of the reads before it.
      const r = await (async () => startAsked(convertDepsFor(env), req, queued))().catch((e): StartResult => {
        console.error(JSON.stringify({ evt: "convert_start_error", error: errorName(e) }));
        return { state: "skipped", code: "start_failed" };
      });
      // A refusal is told here, or the pages wait on "Preparing" for good (the sweep retries only some, `retryableGuests`).
      // A run that has ended is told again: its own word (convert/notify.ts) may have been lost.
      if (r.state === "skipped") await screen.derivedHeld(r2_key, r.code);
      if (r.state !== "exists") return;
      const row = await readRun(dbOf(env.DB), id, 1, "guest");
      const done = row && convertedOf(row);
      if (done) await screen.derivedReady(r2_key, done.derived, done.extra);
      else if (row?.status === "failed" || row?.status === "skipped")
        await screen.derivedHeld(r2_key, row.error ?? row.status);
    })().catch((e) => console.error(JSON.stringify({ evt: "convert_held_error", error: errorName(e) })));
    ctx.waitUntil(start);
  }
}

/** The owner comes from the file's row, so `scope` and `target` only fill the type. */
export const convertWhenReady =
  (env: Env, ctx: Pick<ExecutionContext, "waitUntil"> | null): NonNullable<Deps["afterReady"]> =>
  async ({ id, userId, version, ext }) => {
    // A type that never converts (a module): a refused start would mark its file failed.
    if (!isExt(ext)) return;
    // startConversion catches its own errors, not those of building its deps.
    const start = (async () =>
      startConversion(convertDepsFor(env), {
        ownerKind: "library",
        fileId: id,
        version,
        profile: "full",
        scope: userId,
        target: { kind: "library", userId },
      }))().catch((e) => console.error(JSON.stringify({ evt: "convert_start_error", error: errorName(e) })));
    if (ctx) ctx.waitUntil(start);
    else await start;
  };
