// Add a File on the phone (lazy: phone.js asks for it at the first tap of Add a File). Checks each picked file, makes
// its own preview, prepares it (a photo compressed, a video's location blanked) and stages it through the upload
// engine in guest mode. Every file is an `AddRec` on the page; the server's staged rows (the phone's view) say which
// are ready, and a pick over a cap or a type is a row shown disabled with its reason, never dropped (D9).
/** @import {AddRec, PhonePage} from "../types.js" */
import { typeOfName } from "../shared/names.js";
import { MAX_ITEMS } from "../shared/session.js";
import { MIB } from "../shared/units.js";
import { createApi } from "./api.js";
import { bytesOver, itemsFull, reasonOf } from "./copy-add.js";
import { CHOOSER } from "./copy-chooser.js";
import { fileProblem, kindOf, wholeMB } from "./drop.js";
import { prepareFile } from "./prepare.js";
import { refusalToast } from "./refusal.js";
import { fileThumb } from "./thumb.js";
import { thumbShelf } from "./thumb-shelf.js";
import { toast } from "./toast.js";
import { createUploader } from "./upload.js";

/** The engine's states, as the row shows them. @type {Record<string, AddRec["state"]>} */
const SHOWN = {
  queued: "uploading",
  fingerprinting: "uploading",
  starting: "uploading",
  uploading: "uploading",
  waiting: "waiting",
  checking: "checking",
  unsettled: "checking",
  saved: "ready",
  refused: "failed",
};

/**
 * @param {PhonePage} c the page: `adds`, `selected`, the view, the pid
 * @param {{render: () => void}} io
 */
export function mount(c, io) {
  let told = false;
  const uploader = createUploader({
    guest: { pid: /** @type {string} */ (c.pid) },
    onChange: (batch) => {
      for (const snap of batch.files) {
        const a = c.adds.find((r) => r.uid === snap.id);
        if (!a) continue;
        if (snap.state === "canceled") {
          drop(a);
          continue;
        }
        // Once, on the first file kept: the toast carries no name, and a second one would only repeat it.
        if (snap.library === "saved" && !told) {
          told = true;
          toast({ title: CHOOSER.saved, body: "", tone: "success" });
        }
        a.fileId = snap.fileId ?? a.fileId;
        a.fraction = snap.fraction;
        a.state = SHOWN[snap.state] ?? a.state;
        a.retry = !!snap.retry;
        if (a.state === "failed") {
          a.reason = reasonOf(snap.error ?? "");
          untick(a);
        }
      }
      io.render();
    },
  });

  const api = createApi();
  /** The previews of the picked files, by the row's key: revoked with the row, with the pairing and when the page hides. */
  const previews = thumbShelf(fileThumb);
  /** The staged file leaves the pairing and its bytes are deleted. @param {string} id the staged file's id */
  const unstage = (id) => api.call("DELETE", `/api/stage/${encodeURIComponent(id)}`, { auth: c.pid });

  /** @param {AddRec} a */
  function untick(a) {
    c.selected = c.selected.filter((id) => id !== a.fileId);
  }
  /** @param {AddRec} a */
  function drop(a) {
    c.adds.splice(c.adds.indexOf(a), 1);
    previews.drop(a.key);
    untick(a);
  }

  /** The places taken so far: the ticked listed entries, every staged file the server holds, and the picks in flight. */
  function taken() {
    const own = new Set(c.adds.map((a) => a.fileId));
    const held = (c.view?.staged ?? []).filter((r) => !own.has(r.id));
    const mine = c.adds.filter((a) => a.state !== "refused" && a.state !== "failed");
    const listed = c.selected.filter((id) => !(c.view?.staged ?? []).some((r) => r.id === id) && !own.has(id));
    return {
      count: listed.length + held.length + mine.length,
      bytes: [...held, ...mine].reduce((sum, f) => sum + f.size, 0),
    };
  }

  /** @param {File} file @returns {AddRec} */
  function made(file) {
    return {
      key: crypto.randomUUID(),
      name: file.name,
      size: file.size,
      type: typeOfName(file.name) ?? "jpg",
      thumb: null,
      state: "preparing",
      fraction: null,
      reason: "",
      retry: false,
      uid: null,
      fileId: null,
      kind: kindOf(file.name) || "file",
    };
  }

  /** @param {AddRec} a @param {string} reason */
  function refused(a, reason) {
    a.state = "refused";
    a.reason = reason;
  }

  /** The words for what the phone can tell before a byte moves: the type, the size, then the session's caps. */
  function precheck(
    /** @type {File} */ file,
    /** @type {AddRec} */ a,
    /** @type {{count: number, bytes: number}} */ so,
  ) {
    const maxMB = wholeMB(c.maxBytes);
    // A photo's size is checked once it is compressed.
    const problem = fileProblem(file, {
      maxBytes: a.kind === "photo" ? Number.POSITIVE_INFINITY : c.maxBytes,
    });
    if (problem) {
      return refusalToast(problem, { maxMB, video: a.kind === "video" }).reason;
    }
    if (so.count >= MAX_ITEMS) return itemsFull;
    const cap = c.view?.sessionMaxBytes ?? 0;
    if (cap && so.bytes + file.size > cap) return bytesOver(Math.floor(cap / MIB));
    return "";
  }

  /** One picked file on its way: its preview, then its preparation, then the engine. */
  async function start(/** @type {File} */ file, /** @type {AddRec} */ a) {
    void previews.show(a.key, file).then((url) => {
      if (!url) return;
      a.thumb = url;
      io.render();
    });
    const out = await prepareFile(file, c.maxBytes);
    if (!c.adds.includes(a)) return;
    if (!out.ok) {
      refused(a, refusalToast(out.problem, { maxMB: wholeMB(c.maxBytes) }).reason);
      return io.render();
    }
    a.name = out.file.name;
    a.size = out.file.size;
    a.type = typeOfName(out.file.name) ?? a.type;
    a.uid = uploader.add([out.file])[0] ?? null;
    a.state = "uploading";
    io.render();
  }

  return {
    /** The files picked or dropped: each a row at once, the allowed ones staged in order. @param {ArrayLike<File>} list */
    async choose(list) {
      const so = taken();
      /** @type {[File, AddRec][]} */
      const go = [];
      for (const file of Array.from(list)) {
        const a = made(file);
        c.adds.push(a);
        const why = precheck(file, a, so);
        if (why) refused(a, why);
        else {
          go.push([file, a]);
          so.count += 1;
          so.bytes += file.size;
        }
      }
      io.render();
      for (const [file, a] of go) await start(file, a);
    },
    /** Try Again on a failed row. @param {AddRec} a */
    retry(a) {
      if (a.uid === null) return;
      a.state = "uploading";
      a.fraction = null;
      uploader.retry(a.uid);
      io.render();
    },
    /** Cancel on a row: the upload closes where one is open, and a file already staged leaves the pairing. @param {AddRec} a */
    cancel(a) {
      if (a.uid !== null) uploader.cancel(a.uid);
      if (a.state === "ready" && a.fileId) void unstage(a.fileId);
      drop(a);
      io.render();
    },
    /** Cancel on a staged file this page holds no record of (after a reload). @param {string} id */
    unstage,
    /** Everything this page holds stops (the pairing's end purges what the server holds). */
    stop() {
      uploader.dispose();
      previews.dispose();
      c.adds = [];
    },
  };
}
