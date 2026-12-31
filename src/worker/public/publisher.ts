// What the admin's side asks of the projector and the owner's rows (review.ts `Publisher`), over one setup.
import { PUBLIC_KINDS } from "../../shared/public/manifest.ts";
import { renderPage } from "../../shared/public/render.ts";
import type { Env } from "../env.ts";
import { PREVIEW_SHEET } from "../page-registry.ts";
import { asApproved, closeName, type PublicSetup, project } from "./project.ts";
import type { Publisher } from "./review.ts";
import { currentName, readRows } from "./rows.ts";
import type { Open } from "./rule.ts";
import { openSetup } from "./site.ts";
import { adminItems } from "./view.ts";

/** `setupOf` as in site.ts: where it is null, nothing is done and nothing is there. */
export function publisherOf(setupOf: (env: Env) => Promise<PublicSetup | null>): Publisher {
  const over = async <T>(env: Env, off: T, work: (s: PublicSetup) => Promise<T>): Promise<T> => {
    const s = await setupOf(env);
    return s ? work(s) : off;
  };
  return {
    project: (env, userId) => over(env, false, (s) => project(s, userId)),
    closeName: (env, name) => over(env, false, (s) => closeName(s, name)),
    views: (env, userId) =>
      over(env, [], async (s) => {
        const rows = await readRows(s.db, userId, s);
        const items = adminItems(rows, s.origin, { now: Date.now(), failed: false });
        // No address while the pages are off, so no mail gives the owner one that does not work.
        return (await openSetup(env)) ? items : items.map((item) => ({ ...item, address: null }));
      }),
    pageAt: async (env, userId) => {
      const s = await openSetup(env);
      const rows = s && (await readRows(s.db, userId, s));
      if (!rows || rows.page.open === 0 || rows.page.rev > rows.page.projected_rev) return null;
      const name = currentName(rows);
      return name && `${s.origin}/${name.name}`;
    },
    // Every kind: a file is looked at also while files are off.
    drawn: (env, userId) => over(env, null, (s) => asApproved({ ...s, kinds: PUBLIC_KINDS }, userId)),
    render: renderPage,
    place: async (env) => ({ origin: (await setupOf(env))?.origin ?? "", style: PREVIEW_SHEET }),
    kinds: (env) => over<Open>(env, [], async (s) => s),
    bucket: (env) => over(env, null, async (s) => s.pages),
  };
}
