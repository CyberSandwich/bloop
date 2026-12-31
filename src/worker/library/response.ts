// What the library routes send: a file row as the page reads it, and the limits (seam: library).
// Null fields are left out, so a row names only what is true of it.
import { type Glyph as FileKind, FORMATS, isFormat } from "../../../public/js/shared/formats.js";
import { DAY_HELD } from "../convert/codes.ts";
import type { Info } from "../convert/contract.ts";
import type { Space } from "./place.ts";
import type { FileRow } from "./store.ts";

/** What the row's glyph says it is (design.md "Library"); a stored type outside the table reads as a document. */
const kindOf = (ext: string): FileKind => (isFormat(ext) ? FORMATS[ext].glyph : "document");

/** The codes the page words (copy-library-pane.js failWhy, heldWhy); any other converter error is sent as `internal`. */
const PUBLIC_FAILURES: ReadonlySet<string> = new Set([
  "password",
  "encrypted",
  "macros",
  "damaged",
  "corrupt",
  "unsupported",
  "start_failed",
  "too_many_pages",
  ...DAY_HELD,
]);
/** The converter's three words for a file it cannot read: the page has one line for them, `damaged`. */
const UNREADABLE: ReadonlySet<string> = new Set(["bad_magic", "bad_archive", "bad_media"]);
const failureOf = (code: string) => (UNREADABLE.has(code) ? "damaged" : PUBLIC_FAILURES.has(code) ? code : "internal");

export interface WireRow {
  id: string;
  name: string;
  ext: string;
  kind: FileKind;
  bytes: number;
  status: string;
  refusal?: string;
  createdAt: number;
  updatedAt: number;
  lastPresentedAt?: number;
  openedAt?: number;
  folderId?: string;
  trashedAt?: number;
  purgeAfter?: number;
  disabled: boolean;
  derived: {
    state: string;
    code?: string;
    done?: number;
    total?: number;
    pages?: number;
    fontsMissing?: string[];
    info?: Info;
    motion?: true;
  };
  thumb?: string;
  /** A module file's module id. */
  module?: string;
  face?: string;
  space: Space;
  /** Set by the tree alone. */
  public?: true;
}

export function wireRow(
  row: FileRow,
  thumb: string | null,
  progress: { done: number; total: number } | undefined,
): WireRow {
  const { derived } = row;
  const out: WireRow = {
    id: row.id,
    name: row.name,
    ext: row.ext,
    kind: kindOf(row.ext),
    bytes: row.bytes,
    status: row.status,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    disabled: row.disabled,
    space: row.space,
    derived: { state: derived.state },
  };
  if (row.refusal !== null) out.refusal = row.refusal;
  if (row.lastPresentedAt !== null) out.lastPresentedAt = row.lastPresentedAt;
  if (row.openedAt !== null) out.openedAt = row.openedAt;
  if (row.folderId !== null) out.folderId = row.folderId;
  if (row.module !== null) out.module = row.module;
  if (row.face !== null) out.face = row.face;
  if (derived.motion) out.derived.motion = true;
  if (row.trashedAt !== null) out.trashedAt = row.trashedAt;
  if (row.purgeAfter !== null) out.purgeAfter = row.purgeAfter;
  if (derived.error !== null) out.derived.code = failureOf(derived.error);
  if (derived.pages !== null) out.derived.pages = derived.pages;
  if (derived.fontsMissing.length > 0) out.derived.fontsMissing = derived.fontsMissing;
  if (derived.info) out.derived.info = derived.info;
  if (derived.state === "preparing" && progress) {
    out.derived.done = progress.done;
    out.derived.total = progress.total;
  }
  if (thumb) out.thumb = thumb;
  return out;
}

/** The limits the page shows and enforces; they travel in the answer so the client restates no number. */
export const limitsWire = (
  config: {
    trashDays: number;
    maxFileBytes: number;
    largeFileChoiceBytes: number;
    folderDepth: number;
    maxFolders: number;
  },
  filesPerDay: number,
) => ({
  filesPerDay,
  folderDepth: config.folderDepth,
  maxFolders: config.maxFolders,
  trashDays: config.trashDays,
  maxFileBytes: config.maxFileBytes,
  largeFileChoiceBytes: config.largeFileChoiceBytes,
});
