// The composition root of the upload pipeline: the real D1, the library bucket and the spend client behind `Deps`.
import { dbOf } from "../auth/db.ts";
import type { Config } from "../config.ts";
import type { Env } from "../env.ts";
import { modulesOpen } from "../library/modules.ts";
import { mayDelete } from "../library/restore-guard.ts";
import { isAdminUser } from "../mode.ts";
import { keepPublic } from "../public/keep.ts";
import { policyInForce } from "../seams/guest-drop/index.ts";
import type { DropSwitches } from "../seams/pairing.ts";
import { readSettings } from "../settings.ts";
import { capOverridesOf } from "../spend/caps.ts";
import { spendFor } from "../spend/guard.ts";
import { effectiveAll } from "../spend/switches.ts";
import { convertWhenReady } from "./convert-ready.ts";
import { multipartOver, type UploadBucket } from "./multipart.ts";
import type { Deps } from "./pipeline.ts";

/** The one cast from a bucket binding to the slice uploads use. */
const bucketFor = (env: Pick<Env, "LIBRARY" | "GUEST_FILES">, which: "library" | "guest"): UploadBucket =>
  (which === "library" ? env.LIBRARY : env.GUEST_FILES) as unknown as UploadBucket;

/**
 * The pipeline's deps and the switches in force, from one settings read. `uploads` is on, readonly (no new upload, no
 * new URL) or off (nothing but a cancel and a read); `drops` are for the call that starts a phone's upload. `ctx` is the request's; null only where no request waits (the sweep),
 * so a route cannot forget it and hold its answer for a conversion start.
 */
export async function uploadContext(
  env: Env,
  config: Config,
  ctx: Pick<ExecutionContext, "waitUntil"> | null,
): Promise<{ d: Deps; uploads: string; guestFiles: string; drops: DropSwitches }> {
  const settings = await readSettings(env);
  const switches = effectiveAll(env as unknown as Record<string, unknown>, settings);
  return {
    d: {
      db: dbOf(env.DB),
      mp: multipartOver(bucketFor(env, "library")),
      guestMp: multipartOver(bucketFor(env, "guest")),
      spend: spendFor(env, () => capOverridesOf(settings)),
      config,
      now: Date.now,
      mayDelete: () => mayDelete(env),
      modulesFor: (userId) => modulesOpen(switches.modules, () => isAdminUser(dbOf(env.DB), config.account, userId)),
      afterReady: convertWhenReady(env, ctx),
      afterSettle: (userId) => keepPublic(env, userId),
    },
    uploads: switches.uploads,
    guestFiles: switches.guest_files,
    drops: { guestDrop: policyInForce(config.guestDrop, switches.guest_drop), demoDrop: switches.demo_drop },
  };
}

export const uploadDepsFor = async (env: Env, config: Config): Promise<Deps> =>
  (await uploadContext(env, config, null)).d;
