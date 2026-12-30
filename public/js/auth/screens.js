// The account page's On a Screen Now card: the screens that show the member's files, each ended from here. Loaded only when
// there is one to show, or when the list can't be read: silence would read as none.
import { ask } from "../core/ask.js";
import { COPY } from "../core/copy-auth.js";
import { LIVE as T } from "../core/copy-live.js";
import { END_QUESTION } from "../core/copy-screen.js";
import { ago } from "../core/format.js";
import { solved } from "../core/toast.js";
import { el } from "../core/ui.js";
import { action, card, note, row } from "./cards.js";
import { api } from "./net.js";
import { failed } from "./notify.js";

/** @typedef {{sessionId: string, fileIds: string[], startedAt: number}} Shown */

/**
 * @param {Shown[] | null} shown null when the list can't be read
 * @param {() => Promise<unknown>} again asks for the list and draws it
 */
export async function screensCard(shown, again) {
  if (!shown) {
    const retry = action(COPY.tryAgain, "account-screens-again", again, "secondary");
    return card("c-screens", T.title, [note(T.unknown), el("div", { class: "actions" }, [retry])]);
  }
  // The answer holds ids alone; the names are the library's.
  const tree = await api.get("/api/library/tree");
  /** @type {Map<string, string>} */
  const names = new Map(tree.ok ? tree.value.files.map((/** @type {any} */ f) => [f.id, f.name]) : []);
  const rows = shown.map(({ sessionId, fileIds, startedAt }) =>
    row({
      key: sessionId,
      name: T.name(fileIds.map((id) => names.get(id)).find((n) => n !== undefined) ?? T.file, fileIds.length - 1),
      line: T.since(ago(Date.now(), startedAt)),
      end: [action(T.end, "account-screen-end", () => end(sessionId, again))],
    }),
  );
  return card("c-screens", T.title, rows);
}

/** @param {string} id @param {() => Promise<unknown>} again */
async function end(id, again) {
  if ((await ask({ ...END_QUESTION, line: T.endLine, rose: true })) === null) return;
  const res = await api.call("DELETE", `/api/me/screens/${encodeURIComponent(id)}`, { body: {} });
  await again();
  // `ended: 0` is one that was over already, or one that could not be reached: the list tells which.
  const still = [...document.querySelectorAll("#live .row")].some((r) => r.getAttribute("data-key") === id);
  if (res.ok && !still) solved();
  else failed(res.ok ? {} : res, T.endFailed);
}
