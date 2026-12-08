// Library write routes (/api/library/*, seam: library): rename and select, trash, restore, retry, Delete Now, folders, move,
// copy, the Sample Deck, preferences, Up Next and ending a screen. Every write is an absolute state, so a doubled request
// lands the same result. The reads are routes/library.ts.
import { z } from "zod";
import { isPrefs } from "../../../public/js/shared/prefs.js";
import { cancelTrashed } from "../convert/cancel.ts";
import { convertDepsFor } from "../convert/deps.ts";
import { startConversion } from "../convert/start.ts";
import { fail, json, readJson } from "../http.ts";
import { idemError, idempotency } from "../idem.ts";
import { newRef } from "../ids.ts";
import { type CopyAnswer, copyItems } from "../library/copy.ts";
import {
  type Batch,
  CLASHES,
  createFolder,
  dueItems,
  folderTree,
  makeFoldersDue,
  moveItems,
  renameFolder,
  restoreItems,
  trashItems,
} from "../library/folders.ts";
import { makeLinksDue } from "../library/link-store.ts";
import { type Prefs, savePrefs } from "../library/prefs.ts";
import { addSample } from "../library/sample.ts";
import {
  fileRow,
  libDbOf,
  makeDue,
  rename,
  restore,
  setSelected,
  setUpNext,
  trash,
  UP_NEXT_MAX,
} from "../library/store.ts";
import { type Route, route } from "../router.ts";
import { readSettings } from "../settings.ts";
import { capOverridesOf } from "../spend/caps.ts";
import { refusal } from "../spend/client.ts";
import { spendFor } from "../spend/guard.ts";
import { userLibraryStub } from "../stubs.ts";
import { convertWhenReady } from "../uploads/convert-ready.ts";
import { type Ctx, empty, type Handler, ID, type LibraryDeps, memberFront, once } from "./library-front.ts";
import { wireOfWith } from "./library-wire.ts";

/**
 * One request is one bulk action, applied in one batch or not at all. Folders are capped at one D1 statement's binds (each
 * costs several statements and a recursive walk), files at what a batch of single-row statements keeps well under D1's
 * 1000 queries a request. The body cap is raised to fit the ids (25 characters each).
 */
const FOLDERS_MAX = 90;
const FILES_MAX = 400;
const LINKS_MAX = 60;
const ITEMS_BODY_BYTES = 16 * 1024;
/**
 * The ids an Undo's write put inside the folders its trash takes whole (LIB-12), each 25 characters and a comma. A Restore
 * of more answers no `within`, so it offers no Undo.
 */
const WITHIN_MAX = 1000;
const WITHIN_BODY_BYTES = WITHIN_MAX * 28;
const items = {
  files: z.array(ID).max(FILES_MAX).default([]),
  folders: z.array(ID).max(FOLDERS_MAX).default([]),
  links: z.array(ID).max(LINKS_MAX).default([]),
};
const itemsBody = z.strictObject(items).refine((b) => b.files.length + b.folders.length + b.links.length > 0);
const trashBody = z
  .strictObject({ ...items, within: z.array(ID).max(WITHIN_MAX).optional() })
  .refine((b) => b.files.length + b.folders.length + b.links.length > 0);
const moveBody = z.strictObject({ ...items, to: ID.nullable(), onClash: z.enum(CLASHES).default("keep_both") });
/** A link is not copied on its own (its address is the whole of it; a second one is an Add Link); a folder's links come with it. */
const copyBody = z
  .strictObject({ files: items.files, folders: items.folders, to: ID.nullable() })
  .refine((b) => b.files.length + b.folders.length > 0);
const folderBody = z.strictObject({ name: z.string().max(400), parentId: ID.nullable().default(null) });
const folderRename = z.strictObject({ name: z.string().max(400) });
const patchBody = z.union([z.strictObject({ name: z.string().max(400) }), z.strictObject({ selected: z.boolean() })]);
const upNextBody = z.strictObject({ ids: z.array(ID).max(UP_NEXT_MAX) });
/** Files and folders take the other batch routes' caps; links stay at the 30 the page sends (writes.js DELETE_CAPS). The full set fits ITEMS_BODY_BYTES. */
const LINKS_DELETE_MAX = 30;
const deleteBody = z.union([
  z
    .strictObject({
      ids: z.array(ID).max(FILES_MAX).default([]),
      folders: z.array(ID).max(FOLDERS_MAX).default([]),
      links: z.array(ID).max(LINKS_DELETE_MAX).default([]),
    })
    .refine((b) => b.ids.length + b.folders.length + b.links.length > 0),
  z.strictObject({ all: z.literal(true) }),
]);
const prefsBody = z.custom<Prefs>(isPrefs);

export function makeWriteRoutes(deps: LibraryDeps): readonly Route[] {
  const member = memberFront(deps);
  const wireOf = wireOfWith(deps);
  const fileId = (match: URLPatternResult) => match.pathname.groups.id ?? "";

  /** A trash stops the conversions on what it took. The row already refuses their writes, so a failure here is only logged. */
  const stopTrashed = (ctx: Ctx): Promise<void> =>
    cancelTrashed(convertDepsFor(ctx.env), ctx.member.userId).catch((e) =>
      console.error(
        JSON.stringify({
          evt: "convert_cancel_failed",
          reason: "trash",
          error: e instanceof Error ? e.message : "unknown",
        }),
      ),
    );

  const putPrefs: Handler = async (ctx) => {
    const parsed = await readJson(ctx.request, prefsBody);
    if (!parsed.ok) return parsed.response;
    const saved = await savePrefs(libDbOf(ctx.env.DB), ctx.member.userId, parsed.value, ctx.now);
    return saved ? json({ prefs: saved }) : fail("bad_request");
  };

  /** The Sample Deck, once per Idempotency-Key: a replay answers the row the first request made. */
  const sample: Handler = async (ctx) => {
    const parsed = await readJson(ctx.request, empty);
    if (!parsed.ok) return parsed.response;
    const { userId } = ctx.member;
    if ((await deps.switches(ctx.env)).uploads !== "on") return fail("service_busy");
    const stub = userLibraryStub(ctx.env, userId);
    const db = libDbOf(ctx.env.DB);
    const idem = await idempotency<string>(
      ctx.request,
      "{}",
      userId,
      {
        find: async (_owner, keyHash) => {
          const hit = await stub.idemGet(`sample:${keyHash}`);
          return hit ? { bodyHash: hit.bodyHash, stored: hit.answer } : null;
        },
      },
      ctx.now,
    );
    if (idem.kind === "bad" || idem.kind === "conflict") return fail(idemError(idem));
    if (idem.kind === "replay") {
      const again = await fileRow(db, userId, idem.stored);
      return again ? json(await wireOf(ctx, again)) : fail("not_found");
    }
    // Loaded here, not at the top: the deck is a bundler data module that the unit runner's route walk cannot import.
    const { sampleDeck } = await import("../library/sample-deck.ts");
    const added = await addSample(ctx.env, userId, sampleDeck(), ctx.config.library, newRef(), ctx.now);
    if (!added.ok) return fail(added.error);
    await convertWhenReady(ctx.env, ctx.execution)({ id: added.id, userId, version: 1, ext: "pptx" });
    if (idem.kind === "fresh") await stub.idemPut(`sample:${idem.keyHash}`, idem.bodyHash, added.id);
    const row = await fileRow(db, userId, added.id);
    return row ? json(await wireOf(ctx, row), 201) : fail("internal");
  };

  const patch: Handler = async (ctx, match) => {
    const parsed = await readJson(ctx.request, patchBody);
    if (!parsed.ok) return parsed.response;
    const { userId } = ctx.member;
    const db = libDbOf(ctx.env.DB);
    const id = fileId(match);
    const changed =
      "name" in parsed.value
        ? await rename(db, userId, id, parsed.value.name)
        : await setSelected(db, userId, id, parsed.value.selected, ctx.now);
    if (changed !== "ok") return fail(changed);
    const row = await fileRow(db, userId, id);
    return row ? json(await wireOf(ctx, row)) : fail("not_found");
  };

  const putUpNext: Handler = async (ctx) => {
    const parsed = await readJson(ctx.request, upNextBody);
    if (!parsed.ok) return parsed.response;
    return json({
      upNext: await setUpNext(libDbOf(ctx.env.DB), ctx.member.userId, parsed.value.ids, ctx.now),
    });
  };

  const moveToTrash: Handler = async (ctx, match) => {
    const parsed = await readJson(ctx.request, empty);
    if (!parsed.ok) return parsed.response;
    const { userId } = ctx.member;
    const db = libDbOf(ctx.env.DB);
    const id = fileId(match);
    const changed = await trash(db, userId, id, ctx.now, ctx.config.library.trashDays);
    if (changed !== "ok") return fail(changed);
    await stopTrashed(ctx);
    const row = await fileRow(db, userId, id);
    if (!row) return fail("not_found");
    const screens = await userLibraryStub(ctx.env, userId).listScreens();
    const leftScreens = screens.filter((s) => s.fileIds.includes(id)).map((s) => s.label);
    return json({ file: await wireOf(ctx, row), leftScreens });
  };

  const restoreFile: Handler = async (ctx, match) => {
    const parsed = await readJson(ctx.request, empty);
    if (!parsed.ok) return parsed.response;
    const { userId } = ctx.member;
    const db = libDbOf(ctx.env.DB);
    const id = fileId(match);
    const changed = await restore(db, userId, id, ctx.now);
    if (changed !== "ok") return fail(changed);
    const row = await fileRow(db, userId, id);
    return row ? json(await wireOf(ctx, row)) : fail("not_found");
  };

  /**
   * Try Again on a failed conversion: the same start every caller uses, so its switches, queue caps, attempt limit and
   * the user's per-day take all apply and nothing here meters on its own. `exists`: no run may start (out of attempts).
   */
  const retry: Handler = async (ctx, match) => {
    const parsed = await readJson(ctx.request, empty);
    if (!parsed.ok) return parsed.response;
    const { userId } = ctx.member;
    const db = libDbOf(ctx.env.DB);
    const row = await fileRow(db, userId, fileId(match));
    if (!row || row.trashedAt !== null) return fail("not_found");
    if (row.disabled) return fail("file_disabled");
    if (row.derived.state !== "failed") return fail("bad_request");
    const started = await startConversion(convertDepsFor(ctx.env), {
      ownerKind: "library",
      fileId: row.id,
      version: row.version,
      profile: "full",
      scope: userId,
      target: { kind: "library", userId },
      retry: true,
    });
    if (started.state === "exists") return fail("bad_request");
    if (started.state === "skipped") {
      if (started.code === "gone") return fail("not_found");
      if (started.code === "daily_limit") return fail("rate_limited", undefined, started.retryAfterSeconds);
      return fail("convert_unavailable", undefined, started.retryAfterSeconds);
    }
    const again = await fileRow(db, userId, row.id);
    return again ? json(await wireOf(ctx, again), 202) : fail("not_found");
  };

  /**
   * A call over many ids answers each one: `{done, refused: [{id, code}]}`. Some landed: 200 (or `ok`). None did: the
   * first refusal's status and `code`, so a client that reads only the status still sees a refusal.
   */
  const batchAnswer = (b: Batch, extra: object = {}, ok = 200): Response => {
    const first = b.refused[0];
    const status = b.done.length === 0 && first ? fail(first.code).status : ok;
    return json({ ...(status === ok ? {} : { code: first?.code }), ...b, ...extra }, status);
  };

  const deleteNow: Handler = async (ctx) => {
    const parsed = await readJson(ctx.request, deleteBody, ITEMS_BODY_BYTES);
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

  const folderList: Handler = async (ctx) =>
    json({ folders: await folderTree(libDbOf(ctx.env.DB), ctx.member.userId) });

  const newFolder: Handler = async (ctx) => {
    const parsed = await readJson(ctx.request, folderBody);
    if (!parsed.ok) return parsed.response;
    const { folderDepth: depth, maxFolders: max } = ctx.config.library;
    const made = await createFolder(
      libDbOf(ctx.env.DB),
      ctx.member.userId,
      parsed.value.name,
      parsed.value.parentId,
      ctx.now,
      { depth, max },
    );
    return made.change === "ok" ? json({ id: made.id }, 201) : fail(made.change);
  };

  const patchFolder: Handler = async (ctx, match) => {
    const parsed = await readJson(ctx.request, folderRename);
    if (!parsed.ok) return parsed.response;
    const changed = await renameFolder(libDbOf(ctx.env.DB), ctx.member.userId, fileId(match), parsed.value.name);
    return changed === "ok" ? json({}) : fail(changed);
  };

  const move: Handler = async (ctx) => {
    const parsed = await readJson(ctx.request, moveBody, ITEMS_BODY_BYTES);
    if (!parsed.ok) return parsed.response;
    const { folderDepth: depth, trashDays } = ctx.config.library;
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
      if (onClash === "replace" && moved.done.length > 0) await stopTrashed(ctx);
      return batchAnswer(moved);
    });
  };

  /** Many files and folders into the trash in one call: the select bar's Trash and an Undo's (`within`: LIB-12). */
  const manyToTrash: Handler = async (ctx) => {
    const parsed = await readJson(ctx.request, trashBody, ITEMS_BODY_BYTES + WITHIN_BODY_BYTES);
    if (!parsed.ok) return parsed.response;
    const db = libDbOf(ctx.env.DB);
    return once(ctx, "trash", parsed.text, async () => {
      const moved = await trashItems(db, ctx.member.userId, parsed.value, ctx.now, ctx.config.library.trashDays);
      if (moved.done.length > 0) await stopTrashed(ctx);
      return batchAnswer(moved);
    });
  };

  /** Many files and folders out of the trash; `within` names what came back under the folders, unless that is more than an Undo may send. */
  const manyFromTrash: Handler = async (ctx) => {
    const parsed = await readJson(ctx.request, itemsBody, ITEMS_BODY_BYTES);
    if (!parsed.ok) return parsed.response;
    const db = libDbOf(ctx.env.DB);
    return once(ctx, "restore", parsed.text, async () => {
      const { within, ...batch } = await restoreItems(db, ctx.member.userId, parsed.value, ctx.now);
      return batchAnswer(batch, within.length <= WITHIN_MAX ? { within } : {});
    });
  };

  /** Copies of many files and folders into a folder (Paste): `copies` names each new id beside the id it came from. */
  const copy: Handler = async (ctx) => {
    const parsed = await readJson(ctx.request, copyBody, ITEMS_BODY_BYTES);
    if (!parsed.ok) return parsed.response;
    const { userId } = ctx.member;
    const { library } = ctx.config;
    return once(ctx, "copy", parsed.text, async () => {
      const db = libDbOf(ctx.env.DB);
      const caps = capOverridesOf(await readSettings(ctx.env));
      const meter = spendFor(ctx.env, () => caps);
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
        parsed.value,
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
    route(["PUT"], "/api/library/up-next", "api", member(putUpNext, "write")),
    route(["POST"], "/api/library/trash/delete", "api", member(deleteNow, "write")),
    route(["POST"], "/api/library/sample", "api", member(sample, "write")),
    route(["GET"], "/api/library/folders", "api", member(folderList, "read")),
    route(["POST"], "/api/library/folders", "api", member(newFolder, "write")),
    route(["PATCH"], "/api/library/folders/:id", "api", member(patchFolder, "write")),
    route(["POST"], "/api/library/move", "api", member(move, "write")),
    route(["POST"], "/api/library/copy", "api", member(copy, "write")),
    route(["POST"], "/api/library/trash", "api", member(manyToTrash, "write")),
    route(["POST"], "/api/library/restore", "api", member(manyFromTrash, "write")),
    route(["PATCH"], "/api/library/:id", "api", member(patch, "write")),
    route(["POST"], "/api/library/:id/trash", "api", member(moveToTrash, "write")),
    route(["POST"], "/api/library/:id/restore", "api", member(restoreFile, "write")),
    route(["POST"], "/api/library/:id/retry", "api", member(retry, "write")),
    route(["DELETE"], "/api/me/screens/:sessionId", "api", member(endScreen, "write")),
  ];
}
