// Library read routes (/api/library/*, seam: library): the whole tree, a preview token and the live screens. Every route needs a member (label C), spends RL_LIBRARY keyed by the user, and answers `no-store`. The user id
// comes from the session and nowhere else (LIB-01): a foreign file id gets the same 404 as an unknown one. The writes are
// routes/library-write.ts; the composition of all of them is `libraryRoutes` below.
import { libraryPreviewBody } from "../../shared/contract/requests-library.ts";
import type { Env } from "../env.ts";
import { fail, json, readJson, revalidated } from "../http.ts";
import { folderTree } from "../library/folders.ts";
import { allLinks } from "../library/link-store.ts";
import { modulesOpen } from "../library/modules.ts";
import { listed } from "../library/place.ts";
import { prefsOf } from "../library/prefs.ts";
import { mintPreview } from "../library/preview.ts";
import { limitsWire } from "../library/response.ts";
import { allFiles, among, fileRow, libDbOf, markOpened, overview, servable } from "../library/store.ts";
import { trashFolders } from "../library/trash.ts";
import { publicSources } from "../public/items.ts";
import { pagesFor } from "../public/site.ts";
import { type Route, route } from "../router.ts";
import { readSettings } from "../settings.ts";
import { capOverridesOf, resolveCaps } from "../spend/caps.ts";
import { spendWithSettings } from "../spend/guard.ts";
import { effectiveAll } from "../spend/switches.ts";
import { userLibraryStub } from "../stubs.ts";
import { makeExportRoute } from "./library-export.ts";
import { defaultDeps, fileBase, type Handler, type LibraryDeps, memberFront, switchesIn } from "./library-front.ts";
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
    const [files, trashed, settings, held, folders, links, trashedLinks, trashedFolders, prefs, pages] =
      await Promise.all([
        allFiles(db, userId, "files"),
        allFiles(db, userId, "trash"),
        readSettings(ctx.env),
        overview(db, userId, ctx.config.library.quotaBytes),
        folderTree(db, userId),
        allLinks(db, userId, "files"),
        allLinks(db, userId, "trash"),
        trashFolders(db, userId, ctx.now),
        prefsOf(db, userId),
        pagesFor(ctx.env, userId).then((site) => site && publicSources(db, userId, site)),
      ]);
    const marked = <T extends { id: string }>(rows: T[]) =>
      rows.map((r) => (pages?.has(r.id) ? { ...r, public: true } : r));
    const vars = ctx.env as unknown as Record<string, unknown>;
    const set = effectiveAll(vars, settings);
    const switches = switchesIn(set);
    const shared = await sharedOf(ctx, files, switches);
    const previewsOn = switches.previews === "on";
    const modules = await modulesOpen(set.modules, () => ctx.member.admin);
    const crowd = modules && set.crowd === "on";
    return revalidated(ctx.request, {
      folders,
      files: marked(await Promise.all(files.map((f) => wireOf(ctx, f, shared)))),
      links: marked(await linkWires(ctx, links, previewsOn)),
      trash: {
        // A file or link a trashed folder took is part of that folder's row.
        count: trashed.length + trashedLinks.length + trashedFolders.length,
        bytes: held.trashBytes,
        files: await Promise.all(trashed.map((f) => wireOf(ctx, f, shared))),
        links: await linkWires(ctx, trashedLinks, previewsOn),
        folders: trashedFolders,
      },
      quota: held.quota,
      limits: limitsWire(ctx.config.library, resolveCaps(vars, capOverridesOf(settings)).upload_user_day),
      prefs,
      // Absent while they are off.
      switches: {
        ...switches,
        ...(pages && { public: "on" }),
        ...(modules && { modules: "on" }),
        ...(crowd && { crowd: "on" }),
      },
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
    const { userId } = ctx.member;
    const rows = await userLibraryStub(ctx.env, userId).listScreens();
    // A screen is named by the first of its files the library still holds. No D1 read while no screen is live.
    const held = await among<{ id: string; name: string }>(
      libDbOf(ctx.env.DB),
      userId,
      [...new Set(rows.flatMap((r) => r.fileIds))],
      `SELECT id, name FROM library_file WHERE user_id = ?1 AND status != 'purged' AND trashed_at IS NULL AND ${listed()}`,
    );
    const names = new Map(held.map((f) => [f.id, f.name]));
    return json({
      screens: rows.map((r) => ({
        sessionId: r.sessionId,
        label: r.label,
        fileIds: r.fileIds,
        name: r.fileIds.map((id) => names.get(id)).find((n) => n !== undefined),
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
