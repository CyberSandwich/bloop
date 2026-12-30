// Whether public pages are on, for which kinds and at which address: one read of the settings answers all three, so no
// two parts of the app can disagree (seam: public pages). The bucket is asked for last: without it nothing here runs.
import type { PublicKind } from "../../shared/public/manifest.ts";
import { configFor } from "../config.ts";
import { fail } from "../http.ts";
import type { Route } from "../router.ts";
import { RESTRICTIVE, readSettings } from "../settings.ts";
import { effectiveAll } from "../spend/switches.ts";
import type { PublicSite } from "./forward.ts";
import { openKinds } from "./gate.ts";
import { type PublicSetup, setupOf } from "./project.ts";

type Bindings = { DB: unknown; LIBRARY: unknown; PUBLIC_PAGES?: unknown };

/** Null while the settings cannot be read: then nobody can say what is open, and nothing is opened or taken down. */
async function siteOf(
  env: Bindings,
): Promise<{ on: boolean; kinds: readonly PublicKind[]; origin: string | null } | null> {
  const settings = await readSettings(env);
  if (settings === RESTRICTIVE) return null;
  const config = configFor(env);
  return {
    on: effectiveAll(env as unknown as Record<string, unknown>, settings).public === "on",
    kinds: openKinds(env, settings, Date.now()),
    origin: config.ok ? config.config.publicPages.origin : null,
  };
}

/** What public pages run on while they are on; null while they are off, or have no address or no bucket. */
export async function openSetup(env: Bindings): Promise<PublicSetup | null> {
  const site = await siteOf(env);
  return site?.on && site.origin ? setupOf(env, { kinds: site.kinds, origin: site.origin }) : null;
}

/**
 * The same with the switch not asked: what is taken down while it is off must not come back with it (keep.ts), and an admin
 * decides on reports whatever it says (routes/admin-public.ts).
 */
export async function keepSetup(env: Bindings): Promise<PublicSetup | null> {
  const site = await siteOf(env);
  return site && setupOf(env, { kinds: site.kinds, origin: site.origin ?? "" });
}

/** Where `bloop.here/<name>` leads. */
export const publicSite =
  (env: Bindings): PublicSite =>
  async () =>
    (await openSetup(env))?.origin ?? null;

/**
 * While public pages are off none of these is there, whoever asks. The route itself does nothing then; what it refuses
 * first (no session, another origin) reads the same here. The settings are read after it, since a route's meter comes
 * before any read of the database (AUTH-19).
 */
export const whileOn = (routes: readonly Route[]): Route[] =>
  routes.map((r) => ({
    ...r,
    handler: async (request, env, match, ctx) => {
      const response = await r.handler(request, env, match, ctx);
      return response.ok || (await openSetup(env)) ? response : fail("not_found");
    },
  }));
