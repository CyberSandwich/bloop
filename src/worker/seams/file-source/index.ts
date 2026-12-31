// FileSource seam (seam: file source). The route layer talks to this interface only.
import type { NoteLine } from "../../../shared/contract/files.ts";
import type { FileEntry, FileType, LinkPurpose, ListFolder, Mode, SourceError } from "../../../shared/protocol.ts";
import type { Pinned } from "../../library/store.ts";
import type { ByteRange } from "../open-path/range.ts";

export interface SourceContext {
  mode: Mode;
  userId: string | null;
  /** Graph only: the folder listing is limited to. Null lists the drive root. */
  folderId: string | null;
  /** Graph only: returns a fresh access token from the vault, refreshing with compare-and-swap. */
  accessToken(): Promise<{ ok: true; token: string } | { ok: false; error: SourceError }>;
  /**
   * Library only: the phone session the fetch is on behalf of (the pairing's, or the one a `/p/` token names), so a
   * signed-out phone stops serving; left out, the library source finds nothing.
   */
  pinned?: Pinned;
}

export interface Resolved {
  name: string;
  /** The type of the bytes served: the original's, or a rendition's (`jpg`, `mp4`, `pdf`). */
  type: FileType;
  size: number | null;
  /** Pre-authenticated URL, host already checked against GRAPH_DOWNLOAD_HOSTS. Null when only streaming is possible. */
  url: string | null;
  /** Streams the bytes, or only `range` when given (the length is then the range's); a source with no ranges ignores it. Always available. */
  body(
    range?: ByteRange,
  ): Promise<
    { ok: true; stream: ReadableStream<Uint8Array>; length: number | null } | { ok: false; error: SourceError }
  >;
}

export interface FileSource {
  readonly kind: "mock" | "graph" | "library";
  /**
   * At most `limit` presentable files, newest edit first. Never .pptm or macro-enabled
   * types. A source with folders names each file's `folderId` and lists its folders; a flat one (Graph) leaves both out.
   */
  listRecent(
    ctx: SourceContext,
    limit: number,
  ): Promise<{ ok: true; files: FileEntry[]; folders?: ListFolder[] } | { ok: false; error: SourceError }>;
  /**
   * Called at fetch time (the /f/ request), never at approve time: download URLs expire in minutes. A `view` is what a
   * screen shows, which for a file presented from a rendition is that rendition, with the rendition's own `type`; any
   * other purpose, or none, is the original.
   */
  resolve(
    ctx: SourceContext,
    fileId: string,
    purpose?: LinkPurpose,
  ): Promise<{ ok: true; file: Resolved } | { ok: false; error: SourceError }>;
  /** A PDF rendition, for the last fallback. Graph converts it; mock serves a fixture. */
  resolvePdf(
    ctx: SourceContext,
    fileId: string,
  ): Promise<{ ok: true; file: Resolved } | { ok: false; error: SourceError | "pdf_unavailable" }>;
  /**
   * Speaker notes, one entry per page, "" for a page with none (a trailing run of them may be left out); `[]` for a
   * file that has none. `rich` has as many entries, and is absent where no page's look is known. Phone-only: the route
   * answers the pairing's pid and nothing else carries them (NOTES-01). A source with no notes leaves this out.
   */
  notes?(
    ctx: SourceContext,
    fileId: string,
  ): Promise<{ ok: true; notes: string[]; rich?: NoteLine[][] } | { ok: false; error: SourceError }>;
}
