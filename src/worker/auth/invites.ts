// Invites (seam: auth). The token is 256 bits that live in the link's fragment; the row holds its SHA-256 only. A dead
// token (accepted, revoked, expired or never issued) is one answer: null.
import { base64url, hmacHex, SECRET_SHAPE, sha256Hex } from "../ids.ts";
import { loggedBatch } from "../moderation/actions.ts";
import type { BatchDb, Db, Statement } from "./db.ts";
import { userInsert } from "./signin.ts";

/** An invite that can still be accepted. */
export interface LiveInvite {
  id: string;
  email: string;
  emailNorm: string;
}

const OPEN = "accepted_at IS NULL AND revoked_at IS NULL";
const LIVE = `${OPEN} AND expires_at > ?`;

const hex = (text: string): Uint8Array => Uint8Array.from(text.match(/../g) ?? [], (h) => Number.parseInt(h, 16));

/**
 * The token an Idempotency-Key makes, so a replay recomputes the same link and nothing but the hash is stored. The
 * pepper keys it: without CODE_PEPPER no one can derive a token from a key they know. The row's id and its send count
 * (which only grows) are in it, so a key replayed after a later reissue, or onto a new row, derives a token that was
 * never issued, and an old link is never brought back.
 */
export const tokenFromKey = async (
  pepper: string,
  adminId: string,
  keyHash: string,
  inviteId: string,
  sends: number,
): Promise<string> => base64url(hex(await hmacHex(pepper, `invite|${adminId}|${keyHash}|${inviteId}|${sends}`)));

/** The invite a token names while it is live; null for every other case, a malformed token included. */
export async function liveInviteByToken(db: Db, token: string, now: number): Promise<LiveInvite | null> {
  if (!SECRET_SHAPE.test(token)) return null;
  const row = await db
    .prepare(`SELECT id, email, email_norm FROM invite WHERE token_hash = ? AND ${LIVE}`)
    .bind(await sha256Hex(token), now)
    .first<{ id: string; email: string; email_norm: string }>();
  return row ? { id: row.id, email: row.email, emailNorm: row.email_norm } : null;
}

/** The open invite for an address (one per address, by the unique index), for a provider sign-in that matches it. */
export async function liveInviteByEmail(db: Db, emailNorm: string, now: number): Promise<LiveInvite | null> {
  const row = await db
    .prepare(`SELECT id, email, email_norm FROM invite WHERE email_norm = ? AND ${LIVE}`)
    .bind(emailNorm, now)
    .first<{ id: string; email: string; email_norm: string }>();
  return row ? { id: row.id, email: row.email, emailNorm: row.email_norm } : null;
}

export async function liveInviteById(db: Db, id: string, now: number): Promise<LiveInvite | null> {
  const row = await db
    .prepare(`SELECT id, email, email_norm FROM invite WHERE id = ? AND ${LIVE}`)
    .bind(id, now)
    .first<{ id: string; email: string; email_norm: string }>();
  return row ? { id: row.id, email: row.email, emailNorm: row.email_norm } : null;
}

/**
 * The batch statements of an accepted invite: the member (inserted only while the invite is live) and the invite
 * marked accepted. The session insert after them fails its foreign key when the invite died in between, so a revoke
 * that races the code leaves nothing behind; a second account for the address fails the unique index the same way.
 */
export function acceptStatements(db: Db, invite: LiveInvite, userId: string, now: number): Statement[] {
  return [
    userInsert(
      db,
      { id: userId, email: invite.email, emailNorm: invite.emailNorm, now },
      { sql: `EXISTS (SELECT 1 FROM invite WHERE id = ? AND ${LIVE})`, params: [invite.id, now] },
    ),
    db
      .prepare(`UPDATE invite SET accepted_at = ?, user_id = ? WHERE id = ? AND ${LIVE}`)
      .bind(now, userId, invite.id, now),
  ];
}

/** Codes already issued for an invite die with its old token (INV-05) or its revoke. */
const killCodes = (db: Db, inviteId: string, now: number): Promise<unknown> =>
  db
    .prepare("UPDATE email_code SET expires_at = ? WHERE invite_id = ? AND used_at IS NULL AND expires_at > ?")
    .bind(now, inviteId, now)
    .run();

export interface Usage {
  /** Invites that can still be accepted. */
  open: number;
  members: number;
}

const OPEN_COUNT = `(SELECT count(*) FROM invite WHERE ${LIVE})`;
const MEMBER_COUNT = "(SELECT count(*) FROM app_user WHERE tid = 'email')";

export async function usage(db: Db, now: number): Promise<Usage> {
  const row = await db.prepare(`SELECT ${OPEN_COUNT} AS open, ${MEMBER_COUNT} AS members`).bind(now).first<Usage>();
  return row ?? { open: 0, members: 0 };
}

/** A WHERE condition that holds while open invites plus members are under the cap, for an insert that takes a place. */
export const placeLeft = (cap: number, now: number): { sql: string; params: unknown[] } => ({
  sql: `${OPEN_COUNT} + ${MEMBER_COUNT} < ?`,
  params: [now, cap],
});

export interface NewInvite {
  id: string;
  token: string;
  email: string;
  emailNorm: string;
  note: string | null;
  createdBy: string;
  expiresAt: number;
  /** The Idempotency-Key hash this create came with and the hash of its body; a replay of the key finds them again. */
  idemKeyHash: string;
  idemBodyHash: string;
  /**
   * In preview, open invites plus members may not pass this in total; null in open mode. Only a reissue of a live
   * invite is exempt: an expired row counts for nothing, so reviving it takes a place.
   */
  cap: number | null;
}

/**
 * Creates the invite, or reissues the open row for the address with the new token (the codes issued through the old
 * token die with it). Null when the cap is full: the count, the guard and the insert are one statement, so racing
 * creates cannot pass it together (AUTH-21).
 */
export async function createInvite(db: BatchDb, n: NewInvite, now: number): Promise<{ id: string } | null> {
  const tokenHash = await sha256Hex(n.token);
  // The reissue and the death of the old token's codes are one batch; the kill names the row that now holds the new
  // token, so a refused upsert (full cap) kills nothing.
  const [upsert] = await db.batch([
    db
      .prepare(
        `INSERT INTO invite (id, token_hash, email_norm, email, note, created_by, created_at, expires_at, last_sent_at,
           sends)
         SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, 1
         WHERE ? IS NULL OR EXISTS (SELECT 1 FROM invite WHERE email_norm = ? AND ${LIVE})
           OR ${OPEN_COUNT} + ${MEMBER_COUNT} < ?
         ON CONFLICT (email_norm) WHERE ${OPEN} DO UPDATE SET token_hash = excluded.token_hash,
           expires_at = excluded.expires_at, last_sent_at = excluded.last_sent_at, sends = sends + 1,
           note = excluded.note, created_by = excluded.created_by`,
      )
      .bind(
        n.id,
        tokenHash,
        n.emailNorm,
        n.email,
        n.note,
        n.createdBy,
        now,
        n.expiresAt,
        now,
        n.cap,
        n.emailNorm,
        now,
        now,
        n.cap,
      ),
    db
      .prepare(
        `UPDATE email_code SET expires_at = ? WHERE used_at IS NULL AND expires_at > ?
         AND invite_id IN (SELECT id FROM invite WHERE token_hash = ?)`,
      )
      .bind(now, now, tokenHash),
    // Keyed by the new token, so a refused upsert (full cap) finds no row and records no key. A reused key's expired
    // record is replaced.
    db
      .prepare(
        `INSERT INTO invite_idem (created_by, key_hash, invite_id, sends, body_hash, created_at)
         SELECT ?, ?, id, sends, ?, ? FROM invite WHERE token_hash = ?
         ON CONFLICT (created_by, key_hash) DO UPDATE SET invite_id = excluded.invite_id, sends = excluded.sends,
           body_hash = excluded.body_hash, created_at = excluded.created_at`,
      )
      .bind(n.createdBy, n.idemKeyHash, n.idemBodyHash, now, tokenHash),
    inviteLog(db, n.createdBy, "invite.create", now, tokenHash),
  ]);
  if (upsert?.meta.changes !== 1) return null;
  return db.prepare("SELECT id FROM invite WHERE token_hash = ?").bind(tokenHash).first<{ id: string }>();
}

export interface InviteEntry {
  id: string;
  email: string;
  note: string | null;
  createdAt: number;
  expiresAt: number;
  lastSentAt: number | null;
  sends: number;
  status: "open" | "expired" | "accepted" | "revoked";
}

/** The newest 200 invites, any state, for the admin list. */
export async function listInvites(db: Db, now: number): Promise<InviteEntry[]> {
  const { results } = await db
    .prepare(
      `SELECT id, email, note, created_at, expires_at, last_sent_at, sends, accepted_at, revoked_at FROM invite
       ORDER BY created_at DESC LIMIT 200`,
    )
    .all<{
      id: string;
      email: string;
      note: string | null;
      created_at: number;
      expires_at: number;
      last_sent_at: number | null;
      sends: number;
      accepted_at: number | null;
      revoked_at: number | null;
    }>();
  return results.map((r) => ({
    id: r.id,
    email: r.email,
    note: r.note,
    createdAt: r.created_at,
    expiresAt: r.expires_at,
    lastSentAt: r.last_sent_at,
    sends: r.sends,
    status: r.accepted_at ? "accepted" : r.revoked_at ? "revoked" : r.expires_at <= now ? "expired" : "open",
  }));
}

/**
 * Reissues an open invite under a new token: the old link and every code issued through it die. Null when none is
 * open; "cap" when the invite had expired and the preview cap has no place for reviving it.
 */
export async function resendInvite(
  db: BatchDb,
  id: string,
  adminId: string,
  token: string,
  expiresAt: number,
  now: number,
  cap: number | null,
): Promise<{ email: string } | "cap" | null> {
  const row = await db.prepare(`SELECT email FROM invite WHERE id = ? AND ${OPEN}`).bind(id).first<{ email: string }>();
  if (!row) return null;
  const tokenHash = await sha256Hex(token);
  // The reissue, the death of the old codes and the log row are one batch; the last two name the row that now holds
  // the new token, so a refused update (full cap) kills and logs nothing.
  const [update] = await db.batch([
    db
      .prepare(
        `UPDATE invite SET token_hash = ?, expires_at = ?, last_sent_at = ?, sends = sends + 1
         WHERE id = ? AND ${OPEN}
           AND (expires_at > ? OR ? IS NULL OR ${OPEN_COUNT} + ${MEMBER_COUNT} < ?)`,
      )
      .bind(tokenHash, expiresAt, now, id, now, cap, now, cap),
    db
      .prepare(
        "UPDATE email_code SET expires_at = ? WHERE invite_id = ? AND used_at IS NULL AND expires_at > ? AND EXISTS (SELECT 1 FROM invite WHERE id = ? AND token_hash = ?)",
      )
      .bind(now, id, now, id, tokenHash),
    inviteLog(db, adminId, "invite.resend", now, tokenHash),
  ]);
  if (update?.meta.changes === 1) return row;
  const open = await db.prepare(`SELECT 1 AS hit FROM invite WHERE id = ? AND ${OPEN}`).bind(id).first();
  return open ? "cap" : null;
}

/** Null when no open invite has this id. The revoke and its log row are one batch (OSA-05). */
export async function revokeInvite(
  db: BatchDb,
  id: string,
  now: number,
  adminId: string,
): Promise<{ email: string } | null> {
  const row = await db.prepare(`SELECT email FROM invite WHERE id = ? AND ${OPEN}`).bind(id).first<{ email: string }>();
  if (!row) return null;
  const open = { sql: `EXISTS (SELECT 1 FROM invite WHERE id = ? AND ${OPEN})`, binds: [id] };
  const revoked = await loggedBatch(
    db,
    {
      at: now,
      adminUserId: adminId,
      action: "invite.revoke",
      targetKind: "invite",
      targetId: id,
      reason: "invite.revoke",
      when: open,
    },
    [db.prepare(`UPDATE invite SET revoked_at = ? WHERE id = ? AND ${OPEN}`).bind(now, id)],
  );
  if (!revoked) return null;
  await killCodes(db, id, now);
  return row;
}

/**
 * An admin action's evidence row (ADR 0013), inserted only where the invite holds the new token, so it joins the write's
 * batch and a refused write logs nothing.
 */
const inviteLog = (
  db: Db,
  adminId: string,
  action: "invite.create" | "invite.resend",
  now: number,
  tokenHash: string,
) =>
  db
    .prepare(
      "INSERT INTO admin_action (at, admin_user_id, action, target_kind, target_id, reason) SELECT ?, ?, ?, 'invite', id, ? FROM invite WHERE token_hash = ?",
    )
    .bind(now, adminId, action, action, tokenHash);
