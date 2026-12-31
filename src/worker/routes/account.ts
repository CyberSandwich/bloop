// The account routes, /api/me*, for email members and Entra users alike. The Entra sign-in and the
// grant's disconnect stay in auth.ts, behind the Graph configuration.

import type { ZodType } from "zod";
import { DAY_MS } from "../../../public/js/shared/units.js";
import { auditPageQuery, renamePasskeyBody } from "../../shared/contract/requests-account.ts";
import { accountEvent } from "../audit.ts";
import { readCookie, SESSION_COOKIE, signedOutCookies, withCookies } from "../auth/cookies.ts";
import { dbOf } from "../auth/db.ts";
import { mailerFor, templateConfig } from "../auth/email.ts";
import { devRelaxed, isLocalRequest } from "../auth/local.ts";
import {
  type Member,
  type MemberOptions,
  memberOf,
  requireFresh,
  requireInviteGate,
  requireStepUp,
  resolveMember,
} from "../auth/member.ts";
import { deletePasskey, listPasskeys, renamePasskey } from "../auth/passkeys.ts";
import { endSessions, type ScreenDeps, screenDeps } from "../auth/screens.ts";
import { servicesFor } from "../auth/services.ts";
import { PUBLIC_ID } from "../auth/sessions.ts";
import { deletionScheduled } from "../auth/templates.ts";
import { type Config, configFor, isLocalOrigin } from "../config.ts";
import type { Env, RateLimitName } from "../env.ts";
import { auditRecord } from "../export-format.ts";
import { checkWrite, fail, json, noContent, readJson } from "../http.ts";
import { base64url } from "../ids.ts";
import { launchState } from "../mode.ts";
import { isEmailBlocked } from "../moderation/blocks.ts";
import { judgePublic } from "../public/keep.ts";
import { type Route, route } from "../router.ts";
import { readSettings } from "../settings.ts";
import { capOverridesOf, resolveCaps } from "../spend/caps.ts";
import { conversionsToday } from "../spend/guard.ts";
import { auditFor } from "../stores.ts";
import { recordBestEffort } from "./auth.ts";
import { emptyBody, limited, withConfig, write } from "./common.ts";

const CREDENTIAL_ID = /^[A-Za-z0-9_-]{1,1366}$/;

/**
 * With FILE_SOURCE=mock, no session cookie and a local origin and request, the demo account is the user, as before
 * accounts. A deployed origin never answers it: there only a real session is signed in.
 */
const MOCK_ME = { source: "mock", signedIn: true, email: null } as const;

interface AccountDeps extends ScreenDeps {
  /** The block list seam. */
  isBlocked(env: Env, emailNorm: string): Promise<boolean>;
}

const defaultDeps: AccountDeps = {
  ...screenDeps,
  isBlocked: (env, emailNorm) => {
    const parsed = configFor(env);
    return isEmailBlocked(dbOf(env.DB), parsed.ok ? parsed.config.secrets.codePepper : null, emailNorm);
  },
};

/** The WebAuthn user handle: the bytes of app_user.id, base64url, for the signal API. */
const userHandle = (userId: string): string => base64url(new TextEncoder().encode(userId));

/** The session cookie and the live session it names, if any: the one lookup every account route starts from. */
async function sessionView(request: Request, env: Env, config: Config) {
  const cookie = readCookie(request, SESSION_COOKIE);
  const { sessions, vault } = servicesFor(env, config);
  const view = cookie ? await sessions.lookup(cookie) : null;
  return { cookie, sessions, vault, view };
}

export interface MemberCall<T> {
  request: Request;
  env: Env;
  config: Config;
  ctx: ExecutionContext;
  member: Member;
  body: T;
  /** The body as sent, for a route that hashes it (idem.ts). */
  bodyText: string;
  match: URLPatternResult;
}

export interface MemberRouteOptions<T> extends MemberOptions {
  /** A write: the Origin, Sec-Fetch-Site and JSON checks, then this schema. Absent for a read. */
  body?: ZodType<T>;
  /**
   * A+R: anyone but an admin, signed out included, gets `not_found` before the write checks and the body, so a foreign
   * Origin or a wrong content type looks exactly like a missing path. An admin without a fresh passkey proof gets
   * `reauth_required`. `"invites"` is the invite carve-out (`requireInviteGate`, AUTH-21): a code proof passes until the
   * admin holds a passkey a day old.
   */
  admin?: boolean | "invites";
  /** The platform limit the route spends after the member is known, keyed by the member (RL_MEMBER when absent). */
  limit?: RateLimitName;
}

/**
 * A route for a signed-in member. Every route spends the coarse IP-keyed RL_MEMBER_IP before the session read, so no
 * D1 read goes unmetered; then the member-keyed limit, which is the one that binds a shared campus address. A write
 * also checks Origin, Sec-Fetch-Site and the content type first and reads the body last, so a refused caller learns
 * nothing from the schema. An admin route checks nothing else before the admin check and answers a refusal of the IP
 * meter with `not_found`, so a non-admin's answer is the unknown path's at every request count.
 */
export function memberRoute<T = Record<string, never>>(
  methods: readonly string[],
  path: string,
  options: MemberRouteOptions<T>,
  work: (call: MemberCall<T>) => Promise<Response>,
): Route {
  return route(methods, path, "api", (request, env, match, ctx) =>
    withConfig(async (req, e, config, ctx2) => {
      const writes = options.body !== undefined;
      const refusedWrite = () => (writes ? checkWrite(req, config.origin) : null);
      const early = options.admin ? null : refusedWrite();
      if (early) return early;
      const flood = await limited(e, "RL_MEMBER_IP", req, config);
      if (flood) return options.admin ? fail("not_found") : flood;
      const who = await resolveMember(req, e, config, options);
      const hidden = options.admin
        ? who.ok
          ? await (options.admin === "invites" ? requireInviteGate : requireStepUp)(
              who.member,
              dbOf(e.DB),
              config,
              Date.now(),
              devRelaxed(req, config),
            )
          : fail("not_found")
        : null;
      if (hidden) return hidden;
      if (!who.ok) return who.response;
      const late = options.admin ? refusedWrite() : null;
      if (late) return late;
      const tooMany = await limited(e, options.limit ?? "RL_MEMBER", req, config, who.member.userId);
      if (tooMany) return tooMany;
      let body = {} as T;
      let bodyText = "";
      if (options.body) {
        const parsed = await readJson(req, options.body);
        if (!parsed.ok) return parsed.response;
        body = parsed.value;
        bodyText = parsed.text;
      }
      return work({ request: req, env: e, config, ctx: ctx2, member: who.member, body, bodyText, match });
    })(request, env, match, ctx),
  );
}

/** The path's `:id` when it has the expected form. */
const param = (match: URLPatternResult, pattern: RegExp): string | null => {
  const id = match.pathname.groups.id ?? "";
  return pattern.test(id) ? id : null;
};

/** The routes, with the live-layer calls and the block list injected so a test can watch them. */
function accountRoutesWith(deps: AccountDeps): readonly Route[] {
  /**
   * Sign out (this session) or sign out everywhere. Any live session may end itself, so an Entra user, a deleting
   * member and one the lockout refuses can all sign out. A dead or missing session still gets the cookies cleared,
   * so the hint never outlives the session it stood beside.
   */
  const signOut = (everywhere: boolean) =>
    withConfig(async (request, env, config) => {
      const body = await write(request, config, emptyBody);
      if (!body.ok) return body.response;
      const flood = await limited(env, "RL_MEMBER_IP", request, config);
      if (flood) return flood;
      const cleared = signedOutCookies({ everywhere });
      const { cookie, sessions, view } = await sessionView(request, env, config);
      if (!cookie || !view) return withCookies(fail("auth_required"), cleared);
      const tooMany = await limited(env, "RL_MEMBER", request, config, view.userId);
      if (tooMany) return tooMany;
      if (everywhere) {
        await sessions.destroyAll(view.userId);
        await endSessions(deps, env, view.userId);
      } else {
        await sessions.destroy(cookie);
        if (view.publicId) {
          await endSessions(deps, env, view.userId, { bySession: view.publicId });
        }
      }
      return withCookies(json({ signedIn: false }), cleared);
    });

  return [
    route(
      ["GET"],
      "/api/me",
      "api",
      withConfig(async (request, env, config) => {
        // The coarse per-IP meter first, so no settings or session read goes unmetered; the member's own after it.
        const flood = await limited(env, "RL_MEMBER_IP", request, config);
        if (flood) return flood;
        const cookie = readCookie(request, SESSION_COOKIE);
        if (!cookie && !config.graph && isLocalOrigin(config.origin) && isLocalRequest(request)) {
          return json({ ...MOCK_ME, launchMode: (await launchState(env)).mode });
        }
        const { sessions, view } = await sessionView(request, env, config);
        const tooMany = view ? await limited(env, "RL_MEMBER", request, config, view.userId) : null;
        if (tooMany) return tooMany;
        if (view && view.tid !== "email" && config.graph) {
          return json({ source: "graph", signedIn: true, email: view.email });
        }
        const { mode: launchMode } = await launchState(env);
        // C(d): a deleting member sees their deletion and can restore; every other refusal reads as signed out.
        const who = view ? await memberOf(view, env, config, sessions, { allowDeleting: true }) : null;
        // A read never clears a cookie: a slow GET that resolved before a sign-in rotated the session would otherwise
        // clear the new one. Only a write or an explicit sign-out clears.
        if (!who?.ok) return json({ source: config.fileSource, signedIn: false, launchMode });
        const { member } = who;
        // `?today`: Settings alone asks for the day's count, so no other page load wakes the guard.
        const today = new URL(request.url).searchParams.has("today");
        const [summary, decksUsed] = await Promise.all([
          sessions.summary(member.userId),
          today ? conversionsToday(env, member.userId) : undefined,
        ]);
        const vars = env as unknown as Record<string, unknown>;
        const caps = resolveCaps(vars, capOverridesOf(await readSettings(env)));
        return json({
          source: config.fileSource,
          signedIn: true,
          email: member.email,
          admin: member.admin,
          launchMode,
          status: member.status,
          deleteAfter: member.status === "deleting" ? member.deleteAfter : null,
          deleteGraceDays: config.account.deleteGraceDays,
          passkeys: summary.passkeys,
          quota: { used: summary.usedBytes, total: summary.quotaBytes ?? config.library.quotaBytes },
          limits: {
            fileBytes: config.library.maxFileBytes,
            decksDay: member.admin ? caps.convert_admin_day : caps.convert_user_day,
            decksUsed,
          },
          userHandle: userHandle(member.userId),
        });
      }),
    ),

    route(["POST"], "/api/me/signout", "api", signOut(false)),
    // AUTH-13: every session of the user, every live screen, and the known-device cookie.
    route(["POST"], "/api/me/signout-all", "api", signOut(true)),

    memberRoute(["GET"], "/api/me/sessions", {}, async ({ env, config, member }) =>
      json(await servicesFor(env, config).sessions.list(member.userId, member.session.hash)),
    ),

    memberRoute(["DELETE"], "/api/me/sessions/:id", { body: emptyBody }, async ({ env, config, member, match }) => {
      const id = param(match, PUBLIC_ID);
      // This device signs out through /api/me/signout, which also clears its cookies.
      if (!id || id === member.session.publicId) return fail("bad_request");
      if (!(await servicesFor(env, config).sessions.destroyPublic(member.userId, id))) return fail("not_found");
      await endSessions(deps, env, member.userId, { bySession: id });
      return noContent();
    }),

    memberRoute(["GET"], "/api/me/passkeys", {}, async ({ env, member }) =>
      json(await listPasskeys(dbOf(env.DB), member.userId)),
    ),

    memberRoute(
      ["PATCH"],
      "/api/me/passkeys/:id",
      { body: renamePasskeyBody },
      async ({ env, member, body, match }) => {
        const id = param(match, CREDENTIAL_ID);
        if (!id) return fail("bad_request");
        return (await renamePasskey(dbOf(env.DB), member.userId, id, body.name))
          ? json({ id, name: body.name })
          : fail("not_found");
      },
    ),

    // C+R: a stolen session alone cannot remove the member's passkeys.
    memberRoute(["DELETE"], "/api/me/passkeys/:id", { body: emptyBody }, async ({ env, config, member, match }) => {
      const id = param(match, CREDENTIAL_ID);
      if (!id) return fail("bad_request");
      const stale = requireFresh(member, config);
      if (stale) return stale;
      return (await deletePasskey(dbOf(env.DB), member.userId, id)) ? noContent() : fail("not_found");
    }),

    // The guarded restore. A closed account's address is blocked, so it cannot undo its own close.
    memberRoute(
      ["POST"],
      "/api/me/restore",
      { body: emptyBody, allowDeleting: true },
      async ({ env, config, ctx, member }) => {
        if (await deps.isBlocked(env, member.emailNorm)) return fail("restore_too_late");
        const restored = member.status === "active" || (await servicesFor(env, config).sessions.restore(member.userId));
        if (restored) await judgePublic(env, member.userId, ctx);
        return restored ? json({ signedIn: true, deleting: false }) : fail("restore_too_late");
      },
    ),

    // Subject access: the user's own audit rows, most recently recorded first, a page at a time (DATA-05). A member
    // passes C; an Entra user needs the Graph configuration, as before accounts.
    route(
      ["GET"],
      "/api/me/audit",
      "api",
      withConfig(async (request, env, config) => {
        const query = auditPageQuery.safeParse(Object.fromEntries(new URL(request.url).searchParams));
        if (!query.success) return fail("bad_request");
        const flood = await limited(env, "RL_MEMBER_IP", request, config);
        if (flood) return flood;
        const { sessions, view } = await sessionView(request, env, config);
        if (!view) return fail("auth_required");
        if (view.tid === "email") {
          const who = await memberOf(view, env, config, sessions);
          if (!who.ok) return who.response;
        } else if (!config.graph) return fail("source_unavailable");
        const tooMany = await limited(env, "RL_MEMBER", request, config, view.userId);
        if (tooMany) return tooMany;
        const { limit, beforeId } = query.data;
        const rows = await auditFor(env).forUser(view.userId, limit, beforeId);
        return json({ rows: rows.map(auditRecord), nextId: rows.length === limit ? (rows.at(-1)?.id ?? null) : null });
      }),
    ),

    // Erasure (DATA-05). An Entra user is erased now: the user row, grant and sessions go, and audit rows keep the
    // session and lose the person. An email member starts the deletion grace instead, and the purge removes them with
    // their R2 objects.
    route(
      ["DELETE"],
      "/api/me",
      "api",
      withConfig(async (request, env, config, ctx) => {
        const body = await write(request, config, emptyBody);
        if (!body.ok) return body.response;
        const flood = await limited(env, "RL_MEMBER_IP", request, config);
        if (flood) return flood;
        const { sessions, vault, view } = await sessionView(request, env, config);
        if (!view) return fail("auth_required");
        const { userId } = view;
        if (view.tid === "email") {
          // C, with the lockout read fresh: a suspended or locked-out member is signed out here too.
          const who = await memberOf(view, env, config, sessions, { fresh: true });
          if (!who.ok) return who.response;
          // C+R: a stolen or shared session alone cannot start the deletion.
          const stale = requireFresh(who.member, config);
          if (stale) return stale;
          const deleteAfter = Date.now() + config.account.deleteGraceDays * DAY_MS;
          await sessions.requestDeletion(userId, deleteAfter, view.hash);
          // Before anything that can fail: the member has to learn of it while it can be stopped.
          const mailer = await mailerFor(env, config, ctx);
          void mailer({
            to: who.member.emailNorm,
            ...deletionScheduled({ deleteAfter }, templateConfig(config)),
          });
          await judgePublic(env, userId);
          await endSessions(deps, env, userId);
          return json({ signedIn: true, deleting: true });
        }
        if (!config.graph) return fail("source_unavailable");
        const audit = auditFor(env);
        // Recorded first and not best effort: an erasure nobody can later see is worse than a failed one.
        await audit.record(accountEvent("user.erased", userId, Date.now()));
        if (await vault.has(userId)) await recordBestEffort(env, accountEvent("grant.deleted", userId, Date.now()));
        // Before the user row goes: its sessions are found through the user id, which the delete clears.
        await audit.anonymizeUser(userId);
        await sessions.deleteUser(userId);
        return withCookies(json({ signedIn: false }), signedOutCookies({ everywhere: true }));
      }),
    ),
  ];
}

export const accountRoutes: readonly Route[] = accountRoutesWith(defaultDeps);
