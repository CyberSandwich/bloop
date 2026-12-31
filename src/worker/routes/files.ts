// The phone's list and the approve that names some of its entries. The Worker resolves the items from the source
// itself: the client sends ids and nothing else about them (SRC-01, SRC-02). Only a phone with no library behind it, a
// guest's or a demo's, sends a link's own address, judged here and never fetched (LINK-01).

import type { z } from "zod";
import { hostName, ownHostsOf } from "../../../public/js/shared/link-guard.js";
import { cleanLink } from "../../../public/js/shared/links.js";
import { IN_SESSION } from "../../../public/js/shared/session.js";
import { addBody, approveBody, linkAskBody, removeBody } from "../../shared/contract/requests.ts";
import type { DownloadResponse, ErrorCode, FilesResponse, Mode, OwnResponse } from "../../shared/protocol.ts";
import type { Config } from "../config.ts";
import { errorName } from "../cron.ts";
import type { Env } from "../env.ts";
import { bearer, fail, json } from "../http.ts";
import { sha256Hex } from "../ids.ts";
import { type SentLink, savedLink } from "../items.ts";
import { guestItem } from "../library/bundle.ts";
import { folderName } from "../library/names.ts";
import { prefsOf } from "../library/prefs.ts";
import { prepareItems, stampPresented, startMissing } from "../library/present.ts";
import { libDbOf } from "../library/store.ts";
import { type Route, route } from "../router.ts";
import { accountOf } from "../seams/pairing.ts";
import { type Access, accessFor, listEntries, offered, resolveListed } from "../source-access.ts";
import { convertAdded, convertScope } from "../uploads/convert-ready.ts";
import { uploadContext } from "../uploads/deps.ts";
import { limited, netHash, pinHeld, respond, screenFor, withConfig, write } from "./common.ts";

/** Room for a full session of web links sent at once, each with its name and a long address. */
const MAX_APPROVE_BYTES = 16_384;

type Phone = {
  ok: true;
  screen: NonNullable<ReturnType<typeof screenFor>>;
  /** Null: a guest's, which has no source. What it may have is what its own pairing holds. */
  access: Extract<Access, { ok: true }> | null;
  mode: Mode;
  /** The pairing's own signed-in account (`accountOf`), the one a staged file is metered on. */
  accountId: string | null;
  /** A pairing whose match the phone has not picked yet; the Screen object refuses it list and approve. */
  unconfirmed: boolean;
  /** A session that runs and takes more: from the library, or of what a guest's or a demo's phone sends. */
  adding: boolean;
};

/**
 * A paired phone and the source that serves it, or the response to send instead. `over`: what a session that has ended
 * answers, which holds no pin any more.
 */
async function phoneAccess(
  request: Request,
  env: Env,
  config: Config,
  over: ErrorCode = "pairing_invalid",
): Promise<Phone | { ok: false; response: Response }> {
  const screen = screenFor(request, env);
  if (!screen) return { ok: false, response: fail("unauthorized") };
  const view = await screen.stub.phoneView(screen.credential);
  if (!view.ok) return { ok: false, response: fail(view.error) };
  const unconfirmed = !view.value.confirmed;
  const runs = IN_SESSION.includes(view.value.state);
  if (view.value.kind === "guest") {
    if (view.value.state === "ended") return { ok: false, response: fail(over) };
    return { ok: true, screen, access: null, mode: view.value.mode, accountId: null, unconfirmed, adding: runs };
  }
  const access = await accessFor(request, env, config, view.value.mode);
  if (!access.ok) return access;
  // The pin before the source: another signed-in user's cookie never lists or resolves a file (ADR 0015).
  // The library serves the session that claimed, not any session of the same user.
  const pinned = await pinHeld(screen, access.ctx.userId, access.ctx.pinned?.publicId ?? null);
  if (!pinned) return { ok: false, response: fail(view.value.state === "ended" ? over : "pairing_invalid") };
  return {
    ok: true,
    screen,
    access,
    mode: view.value.mode,
    accountId: accountOf({ kind: view.value.kind, userId: pinned.userId }),
    unconfirmed,
    adding: runs && (access.source.kind === "library" || view.value.mode === "demo"),
  };
}

/** The links a phone typed as the session holds them, or null when one may not be shown or its name cannot stand. */
async function sentLinks(typed: z.infer<typeof addBody>["links"], config: Config): Promise<SentLink[] | null> {
  const own = ownHostsOf([config.origin, config.library.fileOrigin, config.publicPages.origin]);
  const links: SentLink[] = [];
  for (const { url: raw = "", name } of typed) {
    const url = savedLink(cleanLink(raw) ?? "", own);
    const title = url && (name === undefined ? hostName(url) : folderName(name));
    if (!url || !title) return null;
    links.push({ kind: "link", ref: await sha256Hex(url), url, title, sent: true });
  }
  return links;
}

/** A set of only the phone's own added files lists nothing, so the source is not asked. A guest has none to name. */
async function namedItems(
  access: Phone["access"],
  ids: readonly string[],
  asListed = false,
): ReturnType<typeof resolveListed> {
  if (ids.length === 0) return { ok: true, items: [], starts: {}, folders: [] };
  return access ? resolveListed(access, ids, asListed) : { ok: false, error: "file_not_found" };
}

/** Why a session that runs takes nothing more a phone sent itself: the switches an upload's create meets (routes/stage.ts). */
async function sendingShut(env: Env, config: Config, { screen }: Phone): Promise<Response | null> {
  const { guestFiles, drops } = await uploadContext(env, config, null);
  if (guestFiles === "stopped") return fail("drop_disabled");
  const session = await screen.stub.stageSession(screen.credential, drops);
  return session.ok ? null : fail(session.error);
}

/**
 * The files a phone sent ask for their conversion again once a session holds them, so that it hears how each stands. They
 * are in the session by then: a failure here is logged, never its answer.
 */
async function convertSent(
  request: Request,
  env: Env,
  config: Config,
  ctx: ExecutionContext,
  { screen, mode, accountId }: Phone,
  staged: readonly string[],
): Promise<void> {
  if (staged.length === 0) return;
  const scope = convertScope(await netHash(request, config), mode === "demo");
  await convertAdded(env, ctx, { ids: staged, screenRef: screen.ref, scope, accountId }).catch((e) =>
    console.error(JSON.stringify({ evt: "convert_start_error", error: errorName(e) })),
  );
}

/** A phone's write or read: per address first, sized for a building, then in a count of its own per credential. */
async function tooOften(request: Request, env: Env, config: Config, what: string): Promise<Response | null> {
  const cred = bearer(request);
  return (
    (await limited(env, "RL_CONTROL_IP", request, config)) ??
    (cred ? await limited(env, "RL_CONTROL", request, config, `${what}:${await sha256Hex(cred)}`) : null)
  );
}

export const fileRoutes: readonly Route[] = [
  route(
    ["GET"],
    "/api/files",
    "api",
    withConfig(async (request, env, config) => {
      // Per network, before an invented key reaches any object.
      const flood = await limited(env, "RL_CONTROL_IP", request, config);
      if (flood) return flood;
      const phone = await phoneAccess(request, env, config);
      if (!phone.ok) return phone.response;
      // The Screen object would refuse the list anyway (`listed`); asked here, before the read, it costs nothing.
      if (phone.unconfirmed) return fail("match_required");
      if (!phone.access) return json({ items: [] } satisfies FilesResponse);
      // Each listing is a source read (a Graph call, or the whole library from D1): limited per session, after the
      // credential check so a stranger cannot spend it.
      const tooMany = await limited(env, "RL_FILES", request, config, phone.screen.ref);
      if (tooMany) return tooMany;
      const listed = await listEntries(phone.access);
      if (!listed.ok) return fail(listed.error);
      const { source, ctx } = phone.access;
      const marks =
        source.kind === "library" && ctx.userId !== null
          ? (await prefsOf(libDbOf(env.DB), ctx.userId)).preselected
          : null;
      // A mark is the library's id, and a file's row in this list says its version too.
      const rows = new Map([...listed.entries, ...(listed.folders ?? [])].map((r) => [r.id.split(":", 1)[0], r.id]));
      const preselected = Array.isArray(marks) ? marks.flatMap((id) => rows.get(String(id)) ?? []) : [];
      const answer: FilesResponse = {
        items: listed.entries,
        ...(listed.folders ? { folders: listed.folders } : {}),
        ...(preselected.length > 0 && { preselected }),
        ...((await phone.access.modules()) && { modules: "on" as const }),
      };
      // A session that runs keeps no list: an add asks the library itself (`resolveListed`, `asListed`).
      if (phone.adding) return json(answer);
      // The Screen object keeps the ids it was shown: approve in a live session accepts only those. Folder ids are
      // never among them, so no folder can be approved, nor is a file no screen can show before it is converted.
      const told = await phone.screen.stub.listed(
        phone.screen.credential,
        listed.entries.filter(offered).map((e) => e.id),
      );
      return told.ok ? json(answer) : fail(told.error);
    }),
  ),

  route(
    ["POST"],
    "/api/session/remove",
    "api",
    withConfig(async (request, env, config) => {
      const body = await write(request, config, removeBody);
      if (!body.ok) return body.response;
      const tooMany = await tooOften(request, env, config, "remove");
      if (tooMany) return tooMany;
      const phone = await phoneAccess(request, env, config, "session_ended");
      if (!phone.ok) return phone.response;
      const { stub, credential } = phone.screen;
      const { items, undo } = body.value;
      return respond(await stub.removeItems(credential, items, undo, phone.access?.ctx.userId ?? null));
    }),
  ),

  // Which file, module or link of the library each item is (PAIR-21), so that the presenting phone's list can rename it or
  // say more of it: for the pid and the sign-in together. The view, which goes out by the pid alone, never says it. A guest
  // hears which of the files it added itself each item is.
  route(
    ["GET"],
    "/api/session/own",
    "api",
    withConfig(async (request, env, config) => {
      const tooMany = await tooOften(request, env, config, "own");
      if (tooMany) return tooMany;
      const phone = await phoneAccess(request, env, config, "session_ended");
      if (!phone.ok) return phone.response;
      if (phone.access && phone.access.source.kind !== "library") return fail("wrong_state");
      const own = await phone.screen.stub.ownItems(phone.screen.credential);
      return own.ok ? json({ own: own.value } satisfies OwnResponse) : fail(own.error);
    }),
  ),

  // The original of an item in the session, for the phone that drives it (PAIR-17): the pid and the sign-in it was
  // claimed with, both, since what a file holds goes past the pages and notes a pid alone reads. A guest's phone has no
  // sign-in: by its pid it gets back what it sent itself, and nothing else (`sentByGuest`).
  route(
    ["POST"],
    "/api/session/download",
    "api",
    withConfig(async (request, env, config) => {
      const body = await write(request, config, linkAskBody);
      if (!body.ok) return body.response;
      const tooMany = await tooOften(request, env, config, "download");
      if (tooMany) return tooMany;
      const phone = await phoneAccess(request, env, config, "session_ended");
      if (!phone.ok) return phone.response;
      const { screen, access } = phone;
      const made = await screen.stub.phoneDownload(screen.credential, body.value.item);
      if (!made.ok) return fail(made.error);
      const { url, file } = made.value;
      // The fetch finds a file that is gone by itself; asked here too, so that it is said on the page that asked.
      const here =
        file.source === "guest"
          ? (await guestItem(env, file.ref)) !== null
          : !!access && (await access.source.resolve(access.ctx, file.ref, "download")).ok;
      return here ? json({ url } satisfies DownloadResponse) : fail("file_not_found");
    }),
  ),

  route(
    ["POST"],
    "/api/approve",
    "api",
    withConfig(async (request, env, config, ctx) => {
      const body = await write(request, config, approveBody, MAX_APPROVE_BYTES);
      if (!body.ok) return body.response;
      const flood = await tooOften(request, env, config, "approve");
      if (flood) return flood;
      const phone = await phoneAccess(request, env, config, "session_ended");
      if (!phone.ok) return phone.response;
      const { ids, staged } = body.value;
      const { access } = phone;
      const links = await sentLinks(body.value.links, config);
      if (!links) return fail("bad_request");
      const resolved = await namedItems(access, ids);
      if (!resolved.ok) return fail(resolved.error);
      const { starts, folders } = resolved;
      const userId = access?.ctx.userId ?? null;
      const { stub, credential } = phone.screen;
      const approveStaged = async (result: Awaited<ReturnType<typeof stub.approve>>) => {
        if (result.ok) await convertSent(request, env, config, ctx, phone, staged);
        return respond(result);
      };
      if (access?.source.kind !== "library" || userId === null) {
        const { items } = resolved;
        return approveStaged(await stub.approve(credential, items, userId, undefined, staged, {}, undefined, links));
      }
      // A member's links are in the library, by their ids.
      if (links.length > 0) return fail("wrong_state");
      const prepared = await prepareItems(env, userId, resolved.items);
      const result = await stub.approve(credential, prepared.items, userId, prepared.extra, staged, starts, folders);
      if (result.ok) {
        startMissing(env, ctx, userId, prepared.missing);
        ctx.waitUntil(stampPresented(env, userId, prepared.items, Date.now()));
      }
      return approveStaged(result);
    }),
  ),

  route(
    ["POST"],
    "/api/session/items",
    "api",
    withConfig(async (request, env, config, ctx) => {
      const body = await write(request, config, addBody, MAX_APPROVE_BYTES);
      if (!body.ok) return body.response;
      const flood = await limited(env, "RL_CONTROL_IP", request, config);
      if (flood) return flood;
      const phone = await phoneAccess(request, env, config, "session_ended");
      if (!phone.ok) return phone.response;
      const { access } = phone;
      const { stub, credential, ref } = phone.screen;
      const tooMany = await limited(env, "RL_FILES", request, config, ref);
      if (tooMany) return tooMany;
      if (!phone.adding) return fail("wrong_state");
      const { ids, staged } = body.value;
      const userId = access?.ctx.userId ?? null;
      if (access?.source.kind !== "library") {
        const shut = staged.length + body.value.links.length > 0 && (await sendingShut(env, config, phone));
        if (shut) return shut;
        const links = await sentLinks(body.value.links, config);
        if (!links) return fail("bad_request");
        const named = await namedItems(access, ids, true);
        if (!named.ok) return fail(named.error);
        const added = await stub.addItems(credential, named.items, userId, {}, {}, undefined, staged, links);
        if (added.ok) await convertSent(request, env, config, ctx, phone, staged);
        return respond(added);
      }
      // A member's files and links are in the library, by their ids.
      if (userId === null || staged.length + body.value.links.length > 0) return fail("wrong_state");
      const resolved = await resolveListed(access, ids, true);
      if (!resolved.ok) return fail(resolved.error);
      const prepared = await prepareItems(env, userId, resolved.items);
      const { starts, folders } = resolved;
      const result = await stub.addItems(credential, prepared.items, userId, prepared.extra, starts, folders);
      if (result.ok) {
        startMissing(env, ctx, userId, prepared.missing);
        ctx.waitUntil(stampPresented(env, userId, prepared.items, Date.now()));
      }
      return respond(result);
    }),
  ),
];
