// What /library does with files before the upload engine sees them, without the DOM: a dropped folder walked to its
// files, files the library cannot take told once as a group, and the quota checked before a byte leaves (the server
// stays the authority, LIB-02). library/upload.js runs them on the page.
import { fileProblem } from "../core/drop.js";
import { codeToast } from "../core/refusal.js";
import { FORMATS } from "../shared/formats.js";

/** Every type the library takes: what a pick offers and what a drop is screened against. */
export const ACCEPT = Object.keys(FORMATS)
  .map((ext) => `.${ext}`)
  .join(",");

/** A file system entry the browser hands over on a drop (webkitGetAsEntry). @typedef {{isFile: boolean, isDirectory: boolean, name: string, file?: (ok: (f: File) => void, no: (e: unknown) => void) => void, createReader?: () => {readEntries: (ok: (e: any[]) => void, no: (e: unknown) => void) => void}}} Entry */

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
  const said = refused.map((r) => codeToast(r.name, r.code, maxMB));
  const [first] = said;
  if (refused.length === 1 && first) return { ...first, tone: "error" };
  const reasons = [...new Set(said.map((s) => s.title))].join(", ");
  return {
    title: `${refused.length} Files Not Added`,
    body: reasons,
    tone: "error",
    label: `${refused.length} Files Not Added: ${refused.map((r) => r.name).join(", ")}. ${reasons}`,
  };
}
