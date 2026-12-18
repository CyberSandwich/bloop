// The phone's list and the approve that names some of its entries. The Worker resolves the items from the source
// itself: the client sends ids and nothing else about them (SRC-01, SRC-02).
import { z } from "zod";
import type { FilesResponse, Mode } from "../../shared/protocol.ts";
import type { Config } from "../config.ts";
import type { Env } from "../env.ts";
import { fail, json } from "../http.ts";
import { MAX_ITEMS } from "../items.ts";
import { prepareItems, stampPresented, startMissing } from "../library/present.ts";
import { type Route, route } from "../router.ts";
import { accountOf } from "../seams/pairing.ts";
import { type Access, accessFor, listEntries, resolveListed } from "../source-access.ts";
import { convertGuestDecks } from "../uploads/convert-ready.ts";
import { ipHash, limited, pinHeld, respond, screenFor, withConfig, write } from "./common.ts";

const distinct = (ids: readonly string[]): boolean => new Set(ids).size === ids.length;

// The listed ids and the phone's own staged ones, distinct and 1 to MAX_ITEMS together; checked here so a repeat costs
// no source listing before the machine would refuse it.
const approveBody = z
  .object({
    ids: z.array(z.string().min(1).max(256)).max(MAX_ITEMS).refine(distinct).default([]),
    staged: z.array(z.string().min(1).max(64)).max(MAX_ITEMS).refine(distinct).default([]),
  })
  .strict()
  .refine((b) => b.ids.length + b.staged.length >= 1 && b.ids.length + b.staged.length <= MAX_ITEMS);

type Phone = {
  ok: true;
  screen: NonNullable<ReturnType<typeof screenFor>>;
  access: Extract<Access, { ok: true }>;
  mode: Mode;
  /** The pairing's own signed-in account (`accountOf`), the one a staged file is metered on. */
  accountId: string | null;
  /** A live pairing whose match the phone has not picked yet; the Screen object refuses it list and approve. */
  unconfirmed: boolean;
};

/** A paired owner phone and the source that serves it, or the response to send instead. */
async function phoneAccess(
  request: Request,
  env: Env,
  config: Config,
): Promise<Phone | { ok: false; response: Response }> {
  const screen = screenFor(request, env);
  if (!screen) return { ok: false, response: fail("unauthorized") };
  const view = await screen.stub.phoneView(screen.credential);
  if (!view.ok) return { ok: false, response: fail(view.error) };
  // Guests have no account to list; their file arrives through the drop.
  if (view.value.kind !== "owner") return { ok: false, response: fail("wrong_state") };
  const access = await accessFor(request, env, config, view.value.mode);
  if (!access.ok) return access;
  // The pin before the source: another signed-in user's cookie never lists or resolves a file (ADR 0015).
  // The library serves the session that claimed, not any session of the same user.
  const pinned = await pinHeld(screen, access.ctx.userId, access.ctx.pinned?.publicId ?? null);
  if (!pinned) return { ok: false, response: fail("pairing_invalid") };
  return {
    ok: true,
    screen,
    access,
    mode: view.value.mode,
    accountId: accountOf({ kind: view.value.kind, userId: pinned.userId }),
    unconfirmed: view.value.mode === "live" && !view.value.confirmed,
  };
}

export const fileRoutes: readonly Route[] = [
  route(
    ["GET"],
    "/api/files",
    "api",
    withConfig(async (request, env, config) => {
      const phone = await phoneAccess(request, env, config);
      if (!phone.ok) return phone.response;
      // The Screen object would refuse the list anyway (`listed`); asked here, before the read, it costs nothing.
      if (phone.unconfirmed) return fail("match_required");
      // Each listing is a source read (a Graph call, or the whole library from D1): limited per session, after the
      // credential check so a stranger cannot spend it.
      const tooMany = await limited(env, "RL_FILES", request, config, phone.screen.ref);
      if (tooMany) return tooMany;
      const listed = await listEntries(phone.access);
      if (!listed.ok) return fail(listed.error);
      // The Screen object keeps the ids it was shown: approve in a live session accepts only those. Folder ids are
      // never among them, so no folder can be approved.
      const told = await phone.screen.stub.listed(
        phone.screen.credential,
        listed.entries.map((e) => e.id),
      );
      const answer: FilesResponse = {
        items: listed.entries,
        ...(listed.folders ? { folders: listed.folders } : {}),
      };
      return told.ok ? json(answer) : fail(told.error);
    }),
  ),

  route(
    ["POST"],
    "/api/approve",
    "api",
    withConfig(async (request, env, config, ctx) => {
      const body = await write(request, config, approveBody);
      if (!body.ok) return body.response;
      const phone = await phoneAccess(request, env, config);
      if (!phone.ok) return phone.response;
      const { ids, staged } = body.value;
      // A set of only the phone's own added files lists nothing, so the source is not asked.
      const resolved = ids.length === 0 ? { ok: true as const, items: [] } : await resolveListed(phone.access, ids);
      if (!resolved.ok) return fail(resolved.error);
      const { userId } = phone.access.ctx;
      const { stub, credential, ref } = phone.screen;
      const approveStaged = async (result: Awaited<ReturnType<typeof stub.approve>>) => {
        if (result.ok && staged.length > 0) {
          await convertGuestDecks(env, ctx, {
            ids: staged,
            screenRef: ref,
            scope: await ipHash(request, config),
            accountId: phone.accountId,
          });
        }
        return respond(result);
      };
      if (phone.access.source.kind !== "library" || userId === null) {
        return approveStaged(await stub.approve(credential, resolved.items, userId, undefined, staged));
      }
      const prepared = await prepareItems(env, resolved.items);
      const result = await stub.approve(credential, prepared.items, userId, prepared.extra, staged);
      if (result.ok) {
        startMissing(env, ctx, userId, prepared.missing);
        ctx.waitUntil(stampPresented(env, userId, prepared.items, Date.now()));
      }
      return approveStaged(result);
    }),
  ),
];
