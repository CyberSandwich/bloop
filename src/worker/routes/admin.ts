// Admin routes (/api/admin/*). Each is Admin-only (ADR 0014): a member or a signed-out request gets `not_found`, so
// the admin surface looks like a missing path, and the mode is read fresh. Every admin action writes its
// `admin_action` row (ADR 0013).
import { z } from "zod";
import { DAY_MS } from "../../../public/js/shared/units.js";
import { clearCookie, setCookie, VIEW_COOKIE, VIEW_MAX_AGE_SECONDS, withCookies } from "../auth/cookies.ts";
import { dbOf } from "../auth/db.ts";
import { mailAdmins, mailerFor, templateConfig } from "../auth/email.ts";
import { normalizeEmail } from "../auth/email-norm.ts";
import {
  createInvite,
  listInvites,
  logInviteAction,
  resendInvite,
  revokeInvite,
  tokenFromKey,
  usage,
} from "../auth/invites.ts";
import { PUBLIC_ID } from "../auth/sessions.ts";
import { invite as inviteMail, inviteNotice, stripControls } from "../auth/templates.ts";
import type { Config } from "../config.ts";
import { fail, json } from "../http.ts";
import { bodyDigest, type IdemStore, idempotency } from "../idem.ts";
import { newRef, newSecret, sha256Hex } from "../ids.ts";
import { launchState } from "../mode.ts";
import { isEmailBlocked } from "../moderation/blocks.ts";
import type { Route } from "../router.ts";
import { type MemberCall, memberRoute } from "./account.ts";
import { emptyBody } from "./common.ts";

const ADMIN = { admin: true, limit: "RL_ADMIN", fresh: true } as const;
/** Invite create, resend, revoke and the list: the carve-out of the step-up (AUTH-21). */
const INVITES = { admin: "invites", limit: "RL_ADMIN", fresh: true } as const;

/** Why the admin acted, as every admin write records it: control and format characters go first (`stripControls`). */
const reason = z.string().transform(stripControls).pipe(z.string().trim().min(1).max(500));

const viewBody = z.object({ open: z.boolean(), reason }).strict();

const note = z.string().transform(stripControls).pipe(z.string().trim().max(200));
const inviteBody = z.object({ email: z.string().min(1).max(320), note: note.optional() }).strict();

const inviteLink = (config: Config, token: string): string => `${config.origin}/invite#t=${token}`;

/** The Idempotency-Key's store: the token is derived from the key, so the row found by its hash is the first answer. */
const inviteIdem = (
  db: ReturnType<typeof dbOf>,
  pepper: string,
): IdemStore<{ id: string; token: string; expiresAt: number }> => ({
  async find(owner, keyHash, since) {
    const token = await tokenFromKey(pepper, owner, keyHash);
    const row = await db
      .prepare(
        "SELECT id, email_norm, note, expires_at FROM invite WHERE token_hash = ? AND created_by = ? AND last_sent_at >= ?",
      )
      .bind(await sha256Hex(token), owner, since)
      .first<{ id: string; email_norm: string; note: string | null; expires_at: number }>();
    if (!row) return null;
    return {
      bodyHash: await bodyDigest(`${row.email_norm}\n${row.note ?? ""}`),
      stored: { id: row.id, token, expiresAt: row.expires_at },
    };
  },
});

/**
 * After a create or resend: the invite mail to the address (its result is the answer's `mailed`), the notice to every
 * admin, and the action's evidence row.
 */
async function sendInvite(
  { env, config, ctx, member }: Pick<MemberCall<unknown>, "env" | "config" | "ctx" | "member">,
  s: { id: string; email: string; token: string; expiresAt: number; action: "created" | "resent" },
): Promise<boolean> {
  const now = Date.now();
  const tpl = templateConfig(config);
  const mailer = await mailerFor(env, config, ctx);
  const mailed = await mailer({ to: s.email, ...inviteMail(s, tpl) });
  void mailAdmins(mailer, config, inviteNotice({ action: s.action, email: s.email, at: now }, tpl));
  const action = s.action === "created" ? "invite.create" : "invite.resend";
  await logInviteAction(dbOf(env.DB), member.userId, action, s.id, now);
  return mailed;
}

export const adminRoutes: readonly Route[] = [
  memberRoute(["GET"], "/api/admin/invites", INVITES, async ({ env, config, member }) => {
    const db = dbOf(env.DB);
    const now = Date.now();
    const { mode } = await launchState(env, { fresh: true });
    return json({
      invites: await listInvites(db, now),
      usage: { ...(await usage(db, now)), cap: mode === "preview" ? config.account.previewInviteCap : null },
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
        return json({ id, link: inviteLink(config, token), expiresAt, mailed: false }, 201);
      }
      if (idem.kind !== "fresh") return fail("bad_request");
      const now = Date.now();
      const token = await tokenFromKey(pepper, member.userId, idem.keyHash);
      const expiresAt = now + config.account.inviteTtlDays * DAY_MS;
      const { mode } = await launchState(env, { fresh: true });
      const created = await createInvite(
        db,
        {
          id: newRef(),
          token,
          email: body.email.trim(),
          emailNorm,
          note: body.note || null,
          createdBy: member.userId,
          expiresAt,
          cap: mode === "preview" ? config.account.previewInviteCap : null,
        },
        now,
      );
      if (!created) return fail("invite_cap");
      const email = body.email.trim();
      const mailed = await sendInvite(
        { env, config, ctx, member },
        { id: created.id, email, token, expiresAt, action: "created" },
      );
      return json({ id: created.id, link: inviteLink(config, token), expiresAt, mailed }, 201);
    },
  ),

  memberRoute(
    ["POST"],
    "/api/admin/invites/:id/resend",
    { ...INVITES, body: emptyBody },
    async ({ env, config, ctx, member, match }) => {
      const id = match.pathname.groups.id ?? "";
      if (!PUBLIC_ID.test(id)) return fail("not_found");
      const now = Date.now();
      const token = newSecret();
      const expiresAt = now + config.account.inviteTtlDays * DAY_MS;
      const row = await resendInvite(dbOf(env.DB), id, token, expiresAt, now);
      if (!row) return fail("not_found");
      const mailed = await sendInvite(
        { env, config, ctx, member },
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
      const row = await revokeInvite(db, id, now);
      if (!row) return fail("not_found");
      await logInviteAction(db, member.userId, "invite.revoke", id, now);
      const mailer = await mailerFor(env, config, ctx);
      void mailAdmins(
        mailer,
        config,
        inviteNotice({ action: "revoked", email: row.email, at: now }, templateConfig(config)),
      );
      return new Response(null, { status: 204 });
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
];
