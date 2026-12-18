// The library as a FileSource (seam: file source): what a screen lists and fetches is exactly what the serving
// predicate allows, checked at fetch time against the owner's row, never from a cached listing. An entry's id is the
// file's ref, `<id>:<version>`, so a newer version of the same file is a different, unlisted file. The listing is the
// owner's whole presentable library (formats.js), each file with its folder, and the live folders. A file shown from a
// rendition is served that rendition, read from the version's finished conversion the one way the bundle is
// (library/bundle.ts).
import { FORMATS, isFormat, type Present } from "../../../../public/js/shared/formats.js";
import { MIB } from "../../../../public/js/shared/units.js";
import type { FileEntry, FileType, LinkPurpose, SourceError } from "../../../shared/protocol.ts";
import { dbOf } from "../../auth/db.ts";
import { notesSchema } from "../../convert/contract.ts";
import { outputKey, prefixOf } from "../../convert/keys.ts";
import { readRun } from "../../convert/results.ts";
import { validLibraryRef } from "../../items.ts";
import type { LibraryBucket } from "../../library/bucket.ts";
import { assetOf, storedBundle } from "../../library/bundle.ts";
import { folderTree } from "../../library/folders.ts";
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
  /** The original may stand in while the conversion is pending (see `standIn`); a video has no stand-in. */
  original?: true;
}
/** Formats every screen browser renders as they are. */
const NATIVE_PICTURES: readonly FileType[] = ["jpg", "png", "gif", "webp"];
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
    ? {
        kind: "file",
        id: `${s.id}:${s.version}`,
        name: s.name,
        type: s.ext,
        modifiedAt: s.updatedAt,
        size: s.bytes,
        folderId: s.folderId,
      }
    : null;

/** A ref `validLibraryRef` accepted, as the id and version `servable` reads. */
const refOf = (ref: string) => {
  const [id = "", version = ""] = ref.split(":");
  return { id, version: Number(version) };
};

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
    const found = rows.flatMap((s) => entryOf(s) ?? []);
    if (found.length === 0) return { ok: false, error: "no_files" } as const;
    // Read only once the pinned session served files: a signed-out phone is told no folder names either.
    const folders = (await folderTree(this.env.DB, ctx.userId)).map(({ id, parentId, name }) => ({
      id,
      parentId,
      name,
    }));
    // Trashing a folder trashes the files in it, but the two reads are not one snapshot: a file whose folder went
    // between them is listed at the root, never under a folder the list does not hold.
    const live = new Set(folders.map((f) => f.id));
    const files = found.map((f) => (f.folderId && !live.has(f.folderId) ? { ...f, folderId: null } : f));
    return { ok: true, files, folders } as const;
  }

  /**
   * The named refs that are servable now for the pinned owner, read by id rather than by listing; an invalid or
   * unservable ref is left out. Whether the phone was shown them is the Screen object's check, not this one.
   */
  async named(
    ctx: SourceContext,
    refs: readonly string[],
  ): Promise<{ ok: true; entries: FileEntry[] } | { ok: false; error: SourceError }> {
    const { userId, pinned } = ctx;
    if (userId === null || pinned === undefined) return { ok: false, error: "auth_required" };
    const rows = await servable(this.env.DB, userId, refs.filter(validLibraryRef).map(refOf), pinned);
    return { ok: true, entries: [...rows.values()].flatMap((s) => entryOf(s) ?? []) };
  }

  async resolve(ctx: SourceContext, fileId: string, purpose?: LinkPurpose) {
    const found = await this.find(ctx, fileId);
    if (!found.ok) return found;
    const shown = purpose === "view" ? SHOWN[FORMATS[found.type].present] : undefined;
    if (!shown) return { ok: true, file: resolvedOf(this.env, found.row, found.type) } as const;
    const file = (await this.rendition(found, shown)) ?? (await this.standIn(found, shown));
    return file ? ({ ok: true, file } as const) : ({ ok: false, error: "file_not_found" } as const);
  }

  /**
   * The original, for a picture a screen's browser renders as it is, while its conversion has not finished (no run, queued
   * or running). Never after the converter refused or failed it (its rendition would have stripped the metadata and
   * bounded the size), and never a format a browser cannot decode.
   */
  private async standIn(found: Found, shown: Rendition): Promise<Resolved | null> {
    if (!shown.original || !NATIVE_PICTURES.includes(found.type)) return null;
    const run = await readRun(dbOf(this.env.DB), found.row.id, found.row.version, "library");
    const pending = !run || run.status === "queued" || run.status === "running";
    return pending ? resolvedOf(this.env, found.row, found.type) : null;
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
    const wanted = refOf(ref);
    const row = (await servable(this.env.DB, userId, [wanted], pinned)).get(wanted.id);
    if (!row) return { ok: false, error: "file_not_found" };
    return isFormat(row.ext)
      ? { ok: true, row, type: row.ext, userId, pinned }
      : { ok: false, error: "file_type_refused" };
  }
}
