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

export interface RetentionReport {
  auditRows: number;
  metricEvents: number;
  guestFileRows: number;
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

/** Old rows asked after in one run, and Screens asked at the same time. */
const STALE_ROWS = 200;
const AT_ONCE = 10;

/**
 * Hourly: ends session rows whose end event never arrived (a crashed Screen object). One in use may be of any age, so past
 * `longestSessionMs` its Screen says whether it runs; one that cannot answer is let be for as long again, then closed.
 */
export async function closeStaleSessions(
  env: { DB: unknown },
  config: Pick<Config, "longestSessionMs">,
  now: number,
  runs: (screenRef: string, sessionId: string) => Promise<boolean>,
): Promise<number> {
  const db = dbOf(env.DB);
  const before = now - config.longestSessionMs - STALE_SLACK_MS;
  const { results } = await db
    .prepare(
      `SELECT id, screen_ref, COALESCE(approved_at, claimed_at) AS at FROM session
       WHERE ended_at IS NULL AND COALESCE(approved_at, claimed_at) < ?1 ORDER BY random() LIMIT ?2`,
    )
    .bind(before, STALE_ROWS)
    .all<{ id: string; screen_ref: string; at: number }>();
  const over: string[] = [];
  for (let i = 0; i < results.length; i += AT_ONCE) {
    const batch = results.slice(i, i + AT_ONCE).map(async ({ id, screen_ref, at }) => {
      const on = await runs(screen_ref, id).catch(() => at >= before - config.longestSessionMs);
      if (!on) over.push(id);
    });
    await Promise.all(batch);
  }
  if (over.length === 0) return 0;
  return changes(
    db,
    `UPDATE session SET ended_at = ?1, end_reason = 'auto'
     WHERE ended_at IS NULL AND id IN (SELECT value FROM json_each(?2))`,
    now,
    JSON.stringify(over),
  );
}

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
  // guest_file: no longer written; its last rows go like the others.
  const guestFileRows =
    (await changes(db, "DELETE FROM guest_file WHERE deleted_at IS NOT NULL AND deleted_at < ?", guestBefore)) +
    (await changes(db, "DELETE FROM guest_item WHERE deleted_at IS NOT NULL AND deleted_at < ?", guestBefore));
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
  return { auditRows, metricEvents, guestFileRows, userRows, records, auth };
}
