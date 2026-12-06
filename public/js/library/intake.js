// What /library does with files before the upload engine sees them: a dropped folder walked to its files, files the
// library cannot take told once as a group, the quota checked before a byte leaves (the server stays the authority,
// LIB-02), and a row on the page the moment a file is added. Loaded on the first drag, paste or Add Files intent.
import { fileProblem } from "../core/drop.js";
import { thumbOf as makeThumb } from "../core/thumb.js";
import { thumbShelf } from "../core/thumb-shelf.js";
import { refusalToast } from "../core/upload-refusals.js";
import { MIB } from "../shared/units.js";

/** A file system entry the browser hands over on a drop (webkitGetAsEntry). @typedef {{isFile: boolean, isDirectory: boolean, name: string, file?: (ok: (f: File) => void, no: (e: unknown) => void) => void, createReader?: () => {readEntries: (ok: (e: any[]) => void, no: (e: unknown) => void) => void}}} Entry */

/** The upload engine's snapshot, as far as intake reads it (core/upload/rec.js `Batch`; not imported, so a unit test's types stay its own). @typedef {{files: {id: number, name: string, size: number, state: string, uploadId?: string, fileId?: string}[]}} Batch */

/** A file in one of these is no longer on its way: its row is the server's, and its preview is let go. */
const SETTLED = ["saved", "refused", "canceled", "paused", "unsettled", "duplicate", "skipped"];

/** What the pre-flight's reasons are called as refusal codes. @type {Record<string, string>} */
const CODE_OF = { type: "bad_type", empty: "empty", large: "too_large" };

/** The folders a walked file sat in, outermost first: what `add` recreates under the open folder. @type {WeakMap<File, string[]>} */
const dirsOf = new WeakMap();

/**
 * Every file under what was dropped, in order. A folder's reader returns at most a batch (about 100) per call, so it is
 * read until it returns nothing. Dot files (.DS_Store) are the system's, not the person's, and are left out.
 * @param {Iterable<Entry | File>} sources @param {string[]} [dirs] the folders already entered
 * @returns {Promise<File[]>}
 */
export async function walk(sources, dirs = []) {
  /** @type {File[]} */
  const found = [];
  for (const source of sources) {
    if (source instanceof File) {
      // A folder chosen in the picker arrives flat, each file with its path (webkitRelativePath: "Top/sub/a.pdf").
      const relative = /** @type {File & {webkitRelativePath?: string}} */ (source).webkitRelativePath;
      if (relative) dirsOf.set(source, relative.split("/").slice(0, -1));
      found.push(source);
    } else if (source.isFile && source.file) {
      const file = await new Promise((ok, no) => source.file?.(ok, no)).catch(() => null);
      if (file) {
        dirsOf.set(/** @type {File} */ (file), dirs);
        found.push(/** @type {File} */ (file));
      }
    } else if (source.isDirectory && source.createReader) {
      const reader = source.createReader();
      for (;;) {
        const batch = /** @type {Entry[]} */ (
          await new Promise((ok, no) => reader.readEntries(ok, no)).catch(() => [])
        );
        if (batch.length === 0) break;
        found.push(...(await walk(batch, [...dirs, source.name])));
      }
    }
  }
  return found.filter((f) => !f.name.startsWith("."));
}

/**
 * The files by the folder path they are recreated in under the open folder ("" for none), one drop and one picked folder
 * alike. A path deeper than `room` levels is cut there: those files land in the deepest folder the library allows.
 * @param {File[]} files @param {number} room @returns {Map<string, File[]>}
 */
export function groupByFolder(files, room) {
  /** @type {Map<string, File[]>} */
  const groups = new Map();
  for (const file of files) {
    const key = (dirsOf.get(file) ?? []).slice(0, room).join("/");
    groups.set(key, [...(groups.get(key) ?? []), file]);
  }
  return groups;
}

/**
 * Splits files into those to upload and those refused before any byte moves, each refusal with the code the server
 * would answer. Space is handed out in order, so the files that fit still go.
 * @param {File[]} files
 * @param {{accept: string, free: number, maxFileBytes: number}} room
 * @returns {{take: File[], refused: {name: string, code: string}[]}}
 */
export function screen(files, { accept, free, maxFileBytes }) {
  const types = new Set(accept.split(",").map((t) => t.trim().replace(/^\./, "").toLowerCase()));
  /** @type {File[]} */
  const take = [];
  /** @type {{name: string, code: string}[]} */
  const refused = [];
  let left = free;
  for (const file of files) {
    const problem = fileProblem(file, { maxBytes: maxFileBytes, types });
    const code = problem ? (CODE_OF[problem] ?? "") : file.size > left ? "quota_exceeded" : "";
    if (code) refused.push({ name: file.name, code });
    else {
      take.push(file);
      left -= file.size;
    }
  }
  return { take, refused };
}

/**
 * One toast for what was not added: the file's own refusal for one, a counted title for several, the names in the
 * accessible name.
 * @param {{name: string, code: string}[]} refused @param {number} maxMB
 * @returns {import("../core/toast.js").Toast}
 */
export function refusedToast(refused, maxMB) {
  const said = refused.map((r) => refusalToast(r.name, r.code, maxMB));
  const [first] = said;
  if (refused.length === 1 && first) return { ...first, error: true };
  const reasons = [...new Set(said.map((s) => s.title))].join(", ");
  return {
    title: `${refused.length} Files Not Added`,
    body: reasons,
    error: true,
    label: `${refused.length} Files Not Added: ${refused.map((r) => r.name).join(", ")}. ${reasons}`,
  };
}

/** @param {any} page the page object library.js passes */
export function start(page) {
  /** The previews of the files being added, by every id their row has: the batch's, the upload's, the file's. */
  const previews = thumbShelf(makeThumb);
  /** The previews asked for, so a file in the batch is asked once. @type {Set<string>} */
  const asked = new Set();
  /** @type {Map<number, File>} */
  const files = new Map();
  let shown = "";
  let savedFiles = 0;
  /** @type {Batch | null} */
  let last = null;
  /** The rows of files on their way. @type {any[]} */
  let local = [];

  /**
   * All Files' rows with the files being added on top, each from its first moment; once the server lists an upload its
   * own row stands there, and keeps the picture.
   * @param {any[]} rows
   */
  const merge = (rows) => {
    const listed = new Set(rows.map((r) => r.upload));
    const live = new Set(local.map((r) => r.upload));
    return [
      ...local.filter((r) => !listed.has(r.upload)),
      ...rows.map((r) => {
        if (r.upload === undefined) return r;
        // An open upload this page holds no file for is paused: choosing the same file again resumes it.
        const thumb = thumbOf(r);
        return { ...r, paused: !live.has(r.upload), ...(thumb ? { thumb } : {}) };
      }),
    ];
  };
  /** @param {Batch} batch */
  function onBatch(batch) {
    last = batch;
    // A saved file is a row the server has now: the list is read again.
    const saved = batch.files.filter((f) => f.state === "saved").length;
    if (saved > savedFiles) void page.load(true);
    savedFiles = saved;
    for (const f of batch.files) {
      const key = `local:${f.id}`;
      const file = files.get(f.id);
      if (SETTLED.includes(f.state)) {
        previews.drop(key);
        asked.delete(key);
      } else if (file && !asked.has(key)) {
        asked.add(key);
        void previews.show(key, file).then((url) => {
          if (!url) return;
          if (last) onBatch(last);
          page.render();
        });
      }
      for (const id of [f.uploadId, f.fileId]) if (id) previews.alias(key, id);
    }
    local = batch.files
      .filter((f) => !SETTLED.includes(f.state))
      .map((f) => {
        const url = previews.get(`local:${f.id}`);
        return {
          id: `local:${f.id}`,
          name: f.name,
          ext: f.name.split(".").pop() ?? "",
          bytes: f.size,
          status: "checking",
          updatedAt: Date.now(),
          selected: false,
          disabled: false,
          derived: { state: "none" },
          upload: f.uploadId ?? "local",
          ...(url ? { thumb: url } : {}),
        };
      });
    // The page is drawn again when the set of rows changes, not at every percent.
    const key = local.map((r) => r.id).join();
    if (key !== shown) page.render();
    shown = key;
  }

  /**
   * Adds what was dropped, pasted or picked. `tick` ticks each file once it is ready (a drop onto Up Next, D21).
   * @param {Iterable<Entry | File>} sources @param {boolean} [tick]
   */
  async function add(sources, tick = false) {
    const list = page.list();
    if (!list) return;
    const all = await walk(sources);
    const free = Math.max(0, list.quota.limit - list.quota.used - list.quota.reserved);
    const { take, refused } = screen(all, {
      accept: page.els.pick.accept,
      free,
      maxFileBytes: list.limits.maxFileBytes,
    });
    if (refused.length) page.say(refusedToast(refused, Math.floor(list.limits.maxFileBytes / MIB)));
    if (take.length === 0) return;
    const up = await page.uploads();
    if (!up) return;
    /** The folder of each path made so far, so a folder's files share the one. @type {Map<string, string | undefined>} */
    const made = new Map([["", page.folder ?? undefined]]);
    const room = Math.max(0, list.limits.folderDepth - (list.path?.length ?? 0));
    for (const [key, group] of groupByFolder(take, room)) {
      let parent = made.get("");
      let path = "";
      for (const name of key ? key.split("/") : []) {
        path += `/${name}`;
        if (!made.has(path)) {
          const answer = await page.send("POST", "/api/library/folders", { name, parentId: parent ?? null });
          if (!answer.ok) page.refuse(answer);
          made.set(path, answer.ok ? answer.value.id : parent);
        }
        parent = made.get(path);
      }
      // The engine reports once while adding, before the ids are known; the report is read again with the files.
      for (const [i, id] of up.add(group, { tick, ...(parent ? { folder: parent } : {}) }).entries())
        files.set(id, /** @type {File} */ (group[i]));
    }
    if (last) onBatch(last);
  }

  /** @param {{id: string, upload?: string}} row the picture being added, for its tile */
  const thumbOf = (row) => previews.get(row.id) ?? previews.get(row.upload ?? "");
  // Last: the page draws with `merge` at once, and it reads what is declared above.
  page.rowsOf = merge;
  page.render();
  // The pill is fetched with the first intent, so a drop does not wait for it.
  void page.uploads();
  return { add, onBatch, thumbOf };
}
