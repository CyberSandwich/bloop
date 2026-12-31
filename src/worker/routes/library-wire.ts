// Row wires for the library routes (seam: library): a file row as the page reads it, with its thumbnail token and live
// conversion progress. Shared by the read routes (library.ts) and the write routes (library-write.ts).
import { dbOf } from "../auth/db.ts";
import { mintPreview, THUMB } from "../library/preview.ts";
import { wireRow } from "../library/response.ts";
import type { FileRow } from "../library/store.ts";
import { userLibraryStub } from "../stubs.ts";
import { type Ctx, fileBase, type LibraryDeps, type Switches, TOKEN_STEP_MS } from "./library-front.ts";

/** A thumbnail link once the conversion made one, in the Trash too: a token of its own, so the browser may load it in an img. */
async function thumbFor(ctx: Ctx, row: FileRow, previewsOn: boolean): Promise<string | null> {
  if (row.derived.state !== "ready" || row.disabled) return null;
  return thumbLink(ctx, row, previewsOn);
}

/** The same for a file no list has a row of: the public page's own picture. */
export async function thumbAt(ctx: Ctx, id: string, previewsOn: boolean): Promise<string | null> {
  const row = await dbOf(ctx.env.DB)
    .prepare(
      `SELECT f.id, f.version FROM library_file f JOIN derived d ON d.file_id = f.id AND d.version = f.version
       WHERE f.id = ?1 AND f.user_id = ?2 AND f.trashed_at IS NULL AND f.disabled_at IS NULL AND d.status = 'done'`,
    )
    .bind(id, ctx.member.userId)
    .first<{ id: string; version: number }>();
  return row && thumbLink(ctx, row, previewsOn);
}

async function thumbLink(ctx: Ctx, row: Pick<FileRow, "id" | "version">, previewsOn: boolean): Promise<string | null> {
  const key = ctx.config.secrets.fileTokenKey;
  const base = fileBase(ctx.config);
  if (!previewsOn || !key || !base) return null;
  const exp = (Math.floor(ctx.now / TOKEN_STEP_MS) + 2) * TOKEN_STEP_MS;
  const claims = { f: row.id, v: row.version, a: "thumb", s: ctx.member.sessionPublicId } as const;
  const { token } = await mintPreview(key, claims, ctx.now, exp - ctx.now);
  return `${base}/p/${token}/${THUMB}`;
}

/** A list reads the switches and the progress once and passes them to every row; a single row reads its own. */
export const wireOfWith =
  (deps: LibraryDeps) =>
  async (
    ctx: Ctx,
    row: FileRow,
    shared?: { previewsOn: boolean; progress: ReadonlyMap<string, { done: number; total: number }> },
  ) => {
    const previewsOn = shared?.previewsOn ?? (await deps.switches(ctx.env)).previews === "on";
    return wireRow(row, await thumbFor(ctx, row, previewsOn), shared?.progress.get(row.id));
  };

/** What a list of rows shares: the previews switch and the live conversion progress, read once. */
export async function sharedOf(ctx: Ctx, rows: readonly FileRow[], switches: Switches) {
  const preparing = rows.some((f) => f.derived.state === "preparing");
  const live = preparing ? await userLibraryStub(ctx.env, ctx.member.userId).currentProgress() : [];
  return { previewsOn: switches.previews === "on", progress: new Map(live.map((p) => [p.id, p])) };
}
