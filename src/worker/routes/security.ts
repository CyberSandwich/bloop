// What a signed-in member does to prove and protect the account (seam: auth; AUTH-11, AUTH-12, AUTH-14): register a
// passkey, prove it is still them (reauth, by code or passkey), and move the account to another address. The revert
// link is the one public route: it must work from the old mailbox without a session.

import { DAY_MS } from "../../../public/js/shared/units.js";
import { reauthCodeBody, reauthPasskeyBody } from "../../shared/contract/requests.ts";
import { emailRequestBody, emailRevertBody, registerPasskeyBody } from "../../shared/contract/requests-account.ts";
import { deviceEpoch, issueCode, newDeviceValue, verifyCode } from "../auth/codes.ts";
import { deviceCookie, readCookie, SESSION_COOKIE, signedInCookies, withCookies } from "../auth/cookies.ts";
import { dbOf, isConstraintError } from "../auth/db.ts";
import { mailAdmins, mailerFor, templateConfig } from "../auth/email.ts";
import { maskEmail, normalizeEmail } from "../auth/email-norm.ts";
import { requireFresh } from "../auth/member.ts";
import { addPasskey, passkeyById, passkeysOf, usedPasskey } from "../auth/passkeys.ts";
import { endSessions, screenDeps } from "../auth/screens.ts";
import { servicesFor } from "../auth/services.ts";
import { deviceLabel, deviceName } from "../auth/sessions.ts";
import { admits } from "../auth/signin.ts";
import { emailBack, emailChangeCode, emailChanged, passkeyAdded, reauthCode } from "../auth/templates.ts";
import {
  consumeChallenge,
  logRefusal,
  registrationCeremony,
  verifyAssertion,
  verifyRegistration,
} from "../auth/webauthn.ts";
import type { Config } from "../config.ts";
import { fail, json } from "../http.ts";
import { type Route, route } from "../router.ts";
import { type MemberCall, memberRoute } from "./account.ts";
import { emptyBody, limited, netHash, withConfig, write } from "./common.ts";

/** How long the old address can undo an email change. */
const REVERT_DAYS = 7;

const PASSKEY = { limit: "RL_PASSKEY" } as const;
const CODES = { limit: "RL_CODE" } as const;

/** The pepper, or null: the caller answers `internal` like an invalid configuration, since no code can be made without it. */
const pepperOf = (config: Config): string | null => {
  const pepper = config.secrets.codePepper;
  if (!pepper) console.error("code pepper missing");
  return pepper;
};

const challenged = (config: Config, id: string): Response =>
  json({ challengeId: id, ttlSeconds: config.account.codeTtlSeconds }, 202);

/** A fresh proof: the presented session is replaced, keeping its public id, with this method and `reauthAt` now. */
async function reproved(call: MemberCall<unknown>, method: "code" | `passkey:${string}`): Promise<Response> {
  const { request, env, config, member } = call;
  const session = await servicesFor(env, config).sessions.create(member.userId, readCookie(request, SESSION_COOKIE), {
    method,
    label: deviceLabel(request.headers.get("User-Agent")),
    reauthAt: Date.now(),
    ...(member.session.publicId ? { publicId: member.session.publicId } : {}),
  });
  return withCookies(json({ reauthed: true }), signedInCookies(session, null));
}

const registerOptions = memberRoute(
  ["POST"],
  "/api/me/passkeys/options",
  { body: emptyBody, ...PASSKEY },
  async (call) => {
    const stale = requireFresh(call.member, call.config);
    if (stale) return stale;
    const db = dbOf(call.env.DB);
    const { member } = call;
    const existing = await passkeysOf(db, member.userId);
    const {
      options,
      challengeId: id,
      cookie,
    } = await registrationCeremony(
      db,
      call.config,
      { id: member.userId, name: member.emailNorm },
      existing,
      Date.now(),
    );
    return withCookies(json({ options, challengeId: id }), [cookie]);
  },
);

const register = memberRoute(["POST"], "/api/me/passkeys", { body: registerPasskeyBody, ...PASSKEY }, async (call) => {
  const { request, env, config, ctx, member, body } = call;
  const stale = requireFresh(member, config);
  if (stale) return stale;
  const db = dbOf(env.DB);
  const now = Date.now();
  const challenge = await consumeChallenge(
    db,
    request,
    { id: body.challengeId, purpose: "register", userId: member.userId },
    now,
  );
  const made = challenge ? await verifyRegistration(config, challenge, body.credential) : null;
  if (!made) return fail("passkey_invalid");
  const pepper = pepperOf(config);
  if (!pepper) return fail("internal");
  const userAgent = request.headers.get("User-Agent");
  // A passkey kept on another device (a phone that scanned a code, a security key) is not named after this one.
  const here = body.credential.authenticatorAttachment !== "cross-platform";
  const name = body.name ?? ((here && deviceName(userAgent)) || "Passkey");
  try {
    await addPasskey(db, member.userId, made, name, now);
  } catch (error) {
    // The credential id is already registered, to this member or another.
    if (isConstraintError(error)) return fail("passkey_invalid");
    throw error;
  }
  const label = deviceLabel(userAgent);
  const mailer = await mailerFor(env, config, ctx);
  const notice = passkeyAdded({ label, at: now }, templateConfig(config));
  // An admin's passkey unlocks the admin surface a day later, so every admin hears of it, as with an invite (AUTH-21).
  void (member.admin ? mailAdmins(mailer, config, notice) : mailer({ to: member.emailNorm, ...notice }));
  // The epoch bump forgets every known device; this one just proved itself, so it keeps its own.
  const device = await newDeviceValue(pepper, member.userId, await deviceEpoch(db, member.userId));
  return withCookies(json({ id: made.id, name }, 201), [deviceCookie(device)]);
});

const reauthCodeRequest = memberRoute(
  ["POST"],
  "/api/me/reauth/code/request",
  { body: emptyBody, ...CODES },
  async (call) => {
    const { request, env, config, ctx, member } = call;
    const pepper = pepperOf(config);
    if (!pepper) return fail("internal");
    const issued = await issueCode(
      dbOf(env.DB),
      pepper,
      { purpose: "reauth", emailNorm: member.emailNorm, userId: member.userId },
      config.account.codeTtlSeconds,
    );
    if (issued.limited) return fail("rate_limited", undefined, issued.retryAfterSeconds);
    const mailer = await mailerFor(env, config, ctx);
    const email = reauthCode({ code: issued.code }, templateConfig(config));
    void mailer({ to: member.emailNorm, ...email, codeScope: await netHash(request, config) });
    return challenged(config, issued.challengeId);
  },
);

const reauthCodeVerify = memberRoute(
  ["POST"],
  "/api/me/reauth/code/verify",
  { body: reauthCodeBody, ...CODES },
  async (call) => {
    const pepper = pepperOf(call.config);
    if (!pepper) return fail("internal");
    const { challengeId: id, code: entered } = call.body;
    const row = await verifyCode(dbOf(call.env.DB), pepper, {
      id,
      purpose: "reauth",
      code: entered,
      userId: call.member.userId,
    });
    return row ? reproved(call, "code") : fail("code_invalid");
  },
);

const reauthPasskey = memberRoute(
  ["POST"],
  "/api/me/reauth/passkey",
  { body: reauthPasskeyBody, ...PASSKEY },
  async (call) => {
    const { request, env, config, member, body } = call;
    const db = dbOf(env.DB);
    const now = Date.now();
    const challenge = await consumeChallenge(
      db,
      request,
      { id: body.challengeId, purpose: "reauth", userId: member.userId },
      now,
    );
    const stored = challenge ? await passkeyById(db, body.credential.id) : null;
    // AUTH-12: only this member's own credential proves this member.
    const verified =
      challenge && stored?.userId === member.userId
        ? await verifyAssertion(config, challenge, body.credential, stored, "reauth")
        : null;
    if (challenge && !stored) logRefusal("unknown_credential", "reauth");
    else if (stored && stored.userId !== member.userId) logRefusal("foreign_credential", "reauth");
    if (!stored || !verified) return fail("passkey_invalid");
    await usedPasskey(db, member.userId, stored.id, verified.counter, verified.backedUp, now);
    return reproved(call, `passkey:${stored.id}`);
  },
);

/**
 * A change's revert link is still live: a second change waits for it to be used or to lapse. A plain read is safe: a
 * newer change code supersedes the older, and a verify is serialized by the code's `used_at`.
 */
const revertOpen = async (db: ReturnType<typeof dbOf>, userId: string): Promise<boolean> =>
  (await db
    .prepare(
      "SELECT 1 AS hit FROM email_code WHERE user_id = ? AND purpose = 'email_revert' AND used_at IS NULL AND expires_at > ?",
    )
    .bind(userId, Date.now())
    .first()) !== null;

/**
 * AUTH-14: the code goes to the new address only. The answer is the same whether or not that address is free,
 * blocked or admitted, and the same bucket is written either way, so the route tells nobody who is a member.
 */
const emailRequest = memberRoute(
  ["POST"],
  "/api/me/email/request",
  { body: emailRequestBody, ...CODES },
  async (call) => {
    const { request, env, config, ctx, member, body } = call;
    const stale = requireFresh(member, config);
    if (stale) return stale;
    const pepper = pepperOf(config);
    if (!pepper) return fail("internal");
    const to = normalizeEmail(body.email);
    if (!to) return fail("email_invalid");
    const db = dbOf(env.DB);
    if (await revertOpen(db, member.userId)) return fail("forbidden");
    const issued = await issueCode(
      db,
      pepper,
      { purpose: "email_change", emailNorm: member.emailNorm, newEmailNorm: to, userId: member.userId },
      config.account.codeTtlSeconds,
    );
    if (issued.limited) return fail("rate_limited", undefined, issued.retryAfterSeconds);
    // The same reads and work for every address, so timing tells nothing; only the send differs. The member's own
    // address is taken too, so it is mailed nothing.
    const taken = await db.prepare("SELECT 1 AS hit FROM app_user WHERE email_norm = ?").bind(to).first();
    const allowed = await admits(env, config, pepper, to);
    const mailer = await mailerFor(env, config, ctx);
    const email = emailChangeCode({ code: issued.code }, templateConfig(config));
    const codeScope = await netHash(request, config);
    if (!taken && allowed) void mailer({ to, ...email, codeScope });
    return challenged(config, issued.challengeId);
  },
);

const emailVerify = memberRoute(
  ["POST"],
  "/api/me/email/verify",
  { body: reauthCodeBody, ...CODES, fresh: true },
  async (call) => {
    const { env, config, ctx, member, body } = call;
    const stale = requireFresh(member, config);
    if (stale) return stale;
    const pepper = pepperOf(config);
    if (!pepper) return fail("internal");
    const db = dbOf(env.DB);
    if (await revertOpen(db, member.userId)) return fail("forbidden");
    const row = await verifyCode(db, pepper, {
      id: body.challengeId,
      purpose: "email_change",
      code: body.code,
      userId: member.userId,
    });
    const to = row?.newEmailNorm;
    // The code was made for this address of the member; if it moved since, or the new one is no longer admitted, it is dead.
    if (!row || !to || row.emailNorm !== member.emailNorm || !(await admits(env, config, pepper, to))) {
      return fail("code_invalid");
    }
    const revert = await issueCode(
      db,
      pepper,
      { purpose: "email_revert", emailNorm: member.emailNorm, newEmailNorm: to, userId: member.userId },
      REVERT_DAYS * (DAY_MS / 1000),
    );
    if (revert.limited) return fail("rate_limited", undefined, revert.retryAfterSeconds);
    const moved = await servicesFor(env, config).sessions.changeEmail({
      userId: member.userId,
      from: member.emailNorm,
      to,
      keepHash: member.session.hash,
    });
    if (!moved) return fail("code_invalid");
    // Before anything that can fail: the old address has to learn of it, and only this mail has the way back.
    const mailer = await mailerFor(env, config, ctx);
    const email = emailChanged(
      { newMasked: maskEmail(to), token: `${revert.challengeId}.${revert.code}`, revertDays: REVERT_DAYS },
      templateConfig(config),
    );
    void mailer({ to: member.emailNorm, ...email, wayBack: true });
    await endSessions(screenDeps, env, member.userId);
    const device = await newDeviceValue(pepper, member.userId, await deviceEpoch(db, member.userId));
    return withCookies(json({ email: to }), [deviceCookie(device)]);
  },
);

/** AUTH-14: the old address's way back, from the mail's link: public, one use, and it signs every device out. */
const emailRevert = withConfig(async (request, env, config, ctx) => {
  const body = await write(request, config, emailRevertBody);
  if (!body.ok) return body.response;
  const tooMany = await limited(env, "RL_CODE", request, config);
  if (tooMany) return tooMany;
  const pepper = pepperOf(config);
  if (!pepper) return fail("internal");
  const [id = "", entered = ""] = body.value.token.split(".");
  // Read before the code is checked: an admin's move before the check kills the code, one after it moves the epoch.
  const seen = await dbOf(env.DB)
    .prepare("SELECT u.device_epoch AS epoch FROM email_code c JOIN app_user u ON u.id = c.user_id WHERE c.id = ?")
    .bind(id)
    .first<{ epoch: number }>();
  const row = await verifyCode(dbOf(env.DB), pepper, { id, purpose: "email_revert", code: entered });
  if (!row?.userId || !row.newEmailNorm) return fail("code_invalid");
  // Whatever the address is now: this link undoes its own change, even after a later one. Every passkey goes: one
  // registered before the hijack would let the attacker reauth, change the address again, and outlast any revert.
  const moved = await servicesFor(env, config).sessions.changeEmail({
    userId: row.userId,
    from: null,
    to: row.emailNorm,
    keepHash: null,
    dropPasskeys: true,
    epoch: seen?.epoch ?? -1,
  });
  if (!moved) return fail("code_invalid");
  const mailer = await mailerFor(env, config, ctx);
  void mailer({ to: row.emailNorm, ...emailBack({}, templateConfig(config)) });
  await endSessions(screenDeps, env, row.userId);
  return json({ reverted: true });
});

export const securityRoutes: readonly Route[] = [
  registerOptions,
  register,
  reauthCodeRequest,
  reauthCodeVerify,
  reauthPasskey,
  emailRequest,
  emailVerify,
  route(["POST"], "/api/email/revert", "api", emailRevert),
];
