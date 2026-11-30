// A member's passkeys (ADR 0014): the account page's list, rename and remove, and the age the admin step-up reads.
// Every statement is scoped by user_id, so one member can never name another's credential.
import { BUMP_DEVICE_EPOCH, bumpDeviceEpochIf } from "./codes.ts";
import type { BatchDb, Db } from "./db.ts";

/** The epoch bump while the user still has the passkey the removal names. Binds: user, passkey id, user. */
const BUMP_IF_PASSKEY = bumpDeviceEpochIf("SELECT 1 FROM passkey WHERE id = ? AND user_id = ?");

export interface PasskeyEntry {
  id: string;
  name: string;
  createdAt: number;
  lastUsedAt: number | null;
  backedUp: boolean;
}

export async function listPasskeys(db: Db, userId: string): Promise<PasskeyEntry[]> {
  const { results } = await db
    .prepare(
      "SELECT id, name, created_at, last_used_at, backed_up FROM passkey WHERE user_id = ? ORDER BY created_at DESC",
    )
    .bind(userId)
    .all<{ id: string; name: string; created_at: number; last_used_at: number | null; backed_up: number }>();
  return results.map((r) => ({
    id: r.id,
    name: r.name,
    createdAt: r.created_at,
    lastUsedAt: r.last_used_at,
    backedUp: r.backed_up === 1,
  }));
}

/** False when the user has no passkey with this id. */
export async function renamePasskey(db: Db, userId: string, id: string, name: string): Promise<boolean> {
  const res = await db.prepare("UPDATE passkey SET name = ? WHERE id = ? AND user_id = ?").bind(name, id, userId).run();
  return res.meta.changes === 1;
}

/**
 * False when the user has no passkey with this id. A removal moves the device epoch in the same batch, guarded by the
 * passkey's existence.
 */
export async function deletePasskey(db: BatchDb, userId: string, id: string): Promise<boolean> {
  const [, removed] = await db.batch([
    db.prepare(BUMP_IF_PASSKEY).bind(userId, id, userId),
    db.prepare("DELETE FROM passkey WHERE id = ? AND user_id = ?").bind(id, userId),
  ]);
  return removed?.meta.changes === 1;
}

export interface StoredPasskey {
  id: string;
  userId: string;
  /** A BLOB as D1 returns it; `bytes()` normalizes. */
  publicKey: unknown;
  signCount: number;
  transports: string[] | null;
}

const STORED = "SELECT id, user_id, public_key, sign_count, transports FROM passkey";

interface StoredRow {
  id: string;
  user_id: string;
  public_key: unknown;
  sign_count: number;
  transports: string | null;
}

const storedOf = (r: StoredRow): StoredPasskey => ({
  id: r.id,
  userId: r.user_id,
  publicKey: r.public_key,
  signCount: r.sign_count,
  transports: r.transports ? (JSON.parse(r.transports) as string[]) : null,
});

export async function passkeyById(db: Db, id: string): Promise<StoredPasskey | null> {
  const row = await db.prepare(`${STORED} WHERE id = ?`).bind(id).first<StoredRow>();
  return row ? storedOf(row) : null;
}

export async function passkeysOf(db: Db, userId: string): Promise<StoredPasskey[]> {
  const { results } = await db.prepare(`${STORED} WHERE user_id = ?`).bind(userId).all<StoredRow>();
  return results.map(storedOf);
}

/**
 * Stores a registered passkey and moves the device epoch in one batch (a new passkey refuses every earlier
 * known-device value). Throws when the credential id is already taken.
 */
export async function addPasskey(
  db: BatchDb,
  userId: string,
  p: {
    id: string;
    publicKey: ArrayBuffer;
    counter: number;
    transports: string[] | null;
    aaguid: string;
    backedUp: boolean;
  },
  name: string,
  now: number,
): Promise<void> {
  await db.batch([
    db
      .prepare(
        `INSERT INTO passkey (id, user_id, public_key, sign_count, transports, aaguid, backed_up, name, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .bind(
        p.id,
        userId,
        p.publicKey,
        p.counter,
        p.transports ? JSON.stringify(p.transports) : null,
        p.aaguid,
        p.backedUp ? 1 : 0,
        name,
        now,
      ),
    db.prepare(BUMP_DEVICE_EPOCH).bind(userId),
  ]);
}

/** After a verified assertion: the counter (never lowered, so a racing older assertion cannot rewind it), backup state and use time. */
export async function usedPasskey(
  db: Db,
  userId: string,
  id: string,
  counter: number,
  backedUp: boolean,
  now: number,
): Promise<void> {
  await db
    .prepare(
      "UPDATE passkey SET sign_count = max(sign_count, ?), backed_up = ?, last_used_at = ? WHERE id = ? AND user_id = ?",
    )
    .bind(counter, backedUp ? 1 : 0, now, id, userId)
    .run();
}

/** Whether the user holds a passkey registered at or before `cutoff` (epoch ms). */
export async function hasPasskeyBy(db: Db, userId: string, cutoff: number): Promise<boolean> {
  const row = await db
    .prepare("SELECT 1 AS hit FROM passkey WHERE user_id = ? AND created_at <= ? LIMIT 1")
    .bind(userId, cutoff)
    .first();
  return row !== null;
}

/** When the user's passkey was registered, or null when it is not theirs or is gone. */
export async function passkeyCreatedAt(db: Db, userId: string, id: string): Promise<number | null> {
  const row = await db
    .prepare("SELECT created_at FROM passkey WHERE id = ? AND user_id = ?")
    .bind(id, userId)
    .first<{ created_at: number }>();
  return row?.created_at ?? null;
}
