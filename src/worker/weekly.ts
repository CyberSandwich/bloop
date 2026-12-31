// What the owner is told about faults: the Monday lines, at most three with the worst first, and which failed starts
// send a mail at once. The rules are pure (rows in, words out); the reads at the end feed them from D1. No Workers
// module, no clock but `now`.

import { DAY_MS, dayStart, MINUTE_MS } from "../../public/js/shared/units.js";
import type { Db } from "./auth/db.ts";
import { isOurFault } from "./convert/codes.ts";
import { errorName } from "./cron.ts";
import type { StartCause } from "./machine.ts";
import { dateKey } from "./spend/analytics.ts";

/** A session ended by hand before anything opened says nothing about bloop. */
type CountedCause = Exclude<StartCause, "ended_early">;

/** Each a broken promise, so any of them comes before what only hurt sessions. */
const PROMISES = {
  job_late: "A job ran late",
  mail_failed: "Mail failed",
  code_refused: "Code mails refused by a limit",
  report_open: "Reports open over 24 hours",
} as const;

const HURT = {
  "start.launch_no_fetch": "Failed start (launch_no_fetch)",
  "start.fetch_refused": "Failed start (fetch_refused)",
  "start.fo_fallback": "Failed start (fo_fallback)",
  "start.timeout": "Failed start (timeout)",
  never_approved: "Paired but never approved",
  convert_failed: "Conversions bloop failed",
} as const satisfies Record<`start.${CountedCause}`, string> & Record<string, string>;

const LABELS = { ...PROMISES, ...HURT };
export type Fault = keyof typeof LABELS;

/** One time a fault happened; `ref` is what the owner looks it up by. */
export interface FaultRow {
  fault: Fault;
  at: number;
  ref: string;
}

/** One `start.failed` row with its session's first open, if anything opened after all. */
export interface StartRow {
  cause: StartCause;
  at: number;
  ref: string;
  firstOpenAt: number | null;
}

/** A screen may still open a file after its start was given up: a failure is counted once this long has passed. */
const LATE_OPEN_MS = 10 * MINUTE_MS;
const WEEK_MS = 7 * DAY_MS;

const counted = (row: StartRow, now: number): row is StartRow & { cause: CountedCause } =>
  row.cause !== "ended_early" && row.firstOpenAt === null && row.at <= now - LATE_OPEN_MS;

/** The failed starts that count, as faults. */
export const startFaults = (rows: readonly StartRow[], now: number): FaultRow[] =>
  rows.filter((row) => counted(row, now)).map(({ cause, at, ref }) => ({ fault: `start.${cause}` as Fault, at, ref }));

/** A report, and when it was resolved if it was. */
export interface ReportRow {
  ref: string;
  at: number;
  resolved: number | null;
}

/** A report counts once in each week it was open past its first 24 hours, so one nobody answers is told every Monday. */
export const reportFaults = (rows: readonly ReportRow[], now: number): FaultRow[] =>
  rows.flatMap(({ ref, at, resolved }) => {
    const late = at + DAY_MS;
    const end = resolved ?? now;
    return [0, 1, 2, 3, 4].flatMap((week): FaultRow[] => {
      const from = Math.max(late, now - (week + 1) * WEEK_MS + 1);
      return from < end && from <= now - week * WEEK_MS ? [{ fault: "report_open", at: from, ref }] : [];
    });
  });

/**
 * A failure due just before midnight is told the next day, so that a run is sure to see it: longer than a job that runs
 * every five minutes is late.
 */
const RUN_SLACK_MS = 15 * MINUTE_MS;

/**
 * The failed starts to tell today (UTC), the first of each cause. A failure belongs to one day alone, so the caller
 * mails a `key` once on the day it is returned: nothing is lost at midnight and nothing told twice.
 */
export function startAlerts(rows: readonly StartRow[], now: number) {
  const today = dayStart(now);
  const first = new Map<CountedCause, { key: string; cause: CountedCause; at: number; ref: string }>();
  for (const row of [...rows].sort((a, b) => a.at - b.at)) {
    if (!counted(row, now) || dayStart(row.at + LATE_OPEN_MS + RUN_SLACK_MS) !== today || first.has(row.cause))
      continue;
    const { cause, at, ref } = row;
    first.set(cause, { key: `start_failed:${cause}:${dateKey(today)}`, cause, at, ref });
  }
  return [...first.values()];
}

export interface WeeklyInput {
  now: number;
  /** At least the last five weeks, in any order: the week told, the one before, and the four that decide "back again". */
  rows: readonly FaultRow[];
  /** Sessions of the week told. */
  sessions: number;
  /** What could not be read, in words. Its faults are unknown, so the report never calls the week clean. */
  missing: readonly string[];
}

const minute = (at: number) => new Date(at).toISOString().slice(0, 16).replace("T", " ");

export function weeklyLines({ now, rows, sessions, missing }: WeeklyInput): string[] {
  const between = (list: readonly FaultRow[], from: number, to: number) =>
    list.filter((r) => r.at > now - from && r.at <= now - to);
  const found = (Object.keys(LABELS) as Fault[]).flatMap((fault) => {
    const all = rows.filter((r) => r.fault === fault);
    const week = between(all, WEEK_MS, 0).sort((a, b) => a.at - b.at);
    const example = week.at(-1);
    if (!example) return [];
    const last = between(all, 2 * WEEK_MS, WEEK_MS).length;
    const back = between(all, 5 * WEEK_MS, WEEK_MS).length === 0;
    const text =
      `${LABELS[fault]}: ${week.length} (last week ${last}), for example ${example.ref} at ${minute(example.at)} UTC` +
      (back ? ", back again" : "");
    return [{ promise: fault in PROMISES, count: week.length, text }];
  });
  const worst = found
    .sort((a, b) => Number(b.promise) - Number(a.promise) || b.count - a.count)
    .slice(0, 3)
    .map((f) => f.text);
  if (missing.length > 0) return [...worst, `Not counted: ${missing.join(", ")}.`];
  return worst.length > 0 ? worst : [`Nothing wrong in ${sessions} sessions.`];
}

/** By time first (idx_audit_event_at); CROSS JOIN keeps that order, so no session is read for another event. */
async function failedStarts(db: Db, since: number): Promise<StartRow[]> {
  const { results } = await db
    .prepare(
      `SELECT json_extract(a.detail, '$.cause') AS cause, a.at AS at, s.screen_ref AS ref, s.first_open_at AS firstOpenAt
       FROM audit_event a CROSS JOIN session s ON s.id = a.session_id
       WHERE a.at >= ?1 AND a.type = 'start.failed' AND s.mode = 'live'`,
    )
    .bind(since)
    .all<StartRow>();
  return results;
}

/**
 * How far back a run looks, so that its cost does not grow with the day. A failure is told only once LATE_OPEN_MS old,
 * which leaves the rest of the window for missed runs and a mail that has to be sent again.
 */
const ALERT_WINDOW_MS = 60 * MINUTE_MS;

/** The first failed start of each cause to tell today, among those of the last ALERT_WINDOW_MS. */
export const todaysStartAlerts = async (db: Db, now: number) =>
  startAlerts(await failedStarts(db, now - ALERT_WINDOW_MS), now);

/** Scans of the last five weeks, live ones only. */
async function pairings(db: Db, since: number) {
  const { results } = await db
    .prepare(
      "SELECT screen_ref AS ref, claimed_at AS at, approved_at AS approved FROM session WHERE claimed_at >= ? AND mode = 'live'",
    )
    .bind(since)
    .all<{ ref: string; at: number; approved: number | null }>();
  return results;
}

/** Reports past their first 24 hours that were still open after `since`. Both states are named so that idx_report_status serves. */
async function lateReports(db: Db, since: number, now: number): Promise<ReportRow[]> {
  const { results } = await db
    .prepare(
      `SELECT id AS ref, created_at AS at, resolved_at AS resolved FROM report
       WHERE status IN ('open', 'resolved') AND created_at < ?1 AND (status = 'open' OR resolved_at > ?2)`,
    )
    .bind(now - DAY_MS, since)
    .all<ReportRow>();
  return results;
}

/** Conversions that ended failed by no fault of the file. One tried again since, or whose file was purged, has no such row. */
async function failedConversions(db: Db, since: number): Promise<FaultRow[]> {
  const { results } = await db
    .prepare("SELECT file_id AS ref, updated_at AS at, error FROM derived WHERE status = 'failed' AND updated_at >= ?")
    .bind(since)
    .all<{ ref: string; at: number; error: string | null }>();
  return results.filter((r) => isOurFault(r.error)).map(({ ref, at }) => ({ fault: "convert_failed", at, ref }));
}

/** What has no record that goes back five weeks. */
const UNREAD = ["jobs", "mail", "code limits"];

/** The weekly mail's fault lines. Reads five weeks of rows, so only for a mail that is being sent. Never throws. */
export async function weeklyReport(db: Db, now: number): Promise<string[]> {
  const since = now - 5 * WEEK_MS;
  const missing: string[] = [];
  const read = async <T>(what: string, ask: () => Promise<T[]>): Promise<T[]> => {
    try {
      return await ask();
    } catch (e) {
      console.error(JSON.stringify({ evt: "weekly_report_failed", what, error: errorName(e) }));
      missing.push(what);
      return [];
    }
  };
  // One after the other, so that `missing` keeps this order.
  const claimed = await read("pairings", () => pairings(db, since));
  const unapproved = claimed
    .filter((r) => r.approved === null && r.at <= now - LATE_OPEN_MS)
    .map(({ at, ref }): FaultRow => ({ fault: "never_approved", at, ref }));
  const rows = [
    ...unapproved,
    ...(await read("starts", async () => startFaults(await failedStarts(db, since), now))),
    ...(await read("reports", async () => reportFaults(await lateReports(db, since, now), now))),
    ...(await read("conversions", () => failedConversions(db, since))),
  ];
  const sessions = claimed.filter((r) => r.at > now - WEEK_MS).length;
  const lines = weeklyLines({ now, rows, sessions, missing: [...missing, ...UNREAD] });
  return missing.includes("pairings") ? lines : [`Faults, ${sessions} live sessions:`, ...lines];
}
