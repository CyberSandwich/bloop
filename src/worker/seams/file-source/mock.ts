// The default source: a demo account with sample files. No sign-in, no network.

import { MINUTE_MS } from "../../../../public/js/shared/units.js";
import type { FileEntry, FileType, ListFolder } from "../../../shared/protocol.ts";
import type { FileSource, Resolved, SourceContext } from "./index.ts";

export interface MockFixture {
  id: string;
  name: string;
  type: FileType;
  bytes: Uint8Array;
  /** How long before "now" the file counts as edited, so the list always looks recent. */
  editedMinutesAgo: number;
  /** The fixture served as this file's PDF rendition; null means none. A PDF fixture is its own rendition. */
  pdfId: string | null;
  /** Speaker notes per page; absent: the fixture has none. */
  notes?: string[];
  /** One of the source's folders; absent: the top. */
  folderId?: string;
}

const streamOf = (bytes: Uint8Array): ReadableStream<Uint8Array> =>
  new ReadableStream({
    start(controller) {
      controller.enqueue(bytes);
      controller.close();
    },
  });

export class MockFileSource implements FileSource {
  readonly kind = "mock";
  private readonly byId: Map<string, MockFixture>;

  constructor(
    fixtures: readonly MockFixture[],
    private readonly folders: readonly ListFolder[] = [],
    private readonly now: () => number = Date.now,
  ) {
    this.byId = new Map(fixtures.map((f) => [f.id, f]));
  }

  async listRecent(_ctx: SourceContext, limit: number) {
    const now = this.now();
    // With no folders the source is flat, as FileSource.listRecent says: no `folders`, no `folderId`.
    const flat = this.folders.length === 0;
    const files: FileEntry[] = [...this.byId.values()]
      .map((f) => ({
        kind: "file" as const,
        id: f.id,
        name: f.name,
        type: f.type,
        modifiedAt: now - f.editedMinutesAgo * MINUTE_MS,
        size: f.bytes.length,
        ...(flat ? {} : { folderId: f.folderId ?? null }),
      }))
      .sort((a, b) => b.modifiedAt - a.modifiedAt)
      .slice(0, limit);
    const folders: ListFolder[] = [...this.folders];
    return flat ? ({ ok: true, files } as const) : ({ ok: true, files, folders } as const);
  }

  async resolve(_ctx: SourceContext, fileId: string) {
    const fixture = this.byId.get(fileId);
    return fixture
      ? ({ ok: true, file: toResolved(fixture) } as const)
      : ({ ok: false, error: "file_not_found" } as const);
  }

  async notes(_ctx: SourceContext, fileId: string) {
    const fixture = this.byId.get(fileId);
    return fixture
      ? { ok: true as const, notes: [...(fixture.notes ?? [])] }
      : ({ ok: false, error: "file_not_found" } as const);
  }

  async resolvePdf(_ctx: SourceContext, fileId: string) {
    const fixture = this.byId.get(fileId);
    if (!fixture) return { ok: false, error: "file_not_found" } as const;
    const pdf = fixture.type === "pdf" ? fixture : this.byId.get(fixture.pdfId ?? "");
    return pdf ? ({ ok: true, file: toResolved(pdf) } as const) : ({ ok: false, error: "pdf_unavailable" } as const);
  }
}

const toResolved = (f: MockFixture): Resolved => ({
  name: f.name,
  type: f.type,
  size: f.bytes.length,
  url: null,
  body: async () => ({ ok: true, stream: streamOf(f.bytes), length: f.bytes.length }),
});
