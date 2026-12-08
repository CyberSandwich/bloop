// What the library routes send: a file row as the page reads it, and the list answer around it (seam: library).
// Null fields are left out, so a row names only what is true of it.
import { type Glyph as FileKind, FORMATS, isFormat } from "../../../public/js/shared/formats.js";
import { DAY_HELD } from "../convert/codes.ts";
import type { Info } from "../convert/contract.ts";
import { type FileRow, UP_NEXT_MAX } from "./store.ts";

/** What the row's glyph says it is (design-surfaces.md "Library"); a stored type outside the table reads as a document. */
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
  ...DAY_HELD,
]);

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
  selected: boolean;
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
  };
  thumb?: string;
  folder?: string;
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
    selected: row.selected,
    disabled: row.disabled,
    derived: { state: derived.state },
  };
  if (row.refusal !== null) out.refusal = row.refusal;
  if (row.lastPresentedAt !== null) out.lastPresentedAt = row.lastPresentedAt;
  if (row.openedAt !== null) out.openedAt = row.openedAt;
  if (row.folderId !== null) out.folderId = row.folderId;
  if (row.trashedAt !== null) out.trashedAt = row.trashedAt;
  if (row.purgeAfter !== null) out.purgeAfter = row.purgeAfter;
  if (derived.error !== null) out.derived.code = PUBLIC_FAILURES.has(derived.error) ? derived.error : "internal";
  if (derived.pages !== null) out.derived.pages = derived.pages;
  if (derived.fontsMissing.length > 0) out.derived.fontsMissing = derived.fontsMissing;
  if (derived.info) out.derived.info = derived.info;
  if (derived.state === "preparing" && progress) {
    out.derived.done = progress.done;
    out.derived.total = progress.total;
  }
  if (thumb) out.thumb = thumb;
  if (row.folder !== undefined) out.folder = row.folder;
  return out;
}

/** The limits the page shows and enforces; they travel in the answer so the client restates no number. */
export const limitsWire = (config: {
  trashDays: number;
  maxFileBytes: number;
  largeFileChoiceBytes: number;
  folderDepth: number;
  maxFolders: number;
}) => ({
  upNext: UP_NEXT_MAX,
  folderDepth: config.folderDepth,
  maxFolders: config.maxFolders,
  trashDays: config.trashDays,
  maxFileBytes: config.maxFileBytes,
  largeFileChoiceBytes: config.largeFileChoiceBytes,
});
