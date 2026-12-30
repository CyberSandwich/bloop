// Which FileSource serves a screen, and for whom (seam: file source). The source is decided here from the screen's
// mode (fixed at creation, read from the Screen object) and FILE_SOURCE, never from anything the client sends (SRC-04).
import type { Entry, LinkEntry, ListFolder, Mode, SourceError } from "../shared/protocol.ts";
import { readCookie, SESSION_COOKIE } from "./auth/cookies.ts";
import { refresher } from "./auth/oauth.ts";
import { servicesFor } from "./auth/services.ts";
import type { Config } from "./config.ts";
import type { Env } from "./env.ts";
import { fail } from "./http.ts";
import { type ItemDraft, listedLink } from "./items.ts";
import { bucketOf } from "./library/bucket.ts";
import { ownHostsOf } from "./library/link-guard.ts";
import { libDbOf } from "./library/store.ts";
import { DEMO_LINKS, demoSource } from "./seams/file-source/demo.ts";
import { GraphFileSource } from "./seams/file-source/graph.ts";
import type { FileSource, SourceContext } from "./seams/file-source/index.ts";
import { LibraryFileSource } from "./seams/file-source/library.ts";

/**
 * The most rows a library list holds, whatever LIBRARY_MAX_FILES allows: the Screen object keeps every listed ref until
 * approve, and the phone gets them all in one answer. A member holding more sees the newest.
 */
const LIBRARY_LIST_MAX = 2000;

/** `links`: the demo account's web links. A member's saved links come from the library source itself; Graph has none. */
export type Access =
  | { ok: true; source: FileSource; ctx: SourceContext; links: readonly LinkEntry[]; listLimit: number }
  | { ok: false; response: Response };

/** Whose files a request reads: the user and the phone session the pairing pinned with them (ADR 0015). */
export interface Who {
  userId: string;
  sessionPublicId: string | null;
}

/** The phone's session cookie as an identity, or null: signed out, expired, idle, or a session with no public id. */
export async function phoneIdentity(
  request: Request,
  env: Env,
  config: Config,
): Promise<(Who & { sessionPublicId: string }) | null> {
  const cookie = readCookie(request, SESSION_COOKIE);
  const view = cookie ? await servicesFor(env, config).sessions.lookup(cookie) : null;
  // A suspended or deleting member is no one's phone: a suspension that ends screens must not be undone by re-pairing.
  return view?.publicId && view.status === "active" && view.suspendedAt === null
    ? { userId: view.userId, sessionPublicId: view.publicId }
    : null;
}

/**
 * Demo screens and FILE_SOURCE=mock use the demo account: no sign-in, no cookie read, no vault. A live screen under
 * `graph` or `library` serves the user the session cookie names.
 */
export async function accessFor(request: Request, env: Env, config: Config, mode: Mode): Promise<Access> {
  if (mode === "demo" || config.fileSource === "mock") return accessForUser(env, config, mode, null);
  const who = await phoneIdentity(request, env, config);
  return who ? accessForUser(env, config, mode, who) : { ok: false, response: fail("auth_required") };
}

/**
 * The same choice for a request with no phone cookie: PowerPoint fetching /f/ reads as the account the session
 * approved with, which the Screen object kept (`UsedLink.userId`, `phoneSession`). The library source serves only
 * while that phone session lives, so a sign-out stops it.
 */
export async function accessForUser(env: Env, config: Config, mode: Mode, who: Who | null): Promise<Access> {
  const listLimit = config.fileListLimit;
  if (mode === "demo" || config.fileSource === "mock") {
    return {
      ok: true,
      source: demoSource(),
      ctx: { mode, userId: null, folderId: null, accessToken: noToken },
      links: DEMO_LINKS,
      listLimit,
    };
  }
  if (!who) return { ok: false, response: fail("auth_required") };
  if (config.fileSource === "library") {
    if (!who.sessionPublicId) return { ok: false, response: fail("auth_required") };
    const pinned = { publicId: who.sessionPublicId, now: Date.now() };
    return {
      ok: true,
      source: new LibraryFileSource(
        { DB: libDbOf(env.DB), LIBRARY: bucketOf(env.LIBRARY) },
        ownHostsOf([config.origin, config.library.fileOrigin]),
      ),
      ctx: { mode, userId: who.userId, folderId: null, accessToken: noToken, pinned },
      links: [],
      // The whole library up to the cap, not the recents: the phone browses it by folder.
      listLimit: Math.min(config.library.maxFiles, LIBRARY_LIST_MAX),
    };
  }
  if (!config.graph) return { ok: false, response: fail("auth_required") };
  const { userId } = who;
  const services = servicesFor(env, config);
  const refresh = refresher(config.graph, { fetch: (input, init) => fetch(input, init) });
  return {
    ok: true,
    source: new GraphFileSource({ fetch: (input, init) => fetch(input, init), downloadHosts: config.downloadHosts }),
    ctx: {
      mode,
      userId,
      folderId: await services.vault.folderId(userId),
      accessToken: () => services.vault.accessToken(userId, refresh),
    },
    links: [],
    listLimit,
  };
}

const noToken: SourceContext["accessToken"] = async () => ({ ok: false, error: "auth_required" });

/**
 * The phone's list: the source's files (the library's whole, the others' recent), then its links: a member's saved ones,
 * or the demo's that `allowedLink` accepts, each as the URL its rule normalized (LINK-01). `folders` is display data
 * only, never an entry.
 */
export async function listEntries(
  access: Extract<Access, { ok: true }>,
): Promise<{ ok: true; entries: Entry[]; folders?: ListFolder[] } | { ok: false; error: SourceError }> {
  const { source, ctx, listLimit } = access;
  const listed =
    source instanceof LibraryFileSource
      ? await source.listRecent(ctx, listLimit)
      : { ...(await source.listRecent(ctx, listLimit)), links: access.links.flatMap((l) => listedLink(l) ?? []) };
  if (!listed.ok) return listed;
  return {
    ok: true,
    ...(listed.folders ? { folders: listed.folders } : {}),
    entries: [...listed.files, ...listed.links],
  };
}

/**
 * The server's own record of the entries the phone named by id: each must be in the current list (SRC-02), which for
 * the library is any servable file or saved link of the pinned owner, read by id: the Screen object holds what it was
 * shown. A folder id is never an entry, so it is file_not_found.
 */
export async function resolveListed(
  access: Extract<Access, { ok: true }>,
  ids: readonly string[],
): Promise<{ ok: true; items: ItemDraft[] } | { ok: false; error: SourceError }> {
  const { source } = access;
  const listed = source instanceof LibraryFileSource ? await source.named(access.ctx, ids) : await listEntries(access);
  if (!listed.ok) return listed;
  const items: ItemDraft[] = [];
  for (const id of ids) {
    const entry: Entry | undefined = listed.entries.find((e) => e.id === id);
    if (!entry) return { ok: false, error: "file_not_found" };
    items.push(
      entry.kind === "link"
        ? {
            kind: "link",
            ref: entry.id,
            url: entry.url,
            title: entry.title,
            ...(entry.preview ? { preview: entry.preview } : {}),
          }
        : {
            kind: "file",
            source: access.source.kind,
            ref: entry.id,
            name: entry.name,
            type: entry.type,
            ...(entry.size === null ? {} : { size: entry.size }),
          },
    );
  }
  return { ok: true, items };
}
