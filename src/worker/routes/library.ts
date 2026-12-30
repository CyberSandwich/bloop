// Library read routes (/api/library/*, seam: library): the whole tree, a preview token and the live screens. Every route needs a member (label C), spends RL_LIBRARY keyed by the user, and answers `no-store`. The user id
// comes from the session and nowhere else (LIB-01): a foreign file id gets the same 404 as an unknown one. The writes are
// routes/library-write.ts; the composition of all of them is `libraryRoutes` below.
import { libraryPreviewBody } from "../../shared/contract/requests-library.ts";
import type { Env } from "../env.ts";
import { fail, json, readJson, revalidated } from "../http.ts";
import { folderTree, trashFolders } from "../library/folders.ts";
import { allLinks } from "../library/link-store.ts";
import { prefsOf } from "../library/prefs.ts";
import { mintPreview } from "../library/preview.ts";
import { limitsWire } from "../library/response.ts";
import { allFiles, fileRow, libDbOf, markOpened, overview, servable } from "../library/store.ts";
import { openSetup } from "../public/site.ts";
import { type Route, route } from "../router.ts";
import { spendWithSettings } from "../spend/guard.ts";
import { userLibraryStub } from "../stubs.ts";
import { makeExportRoute } from "./library-export.ts";
import { defaultDeps, fileBase, type Handler, type LibraryDeps, memberFront } from "./library-front.ts";
import { linkRoutes, linkWires } from "./library-links.ts";
import { sharedOf, wireOfWith } from "./library-wire.ts";
import { makeWriteRoutes } from "./library-write.ts";

/** One export start against the account's day: false when the cap is spent or the guard is unreachable. */
async function takeExport(env: Env, userId: string): Promise<boolean> {
  return (await (await spendWithSettings(env)).take("export_user", 1, userId)).ok;
}

function makeReadRoutes(deps: LibraryDeps): readonly Route[] {
  const member = memberFront(deps);
  const wireOf = wireOfWith(deps);
  const fileId = (match: URLPatternResult) => match.pathname.groups.id ?? "";

  /**
   * The whole library in one answer: every live folder and file, the trash (its own rows and top folders), the quota,
   * the limits and the account's preferences. The file manager sorts, searches and groups it in the page.
   */
  const tree: Handler = async (ctx) => {
    const { userId } = ctx.member;
    const db = libDbOf(ctx.env.DB);
    // No read here needs another, so they go together.
    const [files, trashed, switches, { quota, trash }, folders, links, trashedLinks, trashedFolders, prefs, pages] =
      await Promise.all([
        allFiles(db, userId, "files"),
        allFiles(db, userId, "trash"),
        deps.switches(ctx.env),
        overview(db, userId, ctx.config.library.quotaBytes),
        folderTree(db, userId),
        allLinks(db, userId, "files"),
        allLinks(db, userId, "trash"),
        trashFolders(db, userId, ctx.now),
        prefsOf(db, userId),
        openSetup(ctx.env),
      ]);
    const shared = await sharedOf(ctx, files, switches);
    const previewsOn = switches.previews === "on";
    return revalidated(ctx.request, {
      folders,
      files: await Promise.all(files.map((f) => wireOf(ctx, f, shared))),
      links: await linkWires(ctx, links, previewsOn),
      trash: {
        ...trash,
        files: await Promise.all(trashed.map((f) => wireOf(ctx, f, shared))),
        links: await linkWires(ctx, trashedLinks, previewsOn),
        folders: trashedFolders,
      },
      quota,
      limits: limitsWire(ctx.config.library),
      prefs,
      // Absent while public pages are off.
      switches: { ...switches, ...(pages && { public: "on" }) },
      account: { state: "active", admin: ctx.member.admin },
    });
  };

  const preview: Handler = async (ctx, match) => {
    const parsed = await readJson(ctx.request, libraryPreviewBody);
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

  return [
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
