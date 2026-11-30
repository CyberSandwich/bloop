// The library as a FileSource (seam: file source): what a screen lists and fetches is exactly what the serving
// predicate allows, checked at fetch time against the owner's row, never from a cached listing. An entry's id is the
// file's ref, `<id>:<version>`, so a newer version of the same file is a different, unlisted file.
import { MIB } from "../../../../public/js/shared/units.js";
import type { FileEntry, FileType, SourceError } from "../../../shared/protocol.ts";
import { notesSchema } from "../../convert/contract.ts";
import { outputKey, prefixOf } from "../../convert/keys.ts";
import { kindOf, validLibraryRef } from "../../items.ts";
import type { LibraryBucket } from "../../library/bucket.ts";
import { type LibDb, type Servable, servable, servableRecent } from "../../library/store.ts";
import type { FileSource, Resolved, SourceContext } from "./index.ts";

export interface LibrarySourceEnv {
  DB: LibDb;
  LIBRARY: LibraryBucket;
}

/** A notes file is validated when stored; a larger one is not read. */
const NOTES_MAX_BYTES = MIB;

/** `kindOf` reads own keys only, so a stored ext such as `constructor` is not a type. */
const isFileType = (ext: string): ext is FileType => kindOf(ext as FileType) !== null;

const entryOf = (s: Servable): FileEntry | null =>
  isFileType(s.ext)
    ? { kind: "file", id: `${s.id}:${s.version}`, name: s.name, type: s.ext, modifiedAt: s.updatedAt, size: s.bytes }
    : null;

/** The row's own size and the bucket's disagree only when the object is gone or half written; neither is served. */
function resolvedOf(env: LibrarySourceEnv, s: Servable, type: FileType): Resolved {
  return {
    name: s.name,
    type,
    size: s.bytes,
    url: null,
    async body(range) {
      const object = await env.LIBRARY.get(s.r2Key, range ? { range } : undefined);
      if (!object || object.size !== s.bytes) return { ok: false, error: "file_not_found" };
      return { ok: true, stream: object.body, length: range ? range.length : s.bytes };
    },
  };
}

export class LibraryFileSource implements FileSource {
  readonly kind = "library";
  constructor(private readonly env: LibrarySourceEnv) {}

  async listRecent(ctx: SourceContext, limit: number) {
    if (ctx.userId === null || ctx.pinned === undefined) return { ok: false, error: "auth_required" } as const;
    const rows = await servableRecent(this.env.DB, ctx.userId, ctx.pinned, limit);
    const files = rows.flatMap((s) => entryOf(s) ?? []);
    return files.length === 0 ? ({ ok: false, error: "no_files" } as const) : ({ ok: true, files } as const);
  }

  async resolve(ctx: SourceContext, fileId: string) {
    const found = await this.find(ctx, fileId);
    if (!found.ok) return found;
    return { ok: true, file: resolvedOf(this.env, found.row, found.type) } as const;
  }

  /** A PDF is its own rendition; the library keeps no other (the converter's bundle is not a PDF). */
  async resolvePdf(ctx: SourceContext, fileId: string) {
    const found = await this.find(ctx, fileId);
    if (!found.ok) return found;
    if (found.type !== "pdf") return { ok: false, error: "pdf_unavailable" } as const;
    return { ok: true, file: resolvedOf(this.env, found.row, found.type) } as const;
  }

  /** The converter's notes for a servable file, one entry per page up to the last that has a note; none stored is `[]`. */
  async notes(ctx: SourceContext, fileId: string) {
    const found = await this.find(ctx, fileId);
    if (!found.ok) return found;
    const none = { ok: true as const, notes: [] as string[] };
    const object = await this.env.LIBRARY.get(outputKey(prefixOf(found.row.r2Key), "notes.json"));
    if (!object || object.size > NOTES_MAX_BYTES) return none;
    const parsed = notesSchema.safeParse(await object.text().then(JSON.parse, () => null));
    if (!parsed.success) return none;
    const notes: string[] = [];
    // The schema caps `n`, so this array stays small whatever the stored file says.
    for (const { n, text } of parsed.data.notes) notes[n - 1] = text;
    return { ok: true as const, notes: Array.from(notes, (t) => t ?? "") };
  }

  private async find(
    ctx: SourceContext,
    ref: string,
  ): Promise<{ ok: true; row: Servable; type: FileType } | { ok: false; error: SourceError }> {
    if (ctx.userId === null || ctx.pinned === undefined) return { ok: false, error: "auth_required" };
    if (!validLibraryRef(ref)) return { ok: false, error: "file_not_found" };
    const [id = "", version = ""] = ref.split(":");
    const row = (await servable(this.env.DB, ctx.userId, [{ id, version: Number(version) }], ctx.pinned)).get(id);
    if (!row) return { ok: false, error: "file_not_found" };
    return isFileType(row.ext) ? { ok: true, row, type: row.ext } : { ok: false, error: "file_type_refused" };
  }
}
