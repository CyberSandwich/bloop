// The public bucket after a change that was not made on the page itself: by the library, an admin or the account
// (seam: public pages). None of these throws: the change is in the rows by then, and the sweep goes on with it.
import { type Db, dbOf } from "../auth/db.ts";
import { errorName } from "../cron.ts";
import { erasedName } from "./claim.ts";
import { project, settle } from "./project.ts";
import { keepSetup } from "./site.ts";

type Bindings = { DB: unknown; LIBRARY: unknown; PUBLIC_PAGES?: unknown };
type Later = Pick<ExecutionContext, "waitUntil">;

async function step(
  env: Bindings,
  userId: string,
  later: Later | null,
  before: (db: Db) => Promise<unknown>,
): Promise<boolean> {
  try {
    const db = dbOf(env.DB);
    await before(db);
    const page = await db
      .prepare("SELECT rev > projected_rev AS behind FROM public_page WHERE user_id = ?1")
      .bind(userId)
      .first<{ behind: number }>();
    if (!page) return true;
    const setup = await keepSetup(env);
    if (!setup) return false;
    if (page.behind === 0) return true;
    const done = await project(setup, userId);
    // What opens again needs a new copy, which can take seconds.
    later?.waitUntil(settle(setup, userId));
    return done;
  } catch (error) {
    console.error(JSON.stringify({ evt: "public_keep_failed", error: errorName(error) }));
    return false;
  }
}

/**
 * After a write to the member's library, whose batch raised `rev` if it touched the page (follow.ts). True once nothing
 * the rows closed is open, and for a member with no page; false without the bucket, since then nobody can say so.
 */
export const keepPublic = (env: Bindings, userId: string, later: Later | null = null): Promise<boolean> =>
  step(env, userId, later, async () => {});

/** After a change to the account or to what an admin allows: the whole page is judged anew. */
export const judgePublic = (env: Bindings, userId: string, later: Later | null = null): Promise<boolean> =>
  step(env, userId, later, (db) =>
    db.prepare("UPDATE public_page SET rev = max(rev + 1, ?2) WHERE user_id = ?1").bind(userId, Date.now()).run(),
  );

/** After what is allowed of one file changed: its owner's page is judged anew. */
export async function judgeOwner(env: Bindings, fileId: string, later: Later | null = null): Promise<void> {
  const owner = await dbOf(env.DB)
    .prepare("SELECT user_id FROM library_file WHERE id = ?1")
    .bind(fileId)
    .first<{ user_id: string }>();
  if (owner) await judgePublic(env, owner.user_id, later);
}

/** The account's names with those keys, for `eraseRows`; null when there is a name and no pepper to keep it taken with. */
export async function namesToErase(env: Bindings & { CODE_PEPPER?: unknown }, userId: string) {
  const { results } = await dbOf(env.DB)
    .prepare("SELECT skeleton FROM public_name WHERE user_id = ?1")
    .bind(userId)
    .all<{ skeleton: string }>();
  const pepper = env.CODE_PEPPER;
  if (results.length === 0) return [];
  if (typeof pepper !== "string" || pepper === "") return null;
  return Promise.all(results.map(async ({ skeleton }) => ({ skeleton, hash: await erasedName(pepper, skeleton) })));
}
