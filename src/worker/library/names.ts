// The one place a library file name is judged (LIB-06). Names reach the page only through textContent, and downloads use
// filename*; this file keeps the stored value free of characters that reorder, hide or break a line.

import { copyName, freeName, nameRefusal } from "../../../public/js/shared/file-name.js";
import { NAME_MAX, refusedChar } from "../../shared/name-rule.ts";

/**
 * A rename's new name: `base` NFC-normalized and trimmed, joined to the file's unchanged extension. A typed extension
 * stays part of the base. Null when the base is empty or `nameRefusal` refuses the whole name.
 */
export function renamed(base: string, ext: string): string | null {
  const stem = base.normalize("NFC").trim();
  const name = `${stem}.${ext}`;
  return stem !== "" && nameRefusal(name) === null ? name : null;
}

/** Names compare without case, as Windows and macOS do: `taken` holds lower-cased names. */
const heldBy = (taken: ReadonlySet<string>) => (name: string) => taken.has(name.toLowerCase());

/** `name` as it is, or the first of `stem 2.ext`, `stem 3.ext` not in `taken`; the stem is cut to fit (D20: both are kept). */
export const suffixed = (name: string, taken: ReadonlySet<string>): string =>
  freeName(name, heldBy(taken), { max: NAME_MAX });

/** A copy's name: `name` when free, else `stem copy.ext`, `stem copy 2.ext`; a folder has no extension. */
export const copied = (name: string, taken: ReadonlySet<string>, folder = false): string =>
  taken.has(name.toLowerCase()) ? copyName(name, heldBy(taken), { folder, max: NAME_MAX }) : name;

/** Names in the order a person reads them: digits as numbers ("a2" before "a10"), case ignored. */
export const natural = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" });

/** A folder's name: NFC-normalized and trimmed; null when empty or `nameRefusal` refuses it. */
export function folderName(raw: string): string | null {
  const name = raw.normalize("NFC").trim();
  return name !== "" && nameRefusal(name) === null ? name : null;
}

/** `name`, or the first of `name 2`, `name 3` not in `taken`: a folder's name has no extension to keep. */
export const numbered = (name: string, taken: ReadonlySet<string>): string =>
  freeName(name, heldBy(taken), { folder: true, max: NAME_MAX });

/** Characters Windows refuses in a file name, besides the ones `refused` covers. */
const WINDOWS_NAME_CHARS = new Set([":", "<", ">", '"', "|", "?", "*"]);
/** Windows reads the part before the first dot as the device name, so `CON.tar.gz` is one too. */
const WINDOWS_RESERVED = /^(con|prn|aux|nul|com[1-9]|lpt[1-9]|conin\$|conout\$)$/i;
const isReservedStem = (stem: string): boolean => WINDOWS_RESERVED.test((stem.split(".", 1)[0] ?? "").trim());
const EXPORT_NAME_BYTES = 200;
const MAX_EXPORT_EXT = 10;
const utf8 = new TextEncoder();

const cleaned = (s: string): string =>
  Array.from(s, (c) => (refusedChar(c) || WINDOWS_NAME_CHARS.has(c) ? "_" : c)).join("");

/** At most `bytes` UTF-8 bytes of `s`, cut on a code point. */
function fitBytes(s: string, bytes: number): string {
  let out = "";
  let used = 0;
  for (const c of s) {
    const n = utf8.encode(c).length;
    if (used + n > bytes) break;
    out += c;
    used += n;
  }
  return out;
}

/**
 * One folder name as a zip path segment: cleaned like a file name, never empty (`..` and `.` lose their dots and become
 * `folder`), at most 200 UTF-8 bytes.
 */
function exportSegment(name: string): string {
  const stem = cleaned(name.normalize("NFC"))
    .replace(/^ +/, "")
    .replace(/[. ]+$/, "");
  const fitted = fitBytes(isReservedStem(stem) ? `_${stem}` : stem, EXPORT_NAME_BYTES).replace(/[. ]+$/, "");
  return fitted === "" ? "folder" : fitted;
}

/**
 * The path an export entry gets (LIB-07): `folder/dirs/name`, `dirs` being the file's library folders from the root
 * (each cleaned by `exportSegment`), NFC, with controls, bidi characters, separators and Windows'
 * forbidden characters replaced by `_`, a reserved device name prefixed, trailing dots and spaces cut and the name at most
 * 200 UTF-8 bytes with its extension kept. A path already in `used` (compared without case, as Windows and macOS extract)
 * gets ` (2)`, ` (3)` before its extension; the chosen path joins `used`.
 */
export function exportPath(
  folder: "Files" | "Trash",
  name: string,
  used: Set<string>,
  dirs: readonly string[] = [],
): string {
  const head = [folder, ...dirs.map(exportSegment)].join("/");
  const normal = name.normalize("NFC");
  const dot = normal.lastIndexOf(".");
  const hasExt = dot > 0 && normal.length - dot <= MAX_EXPORT_EXT + 1;
  const ext = hasExt ? cleaned(normal.slice(dot)).replace(/[. ]+$/, "") : "";
  const stem = cleaned(hasExt ? normal.slice(0, dot) : normal)
    .replace(/^ +/, "")
    .replace(/[. ]+$/, "");
  const base = isReservedStem(stem) ? `_${stem}` : stem === "" ? "file" : stem;
  for (let n = 1; ; n++) {
    const suffix = n === 1 ? "" : ` (${n})`;
    const room = EXPORT_NAME_BYTES - utf8.encode(ext + suffix).length;
    const fitted = fitBytes(base, room).replace(/[. ]+$/, "");
    const path = `${head}/${fitted === "" ? "file" : fitted}${suffix}${ext}`;
    if (!used.has(path.toLowerCase())) {
      used.add(path.toLowerCase());
      return path;
    }
  }
}
