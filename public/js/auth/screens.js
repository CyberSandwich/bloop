// The account page's On a Screen Now card: the screens that show the member's files, each ended from here. Loaded only when
// there is one to show, or when the list can't be read: silence would read as none.

import { ago } from "../core/ago.js";
import { ask } from "../core/ask.js";
import { COPY } from "../core/copy-auth.js";
import { LIVE as T } from "../core/copy-live.js";
import { END_QUESTION } from "../core/copy-screen.js";
import { solved } from "../core/toast.js";
import { el } from "../core/ui.js";
import { action, card, note, row } from "./cards.js";
import { api } from "./net.js";
import { failed } from "./notify.js";
import { SET } from "./setting-icons.js";

/** @typedef {{sessionId: string, fileIds: string[], name?: string, startedAt: number}} Shown */

/**
 * @param {Shown[] | null} shown null when the list can't be read
 * @param {() => Promise<unknown>} again asks for the list and draws it
 */
export async function screensCard(shown, again) {
  if (!shown) {
    const retry = action(COPY.tryAgain, "account-screens-again", again, "secondary");
    return card("c-screens", "", [note(T.unknown), el("div", { class: "actions" }, [retry])]);
  }
  const rows = shown.map(({ sessionId, fileIds, name = T.file, startedAt }) =>
    row({
      key: sessionId,
      mark: SET.screen,
      name: T.name(name, fileIds.length - 1),
      line: T.since(ago(Date.now(), startedAt)),
      end: [action(T.end, "account-screen-end", () => end(sessionId, again))],
    }),
  );
  return card("c-screens", "", rows);
}

/** @param {string} id @param {() => Promise<unknown>} again */
async function end(id, again) {
  if ((await ask({ ...END_QUESTION, line: T.endLine(), rose: true })) === null) return;
  const res = await api.call("DELETE", `/api/me/screens/${encodeURIComponent(id)}`, { body: {} });
  await again();
  // `ended: 0` is one that was over already, or one that could not be reached: the list tells which.
  const still = [...document.querySelectorAll("#view .row")].some((r) => r.getAttribute("data-key") === id);
  if (res.ok && !still) solved();
  else failed(res.ok ? {} : res, T.endFailed);
}
