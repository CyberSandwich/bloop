// Sign-in by emailed code or passkey and the invite flow (seam: auth; AUTH-10, AUTH-12, AUTH-20, INV-01 to INV-05,
// MODE-01). Every route here is public: write checks, the platform limit, Turnstile where mail leaves, then D1.

import { passkeyOptionsBody } from "../../shared/contract/requests.ts";
import {
  codeRequestBody,
  codeVerifyBody,
  inviteAcceptBody,
  invitePeekBody,
  passkeyVerifyBody,
} from "../../shared/contract/requests-signin.ts";
import { isKnown, issueCode, verifyCode, withCode } from "../auth/codes.ts";
import { DEVICE_COOKIE, readCookie, SESSION_COOKIE, withCookies } from "../auth/cookies.ts";
import { dbOf, isConstraintError, isForeignKeyError } from "../auth/db.ts";
import { mailerFor, templateConfig } from "../auth/email.ts";
import { maskEmail, normalizeEmail } from "../auth/email-norm.ts";
import { acceptStatements, liveInviteById, liveInviteByToken, placeLeft } from "../auth/invites.ts";
import { resolveMember } from "../auth/member.ts";
import { passkeyById, passkeysOf, usedPasskey } from "../auth/passkeys.ts";
import { servicesFor } from "../auth/services.ts";
import { admits, nextFor, safeNext, signInWho, startSession, userInsert } from "../auth/signin.ts";
import { codesReach, type SignupWho, signupWho } from "../auth/signup.ts";
import { signinCode } from "../auth/templates.ts";
import { verifyTurnstile } from "../auth/turnstile.ts";
import { assertionCeremony, consumeChallenge, logRefusal, verifyAssertion } from "../auth/webauthn.ts";
import type { Config } from "../config.ts";
import type { Env } from "../env.ts";
import { fail, json } from "../http.ts";
import { newRef } from "../ids.ts";
import { launchState } from "../mode.ts";
import { type Route, route } from "../router.ts";
import { spendWithSettings } from "../spend/guard.ts";
import { limited, netHash, withConfig, write } from "./common.ts";

/** The widget's action per form: a token made for one cannot pass another (turnstile.ts). The sign-in page sets the same. */
const ACTION = { signin: "signin", invite: "invite" } as const;

type Handler = (
  request: Request,
  env: Env,
  config: Config,
  ctx: ExecutionContext,
  pepper: string,
) => Response | Promise<Response>;

/** Fails closed like an invalid configuration when CODE_PEPPER is unset: no code can be made or checked without it. */
const withPepper = (handler: Handler) =>
  withConfig((request, env, config, ctx) => {
    const pepper = config.secrets.codePepper;
    if (!pepper) {
      console.error("code pepper missing");
      return fail("internal");
    }
    return handler(request, env, config, ctx, pepper);
  });

async function turnstileRefused(
  config: Config,
  request: Request,
  token: string,
  action: (typeof ACTION)[keyof typeof ACTION],
): Promise<Response | null> {
  return (await verifyTurnstile(config, token, { request, action })).ok ? null : fail("turnstile_failed");
}

/** 202 with the challenge id: the one answer for every well-formed address, member or not (AUTH-10). */
const challenged = (config: Config, id: string, more: object = {}): Response =>
  json({ challengeId: id, ttlSeconds: config.account.codeTtlSeconds, ...more }, 202);

const codeRequest = withPepper(async (request, env, config, ctx, pepper) => {
  const body = await write(request, config, codeRequestBody);
  if (!body.ok) return body.response;
  const tooMany = await limited(env, "RL_CODE", request, config);
  if (tooMany) return tooMany;
  const emailNorm = normalizeEmail(body.value.email);
  if (!emailNorm) return fail("email_invalid");
  const refused = await turnstileRefused(config, request, body.value.turnstile, ACTION.signin);
  if (refused) return refused;

  // The same reads and the same bucket write for every address; only the mail differs, and it leaves from waitUntil.
  const [state, mailer, scope, codes] = await Promise.all([
    launchState(env),
    mailerFor(env, config, ctx),
    netHash(request, config),
    codesReach(env, config),
  ]);
  const [existing, newcomer] = await Promise.all([
    signInWho(env, config, pepper, emailNorm, state),
    signupWho(env, config, pepper, emailNorm),
  ]);
  const who = existing ?? newcomer;
  const known =
    who?.kind === "member" && (await isKnown(readCookie(request, DEVICE_COOKIE), pepper, who.userId, who.epoch));
  const issued = await issueCode(
    dbOf(env.DB),
    pepper,
    { purpose: "signin", emailNorm, known },
    config.account.codeTtlSeconds,
  );
  if (issued.limited) return fail("rate_limited", undefined, issued.retryAfterSeconds);
  if (who && who.kind !== "full") {
    const email = signinCode({ code: issued.code }, templateConfig(config));
    // Neither an account nor an invite: the send counts on what people with neither share.
    void mailer({ to: emailNorm, ...email, codeScope: scope, stranger: who.kind === "signup" });
  }
  return challenged(config, issued.challengeId, { codes });
});

const codeVerify = withPepper(async (request, env, config, _ctx, pepper) => {
  const body = await write(request, config, codeVerifyBody);
  if (!body.ok) return body.response;
  const tooMany = await limited(env, "RL_CODE", request, config);
  if (tooMany) return tooMany;
  const db = dbOf(env.DB);
  const row = await verifyCode(db, pepper, { id: body.value.challengeId, purpose: "signin", code: body.value.code });
  if (!row) return fail("code_invalid");
  return withCode(db, row.id, async () => {
    // Eligibility is read again with a fresh mode: a code issued before a lockout or a suspension signs nobody in.
    const who =
      (await signInWho(env, config, pepper, row.emailNorm, await launchState(env, { fresh: true }))) ??
      (await signupWho(env, config, pepper, row.emailNorm, { fresh: true }));
    if (!who) return fail("code_invalid");
    // The code proved the mailbox, so only its owner learns that no place is left.
    if (who.kind === "full") return fail("signup_full");
    try {
      const cookies =
        who.kind === "member"
          ? await startSession(env, config, pepper, request, who, "code")
          : who.kind === "bootstrap"
            ? await bootstrap(env, config, pepper, request, row.emailNorm)
            : await signUp(env, config, pepper, request, row.emailNorm, who);
      return withCookies(json({ signedIn: true, next: nextFor(who, body.value.next) }), cookies);
    } catch (error) {
      // The last place went, or the invite died, after the check above: nothing was written.
      if (isForeignKeyError(error)) return fail(who.kind === "signup" ? "signup_full" : "code_invalid");
      // The unique address lost a race (AUTH-20): the address has a user now, so this code signs nobody in.
      if (isConstraintError(error)) return fail("code_invalid");
      throw error;
    }
  });
});

/** AUTH-20: the user and its session in one batch; a second user for the address fails the unique index. */
function bootstrap(env: Env, config: Config, pepper: string, request: Request, emailNorm: string): Promise<string[]> {
  const userId = newRef();
  const insert = userInsert(dbOf(env.DB), { id: userId, email: emailNorm, emailNorm, now: Date.now() });
  return startSession(env, config, pepper, request, { userId, epoch: 0 }, "code", [insert]);
}

/** AUTH-31: the member, inserted only while a place is left (or its invite lives), and its session in one batch. */
function signUp(
  env: Env,
  config: Config,
  pepper: string,
  request: Request,
  emailNorm: string,
  who: Exclude<SignupWho, { kind: "full" }>,
): Promise<string[]> {
  const [db, userId, now] = [dbOf(env.DB), newRef(), Date.now()];
  const insert =
    who.kind === "invite"
      ? acceptStatements(db, who.invite, userId, now)
      : [
          userInsert(
            db,
            { id: userId, email: emailNorm, emailNorm, now },
            placeLeft(config.account.previewInviteCap, now),
          ),
        ];
  return startSession(env, config, pepper, request, { userId, epoch: 0 }, "code", insert);
}

const invitePeek = withConfig(async (request, env, config) => {
  const body = await write(request, config, invitePeekBody);
  if (!body.ok) return body.response;
  const tooMany = await limited(env, "RL_INVITE", request, config);
  if (tooMany) return tooMany;
  const live = await liveInviteByToken(dbOf(env.DB), body.value.token, Date.now());
  // Nothing is written (INV-03), and a dead token reads exactly as an unknown one (INV-04).
  return live ? json({ valid: true, hint: maskEmail(live.emailNorm) }) : fail("invite_dead");
});

/** The invitee must not be signed in as someone else: verify would replace that session. Checked at accept and at verify. */
async function signedInAsAnother(request: Request, env: Env, config: Config, emailNorm: string): Promise<boolean> {
  const cookie = readCookie(request, SESSION_COOKIE);
  const current = cookie ? await servicesFor(env, config).sessions.lookup(cookie) : null;
  return current !== null && current.emailNorm !== emailNorm;
}

const inviteAccept = withPepper(async (request, env, config, ctx, pepper) => {
  const body = await write(request, config, inviteAcceptBody);
  if (!body.ok) return body.response;
  const tooMany = await limited(env, "RL_INVITE", request, config);
  if (tooMany) return tooMany;
  const refused = await turnstileRefused(config, request, body.value.turnstile, ACTION.invite);
  if (refused) return refused;
  const db = dbOf(env.DB);
  const invite = await liveInviteByToken(db, body.value.token, Date.now());
  if (!invite) return fail("invite_dead");
  if (await signedInAsAnother(request, env, config, invite.emailNorm)) return fail("invite_refused");
  if (!(await admits(env, config, pepper, invite.emailNorm))) return fail("invite_not_admitted");
  const member = await db.prepare("SELECT 1 AS hit FROM app_user WHERE email_norm = ?").bind(invite.emailNorm).first();
  if (member) return fail("already_member");
  // The code goes to the invite's own address, whoever holds the link (INV-02).
  const issued = await issueCode(
    db,
    pepper,
    { purpose: "invite", emailNorm: invite.emailNorm, inviteId: invite.id },
    config.account.codeTtlSeconds,
  );
  if (issued.limited) return fail("rate_limited", undefined, issued.retryAfterSeconds);
  const mailer = await mailerFor(env, config, ctx);
  const email = signinCode({ code: issued.code }, templateConfig(config));
  void mailer({ to: invite.emailNorm, ...email, codeScope: await netHash(request, config) });
  return challenged(config, issued.challengeId);
});

const inviteVerify = withPepper(async (request, env, config, _ctx, pepper) => {
  const body = await write(request, config, codeVerifyBody);
  if (!body.ok) return body.response;
  const tooMany = await limited(env, "RL_INVITE", request, config);
  if (tooMany) return tooMany;
  const db = dbOf(env.DB);
  const row = await verifyCode(db, pepper, { id: body.value.challengeId, purpose: "invite", code: body.value.code });
  if (!row) return fail("invite_dead");
  return withCode(db, row.id, async () => {
    const now = Date.now();
    const invite = row.inviteId ? await liveInviteById(db, row.inviteId, now) : null;
    if (!invite) return fail("invite_dead");
    if (await signedInAsAnother(request, env, config, invite.emailNorm)) return fail("invite_refused");
    if (!(await admits(env, config, pepper, invite.emailNorm))) return fail("invite_not_admitted");
    const userId = newRef();
    try {
      const cookies = await startSession(
        env,
        config,
        pepper,
        request,
        { userId, epoch: 0 },
        "code",
        acceptStatements(db, invite, userId, now),
      );
      return withCookies(json({ signedIn: true, next: safeNext(body.value.next) }), cookies);
    } catch (error) {
      // A revoke or a second account won the race: the batch wrote nothing, and the invite reads as dead (INV-04).
      if (isConstraintError(error)) return fail("invite_dead");
      throw error;
    }
  });
});

/** AUTH-12: the options of an assertion ceremony. Sign-in is open to anyone; reauth names a live member's own credentials. */
const passkeyOptions = withConfig(async (request, env, config) => {
  const body = await write(request, config, passkeyOptionsBody);
  if (!body.ok) return body.response;
  const tooMany = await limited(env, "RL_PASSKEY", request, config);
  if (tooMany) return tooMany;
  const db = dbOf(env.DB);
  let who: Parameters<typeof assertionCeremony>[2] = { purpose: "signin" };
  if (body.value.purpose === "reauth") {
    const member = await resolveMember(request, env, config);
    if (!member.ok) return member.response;
    const credentials = await passkeysOf(db, member.member.userId);
    if (credentials.length === 0) return fail("passkey_invalid");
    who = { purpose: "reauth", userId: member.member.userId, credentials };
  } else {
    // Open to anyone and writes D1 rows: one network's count, so its bill has a bound.
    const spend = await spendWithSettings(env);
    const taken = await spend.take("passkey_options", 1, await netHash(request, config));
    if (!taken.ok && taken.reason === "cap_hit") return fail("rate_limited", undefined, taken.retryAfterSeconds);
  }
  const { options, challengeId: id, cookie } = await assertionCeremony(db, config, who, Date.now());
  return withCookies(json({ options, challengeId: id }), [cookie]);
});

const passkeyVerify = withPepper(async (request, env, config, _ctx, pepper) => {
  const body = await write(request, config, passkeyVerifyBody);
  if (!body.ok) return body.response;
  const tooMany = await limited(env, "RL_PASSKEY", request, config);
  if (tooMany) return tooMany;
  const db = dbOf(env.DB);
  const now = Date.now();
  const challenge = await consumeChallenge(
    db,
    request,
    { id: body.value.challengeId, purpose: "signin", userId: null },
    now,
  );
  const stored = challenge ? await passkeyById(db, body.value.credential.id) : null;
  const verified =
    challenge && stored ? await verifyAssertion(config, challenge, body.value.credential, stored, "signin") : null;
  if (challenge && !stored) logRefusal("unknown_credential", "signin");
  if (!stored || !verified) return fail("passkey_invalid");
  // Eligibility is read again, fresh, as for a code: a passkey of a suspended, blocked or locked-out member signs nobody in.
  const owner = await db
    .prepare("SELECT email_norm FROM app_user WHERE id = ?")
    .bind(stored.userId)
    .first<{ email_norm: string }>();
  const who = owner
    ? await signInWho(env, config, pepper, owner.email_norm, await launchState(env, { fresh: true }))
    : null;
  if (who?.kind !== "member") {
    logRefusal("not_member", "signin");
    return fail("passkey_invalid");
  }
  await usedPasskey(db, stored.userId, stored.id, verified.counter, verified.backedUp, now);
  const cookies = await startSession(env, config, pepper, request, who, `passkey:${stored.id}`);
  return withCookies(json({ signedIn: true, next: nextFor(who, body.value.next) }), cookies);
});

export const signinRoutes: readonly Route[] = [
  route(["POST"], "/api/auth/passkey/options", "api", passkeyOptions),
  route(["POST"], "/api/auth/passkey/verify", "api", passkeyVerify),
  route(["POST"], "/api/auth/code/request", "api", codeRequest),
  route(["POST"], "/api/auth/code/verify", "api", codeVerify),
  route(["POST"], "/api/invite/peek", "api", invitePeek),
  route(["POST"], "/api/invite/accept", "api", inviteAccept),
  route(["POST"], "/api/invite/verify", "api", inviteVerify),
];
