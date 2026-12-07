// Library routes (/api/library/*, seam: library). Every route needs a member (label C), spends RL_LIBRARY keyed
// by the user, and answers `no-store`. The user id comes from the session and nowhere else (LIB-01): a foreign file id gets
// the same 404 as an unknown one. Every write is an absolute state, so a doubled request lands the same result.
import { z } from "zod";
import { isPrefs } from "../../../public/js/shared/prefs.js";
import type { Config } from "../config.ts";
import { cancelTrashed } from "../convert/cancel.ts";
import { convertDepsFor } from "../convert/deps.ts";
import { startConversion } from "../convert/start.ts";
import type { Env } from "../env.ts";
import { checkOrigin, checkWrite, fail, json, readJson, revalidated } from "../http.ts";
import { idemError, idempotency } from "../idem.ts";
import { newRef } from "../ids.ts";
import { type CopyAnswer, copyItems } from "../library/copy.ts";
import {
  type Batch,
  CLASHES,
  childFolders,
  createFolder,
  dueItems,
  folderTree,
  makeFoldersDue,
  moveItems,
  pathOf,
  renameFolder,
  restoreItems,
  trashItems,
} from "../library/folders.ts";
import { type Member, type Resolved, resolveMember } from "../library/member.ts";
import { type Prefs, prefsOf, savePrefs } from "../library/prefs.ts";
import { mintPreview } from "../library/preview.ts";
import { limitsWire, wireRow } from "../library/response.ts";
import { addSample } from "../library/sample.ts";
import {
  allFiles,
  CURSOR_MAX_CHARS,
  type FileRow,
  fileRow,
  ID_MAX_CHARS,
  libDbOf,
  listFiles,
  makeDue,
  markOpened,
  overview,
  rename,
  restore,
  servable,
  setSelected,
  setUpNext,
  trash,
  UP_NEXT_MAX,
  upNext,
  upNextElsewhere,
} from "../library/store.ts";
import { type Route, route } from "../router.ts";
import { readSettings } from "../settings.ts";
import { capOverridesOf } from "../spend/caps.ts";
import { refusal } from "../spend/client.ts";
import { spendFor } from "../spend/guard.ts";
import { effectiveAll } from "../spend/switches.ts";
import { tellChanged, userLibraryStub } from "../stubs.ts";
import { convertWhenReady } from "../uploads/convert-ready.ts";
import { listOpen } from "../uploads/store.ts";
import { limited, withConfig } from "./common.ts";
import { makeExportRoute } from "./library-export.ts";

/** A switch's value in force: `on`, `readonly` (reads work, writes stop) or `off`. G's registry decides it. */
type SwitchValue = "on" | "readonly" | "off";
interface Switches {
  uploads: SwitchValue;
  previews: SwitchValue;
  export: SwitchValue;
}

export interface LibraryDeps {
  resolve(request: Request, env: Env, config: Config, now: number): Promise<Resolved>;
  switches(env: Env): Promise<Switches>;
  now(): number;
}

const ID = z.string().min(1).max(ID_MAX_CHARS);
const empty = z.strictObject({});
const query = z.strictObject({
  view: z.enum(["files", "trash"]).default("files"),
  sort: z.enum(["updated", "name", "size", "kind"]).default("updated"),
  cursor: z.string().min(1).max(CURSOR_MAX_CHARS).optional(),
  folder: ID.optional(),
  /** `1`: the sort's other direction. */
  reverse: z.literal("1").optional(),
});
/**
 * One request is one bulk action, applied in one batch or not at all. Folders are capped at one D1 statement's binds (each
 * costs several statements and a recursive walk), files at what a batch of single-row statements keeps well under D1's
 * 1000 queries a request. The body cap is raised to fit the ids (25 characters each).
 */
const FOLDERS_MAX = 90;
const FILES_MAX = 400;
const ITEMS_BODY_BYTES = 16 * 1024;
const items = {
  files: z.array(ID).max(FILES_MAX).default([]),
  folders: z.array(ID).max(FOLDERS_MAX).default([]),
};
const itemsBody = z.strictObject(items).refine((b) => b.files.length + b.folders.length > 0);
const moveBody = z.strictObject({ ...items, to: ID.nullable(), onClash: z.enum(CLASHES).default("keep_both") });
const copyBody = z.strictObject({ ...items, to: ID.nullable() }).refine((b) => b.files.length + b.folders.length > 0);
const folderBody = z.strictObject({ name: z.string().max(400), parentId: ID.nullable().default(null) });
const folderRename = z.strictObject({ name: z.string().max(400) });
const patchBody = z.union([z.strictObject({ name: z.string().max(400) }), z.strictObject({ selected: z.boolean() })]);
const upNextBody = z.strictObject({ ids: z.array(ID).max(UP_NEXT_MAX) });
/** 150 ids at 25 characters each stay under the body cap that every JSON route shares. */
const deleteBody = z.union([
  z
    .strictObject({ ids: z.array(ID).max(150).default([]), folders: z.array(ID).max(FOLDERS_MAX).default([]) })
    .refine((b) => b.ids.length + b.folders.length > 0),
  z.strictObject({ all: z.literal(true) }),
]);
const previewBody = z.strictObject({ asset: z.enum(["bundle", "original"]) });
const prefsBody = z.custom<Prefs>(isPrefs);

/**
 * Where preview links point: the file origin, which keeps a served file out of the app's own origin (LIB-05). Without one
 * no link is minted; only the test harness may fall back to the app's origin.
 */
const fileBase = (config: Config): string | null =>
  config.library.fileOrigin ?? (config.testTiming ? config.origin : null);

/** A thumbnail's token expires on a 150 s boundary, so the list answer (and its ETag) holds still between refreshes. */
const TOKEN_STEP_MS = 150_000;

/** The switches in force: the deploy-time vars and the `setting` rows, the stricter of each. */
async function switchesOf(env: Env): Promise<Switches> {
  const all = effectiveAll(env as unknown as Record<string, unknown>, await readSettings(env));
  return {
    uploads: all.uploads as SwitchValue,
    previews: all.previews as SwitchValue,
    export: all.export as SwitchValue,
  };
}

/** One export start against the account's day: false when the cap is spent or the guard is unreachable. */
async function takeExport(env: Env, userId: string): Promise<boolean> {
  const caps = capOverridesOf(await readSettings(env));
  return (await spendFor(env, () => caps).take("export_user", 1, userId)).ok;
}

const defaultDeps: LibraryDeps = {
  resolve: (request, env, config) => resolveMember(request, env, config),
  switches: switchesOf,
  now: Date.now,
};

interface Ctx {
  request: Request;
  execution: Pick<ExecutionContext, "waitUntil">;
  env: Env;
  config: Config;
  member: Member;
  now: number;
}

type Handler = (ctx: Ctx, match: URLPatternResult) => Response | Promise<Response>;
/** `write` adds the Origin and JSON checks; `upgrade` checks the Origin alone, before any session work. */
type Kind = "read" | "write" | "upgrade";

function makeLibraryRoutes(deps: LibraryDeps): readonly Route[] {
  /** The front of every route: config, the request checks, the member, then the platform limit. */
  const member =
    (handler: Handler, kind: Kind) =>
    (request: Request, env: Env, match: URLPatternResult, execution: ExecutionContext): Promise<Response> | Response =>
      withConfig(async (req, e, config, execution) => {
        const refused =
          kind === "write"
            ? checkWrite(req, config.origin)
            : kind === "upgrade"
              ? checkOrigin(req, config.origin)
              : null;
        if (refused) return refused;
        const now = deps.now();
        // The coarse per-IP meter comes before the first session read (AUTH-19).
        const flood = await limited(e, "RL_MEMBER_IP", req, config);
        if (flood) return flood;
        const who = await deps.resolve(req, e, config, now);
        if (!who.ok) return who.response;
        const tooMany = await limited(e, "RL_LIBRARY", req, config, who.member.userId);
        if (tooMany) return tooMany;
        const answer = await handler({ request: req, execution, env: e, config, member: who.member, now }, match);
        // The one seam of live changes: an accepted write tells the user's other open pages; a refusal changed nothing.
        if (kind === "write" && answer.ok) execution.waitUntil(tellChanged(e, who.member.userId));
        return answer;
      })(request, env, match, execution);

  const fileId = (match: URLPatternResult) => match.pathname.groups.id ?? "";

  /** A thumbnail link once slides exist: a bundle token, so the browser may load it in an img. */
  async function thumbFor(ctx: Ctx, row: FileRow, previewsOn: boolean): Promise<string | null> {
    const key = ctx.config.secrets.fileTokenKey;
    const base = fileBase(ctx.config);
    if (!previewsOn || !key || !base) return null;
    if (row.derived.state !== "ready" || row.trashedAt !== null || row.disabled) return null;
    const exp = (Math.floor(ctx.now / TOKEN_STEP_MS) + 2) * TOKEN_STEP_MS;
    const claims = { f: row.id, v: row.version, a: "bundle", s: ctx.member.sessionPublicId } as const;
    const { token } = await mintPreview(key, claims, ctx.now, exp - ctx.now);
    return `${base}/p/${token}/t.webp`;
  }

  /** A list reads the switches and the progress once and passes them to every row; a single row reads its own. */
  const wireOf = async (
    ctx: Ctx,
    row: FileRow,
    shared?: { previewsOn: boolean; progress: ReadonlyMap<string, { done: number; total: number }> },
  ) => {
    const previewsOn = shared?.previewsOn ?? (await deps.switches(ctx.env)).previews === "on";
    return wireRow(row, await thumbFor(ctx, row, previewsOn), shared?.progress.get(row.id));
  };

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

  /** What a list of rows shares: the previews switch and the live conversion progress, read once. */
  const sharedOf = async (ctx: Ctx, rows: readonly FileRow[], switches: Switches) => {
    const preparing = rows.some((f) => f.derived.state === "preparing");
    const live = preparing ? await userLibraryStub(ctx.env, ctx.member.userId).currentProgress() : [];
    return { previewsOn: switches.previews === "on", progress: new Map(live.map((p) => [p.id, p])) };
  };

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
    return revalidated(ctx.request, {
      folders: await folderTree(db, userId),
      files: await Promise.all(files.map((f) => wireOf(ctx, f, shared))),
      trash: {
        ...trash,
        files: await Promise.all(trashed.map((f) => wireOf(ctx, f, shared))),
        folders: await childFolders(db, userId, null, "trash", ctx.now),
      },
      quota,
      limits: limitsWire(ctx.config.library),
      prefs: await prefsOf(db, userId),
      switches,
      account: { state: "active", admin: ctx.member.admin },
    });
  };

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

  /**
   * `work` once per Idempotency-Key (ADR 0017, through idem.ts; the Durable Object keeps the answer for a day): the same
   * key and body again answer the first request's reply without doing the work. A refusal is not kept, so its retry is
   * judged afresh. Two requests of one key in flight at once are not told apart.
   */
  async function once(ctx: Ctx, scope: string, bodyText: string, work: () => Promise<Response>): Promise<Response> {
    const stub = userLibraryStub(ctx.env, ctx.member.userId);
    const idem = await idempotency<string>(
      ctx.request,
      bodyText,
      ctx.member.userId,
      {
        find: async (_owner, keyHash) => {
          const hit = await stub.idemGet(`${scope}:${keyHash}`);
          return hit ? { bodyHash: hit.bodyHash, stored: hit.answer } : null;
        },
      },
      ctx.now,
    );
    if (idem.kind === "bad" || idem.kind === "conflict") return fail(idemError(idem));
    if (idem.kind === "replay") {
      const first = JSON.parse(idem.stored) as { status: number; body: object };
      return json(first.body, first.status);
    }
    const answer = await work();
    if (idem.kind === "fresh" && answer.ok) {
      const first = { status: answer.status, body: await answer.clone().json() };
      await stub.idemPut(`${scope}:${idem.keyHash}`, idem.bodyHash, JSON.stringify(first));
    }
    return answer;
  }

  const deleteNow: Handler = async (ctx) => {
    const parsed = await readJson(ctx.request, deleteBody);
    if (!parsed.ok) return parsed.response;
    const { userId } = ctx.member;
    const db = libDbOf(ctx.env.DB);
    const body = parsed.value;
    return once(ctx, "delete", parsed.text, async () => {
      // A retry finds its files already due and may still need the purge started, so the kick never depends on it.
      const kick = () => userLibraryStub(ctx.env, userId).kickPurge(userId);
      if ("all" in body) {
        const due = (await makeDue(db, userId, "all", ctx.now)) + (await makeFoldersDue(db, userId, "all", ctx.now));
        await kick();
        return json({ due }, 202);
      }
      const { due, ...batch } = await dueItems(db, userId, { files: body.ids, folders: body.folders }, ctx.now);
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

  /** Many files and folders into the trash (or, by `back`, out of it) in one call: the select bar's Trash and its Undo. */
  const manyToTrash =
    (back: boolean): Handler =>
    async (ctx) => {
      const parsed = await readJson(ctx.request, itemsBody, ITEMS_BODY_BYTES);
      if (!parsed.ok) return parsed.response;
      const { userId } = ctx.member;
      const db = libDbOf(ctx.env.DB);
      return once(ctx, back ? "restore" : "trash", parsed.text, async () => {
        const moved = back
          ? await restoreItems(db, userId, parsed.value, ctx.now)
          : await trashItems(db, userId, parsed.value, ctx.now, ctx.config.library.trashDays);
        if (!back && moved.done.length > 0) await stopTrashed(ctx);
        return batchAnswer(moved);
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
      return batchAnswer(copied, { copies: copied.copies }, 201);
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
    route(["PUT"], "/api/me/prefs", "api", member(putPrefs, "write")),
    route(["PUT"], "/api/library/up-next", "api", member(putUpNext, "write")),
    route(["POST"], "/api/library/trash/delete", "api", member(deleteNow, "write")),
    route(["POST"], "/api/library/sample", "api", member(sample, "write")),
    route(["GET"], "/api/library/folders", "api", member(folderList, "read")),
    route(["POST"], "/api/library/folders", "api", member(newFolder, "write")),
    route(["PATCH"], "/api/library/folders/:id", "api", member(patchFolder, "write")),
    route(["POST"], "/api/library/move", "api", member(move, "write")),
    route(["POST"], "/api/library/copy", "api", member(copy, "write")),
    route(["POST"], "/api/library/trash", "api", member(manyToTrash(false), "write")),
    route(["POST"], "/api/library/restore", "api", member(manyToTrash(true), "write")),
    route(["PATCH"], "/api/library/:id", "api", member(patch, "write")),
    route(["POST"], "/api/library/:id/trash", "api", member(moveToTrash, "write")),
    route(["POST"], "/api/library/:id/restore", "api", member(restoreFile, "write")),
    route(["POST"], "/api/library/:id/retry", "api", member(retry, "write")),
    route(["POST"], "/api/library/:id/preview", "api", member(preview, "write")),
    route(["GET"], "/api/me/screens", "api", member(screens, "read")),
    route(["DELETE"], "/api/me/screens/:sessionId", "api", member(endScreen, "write")),
  ];
}

export const libraryRoutes: readonly Route[] = [
  ...makeLibraryRoutes(defaultDeps),
  makeExportRoute({ ...defaultDeps, take: takeExport }),
];
