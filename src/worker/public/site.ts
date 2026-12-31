// Whether public pages are on, for whom, for which kinds and at which address: one read of the settings answers all, so
// no two parts of the app can disagree (seam: public pages). The bucket is asked for last: without it nothing here runs.
import type { PublicKind } from "../../shared/public/manifest.ts";
import { dbOf } from "../auth/db.ts";
import { configFor } from "../config.ts";
import { errorName } from "../cron.ts";
import { fail } from "../http.ts";
import type { Route } from "../router.ts";
import { RESTRICTIVE, readSettings } from "../settings.ts";
import type { PublicSite } from "./forward.ts";
import { openKinds, pagesMode, saidIn } from "./gate.ts";
import { adminIds } from "./only.ts";
import { type PublicSetup, setupOf } from "./project.ts";
import type { Only } from "./rule.ts";

type Bindings = { DB: unknown; LIBRARY: unknown; PUBLIC_PAGES?: unknown };
interface Site {
  asked: NonNullable<PublicSetup["asked"]>;
  on: boolean;
  only: Only;
  kinds: readonly PublicKind[];
  origin: string | null;
}

/**
 * What is read here can be as old as the settings kept in memory. `project` asks the rows whether it still stands, and
 * else goes on by `asked.again`: whatever the switch says by then, what is to be closed is closed.
 * Null while it cannot be read: then nobody can say what is open, and nothing is opened or taken down.
 */
async function siteOf(env: Bindings, how?: { fresh: boolean }): Promise<Site | null> {
  const settings = await readSettings(env, how);
  if (settings === RESTRICTIVE) return null;
  const config = configFor(env);
  const mode = pagesMode(env, settings);
  let only: Only = null;
  if (mode === "owner") {
    if (!config.ok) return null;
    try {
      only = await adminIds(dbOf(env.DB), config.config.account.adminEmails);
    } catch (error) {
      console.error(JSON.stringify({ evt: "public_owner_unread", error: errorName(error) }));
      return null;
    }
  }
  return {
    asked: { said: saidIn(settings), again: () => keepSetup(env, { fresh: true }) },
    on: mode !== "off",
    only,
    kinds: openKinds(env, settings, Date.now()),
    origin: config.ok ? config.config.publicPages.origin : null,
  };
}

/** What public pages run on while they are on; null while they are off, or have no address or no bucket. */
export async function openSetup(env: Bindings): Promise<PublicSetup | null> {
  const site = await siteOf(env);
  return site?.on && site.origin ? setupOf(env, { ...site, origin: site.origin }) : null;
}

/**
 * The same for one member: null where they have no public page to fill. Whatever puts something on it asks here first.
 * Asked for nobody it answers only while every member has one.
 */
export async function pagesFor(env: Bindings, userId?: string): Promise<PublicSetup | null> {
  const setup = await openSetup(env);
  return setup && (setup.only === null || (userId !== undefined && setup.only.includes(userId))) ? setup : null;
}

/**
 * The same with the switch not asked: what is taken down while it is off must not come back with it (keep.ts), and an admin
 * decides on reports whatever it says (routes/admin-public.ts).
 */
export async function keepSetup(env: Bindings, how?: { fresh: boolean }): Promise<PublicSetup | null> {
  const site = await siteOf(env, how);
  return site && setupOf(env, { ...site, origin: site.origin ?? "" });
}

/** Where visitors find the pages: asked at each of their requests, so it reads the settings kept in memory and no rows. */
async function openAddress(env: Bindings): Promise<string | null> {
  const settings = await readSettings(env);
  if (!env.PUBLIC_PAGES || settings === RESTRICTIVE || pagesMode(env, settings) === "off") return null;
  const config = configFor(env);
  return config.ok ? config.config.publicPages.origin : null;
}

/** What pages.ts asks (forward.ts). */
export const publicSite =
  (env: Bindings): PublicSite =>
  async (userId) =>
    userId === undefined ? openAddress(env) : ((await pagesFor(env, userId))?.origin ?? null);

/** @param members the routes are a member's own: who has no page is told no more than while pages are off */
const guarded = (routes: readonly Route[], members: boolean): Route[] =>
  routes.map((r) => ({
    ...r,
    handler: async (request, env, match, ctx) => {
      const response = await r.handler(request, env, match, ctx);
      if (response.ok) return response;
      const setup = await openSetup(env);
      const stranger = members && setup?.only && (response.status === 401 || response.status === 403);
      return setup && !stranger ? response : fail("not_found");
    },
  }));

/**
 * While public pages are off none of these is there, whoever asks. The route itself does nothing then; what it refuses
 * first (no session, another origin) reads the same here. The settings are read after it, since a route's meter comes
 * before any read of the database (AUTH-19).
 */
export const whileOn = (routes: readonly Route[]): Route[] => guarded(routes, false);
/** The same for the routes of a member's own page: at `owner` nothing says that somebody has one. */
export const whileMine = (routes: readonly Route[]): Route[] => guarded(routes, true);
