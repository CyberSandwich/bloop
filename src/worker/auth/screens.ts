// What a session end asks of the live layer. The whole-account screen end
// goes through live-screens.ts, the library's seam.
import type { Env } from "../env.ts";
import { endLiveScreens } from "../live-screens.ts";

export interface ScreenScope {
  /** Only the screens this session (its public id) started. */
  bySession?: string;
  /** Only the screens showing this file. */
  fileId?: string;
}

/** Ends the member's live screens: all of them, or the scope named. */
async function endScreens(env: Env, userId: string, scope: ScreenScope = {}): Promise<void> {
  await endLiveScreens(env, userId, scope);
}

/** The live-layer calls a route makes, injected so a test can watch them. */
export interface ScreenDeps {
  endScreens: typeof endScreens;
}

export const screenDeps: ScreenDeps = { endScreens };

/** Every session end: the screens the ended sessions started, or all of the member's. */
export async function endSessions(deps: ScreenDeps, env: Env, userId: string, scope: ScreenScope = {}): Promise<void> {
  await deps.endScreens(env, userId, scope);
}
