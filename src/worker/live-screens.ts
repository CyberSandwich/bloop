// Ending a member's live screens: a deletion request, a sign-out everywhere, a suspension and the purge all call
// `endLiveScreens`. The user's object keeps the rows (who approved what, on which screen); each Screen object ends its
// own session through `Screen.endFromOwner`, which ends it only when the pairing's user is the one named, and answers
// ok when nothing live is left for that user, so a not-ok is a real failure and the caller retries it. Those rows are
// written best effort, so the rooms D1 names are asked too. The daily job here lets the rows of old ones go.
import { DAY_MS } from "../../public/js/shared/units.js";
import { dbOf } from "./auth/db.ts";
import type { Config } from "./config.ts";
import type { Env } from "./env.ts";
import { screenStub, userLibraryStub } from "./stubs.ts";

/** Every live screen of the member, or only those a session started (`bySession`, its public id) or showing a file. */
export async function endLiveScreens(
  env: Env,
  userId: string,
  filter: { bySession?: string; fileId?: string } = {},
): Promise<void> {
  try {
    await userLibraryStub(env, userId).endScreens(userId, filter);
  } finally {
    // D1 does not say which files a session shows.
    if (filter.fileId === undefined) await endNamedRooms(env, userId, filter.bySession);
  }
}

/** Objects asked at the same time. */
const AT_ONCE = 10;

/**
 * Daily: each member's object forgets its rows of ended sessions once they are as old as the session records D1 deletes (the notice
 * gives both one period). A run takes `most` members; with more of them the days take turns, so a row may stay that many
 * days longer. The rows alone say what goes: a second run finds nothing.
 */
export async function forgetOldScreens(
  env: Env,
  config: Pick<Config, "auditRetentionDays">,
  now: number,
  most: number,
): Promise<{ asked: number; failed: number }> {
  const db = dbOf(env.DB);
  const members = "FROM app_user WHERE tid = 'email' AND status <> 'purging'";
  const n = (await db.prepare(`SELECT count(*) AS n ${members}`).first<{ n: number }>())?.n ?? 0;
  const turn = Math.floor(now / DAY_MS) % Math.max(1, Math.ceil(n / most));
  const { results } = await db
    .prepare(`SELECT id ${members} ORDER BY id LIMIT ?1 OFFSET ?2`)
    .bind(most, turn * most)
    .all<{ id: string }>();
  const before = now - config.auditRetentionDays * DAY_MS;
  let failed = 0;
  for (let i = 0; i < results.length; i += AT_ONCE) {
    const batch = results.slice(i, i + AT_ONCE);
    const done = await Promise.allSettled(batch.map(({ id }) => userLibraryStub(env, id).forgetScreens(id, before)));
    failed += done.filter(({ status }) => status === "rejected").length;
  }
  if (failed > 0 && failed === results.length) throw new Error("every row failed");
  return { asked: results.length, failed };
}

/** Best effort, after the rows: it never fails the caller, and each Screen decides whether the session is one to end. */
async function endNamedRooms(env: Env, userId: string, bySession: string | undefined): Promise<void> {
  const failed = () => console.error(JSON.stringify({ evt: "end_named_room_failed" }));
  try {
    // Of any age: one in use has no longest. A row whose end was never written is closed within the hour (retention.ts).
    const { results } = await dbOf(env.DB)
      .prepare("SELECT id, screen_ref FROM session WHERE user_id = ?1 AND ended_at IS NULL")
      .bind(userId)
      .all<{ id: string; screen_ref: string }>();
    for (const row of results) {
      const screen = screenStub(env, row.screen_ref);
      const ending =
        bySession === undefined ? screen.endFromOwner(userId, row.id) : screen.endFromSignIn(userId, row.id, bySession);
      await ending.then((ended) => ended.ok || failed(), failed);
    }
  } catch {
    failed();
  }
}
