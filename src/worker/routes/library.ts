// Library read routes (/api/library/*, seam: library): the list, the whole tree, a preview token, the live screens and the
// socket. Every route needs a member (label C), spends RL_LIBRARY keyed by the user, and answers `no-store`. The user id
// comes from the session and nowhere else (LIB-01): a foreign file id gets the same 404 as an unknown one. The writes are
// routes/library-write.ts; the composition of all of them is `libraryRoutes` below.
import { z } from "zod";
import type { Env } from "../env.ts";
import { fail, json, readJson, revalidated } from "../http.ts";
import { childFolders, folderTree, pathOf } from "../library/folders.ts";
import { allLinks } from "../library/link-store.ts";
import { prefsOf } from "../library/prefs.ts";
import { mintPreview } from "../library/preview.ts";
import { limitsWire } from "../library/response.ts";
import {
  allFiles,
  CURSOR_MAX_CHARS,
  fileRow,
  libDbOf,
  listFiles,
  markOpened,
  overview,
  servable,
  upNext,
  upNextElsewhere,
} from "../library/store.ts";
import { type Route, route } from "../router.ts";
import { readSettings } from "../settings.ts";
import { capOverridesOf } from "../spend/caps.ts";
import { spendFor } from "../spend/guard.ts";
import { userLibraryStub } from "../stubs.ts";
import { listOpen } from "../uploads/store.ts";
import { makeExportRoute } from "./library-export.ts";
import { defaultDeps, fileBase, type Handler, ID, type LibraryDeps, memberFront } from "./library-front.ts";
import { linkRoutes, linkWires } from "./library-links.ts";
import { sharedOf, wireOfWith } from "./library-wire.ts";
import { makeWriteRoutes } from "./library-write.ts";

const query = z.strictObject({
  view: z.enum(["files", "trash"]).default("files"),
  sort: z.enum(["updated", "name", "size", "kind"]).default("updated"),
  cursor: z.string().min(1).max(CURSOR_MAX_CHARS).optional(),
  folder: ID.optional(),
  /** `1`: the sort's other direction. */
  reverse: z.literal("1").optional(),
});
const previewBody = z.strictObject({ asset: z.enum(["bundle", "original"]) });

/** One export start against the account's day: false when the cap is spent or the guard is unreachable. */
async function takeExport(env: Env, userId: string): Promise<boolean> {
  const caps = capOverridesOf(await readSettings(env));
  return (await spendFor(env, () => caps).take("export_user", 1, userId)).ok;
}

function makeReadRoutes(deps: LibraryDeps): readonly Route[] {
  const member = memberFront(deps);
  const wireOf = wireOfWith(deps);
  const fileId = (match: URLPatternResult) => match.pathname.groups.id ?? "";

  const list: Handler = async (ctx) => {
    const parsed = query.safeParse(Object.fromEntries(new URL(ctx.request.url).searchParams));
    if (!parsed.success) return fail("bad_request");
    const { view, sort, cursor } = parsed.data;
    const reverse = parsed.data.reverse === "1";
    const { userId } = ctx.member;
    const db = libDbOf(ctx.env.DB);
    const folder = view === "files" ? (parsed.data.folder ?? null) : null;
    const path = folder === null ? [] : await pathOf(db, userId, folder);
    if (folder !== null && path.length === 0) return fail("not_found");
    const page = await listFiles(db, userId, view, sort, cursor ?? null, folder, reverse);
    if (!page.ok) return fail("bad_request");
    const elsewhere = view === "files" ? await upNextElsewhere(db, userId, new Set(page.files.map((f) => f.id))) : [];
    const { quota, trash: trashed } = await overview(db, userId, ctx.config.library.quotaBytes);
    const switches = await deps.switches(ctx.env);
    const shared = await sharedOf(ctx, page.files, switches);
    const answer = {
      view,
      sort,
      path,
      folders: cursor ? [] : await childFolders(db, userId, folder, view, ctx.now, reverse && sort === "name"),
      files: await Promise.all(page.files.map((f) => wireOf(ctx, f, shared))),
      others: await Promise.all(elsewhere.map((f) => wireOf(ctx, f, shared))),
      next: page.next,
      uploads: (await listOpen(db, userId, ctx.now)).map((u) => ({
        uploadId: u.id,
        fileId: u.fileId,
        name: u.name,
        bytes: u.bytes,
        createdAt: u.createdAt,
      })),
      upNext: await upNext(db, userId),
      quota,
      trash: trashed,
      limits: limitsWire(ctx.config.library),
      // The folder being shown, for the title and the back step; the path's last entry is the folder itself.
      folder: path.at(-1) ?? null,
      switches,
      account: { state: "active", admin: ctx.member.admin },
    };
    return revalidated(ctx.request, answer);
  };

  /**
   * The whole library in one answer: every live folder and file, the trash (its own rows and top folders), the quota,
   * the limits and the account's preferences. The file manager sorts, searches and groups it in the page.
   */
  const tree: Handler = async (ctx) => {
    const { userId } = ctx.member;
    const db = libDbOf(ctx.env.DB);
    const [files, trashed] = [await allFiles(db, userId, "files"), await allFiles(db, userId, "trash")];
    const switches = await deps.switches(ctx.env);
    const shared = await sharedOf(ctx, files, switches);
    const { quota, trash } = await overview(db, userId, ctx.config.library.quotaBytes);
    const previewsOn = switches.previews === "on";
    return revalidated(ctx.request, {
      folders: await folderTree(db, userId),
      files: await Promise.all(files.map((f) => wireOf(ctx, f, shared))),
      links: await linkWires(ctx, await allLinks(db, userId, "files"), previewsOn),
      trash: {
        ...trash,
        files: await Promise.all(trashed.map((f) => wireOf(ctx, f, shared))),
        links: await linkWires(ctx, await allLinks(db, userId, "trash"), previewsOn),
        folders: await childFolders(db, userId, null, "trash", ctx.now),
      },
      quota,
      limits: limitsWire(ctx.config.library),
      prefs: await prefsOf(db, userId),
      switches,
      account: { state: "active", admin: ctx.member.admin },
    });
  };

  const preview: Handler = async (ctx, match) => {
    const parsed = await readJson(ctx.request, previewBody);
    if (!parsed.ok) return parsed.response;
    const { userId, sessionPublicId } = ctx.member;
    const key = ctx.config.secrets.fileTokenKey;
    const base = fileBase(ctx.config);
    if (!key || !base || (await deps.switches(ctx.env)).previews !== "on") return fail("service_busy");
    const db = libDbOf(ctx.env.DB);
    const row = await fileRow(db, userId, fileId(match));
    if (!row || row.trashedAt !== null) return fail("not_found");
    if (row.disabled) return fail("file_disabled");
    const pinned = { publicId: sessionPublicId, now: ctx.now };
    if (!(await servable(db, userId, [{ id: row.id, version: row.version }], pinned)).has(row.id)) {
      return fail("not_found");
    }
    const claims = { f: row.id, v: row.version, a: parsed.value.asset, s: sessionPublicId };
    const { token, exp } = await mintPreview(key, claims, ctx.now);
    await markOpened(db, userId, row.id, ctx.now);
    return json({ base: `${base}/p/${token}`, exp });
  };

  /** The user's live screens: what the account page shows beside each Sign Out. Nothing internal leaves. */
  const screens: Handler = async (ctx) => {
    const rows = await userLibraryStub(ctx.env, ctx.member.userId).listScreens();
    return json({
      screens: rows.map((r) => ({
        sessionId: r.sessionId,
        label: r.label,
        fileIds: r.fileIds,
        startedAt: r.startedAt,
      })),
    });
  };

  const socket: Handler = async (ctx) => {
    if (ctx.request.headers.get("Upgrade")?.toLowerCase() !== "websocket") return fail("bad_request");
    const headers = new Headers({
      Upgrade: "websocket",
      "X-Session-Public": ctx.member.sessionPublicId,
    });
    return userLibraryStub(ctx.env, ctx.member.userId).fetch(new Request(ctx.request.url, { headers }));
  };

  return [
    route(["GET"], "/api/library/ws", "api", member(socket, "upgrade")),
    route(["GET"], "/api/library", "api", member(list, "read")),
    route(["GET"], "/api/library/tree", "api", member(tree, "read")),
    route(["POST"], "/api/library/:id/preview", "api", member(preview, "write")),
    route(["GET"], "/api/me/screens", "api", member(screens, "read")),
  ];
}

export const libraryRoutes: readonly Route[] = [
  ...makeReadRoutes(defaultDeps),
  ...makeWriteRoutes(defaultDeps),
  ...linkRoutes,
  makeExportRoute({ ...defaultDeps, take: takeExport }),
];
