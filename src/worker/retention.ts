// The cron jobs (threat-model section 10, DATA-02). Plain functions over a D1 slice and a clock, so a test
// moves time instead of waiting. Every statement is a bounded delete or a conditional update: a second run
// at the same instant changes nothing.

import { DAY_MS, MINUTE_MS } from "../../public/js/shared/units.js";
import { D1AuditLog } from "./audit-d1.ts";
import { type Db, dbOf } from "./auth/db.ts";
import { authMaintenance, type MaintenanceReport } from "./auth/services.ts";
import type { Config } from "./config.ts";
import { D1Metrics } from "./metrics-d1.ts";

/** Past the longest a session can last, the hourly job's own lag. */
const STALE_SLACK_MS = 5 * MINUTE_MS;
const GUEST_ROW_DAYS = 30;
const USER_ROW_DAYS = 30;
const R2_OPS_MONTHS = 13;

/**
 * The records the privacy notice gives a period (section 5.1), each deleted once its clock passes. The clock of an
 * invite and a waitlist row starts when it closes; a report held for the National Crime Agency (nca_ref) loses its text and reporter at 1 year and keeps its row 5 years, both from the filing (nca_filed_at; created_at for a row filed before it).
 */
const RECORD_SWEEPS: readonly (readonly [sql: string, days: number])[] = [
  ["DELETE FROM report WHERE resolved_at < ?1 AND nca_ref IS NULL", 365],
  [
    `UPDATE report SET detail = '', reporter_email = NULL
     WHERE COALESCE(nca_filed_at, created_at) < ?1 AND nca_ref IS NOT NULL AND detail != ''`,
    365,
  ],
  ["DELETE FROM report WHERE COALESCE(nca_filed_at, created_at) < ?1 AND nca_ref IS NOT NULL", 1826],
  ["DELETE FROM admin_action WHERE at < ?1", 730],
  ["DELETE FROM invite WHERE COALESCE(accepted_at, revoked_at, expires_at) < ?1", 90],
  ["DELETE FROM invite_idem WHERE created_at < ?1", 2],
  ["DELETE FROM email_code WHERE expires_at < ?1", 1],
  ["DELETE FROM waitlist WHERE COALESCE(invited_at, dismissed_at) < ?1", 90],
  ["DELETE FROM webhook_event WHERE at < ?1", 3],
];

/** The 'YYYY-MM' that is `n` calendar months before `now` (UTC); r2_ops rows older than it are dropped. */
const monthsBefore = (now: number, n: number): string => {
  const d = new Date(now);
  return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() - n, 1)).toISOString().slice(0, 7);
};

export interface RetentionReport {
  auditRows: number;
  metricEvents: number;
  guestFileRows: number;
  guestPasses: number;
  r2OpRows: number;
  userRows: number;
  records: number;
  auth: MaintenanceReport;
}

const changes = async (db: Db, sql: string, ...values: unknown[]): Promise<number> =>
  (
    await db
      .prepare(sql)
      .bind(...values)
      .run()
  ).meta.changes;

/**
 * Hourly: ends session rows whose end event never arrived (a crashed Screen object). A row is stale only once it is
 * older than the longest session (`longestSessionMs`), so a session the phone made longer is never marked ended.
 */
export const closeStaleSessions = (
  env: { DB: unknown },
  config: Pick<Config, "longestSessionMs">,
  now: number,
): Promise<number> =>
  changes(
    dbOf(env.DB),
    `UPDATE session SET ended_at = ?1, end_reason = 'auto'
     WHERE ended_at IS NULL AND COALESCE(approved_at, claimed_at) < ?2`,
    now,
    now - config.longestSessionMs - STALE_SLACK_MS,
  );

/** Daily: every period in section 10, then the auth maintenance (idle grants, expired phone sessions, KEK re-wrap). */
export async function runRetention(
  env: { DB: unknown },
  config: Config,
  now: number = Date.now(),
): Promise<RetentionReport> {
  const db = dbOf(env.DB);
  const auditRows = await new D1AuditLog(db).purge(now, {
    liveDays: config.auditRetentionDays,
    demoDays: config.demoRetentionDays,
  });
  const metricEvents = await new D1Metrics(db, null).purge(now, config.metricsRetentionDays);
  const guestBefore = now - GUEST_ROW_DAYS * DAY_MS;
  // Before the guest_item rows go: a restart context whose file is no longer live (the session-end purge clears it too).
  await changes(
    db,
    `UPDATE derived SET guest_screen = NULL, guest_scope = NULL, guest_user = NULL
     WHERE owner_kind = 'guest' AND guest_scope IS NOT NULL
       AND NOT EXISTS (SELECT 1 FROM guest_item i WHERE i.id = derived.file_id AND i.deleted_at IS NULL)`,
  );
  const guestFileRows =
    (await changes(db, "DELETE FROM guest_file WHERE deleted_at IS NOT NULL AND deleted_at < ?", guestBefore)) +
    (await changes(db, "DELETE FROM guest_item WHERE deleted_at IS NOT NULL AND deleted_at < ?", guestBefore));
  const guestPasses = await changes(db, "DELETE FROM guest_pass WHERE expires_at < ?", now);
  const r2OpRows = await changes(db, "DELETE FROM r2_ops WHERE month < ?", monthsBefore(now, R2_OPS_MONTHS));
  let records = 0;
  for (const [sql, days] of RECORD_SWEEPS) records += await changes(db, sql, now - days * DAY_MS);
  const auth = await authMaintenance(env, config, () => now);
  // After the auth jobs: an Entra user row goes 30 days after its last grant or session is gone. An email member never
  // does: they hold library rows and R2 objects, and leave only through the account purge (ADR 0013).
  const userRows = await changes(
    db,
    `DELETE FROM app_user WHERE last_seen_at < ? AND tid != 'email'
       AND NOT EXISTS (SELECT 1 FROM token_grant g WHERE g.user_id = app_user.id)
       AND NOT EXISTS (SELECT 1 FROM phone_session p WHERE p.user_id = app_user.id)`,
    now - USER_ROW_DAYS * DAY_MS,
  );
  return { auditRows, metricEvents, guestFileRows, guestPasses, r2OpRows, userRows, records, auth };
}
