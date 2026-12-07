// The library as a FileSource (seam: file source): what a screen lists and fetches is exactly what the serving
// predicate allows, checked at fetch time against the owner's row, never from a cached listing. An entry's id is the
// file's ref, `<id>:<version>`, so a newer version of the same file is a different, unlisted file. The listing names
// only presentable files (formats.js); a file shown from a rendition is served that rendition, read from the
// version's finished conversion the one way the bundle is (library/bundle.ts).
import { FORMATS, isFormat, type Present } from "../../../../public/js/shared/formats.js";
import { MIB } from "../../../../public/js/shared/units.js";
import type { FileEntry, FileType, LinkPurpose, SourceError } from "../../../shared/protocol.ts";
import { notesSchema } from "../../convert/contract.ts";
import { outputKey, prefixOf } from "../../convert/keys.ts";
import { validLibraryRef } from "../../items.ts";
import type { LibraryBucket } from "../../library/bucket.ts";
import { assetOf, storedBundle } from "../../library/bundle.ts";
import { type LibDb, type Pinned, type Servable, servable, servableRecent } from "../../library/store.ts";
import type { FileSource, Resolved, SourceContext } from "./index.ts";

export interface LibrarySourceEnv {
  DB: LibDb;
  LIBRARY: LibraryBucket;
}

/** A notes file is validated when stored; a larger one is not read. */
const NOTES_MAX_BYTES = MIB;

interface Rendition {
  /** Stored names, the first one present served. */
  rels: readonly string[];
  type: FileType;
  /** The original stands in until the rendition is stored (it is the format's own bytes and mime); a video has no stand-in. */
  original?: true;
}
/** What a screen is served for a file presented from a rendition. */
const SHOWN: Readonly<Partial<Record<Present, Rendition>>> = {
  image: { rels: ["i/1920.jpg"], type: "jpg", original: true },
  // The full encode, or the 720p when it is the final one.
  video: { rels: ["m/0.mp4", "m/720.mp4"], type: "mp4" },
};
/** A converted document's PDF: the PDF fallback of a file that is not one. */
const PDF_RENDITION: Rendition = { rels: ["doc.pdf"], type: "pdf" };

const entryOf = (s: Servable): FileEntry | null =>
  isFormat(s.ext)
    ? { kind: "file", id: `${s.id}:${s.version}`, name: s.name, type: s.ext, modifiedAt: s.updatedAt, size: s.bytes }
    : null;

/** The row's own size and the bucket's disagree only when the object is gone or half written; neither is served. */
export function resolvedOf(env: LibrarySourceEnv, s: Servable, type: FileType): Resolved {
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

interface Found {
  ok: true;
  row: Servable;
  type: FileType;
  userId: string;
  pinned: Pinned;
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

  async resolve(ctx: SourceContext, fileId: string, purpose?: LinkPurpose) {
    const found = await this.find(ctx, fileId);
    if (!found.ok) return found;
    const shown = purpose === "view" ? SHOWN[FORMATS[found.type].present] : undefined;
    if (!shown) return { ok: true, file: resolvedOf(this.env, found.row, found.type) } as const;
    const file =
      (await this.rendition(found, shown)) ?? (shown.original ? resolvedOf(this.env, found.row, found.type) : null);
    return file ? ({ ok: true, file } as const) : ({ ok: false, error: "file_not_found" } as const);
  }

  /** A PDF is its own rendition; any other file's is its finished conversion's PDF. */
  async resolvePdf(ctx: SourceContext, fileId: string) {
    const found = await this.find(ctx, fileId);
    if (!found.ok) return found;
    if (found.type === "pdf") return { ok: true, file: resolvedOf(this.env, found.row, found.type) } as const;
    const file = await this.rendition(found, PDF_RENDITION);
    return file ? ({ ok: true, file } as const) : ({ ok: false, error: "pdf_unavailable" } as const);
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

  /** The first stored name of `want` the version's finished conversion holds, or null when it holds none. */
  private async rendition(found: Found, want: Rendition): Promise<Resolved | null> {
    const { row, userId, pinned } = found;
    const stored = await storedBundle(this.env, userId, row.id, row.version, pinned);
    const asset = stored && want.rels.map((rel) => assetOf(this.env, stored, rel)).find((a) => a !== null);
    return asset ? { name: row.name, type: want.type, size: asset.size, url: null, body: asset.body } : null;
  }

  private async find(ctx: SourceContext, ref: string): Promise<Found | { ok: false; error: SourceError }> {
    const { userId, pinned } = ctx;
    if (userId === null || pinned === undefined) return { ok: false, error: "auth_required" };
    if (!validLibraryRef(ref)) return { ok: false, error: "file_not_found" };
    const [id = "", version = ""] = ref.split(":");
    const row = (await servable(this.env.DB, userId, [{ id, version: Number(version) }], pinned)).get(id);
    if (!row) return { ok: false, error: "file_not_found" };
    return isFormat(row.ext)
      ? { ok: true, row, type: row.ext, userId, pinned }
      : { ok: false, error: "file_type_refused" };
  }
}
