// The library as a FileSource (seam: file source): what a screen lists and fetches is exactly what the serving
// predicate allows, checked at fetch time against the owner's row, never from a cached listing. An entry's id is the
// file's ref, `<id>:<version>`, so a newer version of the same file is a different, unlisted file. The listing is the
// owner's whole library a room can open (store.ts `servableRecent`), each file with its folder, and the live folders. A file shown from a
// rendition is served that rendition, read from the version's finished conversion the one way the bundle is
// (library/bundle.ts).
import { CAPS, readFile } from "../../../../public/js/modules/game.js";
import { RULES } from "../../../../public/js/modules/rules.js";
import { FORMATS, isFormat, type Present, presentable } from "../../../../public/js/shared/formats.js";
import type { OwnHosts } from "../../../../public/js/shared/link-guard.js";
import { MIB } from "../../../../public/js/shared/units.js";
import type { NoteLine } from "../../../shared/contract/files.ts";
import type { FileEntry, FileType, LinkEntry, LinkPurpose, ListFolder, SourceError } from "../../../shared/protocol.ts";
import { dbOf } from "../../auth/db.ts";
import { notesSchema } from "../../convert/contract.ts";
import { outputKey, prefixOf } from "../../convert/keys.ts";
import { readRun } from "../../convert/results.ts";
import { savedLink, validLibraryRef } from "../../items.ts";
import type { LibraryBucket } from "../../library/bucket.ts";
import { assetOf, storedBundle } from "../../library/bundle.ts";
import { folderTree } from "../../library/folders.ts";
import { type LinkRow, roomLinks } from "../../library/link-store.ts";
import { type LibDb, type Pinned, type Servable, servable, servableRecent } from "../../library/store.ts";
import type { FileSource, Resolved, SourceContext } from "./index.ts";

export interface LibrarySourceEnv {
  DB: LibDb;
  LIBRARY: LibraryBucket;
}

/** The part of a full list kept for links (1 in this many), so a library of many files still offers them. */
const LINKS_SHARE = 10;

/** A notes file is validated when stored; a larger one is not read. The container writes none over it (notes.go). */
const NOTES_MAX_BYTES = 2 * MIB;

/**
 * A note with no look of its own, beside pages that have one. One paragraph with breaks: one a line would make an answer
 * many times the size of a stored file that is mostly empty lines.
 */
const plainLines = (text = ""): NoteLine[] => (text ? [{ runs: [{ text }] }] : []);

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
        ...(s.module !== null && { module: s.module }),
        ...(s.face !== null && { face: s.face }),
      }
    : null;

/** A row of the list: with what its conversion still keeps from the phone. */
function listedOf(row: Awaited<ReturnType<typeof servableRecent>>[number]): FileEntry[] {
  const { fontsMissing, preparing, held, ...s } = row;
  const entry = entryOf(s);
  if (!entry) return [];
  const waits = preparing && !presentable(entry.type, false);
  return [
    {
      ...entry,
      ...(fontsMissing.length ? { fontsMissing } : {}),
      ...(waits ? { preparing: true } : {}),
      ...(held ? { held: "day" } : {}),
    },
  ];
}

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

/** A module file read: which module, and what its game starts from. */
type ModuleFile = NonNullable<ReturnType<typeof readFile>>;

interface Found {
  ok: true;
  row: Servable;
  type: FileType;
  userId: string;
  pinned: Pinned;
}

export class LibraryFileSource implements FileSource {
  readonly kind = "library";
  /** `own`: bloop's hosts, which no saved link may name. Left out by a caller that reads files alone: it gets no link. */
  constructor(
    private readonly env: LibrarySourceEnv,
    private readonly own: OwnHosts | null = null,
  ) {}

  /** A saved link as the room may show it: its address judged from the row at every read (LINK-01). */
  private linkEntry(row: LinkRow): LinkEntry[] {
    const url = this.own && savedLink(row.url, this.own);
    return url ? [{ kind: "link", id: row.id, url, title: row.name, folderId: row.folderId }] : [];
  }

  async listRecent(ctx: SourceContext, limit: number) {
    if (ctx.userId === null || ctx.pinned === undefined) return { ok: false, error: "auth_required" } as const;
    const rows = await servableRecent(this.env.DB, ctx.userId, ctx.pinned, limit);
    const files = rows.flatMap(listedOf);
    const saved = (await roomLinks(this.env.DB, ctx.userId, ctx.pinned)).flatMap((row) => this.linkEntry(row));
    const links = saved.slice(0, Math.max(Math.ceil(limit / LINKS_SHARE), limit - files.length));
    const found = files.slice(0, limit - links.length);
    if (found.length + links.length === 0) return { ok: false, error: "no_files" } as const;
    // Read only once the pinned session served something: a signed-out phone is told no folder names either.
    const folders = await this.folders(ctx);
    // Trashing a folder trashes the files in it, but the two reads are not one snapshot: a file whose folder went
    // between them is listed at the root, never under a folder the list does not hold.
    const live = new Set(folders.map((f) => f.id));
    const placed = <T extends { folderId?: string | null | undefined }>(e: T): T =>
      e.folderId && !live.has(e.folderId) ? { ...e, folderId: null } : e;
    return { ok: true, files: found.map(placed), links: links.map(placed), folders } as const;
  }

  /** The owner's live folders. No session is asked for here: a caller has read something the pinned one serves first. */
  async folders({ userId }: SourceContext): Promise<ListFolder[]> {
    const tree = userId === null ? [] : await folderTree(this.env.DB, userId);
    return tree.map(({ id, parentId, name }) => ({ id, parentId, name }));
  }

  /**
   * The named files and links that are servable now for the pinned owner, read by id rather than by listing; an invalid
   * or unservable one is left out. Whether the phone was shown them is the Screen object's check, not this one; with
   * `asListed`, for a caller with no such check, a file is read as the list reads it, `preparing` and all.
   */
  async named(
    ctx: SourceContext,
    refs: readonly string[],
    asListed = false,
  ): Promise<{ ok: true; entries: (FileEntry | LinkEntry)[] } | { ok: false; error: SourceError }> {
    const { userId, pinned } = ctx;
    if (userId === null || pinned === undefined) return { ok: false, error: "auth_required" };
    const wanted = refs.filter(validLibraryRef).map(refOf);
    const files = asListed
      ? (await servableRecent(this.env.DB, userId, pinned, wanted.length, wanted)).flatMap(listedOf)
      : [...(await servable(this.env.DB, userId, wanted, pinned)).values()].flatMap((s) => entryOf(s) ?? []);
    // A file's ref carries its version; a link's is its bare id.
    const linkIds = refs.filter((ref) => !validLibraryRef(ref));
    const links = (await Promise.all(linkIds.map((id) => roomLinks(this.env.DB, userId, pinned, id)))).flat();
    return { ok: true, entries: [...files, ...links.flatMap((row) => this.linkEntry(row))] };
  }

  /** What a module file holds, as this build reads it; null for one that is gone, or that this build cannot read. */
  async module(ctx: SourceContext, ref: string): Promise<ModuleFile | null> {
    const found = await this.find(ctx, ref);
    if (!found.ok || found.row.module === null || found.row.bytes > CAPS.file) return null;
    const object = await this.env.LIBRARY.get(found.row.r2Key);
    const file = object && readFile(await object.text(), RULES);
    return file?.module === found.row.module ? file : null;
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
    const pages: { text: string; rich?: NoteLine[] | undefined }[] = [];
    // The schema caps `n`, so this array stays small whatever the stored file says.
    for (const note of parsed.data.notes) pages[note.n - 1] = note;
    const rich = parsed.data.notes.some((n) => n.rich) && Array.from(pages, (p) => p?.rich ?? plainLines(p?.text));
    return { ok: true as const, notes: Array.from(pages, (p) => p?.text ?? ""), ...(rich && { rich }) };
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
