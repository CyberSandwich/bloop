// Whether stored files may be deleted. A database restore puts back rows whose dates have passed since, and R2 holds the
// only copy of a member's file, so every job that deletes asks `mayDelete` first. The five-minute cron raises one number
// in D1, then writes it to R2: a D1 number that is lower or gone means the database was put back. Anything missing or
// unreadable keeps the files. Undoing the restore clears the guard; otherwise tools/after-restore.mjs `lift` does.
import { HOUR_MS } from "../../../public/js/shared/units.js";
import { type Db, dbOf } from "../auth/db.ts";
import { bucketOf } from "./bucket.ts";
import { marks } from "./store.ts";

/** Outside `u/`, `h/` and `purged/`, so no job lists or deletes it. */
const OBJECT = "guard/restore";
const RAISED = "restore_guard";
/** Written by the tool, taken by the next tick. A restore can bring an old one back, so it counts for an hour only. */
const LIFT = "restore_guard_lift";

interface Stores {
  DB: unknown;
  LIBRARY: unknown;
}

/** The Directory object's record that the guard once ran. It is in neither store a restore or a lost object touches. */
export interface GuardWitness {
  guardStarted(): Promise<boolean>;
  startGuard(): Promise<void>;
}

/** `new`: never ran here (the minutes before its first tick), so nothing is wrong and nothing is deleted yet. */
export type GuardState = "clear" | "held" | "new";

/** Text that is no number, an empty one too, is NaN, which no comparison passes. */
const numberOf = (text: string | undefined): number | null =>
  text === undefined ? null : /^\d+$/.test(text) ? Number(text) : Number.NaN;

const setting = async (db: Db, key: string): Promise<number | null> =>
  numberOf((await db.prepare("SELECT value FROM setting WHERE key = ?1").bind(key).first<{ value: string }>())?.value);

/** R2 first: a tick between the two reads then leaves D1 the higher one, never a false alarm. */
async function numbers(env: Stores): Promise<{ r2: number | null; d1: number | null }> {
  const object = await bucketOf(env.LIBRARY).get(OBJECT);
  const r2 = numberOf(await object?.text());
  return { r2, d1: await setting(dbOf(env.DB), RAISED) };
}

const matches = ({ r2, d1 }: { r2: number | null; d1: number | null }): boolean =>
  r2 !== null && d1 !== null && d1 >= r2;

/** False when either number is lower, missing or unreadable. */
export async function mayDelete(env: Stores): Promise<boolean> {
  try {
    return matches(await numbers(env));
  } catch {
    return false;
  }
}

async function stateOf(found: { r2: number | null; d1: number | null }, witness: GuardWitness): Promise<GuardState> {
  if (matches(found)) return "clear";
  // Only a first run has no R2 number. The witness tells it from a pair lost later, which stays held.
  return found.r2 === null && !(await witness.guardStarted()) ? "new" : "held";
}

/** The mark an erased account leaves for 31 days (account-purge.ts). */
export const ERASED = "purged/";
const IDS_PER_STATEMENT = 90;
/** Accounts with such a mark that a restore or a loaded copy brought back: `purging`, so nobody signs in to one and the hourly job erases it again. */
export async function eraseAgain(db: Db, uids: readonly string[]): Promise<void> {
  for (let i = 0; i < uids.length; i += IDS_PER_STATEMENT) {
    const part = uids.slice(i, i + IDS_PER_STATEMENT);
    await db
      .prepare(`UPDATE app_user SET status = 'purging' WHERE status != 'purging' AND id IN (${marks(1, part.length)})`)
      .bind(...part)
      .run();
  }
}

/** For the health answer. Throws when a store cannot be read. */
export const guardState = async (env: Stores, witness: GuardWitness): Promise<GuardState> =>
  stateOf(await numbers(env), witness);

/**
 * The five-minute step: raises both numbers while they agree, starts them once, and carries out a lift. `beforeLift` is
 * what must be in line first, for the hold that this number names: false while there is more to do, and then, as when it
 * throws, the hold stays and the next step goes on.
 */
export async function tickGuard(
  env: Stores,
  witness: GuardWitness,
  now: number,
  beforeLift: (hold: string) => Promise<boolean> = async () => true,
): Promise<GuardState> {
  const db = dbOf(env.DB);
  const found = await numbers(env);
  const next = Math.max(now, (found.d1 || 0) + 1);
  const toR2 = () => bucketOf(env.LIBRARY).put(OBJECT, String(next));
  const lift = await setting(db, LIFT);
  if (lift !== null && Math.abs(now - lift) < HOUR_MS) {
    // Every mark, not the hourly job's one page: once the lift row is gone, no account still `purging` means all are erased.
    let cursor: string | undefined;
    do {
      const page = await bucketOf(env.LIBRARY).list({ prefix: ERASED, ...(cursor ? { cursor } : {}) });
      await eraseAgain(
        db,
        page.objects.map((o) => o.key.slice(ERASED.length)),
      );
      cursor = page.truncated ? page.cursor : undefined;
    } while (cursor);
    if (!(await beforeLift(String(found.r2)))) {
      // It moves on, so the lift does not run out: its hour counts from here.
      await db.prepare("UPDATE setting SET value = ?2 WHERE key = ?1").bind(LIFT, String(now)).run();
      console.warn(JSON.stringify({ evt: "restore_guard_lifting" }));
      return "held";
    }
    // The lift row goes last: a crash before it leaves the lift for the next tick.
    await toR2();
    await db
      .prepare("INSERT OR REPLACE INTO setting (key, value, updated_at) VALUES (?1, ?2, ?3)")
      .bind(RAISED, String(next), now)
      .run();
    await witness.startGuard();
    const taken = await db
      .prepare("DELETE FROM setting WHERE key = ?1 RETURNING updated_by")
      .bind(LIFT)
      .first<{ updated_by: string | null }>();
    // Why the tool was told to skip its own check, when it was.
    const unchecked = taken?.updated_by ?? undefined;
    console.warn(JSON.stringify({ evt: "restore_guard_lifted", unchecked }));
    return "clear";
  }
  const state = await stateOf(found, witness);
  if (state === "held") {
    console.error(JSON.stringify({ evt: "restore_guard_held" }));
    return state;
  }
  // Compare and swap: a restore since the read leaves another number here, and then nothing is raised.
  const raised = await db
    .prepare(
      found.d1 === null
        ? "INSERT OR IGNORE INTO setting (key, value, updated_at) VALUES (?1, ?2, ?3)"
        : "UPDATE setting SET value = ?2, updated_at = ?3 WHERE key = ?1 AND value = ?4",
    )
    .bind(RAISED, String(next), now, ...(found.d1 === null ? [] : [String(found.d1)]))
    .run();
  if (raised.meta.changes === 0) return state;
  await toR2();
  await witness.startGuard();
  return "clear";
}
