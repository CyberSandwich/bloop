// The admins' usage figures: the last 7 days beside the 7 before, each summed by D1 from what is already recorded. Counts
// and durations only. Every read is bounded by an index on its time (`metric_user_week` by its key alone).
import { DAY_MS, dayStart } from "../../public/js/shared/units.js";
import type { Db } from "./auth/db.ts";
import { type FileCategory, isoWeek } from "./metrics.ts";

interface Named {
  name: string;
  n: number;
}
interface Timing {
  n: number;
  p50Ms: number | null;
  p90Ms: number | null;
}
export interface UsageWeek {
  from: number;
  sessions: { guest: number; member: number };
  /** Members with a session approved in the ISO week that starts at `from`: a calendar week, not the 7 days. */
  activeWeek: { from: number; members: number };
  codesShown: number;
  connected: number;
  presented: number;
  opened: number;
  notOpened: Named[];
  files: Record<FileCategory, number>;
  limits: Named[];
  conversionsFailed: Named[];
  scanToOpen: Timing;
  convert: Timing;
}

/** `w` is 0 for the last 7 days, 1 for the 7 before. */
interface Count {
  w: number;
  name: string;
  cause: string;
  n: number;
}

/**
 * Nearest-rank percentiles (metrics.ts) of `ms` in `source`, per week, without the rows leaving D1. `source` selects
 * `at` and `ms` within `?1` to `?3`, and `?2` parts the weeks.
 */
const timings = (source: string): string =>
  `SELECT w, n, min(CASE WHEN r >= (n * 50 + 99) / 100 THEN ms END) AS p50Ms,
     min(CASE WHEN r >= (n * 90 + 99) / 100 THEN ms END) AS p90Ms
   FROM (SELECT at < ?2 AS w, ms, row_number() OVER (PARTITION BY at < ?2 ORDER BY ms) AS r,
       count(*) OVER (PARTITION BY at < ?2) AS n FROM (${source}))
   GROUP BY w`;

const SCANS = `SELECT at, ms FROM metric_event
  WHERE at >= ?1 AND at < ?3 AND mode = 'live' AND name = 'scan_to_open_ms' AND ms IS NOT NULL`;
const CONVERSIONS = `SELECT updated_at AS at, updated_at - created_at AS ms FROM derived
  WHERE status = 'done' AND updated_at >= ?1 AND updated_at < ?3`;

/** The Monday, UTC, of the ISO week `ms` falls in. */
const monday = (ms: number): number => dayStart(ms) - ((new Date(ms).getUTCDay() + 6) % 7) * DAY_MS;

/** The last 7 days up to `now`, then the 7 before. The demo is in no figure but `limits`, which cannot tell it apart. */
export async function usageWeeks(db: Db, now: number): Promise<[UsageWeek, UsageWeek]> {
  const starts = [now - 7 * DAY_MS, now - 14 * DAY_MS] as const;
  const bounds = [starts[1], starts[0], now] as const;
  const all = async <T>(sql: string): Promise<T[]> =>
    (
      await db
        .prepare(sql)
        .bind(...bounds)
        .all<T>()
    ).results;

  const [sessions, counts, failed, scans, conversions, active] = await Promise.all([
    // `name` is the audit type, `cause` the session's kind.
    all<Count>(
      `SELECT a.at < ?2 AS w, a.type AS name, s.kind AS cause, count(*) AS n
       FROM audit_event a JOIN session s ON s.id = a.session_id
       WHERE a.at >= ?1 AND a.at < ?3 AND a.type IN ('claimed', 'approved') AND s.mode = 'live' GROUP BY 1, 2, 3`,
    ),
    all<Count>(
      `SELECT at < ?2 AS w, name, COALESCE(cause, '') AS cause, count(*) AS n FROM metric_event
       WHERE at >= ?1 AND at < ?3 AND (name = 'limit'
         OR (mode = 'live' AND name IN ('code_shown', 'file_brought', 'start_ok', 'start_failed')))
       GROUP BY 1, 2, 3`,
    ),
    // `skipped`: a cap or a switch kept it from running, and no try since has taken the row.
    all<Count>(
      `SELECT updated_at < ?2 AS w, 'failed' AS name, COALESCE(error, '') AS cause, count(*) AS n FROM derived
       WHERE status IN ('failed', 'skipped') AND updated_at >= ?1 AND updated_at < ?3 GROUP BY 1, 2, 3`,
    ),
    all<Timing & { w: number }>(timings(SCANS)),
    all<Timing & { w: number }>(timings(CONVERSIONS)),
    db
      .prepare("SELECT iso_week, count(*) AS n FROM metric_user_week WHERE iso_week IN (?1, ?2) GROUP BY iso_week")
      .bind(isoWeek(now), isoWeek(starts[0]))
      .all<{ iso_week: string; n: number }>(),
  ]);

  const week = (w: 0 | 1): UsageWeek => {
    const of = (rows: Count[], name: string) => rows.filter((r) => r.w === w && r.name === name);
    const sum = (rows: Count[]) => rows.reduce((total, r) => total + r.n, 0);
    const named = (rows: Count[]): Named[] =>
      rows.map((r) => ({ name: r.cause, n: r.n })).sort((a, b) => b.n - a.n || a.name.localeCompare(b.name));
    const timing = (rows: (Timing & { w: number })[]): Timing => {
      const row = rows.find((r) => r.w === w);
      return { n: row?.n ?? 0, p50Ms: row?.p50Ms ?? null, p90Ms: row?.p90Ms ?? null };
    };
    const approved = of(sessions, "approved");
    const brought = of(counts, "file_brought");
    const files = (category: FileCategory) => sum(brought.filter((r) => r.cause === category));
    // The week before's calendar week is the one 7 days ago fell in.
    const at = w === 0 ? now : starts[0];
    return {
      from: starts[w],
      sessions: {
        guest: sum(approved.filter((r) => r.cause === "guest")),
        member: sum(approved.filter((r) => r.cause === "owner")),
      },
      activeWeek: { from: monday(at), members: active.results.find((r) => r.iso_week === isoWeek(at))?.n ?? 0 },
      codesShown: sum(of(counts, "code_shown")),
      connected: sum(of(sessions, "claimed")),
      presented: sum(approved),
      opened: sum(of(counts, "start_ok")),
      notOpened: named(of(counts, "start_failed")),
      files: {
        pdf: files("pdf"),
        picture: files("picture"),
        powerpoint: files("powerpoint"),
        video: files("video"),
        other: files("other"),
      },
      limits: named(of(counts, "limit")),
      conversionsFailed: named(of(failed, "failed")),
      scanToOpen: timing(scans),
      convert: timing(conversions),
    };
  };
  return [week(0), week(1)];
}
