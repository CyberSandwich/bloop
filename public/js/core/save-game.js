// Save on the phone: the running game goes into the module's own file, by the ordinary upload in place of the old one
// (core/upload.js, as the library's Save does). Loaded with the first tap on Save.
/** @import {Batch, FileSnap} from "./upload/rec.js" */
import { createApi } from "./api.js";
import { sessionStore } from "./store.js";
import { landed } from "./unsaved.js";
import { createUploader } from "./upload.js";

/** A save writes a new file each time: which one now stands for the file the session was approved with. @param {string} fileId */
const keyOf = (fileId) => `bloop.saved.${fileId}`;

/** Sends `file` to its end: the new file's id, or null when it did not land. @param {File} file @param {{id: string, folderId?: string} | undefined} live the file it replaces; none: it is stored beside */
function upload(file, live) {
  return new Promise((/** @type {(id: string | null) => void} */ done) => {
    let mine = -1;
    /** @param {FileSnap} f */
    const settle = (f) => {
      if (f.state === "saved") return end(f.fileId ?? null);
      if (f.state === "duplicate" && f.fileId === live?.id) return end(f.fileId ?? null);
      // Another file holds the same game: this one is stored all the same.
      if (f.state === "duplicate") return void queueMicrotask(() => up.keepBoth(f.id));
      if (["refused", "canceled", "paused", "unsettled"].includes(f.state)) end(null);
    };
    const up = createUploader({
      onChange: (/** @type {Batch} */ batch) => {
        const f = batch.files.find((x) => x.id === mine);
        if (f) settle(f);
      },
    });
    /** @param {string | null} id */
    const end = (id) => {
      mine = -1;
      up.dispose();
      done(id);
    };
    mine = up.add([file], live?.folderId, live ? new Set([file]) : undefined)[0] ?? -1;
  });
}

/**
 * @param {string} path what answers the game as its file's text @param {string} title a new file's name, without the extension
 * @param {string | null} auth the pid, or the key of the owner's seat
 * @param {(fileId: string) => Promise<{ok: boolean}>} [moved] hears which file holds the game now; not ok: Save again tells it
 * @returns {Promise<"saved" | "beside" | null>} `beside`: its file is gone from the library, so a new one stands there
 */
export async function saveGame(path, title, auth, moved) {
  const api = createApi();
  const [game, tree] = await Promise.all([
    api.get(path, auth),
    // Read each time: another tab may have saved, and a replace by name would put its file in the Trash.
    api.call("GET", "/api/library/tree"),
  ]);
  if (!game.ok || !tree.ok) return null;
  const store = sessionStore();
  const key = keyOf(game.value.fileId);
  const now = store.get(key) ?? game.value.fileId;
  const files = /** @type {{id: string, name: string, folderId?: string}[]} */ (tree.value.files);
  const live = files.find((f) => f.id === now);
  const made = await upload(new File([game.value.text], live?.name ?? `${title}.bloop`), live);
  if (made === null) return null;
  store.set(key, made);
  landed(path, game.value.changed);
  if (moved && !(await moved(made)).ok) return null;
  return live ? "saved" : "beside";
}
