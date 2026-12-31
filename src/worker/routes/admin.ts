// Admin routes (/api/admin/*). Each is Admin-only (ADR 0014): a member or a signed-out request gets `not_found`, so
// the admin surface looks like a missing path, and the mode is read fresh. Every admin action writes its
// `admin_action` row (ADR 0013).

import { DAY_MS } from "../../../public/js/shared/units.js";
import { inviteBody, viewBody } from "../../shared/contract/requests-admin.ts";
import { clearCookie, setCookie, VIEW_COOKIE, VIEW_MAX_AGE_SECONDS, withCookies } from "../auth/cookies.ts";
import { dbOf, isConstraintError } from "../auth/db.ts";
import { mailAdmins, mailerFor, templateConfig } from "../auth/email.ts";
import { normalizeEmail } from "../auth/email-norm.ts";
import { createInvite, listInvites, resendInvite, revokeInvite, tokenFromKey, usage } from "../auth/invites.ts";
import { PUBLIC_ID } from "../auth/sessions.ts";
import { signupState } from "../auth/signup.ts";
import { invite as inviteMail, inviteNotice } from "../auth/templates.ts";
import type { Config } from "../config.ts";
import { fail, json, noContent } from "../http.ts";
import { type IdemStore, idemError, idempotency } from "../idem.ts";
import { newRef, newSecret, sha256Hex } from "../ids.ts";
import { launchState } from "../mode.ts";
import { isEmailBlocked } from "../moderation/blocks.ts";
import type { Route } from "../router.ts";
import { type MemberCall, memberRoute } from "./account.ts";
import { ADMIN, adminOpsRoutes } from "./admin-ops.ts";
import { emptyBody } from "./common.ts";

/** Invite create, resend, revoke and the list: the carve-out of the step-up (AUTH-21). */
const INVITES = { admin: "invites", limit: "RL_ADMIN", fresh: true } as const;

const inviteLink = (config: Config, token: string): string => `${config.origin}/invite#t=${token}`;

/**
 * What a replayed create answers: the link only while the key's own token is still the invite's live one; `token` is
 * null once a resend, a later create, a revoke, an accept or the expiry ended it, and the replay then gives the row and
 * never a link (INV-05).
 */
interface Replayed {
  id: string;
  token: string | null;
  expiresAt: number;
}

/** The Idempotency-Key's store: every key this admin has used, whatever has happened to its invite since. */
const inviteIdem = (db: ReturnType<typeof dbOf>, pepper: string): IdemStore<Replayed> => ({
  async find(owner, keyHash, since) {
    const row = await db
      .prepare(
        `SELECT k.invite_id, k.sends, k.body_hash, i.expires_at, i.token_hash,
           (i.accepted_at IS NULL AND i.revoked_at IS NULL AND i.expires_at > ?) AS open
         FROM invite_idem k JOIN invite i ON i.id = k.invite_id
         WHERE k.created_by = ? AND k.key_hash = ? AND k.created_at >= ?`,
      )
      .bind(Date.now(), owner, keyHash, since)
      .first<{
        invite_id: string;
        sends: number;
        body_hash: string;
        expires_at: number;
        token_hash: string;
        open: number;
      }>();
    if (!row) return null;
    const token = await tokenFromKey(pepper, owner, keyHash, row.invite_id, row.sends);
    const live = row.open === 1 && row.token_hash === (await sha256Hex(token));
    return {
      bodyHash: row.body_hash,
      stored: { id: row.invite_id, token: live ? token : null, expiresAt: row.expires_at },
    };
  },
});

/** After a create or resend: the invite mail to the address (its result is the answer's `mailed`) and the notice to every admin. */
async function sendInvite(
  { env, config, ctx }: Pick<MemberCall<unknown>, "env" | "config" | "ctx">,
  s: { id: string; email: string; token: string; expiresAt: number; action: "created" | "resent" },
): Promise<boolean> {
  const now = Date.now();
  const tpl = templateConfig(config);
  const mailer = await mailerFor(env, config, ctx);
  const mailed = await mailer({ to: s.email, ...inviteMail(s, tpl) });
  void mailAdmins(mailer, config, inviteNotice({ action: s.action, email: s.email, at: now }, tpl));
  return mailed;
}

export const adminRoutes: readonly Route[] = [
  memberRoute(["GET"], "/api/admin/invites", INVITES, async ({ env, config, member }) => {
    const db = dbOf(env.DB);
    const now = Date.now();
    const [{ mode }, signup] = await Promise.all([
      launchState(env, { fresh: true }),
      signupState(env, config, { fresh: true }),
    ]);
    // Sign-up holds to the cap in any mode (AUTH-31), so the places show while it is on.
    const capped = mode === "preview" || signup !== "off";
    return json({
      invites: await listInvites(db, now),
      usage: { ...(await usage(db, now)), cap: capped ? config.account.previewInviteCap : null },
      you: member.email,
    });
  }),

  // Create reissues the open invite for the address. The answer always carries the link, mailed or not, so a failed
  // send never blocks the admin; a replayed Idempotency-Key answers the same link and mails nothing (AUTH-21).
  memberRoute(
    ["POST"],
    "/api/admin/invites",
    { ...INVITES, body: inviteBody },
    async ({ request, env, config, ctx, member, body }) => {
      const pepper = config.secrets.codePepper;
      if (!pepper) return fail("internal");
      const emailNorm = normalizeEmail(body.email);
      if (!emailNorm) return fail("email_invalid");
      const db = dbOf(env.DB);
      if (await isEmailBlocked(db, pepper, emailNorm)) return fail("invite_refused");
      if (await db.prepare("SELECT 1 AS hit FROM app_user WHERE email_norm = ?").bind(emailNorm).first()) {
        return fail("already_member");
      }
      const text = `${emailNorm}\n${body.note ?? ""}`;
      const idem = await idempotency(request, text, member.userId, inviteIdem(db, pepper));
      if (idem.kind === "replay") {
        const { id, token, expiresAt } = idem.stored;
        return json({ id, link: token ? inviteLink(config, token) : null, expiresAt, mailed: false }, 201);
      }
      if (idem.kind !== "fresh") return fail(idemError(idem));
      const now = Date.now();
      const open = await db
        .prepare("SELECT id, sends FROM invite WHERE email_norm = ? AND accepted_at IS NULL AND revoked_at IS NULL")
        .bind(emailNorm)
        .first<{ id: string; sends: number }>();
      // The row's own id and send count are in the token, so no row is ever given a token value issued before.
      const inviteId = open?.id ?? newRef();
      const token = await tokenFromKey(pepper, member.userId, idem.keyHash, inviteId, (open?.sends ?? 0) + 1);
      const expiresAt = now + config.account.inviteTtlDays * DAY_MS;
      const { mode } = await launchState(env, { fresh: true });
      let created: { id: string } | null;
      try {
        created = await createInvite(
          db,
          {
            id: inviteId,
            token,
            email: body.email.trim(),
            emailNorm,
            note: body.note || null,
            createdBy: member.userId,
            expiresAt,
            idemKeyHash: idem.keyHash,
            idemBodyHash: idem.bodyHash,
            cap: mode === "preview" ? config.account.previewInviteCap : null,
          },
          now,
        );
      } catch (error) {
        // A key reused after its window derives a token an old row still holds: never revive that link.
        if (isConstraintError(error)) return fail("bad_request");
        throw error;
      }
      if (!created) return fail("invite_cap");
      const email = body.email.trim();
      const mailed = await sendInvite(
        { env, config, ctx },
        { id: created.id, email, token, expiresAt, action: "created" },
      );
      return json({ id: created.id, link: inviteLink(config, token), expiresAt, mailed }, 201);
    },
  ),

  memberRoute(
    ["POST"],
    "/api/admin/invites/:id/resend",
    { ...INVITES, body: emptyBody },
    async ({ request, env, config, ctx, member, match }) => {
      const id = match.pathname.groups.id ?? "";
      if (!PUBLIC_ID.test(id)) return fail("not_found");
      const db = dbOf(env.DB);
      // The key is optional here (create requires one). With it the token is derived, so a replay can show the link again.
      const pepper = config.secrets.codePepper;
      if (!pepper) return fail("internal");
      const idem = await idempotency(request, `resend ${id}`, member.userId, inviteIdem(db, pepper));
      if (idem.kind === "replay") {
        const { token, expiresAt } = idem.stored;
        return json({ id, link: token ? inviteLink(config, token) : null, expiresAt, mailed: false });
      }
      if (idem.kind !== "fresh" && idem.kind !== "off") return fail(idemError(idem));
      const before = await db
        .prepare("SELECT sends, email_norm FROM invite WHERE id = ?")
        .bind(id)
        .first<{ sends: number; email_norm: string }>();
      if (before && (await isEmailBlocked(db, pepper, before.email_norm))) return fail("invite_refused");
      const sends = (before?.sends ?? 0) + 1;
      const now = Date.now();
      const token =
        idem.kind === "fresh" ? await tokenFromKey(pepper, member.userId, idem.keyHash, id, sends) : newSecret();
      const expiresAt = now + config.account.inviteTtlDays * DAY_MS;
      const { mode } = await launchState(env, { fresh: true });
      const cap = mode === "preview" ? config.account.previewInviteCap : null;
      const row = await resendInvite(db, id, member.userId, token, expiresAt, now, cap);
      if (row === "cap") return fail("invite_cap");
      if (!row) return fail("not_found");
      if (idem.kind === "fresh") {
        await db
          .prepare(
            `INSERT OR REPLACE INTO invite_idem (created_by, key_hash, invite_id, sends, body_hash, created_at)
             VALUES (?, ?, ?, ?, ?, ?)`,
          )
          .bind(member.userId, idem.keyHash, id, sends, idem.bodyHash, now)
          .run();
      }
      const mailed = await sendInvite(
        { env, config, ctx },
        { id, email: row.email, token, expiresAt, action: "resent" },
      );
      return json({ id, link: inviteLink(config, token), expiresAt, mailed });
    },
  ),

  memberRoute(
    ["DELETE"],
    "/api/admin/invites/:id",
    { ...INVITES, body: emptyBody },
    async ({ env, config, ctx, member, match }) => {
      const id = match.pathname.groups.id ?? "";
      if (!PUBLIC_ID.test(id)) return fail("not_found");
      const now = Date.now();
      const db = dbOf(env.DB);
      const row = await revokeInvite(db, id, now, member.userId);
      if (!row) return fail("not_found");
      const mailer = await mailerFor(env, config, ctx);
      void mailAdmins(
        mailer,
        config,
        inviteNotice({ action: "revoked", email: row.email, at: now }, templateConfig(config)),
      );
      return noContent();
    },
  ),

  // The /admin preview toggle (ADR 0026): the view cookie on or off, logged against the admin's own user row. It shows
  // the open site to this admin alone, and pages.ts checks the admin session on every request, so the cookie alone
  // shows nothing. The row is written before the cookie is set: an unlogged preview never starts.
  memberRoute(["POST"], "/api/admin/view", { ...ADMIN, body: viewBody }, async ({ env, member, body }) => {
    await dbOf(env.DB)
      .prepare(
        "INSERT INTO admin_action (at, admin_user_id, action, target_kind, target_id, reason) VALUES (?, ?, ?, 'user', ?, ?)",
      )
      .bind(Date.now(), member.userId, body.open ? "view.open" : "view.close", member.userId, body.reason)
      .run();
    const cookie = body.open ? setCookie(VIEW_COOKIE, "open", VIEW_MAX_AGE_SECONDS) : clearCookie(VIEW_COOKIE);
    return withCookies(json({ viewing: body.open }), [cookie]);
  }),

  ...adminOpsRoutes,
];
