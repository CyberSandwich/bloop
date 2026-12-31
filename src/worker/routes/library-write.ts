// Library write routes (/api/library/*, seam: library): rename, trash, restore, retry, Delete Now, folders, move,
// copy, preferences and ending a screen. Every write is an absolute state, so a doubled request
// lands the same result. The reads are routes/library.ts.

import { PREFS_BYTES } from "../../../public/js/shared/prefs.js";
import {
  libraryCopyBody,
  libraryDeleteBody,
  libraryFolderBody,
  libraryMoveBody,
  libraryNameBody,
  libraryPrefsBody,
  libraryRestoreBody,
  libraryTrashBody,
  WITHIN_MAX,
} from "../../shared/contract/requests-library.ts";
import { cancelTrashed } from "../convert/cancel.ts";
import { convertDepsFor } from "../convert/deps.ts";
import { startConversion } from "../convert/start.ts";
import { errorName } from "../cron.ts";
import { fail, json, readJson } from "../http.ts";
import { type CopyAnswer, copyItems } from "../library/copy.ts";
import { createFolder, renameFolder } from "../library/folders.ts";
import { moveItems } from "../library/move.ts";
import { savePrefs } from "../library/prefs.ts";
import { among, fileRow, libDbOf, makeDue, makeLinksDue, rename } from "../library/store.ts";
import { dueItems, makeFoldersDue, restoreItems, trashItems } from "../library/trash.ts";
import { type Route, route } from "../router.ts";
import { refusal, shared } from "../spend/client.ts";
import { spendWithSettings } from "../spend/guard.ts";
import { userLibraryStub } from "../stubs.ts";
import { convertWhenReady } from "../uploads/convert-ready.ts";
import {
  batchAnswer,
  type Ctx,
  empty,
  type Handler,
  type LibraryDeps,
  memberFront,
  once,
  placeFor,
  tellRename,
} from "./library-front.ts";
import { wireOfWith } from "./library-wire.ts";

/** A bulk body holds more ids than the default cap takes (25 characters each). */
const ITEMS_BODY_BYTES = 16 * 1024;
/** An Undo's trash also carries its `within`, each id 25 characters and a comma. */
const WITHIN_BODY_BYTES = WITHIN_MAX * 28;

export function makeWriteRoutes(deps: LibraryDeps): readonly Route[] {
  const member = memberFront(deps);
  const wireOf = wireOfWith(deps);
  const fileId = (match: URLPatternResult) => match.pathname.groups.id ?? "";

  /** A trash stops the conversions on what it took. The row already refuses their writes, so a failure here is only logged. */
  const stopTrashed = (ctx: Ctx): Promise<void> =>
    cancelTrashed(convertDepsFor(ctx.env), ctx.member.userId).catch((e) =>
      console.error(JSON.stringify({ evt: "convert_cancel_failed", reason: "trash", error: errorName(e) })),
    );

  const putPrefs: Handler = async (ctx) => {
    const parsed = await readJson(ctx.request, libraryPrefsBody, PREFS_BYTES);
    if (!parsed.ok) return parsed.response;
    const saved = await savePrefs(libDbOf(ctx.env.DB), ctx.member.userId, parsed.value, ctx.now);
    return saved ? json({ prefs: saved }) : fail("bad_request");
  };

  const patch: Handler = async (ctx, match) => {
    const parsed = await readJson(ctx.request, libraryNameBody);
    if (!parsed.ok) return parsed.response;
    const { userId } = ctx.member;
    const db = libDbOf(ctx.env.DB);
    const id = fileId(match);
    const changed = await rename(db, userId, id, parsed.value.name, ctx.now);
    if (changed !== "ok") return fail(changed);
    tellRename(ctx, id);
    const row = await fileRow(db, userId, id);
    return row ? json(await wireOf(ctx, row)) : fail("not_found");
  };

  /**
   * Try Again on a failed conversion: the same start every caller uses, so its switches, queue caps, attempt limit and
   * the user's per-day take all apply and nothing here meters on its own. A row that is already preparing answers 202
   * with itself, a ready one 200. `exists` on a row still failed: no run may start.
   */
  const retry: Handler = async (ctx, match) => {
    const parsed = await readJson(ctx.request, empty);
    if (!parsed.ok) return parsed.response;
    const { userId } = ctx.member;
    const db = libDbOf(ctx.env.DB);
    const row = await fileRow(db, userId, fileId(match));
    if (!row || row.trashedAt !== null) return fail("not_found");
    if (row.disabled) return fail("file_disabled");
    // A card gone stale (the sweep took the file again since the page read it): the person asked for it to run, and it
    // will, or has. Nothing starts and no unit is taken.
    const under = async (now: typeof row) => {
      if (now.derived.state === "preparing") return json(await wireOf(ctx, now), 202);
      return now.derived.state === "ready" ? json(await wireOf(ctx, now)) : null;
    };
    if (row.derived.state !== "failed") return (await under(row)) ?? fail("bad_request");
    const started = await startConversion(convertDepsFor(ctx.env), {
      ownerKind: "library",
      fileId: row.id,
      version: row.version,
      profile: "full",
      scope: userId,
      target: { kind: "library", userId },
      retry: true,
    });
    if (started.state === "exists") {
      const now = await fileRow(db, userId, row.id);
      return (now && (await under(now))) ?? fail("bad_request");
    }
    if (started.state === "skipped") {
      if (started.code === "gone") return fail("not_found");
      if (started.code === "daily_limit" || started.code === "crash_limit")
        return fail("rate_limited", undefined, started.retryAfterSeconds);
      return fail("convert_unavailable", undefined, started.retryAfterSeconds);
    }
    const again = await fileRow(db, userId, row.id);
    return again ? json(await wireOf(ctx, again), 202) : fail("not_found");
  };

  const deleteNow: Handler = async (ctx) => {
    const parsed = await readJson(ctx.request, libraryDeleteBody, ITEMS_BODY_BYTES);
    if (!parsed.ok) return parsed.response;
    const { userId } = ctx.member;
    const db = libDbOf(ctx.env.DB);
    const body = parsed.value;
    return once(ctx, "delete", parsed.text, async () => {
      // A retry finds its files already due and may still need the purge started, so the kick never depends on it.
      const kick = () => userLibraryStub(ctx.env, userId).kickPurge(userId);
      if ("all" in body) {
        const due =
          (await makeDue(db, userId, "all", ctx.now)) +
          (await makeFoldersDue(db, userId, "all", ctx.now)) +
          (await makeLinksDue(db, userId, "all", ctx.now));
        await kick();
        return json({ due }, 202);
      }
      const { due, ...batch } = await dueItems(
        db,
        userId,
        { files: body.ids, folders: body.folders, links: body.links },
        ctx.now,
      );
      await kick();
      return batchAnswer(batch, { due }, 202);
    });
  };

  const newFolder: Handler = async (ctx) => {
    const parsed = await readJson(ctx.request, libraryFolderBody);
    if (!parsed.ok) return parsed.response;
    const { folderDepth: depth, maxFolders: max } = ctx.config.library;
    const { name, parentId } = parsed.value;
    const place = await placeFor(ctx, parentId, parsed.value.space);
    if (!place) return fail("not_found");
    return once(ctx, "folder", parsed.text, async () => {
      const folder = { name, parentId, space: place.space };
      const made = await createFolder(libDbOf(ctx.env.DB), ctx.member.userId, folder, ctx.now, { depth, max });
      return made.change === "ok" ? json({ id: made.id }, 201) : fail(made.change);
    });
  };

  const patchFolder: Handler = async (ctx, match) => {
    const parsed = await readJson(ctx.request, libraryNameBody);
    if (!parsed.ok) return parsed.response;
    const db = libDbOf(ctx.env.DB);
    const changed = await renameFolder(db, ctx.member.userId, fileId(match), parsed.value.name, ctx.now);
    return changed === "ok" ? json({}) : fail(changed);
  };

  /**
   * The names of the screens that still show a file this request trashed, itself or inside a folder: its files carry
   * this request's `trashed_at`. No D1 read while no screen is live.
   */
  const screensLeft = async (ctx: Ctx): Promise<string[]> => {
    const { userId } = ctx.member;
    const screens = await userLibraryStub(ctx.env, userId).listScreens();
    const gone = await among<{ id: string }>(
      libDbOf(ctx.env.DB),
      userId,
      [...new Set(screens.flatMap((s) => s.fileIds))],
      `SELECT id FROM library_file WHERE user_id = ?1 AND trashed_at = ${Math.trunc(ctx.now)}`,
    );
    const ids = new Set(gone.map((f) => f.id));
    return screens.filter((s) => s.fileIds.some((id) => ids.has(id))).map((s) => s.label);
  };

  const move: Handler = async (ctx) => {
    const parsed = await readJson(ctx.request, libraryMoveBody, ITEMS_BODY_BYTES);
    if (!parsed.ok) return parsed.response;
    const { folderDepth: depth, trashDays } = ctx.config.library;
    if (!(await placeFor(ctx, parsed.value.to, parsed.value.space))) return fail("not_found");
    return once(ctx, "move", parsed.text, async () => {
      const { onClash } = parsed.value;
      const moved = await moveItems(
        libDbOf(ctx.env.DB),
        ctx.member.userId,
        parsed.value,
        ctx.now,
        { depth, trashDays },
        onClash,
      );
      // A Replace trashed what it replaced, which stops their conversions as any trash does.
      if (onClash !== "replace" || moved.done.length === 0) return batchAnswer(moved);
      await stopTrashed(ctx);
      return batchAnswer(moved, { leftScreens: await screensLeft(ctx) });
    });
  };

  /** Many files and folders into the trash in one call: the select bar's Trash and an Undo's (`within`: LIB-12). */
  const manyToTrash: Handler = async (ctx) => {
    const parsed = await readJson(ctx.request, libraryTrashBody, ITEMS_BODY_BYTES + WITHIN_BODY_BYTES);
    if (!parsed.ok) return parsed.response;
    const db = libDbOf(ctx.env.DB);
    return once(ctx, "trash", parsed.text, async () => {
      const moved = await trashItems(db, ctx.member.userId, parsed.value, ctx.now, ctx.config.library.trashDays);
      if (moved.done.length === 0) return batchAnswer(moved);
      await stopTrashed(ctx);
      return batchAnswer(moved, { leftScreens: await screensLeft(ctx) });
    });
  };

  /** Many files and folders out of the trash; `within` names what came back under the folders, unless that is more than an Undo may send. */
  const manyFromTrash: Handler = async (ctx) => {
    const parsed = await readJson(ctx.request, libraryRestoreBody, ITEMS_BODY_BYTES);
    if (!parsed.ok) return parsed.response;
    const db = libDbOf(ctx.env.DB);
    return once(ctx, "restore", parsed.text, async () => {
      const { within, ...batch } = await restoreItems(db, ctx.member.userId, parsed.value, ctx.now);
      return batchAnswer(batch, within.length <= WITHIN_MAX ? { within } : {});
    });
  };

  /** Copies of many files, links and folders into a folder (Paste, a drag onto Your Page): `copies` names each new id beside the id it came from. */
  const copy: Handler = async (ctx) => {
    const parsed = await readJson(ctx.request, libraryCopyBody, ITEMS_BODY_BYTES);
    if (!parsed.ok) return parsed.response;
    const { userId } = ctx.member;
    const { library } = ctx.config;
    const place = await placeFor(ctx, parsed.value.to, parsed.value.space);
    if (!place) return fail("not_found");
    return once(ctx, "copy", parsed.text, async () => {
      const db = libDbOf(ctx.env.DB);
      const meter = shared(await spendWithSettings(ctx.env), userId);
      const copied: CopyAnswer = await copyItems(
        {
          env: ctx.env,
          db,
          userId,
          now: ctx.now,
          limits: library,
          // A file's copy is one read (class B) and one write (class A) of R2.
          spend: async () => {
            const taken = [await meter.charge("B", 1), await meter.charge("A", 1)].find((t) => !t.ok);
            return taken ? refusal(taken).code : null;
          },
          ready: (file) => convertWhenReady(ctx.env, ctx.execution)({ ...file, userId, version: 1 }),
        },
        { ...parsed.value, space: place.space },
      );
      // As Restore: more than an Undo may send answers no `within`, so it offers no Undo.
      const { within, ...batch } = copied;
      return batchAnswer(batch, within.length <= WITHIN_MAX ? { within } : {}, 201);
    });
  };

  /** Ends one live screen. Absolute: a screen that is already gone answers `ended: 0`, so a doubled request lands alike. */
  const endScreen: Handler = async (ctx, match) => {
    const parsed = await readJson(ctx.request, empty);
    if (!parsed.ok) return parsed.response;
    const { userId } = ctx.member;
    const ended = await userLibraryStub(ctx.env, userId).endScreens(userId, {
      sessionId: match.pathname.groups.sessionId ?? "",
    });
    return json({ ended });
  };

  return [
    route(["PUT"], "/api/me/prefs", "api", member(putPrefs, "write")),
    route(["POST"], "/api/library/trash/delete", "api", member(deleteNow, "write")),
    route(["POST"], "/api/library/folders", "api", member(newFolder, "write")),
    route(["PATCH"], "/api/library/folders/:id", "api", member(patchFolder, "write")),
    route(["POST"], "/api/library/move", "api", member(move, "write")),
    route(["POST"], "/api/library/copy", "api", member(copy, "write")),
    route(["POST"], "/api/library/trash", "api", member(manyToTrash, "write")),
    route(["POST"], "/api/library/restore", "api", member(manyFromTrash, "write")),
    route(["PATCH"], "/api/library/:id", "api", member(patch, "write")),
    route(["POST"], "/api/library/:id/retry", "api", member(retry, "write")),
    route(["DELETE"], "/api/me/screens/:sessionId", "api", member(endScreen, "act")),
  ];
}
