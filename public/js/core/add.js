// Add a File on the phone (lazy: phone.js asks for it at the first tap of Add a File). Checks each picked file, makes
// its own preview, prepares it (a photo compressed, a video's location blanked) and stages it through the upload
// engine in guest mode. Every file is an `AddRec` on the page; the server's staged rows (the phone's view) say which
// are ready. What is not taken is no row: one toast says it, as the Library's own upload does (library/preflight.js).
/** @import {AddRec, PhonePage} from "../types.js" */
import { CODE_OF, filesRefusedToast } from "../library/preflight.js";
import { typeOfName } from "../shared/names.js";
import { MAX_ITEMS } from "../shared/session.js";
import { sentBytes } from "./add-rows.js";
import { createApi } from "./api.js";
import { reasonOf } from "./copy-add.js";
import { CHOOSER } from "./copy-chooser.js";
import { fileProblem, kindOf, wholeMB } from "./drop.js";
import { keepThumbs } from "./own-thumbs.js";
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

/** The server's refusals a guest is also told by a toast, as the toast's problem. @type {Record<string, import("./refusal.js").Problem>} */
const GUEST_LIMIT = {
  limit_reached: "day",
  storage_full: "full",
  drop_disabled: "off",
  decks_spent: "decks",
  guests_paused: "paused",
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
        // Once, as the row turns failed: the engine reports the same file again with every later change.
        if (SHOWN[snap.state] === "failed" && a.state !== "failed" && c.info?.kind === "guest") {
          limitSaid(a.name, snap.error ?? "");
        }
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
  /** The previews of the picked files, by the row's key: gone with the row. */
  const previews = thumbShelf(fileThumb);
  /** The staged file leaves the pairing and its bytes are deleted. @param {string} id the staged file's id */
  const unstage = (id) => api.call("DELETE", `/api/stage/${encodeURIComponent(id)}`, { auth: c.pid });

  /** A limit the server answered: the row has room for a few words, the toast says which. @param {string} name @param {string} code */
  function limitSaid(name, code) {
    const maxMB = wholeMB(c.maxBytes);
    if (code === "session_full") return toast(filesRefusedToast([{ name, code }], maxMB));
    const problem = GUEST_LIMIT[code];
    if (problem) toast(refusalToast(problem, { maxMB }));
  }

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

  /** The places taken so far: a session's items, the ticked listed entries, every staged file the server holds, and the picks in flight. */
  function taken() {
    const own = new Set(c.adds.map((a) => a.fileId));
    const held = (c.view?.staged ?? []).filter((r) => !own.has(r.id));
    const mine = c.adds.filter((a) => a.state !== "failed");
    const listed = c.selected.filter((id) => !(c.view?.staged ?? []).some((r) => r.id === id) && !own.has(id));
    return {
      count: (c.view?.items.length ?? 0) + listed.length + held.length + mine.length,
      bytes: [...held, ...mine].reduce((sum, f) => sum + f.size, sentBytes(c.view)),
    };
  }

  /** @param {File} file @param {string | null} folderId @returns {AddRec} */
  function made(file, folderId) {
    return {
      ...(folderId && { folderId }),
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

  /**
   * What the phone can tell before a byte moves, as the code the server would answer: the type, the size, then the
   * session's caps; "" for a file that goes.
   * @param {File} file @param {{count: number, bytes: number}} so
   */
  function precheck(file, so) {
    // A photo's size is checked once it is compressed.
    const maxBytes = kindOf(file.name) === "photo" ? Number.POSITIVE_INFINITY : c.maxBytes;
    const problem = fileProblem(file, { maxBytes });
    if (problem) return CODE_OF[problem] ?? "";
    const cap = c.view?.sessionMaxBytes ?? 0;
    return so.count >= MAX_ITEMS || (cap && so.bytes + file.size > cap) ? "session_full" : "";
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
      drop(a);
      const { title, body, tone } = refusalToast(out.problem, { maxMB: wholeMB(c.maxBytes) });
      toast({ title, body: file.name, named: true, tone, label: `${file.name}: ${title}. ${body}` });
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
    /** The files picked or dropped: each that goes is a row at once, staged in order. @param {ArrayLike<File>} list */
    async choose(list) {
      const so = taken();
      const to = c.into?.() ?? null;
      /** @type {[File, AddRec][]} */
      const go = [];
      /** @type {{name: string, code: string}[]} */
      const refused = [];
      for (const file of Array.from(list)) {
        const code = precheck(file, so);
        if (code) {
          refused.push({ name: file.name, code });
          continue;
        }
        const a = made(file, to);
        c.adds.push(a);
        go.push([file, a]);
        so.count += 1;
        so.bytes += file.size;
      }
      if (refused.length) toast(filesRefusedToast(refused, wholeMB(c.maxBytes)));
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
      // Before the uploader ends, which cancels every row it still has, and its picture with it.
      keepThumbs(c.adds);
      c.adds = [];
      uploader.dispose();
    },
  };
}
