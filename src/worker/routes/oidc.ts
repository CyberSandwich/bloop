// Sign in with Google or Microsoft, and the connections of an account (seam: auth; AUTH-24 to AUTH-30). A provider is
// dark until its client id and secret are set. A known identity signs in. An unknown one is never linked on the
// provider's word: it needs a code mailed to the address the provider vouches for, which also admits an open invite.
// An address with no account and no invite, an unverified address and a refused identity all take the same road, with
// a code that is never mailed, so the answer says nothing about who has an account (AUTH-30).

import { z } from "zod";
import { oidcVerifyBody } from "../../shared/contract/requests-signin.ts";
import { issueCode, verifyCode } from "../auth/codes.ts";
import {
  clearCookie,
  OIDC_COOKIE,
  OIDC_LINK_COOKIE,
  openCookie,
  readCookie,
  sealCookie,
  setCookie,
  withCookies,
} from "../auth/cookies.ts";
import { dbOf, isConstraintError } from "../auth/db.ts";
import { mailerFor, templateConfig } from "../auth/email.ts";
import { normalizeEmail } from "../auth/email-norm.ts";
import { acceptStatements, type LiveInvite, liveInviteByEmail } from "../auth/invites.ts";
import { requireFresh, resolveMember } from "../auth/member.ts";
import { PENDING_SECONDS } from "../auth/oauth.ts";
import {
  type Asserted,
  beginLogin,
  connectionsOf,
  disconnect,
  finishLogin,
  identityInsert,
  identityOwner,
  linkIdentity,
  touchIdentity,
} from "../auth/oidc.ts";
import { deviceLabel, PUBLIC_ID } from "../auth/sessions.ts";
import { admits, nextFor, type SignInWho, safeNext, signInWho, startSession } from "../auth/signin.ts";
import { signInConnected, signinCode } from "../auth/templates.ts";
import type { Config, OidcConfig, OidcProvider } from "../config.ts";
import type { Env } from "../env.ts";
import { fail, json, noContent, redirect } from "../http.ts";
import { newRef } from "../ids.ts";
import { launchState } from "../mode.ts";
import { type Route, route } from "../router.ts";
import { memberRoute } from "./account.ts";
import { emptyBody, limited, netHash, withConfig, write } from "./common.ts";

const PROVIDERS = ["google", "microsoft"] as const satisfies readonly OidcProvider[];
const NAME: Record<OidcProvider, string> = { google: "Google", microsoft: "Microsoft" };
const providerOf = (value: string | undefined): OidcProvider | null => PROVIDERS.find((p) => p === value) ?? null;

/** What a sign-in carries across the provider's redirect, sealed: the OAuth state, and who it is for. */
const flowShape = z.object({
  state: z.string(),
  nonce: z.string(),
  verifier: z.string(),
  expiresAt: z.number(),
  provider: z.enum(PROVIDERS),
  mode: z.enum(["signin", "link"]),
  /** link: the member whose session started it. */
  userId: z.string().nullable(),
  next: z.string(),
});

/** The identity waiting for the code mailed to its address; `emailNorm` is a placeholder when nothing was mailed. */
const waitingShape = z.object({
  provider: z.enum(PROVIDERS),
  issuer: z.string(),
  subject: z.string(),
  email: z.string().nullable(),
  hd: z.string().nullable(),
  emailNorm: z.string(),
  challengeId: z.string(),
  expiresAt: z.number(),
  next: z.string(),
});

type Handler = (
  request: Request,
  env: Env,
  config: Config,
  ctx: ExecutionContext,
  setup: { oidc: OidcConfig; pepper: string },
) => Response | Promise<Response>;

/** A provider that is not set up is an unknown path; so is a Worker without CODE_PEPPER (no code can be made). */
const withProvider = (provider: OidcProvider, handler: Handler) =>
  withConfig((request, env, config, ctx) => {
    const { oidc } = config.account;
    const pepper = config.secrets.codePepper;
    if (!oidc?.clients[provider] || !pepper) return fail("not_found");
    return handler(request, env, config, ctx, { oidc, pepper });
  });

/** The sign-in page at one of its steps, with the checked page asked for, which a new start from there carries on. */
const signinAt = (step: string, next?: string) =>
  `/signin${next ? `?next=${encodeURIComponent(next)}` : ""}#oidc=${step}`;

/** Where a failed sign-in or connection lands: the page it came from, which says so in one line. */
const failedAt = (mode: "signin" | "link", next?: string): Response =>
  withCookies(redirect(mode === "link" ? "/account#connect=failed" : signinAt("failed", next)), [
    clearCookie(OIDC_COOKIE),
  ]);

async function seal(oidc: OidcConfig, name: string, payload: unknown, seconds: number): Promise<string> {
  return setCookie(name, await sealCookie(oidc.cookieKey, name, payload), seconds);
}

async function begin(
  provider: OidcProvider,
  setup: { oidc: OidcConfig },
  config: Config,
  flow: { mode: "signin" | "link"; userId: string | null; next: string },
) {
  const began = await beginLogin(provider, setup.oidc, config, Date.now());
  if (!began) return null;
  const cookie = await seal(setup.oidc, OIDC_COOKIE, { ...began.pending, provider, ...flow }, PENDING_SECONDS);
  return { url: began.url, cookie };
}

const startSignIn = (provider: OidcProvider) =>
  withProvider(provider, async (request, env, config, _ctx, setup) => {
    const tooMany = await limited(env, "RL_AUTH", request, config);
    if (tooMany) return tooMany;
    const next = safeNext(new URL(request.url).searchParams.get("next") ?? undefined);
    const started = await begin(provider, setup, config, { mode: "signin", userId: null, next });
    return started ? withCookies(redirect(started.url), [started.cookie]) : fail("not_found");
  });

/** Who a verified address may become by this sign-in: a member, or the holder of an open invite. */
type Target = { kind: "member"; who: Extract<SignInWho, { kind: "member" }> } | { kind: "invite"; invite: LiveInvite };

async function targetFor(env: Env, config: Config, pepper: string, emailNorm: string): Promise<Target | null> {
  const who = await signInWho(env, config, pepper, emailNorm, await launchState(env, { fresh: true }));
  if (who?.kind === "member") return { kind: "member", who };
  // The first admin signs in by code (AUTH-20); a provider never creates one.
  if (who) return null;
  const invite = await liveInviteByEmail(dbOf(env.DB), emailNorm, Date.now());
  return invite && (await admits(env, config, pepper, emailNorm)) ? { kind: "invite", invite } : null;
}

/**
 * The step every unknown identity takes: a code row is made, and mailed only when the verified address has an account
 * or an open invite. The browser lands on the code field either way.
 */
async function codeStep(
  request: Request,
  env: Env,
  config: Config,
  ctx: ExecutionContext,
  setup: { oidc: OidcConfig; pepper: string },
  flow: { next: string },
  a: Asserted,
): Promise<Response> {
  const emailNorm = a.verified && a.email ? normalizeEmail(a.email) : null;
  const target = emailNorm ? await targetFor(env, config, setup.pepper, emailNorm) : null;
  const address = target && emailNorm ? emailNorm : `void:${newRef()}`;
  const ttl = config.account.codeTtlSeconds;
  const issued = await issueCode(
    dbOf(env.DB),
    setup.pepper,
    { purpose: "signin", emailNorm: address, known: false },
    ttl,
  );
  if (issued.limited) return failedAt("signin", flow.next);
  if (target) {
    const mail = signinCode({ code: issued.code }, templateConfig(config));
    void (await mailerFor(env, config, ctx))({ to: address, ...mail, codeScope: await netHash(request, config) });
  }
  const waiting = {
    provider: a.provider,
    issuer: a.issuer,
    subject: a.subject,
    email: a.email,
    hd: a.hd,
    emailNorm: address,
    challengeId: issued.challengeId,
    expiresAt: issued.expiresAt,
    next: flow.next,
  };
  return withCookies(redirect(signinAt(a.provider, flow.next)), [
    clearCookie(OIDC_COOKIE),
    await seal(setup.oidc, OIDC_LINK_COOKIE, waiting, ttl),
  ]);
}

const callback = (provider: OidcProvider) =>
  withProvider(provider, async (request, env, config, ctx, setup) => {
    const tooMany = await limited(env, "RL_AUTH", request, config);
    if (tooMany) return tooMany;
    const sealed = readCookie(request, OIDC_COOKIE);
    const opened = sealed ? flowShape.safeParse(await openCookie(setup.oidc.cookieKey, OIDC_COOKIE, sealed)) : null;
    // A callback on one provider's path with the other's state is a mix-up, refused like a missing cookie (AUTH-26).
    if (!opened?.success || opened.data.provider !== provider) return failedAt("signin");
    const flow = opened.data;
    const finished = await finishLogin(provider, setup.oidc, config, new URL(request.url), flow);
    if (!finished.ok) return failedAt(flow.mode, flow.next);
    const a = finished.asserted;
    const db = dbOf(env.DB);
    const now = Date.now();

    if (flow.mode === "link") {
      const who = await resolveMember(request, env, config);
      if (!who.ok || who.member.userId !== flow.userId) return failedAt("link");
      if (!(await linkIdentity(db, flow.userId, a, now))) return failedAt("link");
      const mailer = await mailerFor(env, config, ctx);
      const notice = signInConnected(
        { provider: NAME[provider], label: deviceLabel(request.headers.get("User-Agent")), at: now },
        templateConfig(config),
      );
      void mailer({ to: who.member.emailNorm, ...notice });
      return withCookies(redirect("/account#connect=ok"), [clearCookie(OIDC_COOKIE)]);
    }

    const owner = await identityOwner(db, a.issuer, a.subject);
    const who = owner
      ? await signInWho(env, config, setup.pepper, owner.emailNorm, await launchState(env, { fresh: true }))
      : null;
    if (who?.kind !== "member") return codeStep(request, env, config, ctx, setup, flow, a);
    await touchIdentity(db, a.issuer, a.subject, now);
    const cookies = await startSession(env, config, setup.pepper, request, who, provider);
    return withCookies(redirect(nextFor(who, flow.next)), [...cookies, clearCookie(OIDC_COOKIE)]);
  });

/** The code mailed after a provider sign-in: it links the identity and signs in, or accepts the open invite. */
const verify = withConfig(async (request, env, config) => {
  const { oidc } = config.account;
  const pepper = config.secrets.codePepper;
  if (!oidc || !pepper) return fail("not_found");
  // No challenge id: the code is checked against the one the sealed cookie names, so no other code can stand in.
  const body = await write(request, config, oidcVerifyBody);
  if (!body.ok) return body.response;
  const tooMany = await limited(env, "RL_CODE", request, config);
  if (tooMany) return tooMany;
  const sealed = readCookie(request, OIDC_LINK_COOKIE);
  const opened = sealed ? waitingShape.safeParse(await openCookie(oidc.cookieKey, OIDC_LINK_COOKIE, sealed)) : null;
  const now = Date.now();
  if (!opened?.success || opened.data.expiresAt <= now) return fail("code_invalid");
  const waiting = opened.data;
  const db = dbOf(env.DB);
  // Only the code made for this identity counts: another challenge's valid code links nothing (AUTH-25).
  const row = await verifyCode(db, pepper, { id: waiting.challengeId, purpose: "signin", code: body.value.code });
  if (!row) return fail("code_invalid");
  // Eligibility is read again, fresh: a code made before a suspension or a revoke signs nobody in.
  const target = await targetFor(env, config, pepper, row.emailNorm);
  if (!target) return fail("code_invalid");
  const a: Asserted = { ...waiting, verified: true };
  try {
    const next = target.kind === "member" ? nextFor(target.who, waiting.next) : waiting.next;
    const cookies =
      target.kind === "member"
        ? await startSession(env, config, pepper, request, target.who, a.provider, [
            identityInsert(db, target.who.userId, a, now),
          ])
        : await acceptByProvider(env, config, pepper, request, target.invite, a, now);
    return withCookies(json({ signedIn: true, next }), [...cookies, clearCookie(OIDC_LINK_COOKIE)]);
  } catch (error) {
    // The identity or the address was taken first, or the invite died: the batch wrote nothing.
    if (isConstraintError(error)) return fail("code_invalid");
    throw error;
  }
});

/** A new member, the invite accepted and the identity linked, in the one batch of the session (INV-04). */
function acceptByProvider(
  env: Env,
  config: Config,
  pepper: string,
  request: Request,
  invite: LiveInvite,
  a: Asserted,
  now: number,
): Promise<string[]> {
  const db = dbOf(env.DB);
  const userId = newRef();
  return startSession(env, config, pepper, request, { userId, epoch: 0 }, a.provider, [
    ...acceptStatements(db, invite, userId, now),
    identityInsert(db, userId, a, now),
  ]);
}

const providerFor = (match: URLPatternResult) => providerOf(match.pathname.groups.provider);

const connections = [
  memberRoute(["GET"], "/api/me/connections", {}, async ({ env, config, member }) =>
    json({
      connections: await connectionsOf(dbOf(env.DB), member.userId),
      available: PROVIDERS.filter((p) => config.account.oidc?.clients[p]),
    }),
  ),

  // C+R: a stolen session alone cannot connect a sign-in of the thief's own. The callback checks the same member.
  memberRoute(
    ["POST"],
    "/api/me/connections/:provider/start",
    { body: emptyBody },
    async ({ config, member, match }) => {
      const [provider, oidc] = [providerFor(match), config.account.oidc];
      if (!provider || !oidc?.clients[provider]) return fail("not_found");
      const stale = requireFresh(member, config);
      if (stale) return stale;
      const started = await begin(provider, { oidc }, config, {
        mode: "link",
        userId: member.userId,
        next: "/account",
      });
      return started ? withCookies(json({ url: started.url }), [started.cookie]) : fail("not_found");
    },
  ),

  memberRoute(["DELETE"], "/api/me/connections/:id", { body: emptyBody }, async ({ env, config, member, match }) => {
    const id = match.pathname.groups.id ?? "";
    if (!PUBLIC_ID.test(id)) return fail("bad_request");
    const stale = requireFresh(member, config);
    if (stale) return stale;
    return (await disconnect(dbOf(env.DB), member.userId, id)) ? noContent() : fail("not_found");
  }),
];

export const oidcRoutes: readonly Route[] = [
  ...PROVIDERS.flatMap((provider) => [
    route(["GET"], `/auth/${provider}/start`, "api", startSignIn(provider)),
    route(["GET"], `/auth/${provider}/callback`, "api", callback(provider)),
  ]),
  route(["POST"], "/api/auth/oidc/verify", "api", verify),
  ...connections,
];
