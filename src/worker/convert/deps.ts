// The Workers wiring of ConvertDeps: the one place start, cancel and the sweep meet the platform.
import { dbOf } from "../auth/db.ts";
import { configFor } from "../config.ts";
import type { Env } from "../env.ts";
import { newRef } from "../ids.ts";
import { isAdminUser } from "../mode.ts";
import { readSettings } from "../settings.ts";
import { resolveCaps } from "../spend/caps.ts";
import { spendFor } from "../spend/guard.ts";
import { effectiveAll } from "../spend/switches.ts";
import { converterStub, screenStub, userLibraryStub } from "../stubs.ts";
import type { ConvertDeps } from "./deps-types.ts";
import { notifierFor } from "./notify.ts";

export function convertDepsFor(env: Env): ConvertDeps {
  const vars = env as unknown as Record<string, unknown>;
  const config = configFor(env);
  const notify = notifierFor((userId) => userLibraryStub(env, userId), {
    db: dbOf(env.DB),
    screen: (ref) => screenStub(env, ref),
  });
  return {
    db: dbOf(env.DB),
    spend: spendFor(env, () => ({})),
    converter: (fileId, version) => converterStub(env, fileId, version),
    gates: async () => {
      const switches = effectiveAll(vars, await readSettings(env, { fresh: true }));
      return {
        mode: config.ok ? config.config.library.convertMode : "off",
        convert: switches.convert,
        convertVideo: switches.convert_video,
      };
    },
    isAdmin: async (userId) => config.ok && (await isAdminUser(dbOf(env.DB), config.config.account, userId)),
    guestEnded: (screenRef, fileId, version, code) =>
      notify.terminal({ kind: "guest", screenRef }, fileId, version, "failed", code),
    guestQueued: notify.guestQueued,
    leaseMaxSeconds: resolveCaps(vars).lease_max_convert_seconds,
    now: Date.now,
    newRunId: newRef,
    log: (line) => console.error(line),
  };
}
