// Ending a member's live screens: a deletion request, a sign-out everywhere, a suspension and the purge all call
// `endLiveScreens`. The user's object keeps the rows (who approved what, on which screen); each Screen object ends its
// own session through `Screen.endFromOwner`, which ends it only when the pairing's user is the one named, and answers
// ok when nothing live is left for that user, so a not-ok is a real failure and the caller retries it. Those rows are
// written best effort, so the rooms D1 names are asked too.
import { DAY_MS } from "../../public/js/shared/units.js";
import { dbOf } from "./auth/db.ts";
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

/** Best effort, after the rows: it never fails the caller, and each Screen decides whether the session is one to end. */
async function endNamedRooms(env: Env, userId: string, bySession: string | undefined): Promise<void> {
  const failed = () => console.error(JSON.stringify({ evt: "end_named_room_failed" }));
  try {
    // No session lasts a day (SESSION_MAX_MINUTES), so an older row is one whose end was never written.
    const { results } = await dbOf(env.DB)
      .prepare("SELECT id, screen_ref FROM session WHERE user_id = ?1 AND ended_at IS NULL AND claimed_at > ?2")
      .bind(userId, Date.now() - DAY_MS)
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
