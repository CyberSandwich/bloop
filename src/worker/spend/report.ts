// The numbers the owner reads: per meter today, 7 and 30 days, month to date, the adaptive trip line and its ceiling,
// and the month-to-date cost against the budget. One pure builder feeds the breaker's rules, the /admin panel, the
// admin JSON route and the weekly digest, so they cannot disagree. Pure: no Workers module, no clock but `now`.

import { DAY_MS } from "../../../public/js/shared/units.js";
import { isoWeek } from "../metrics.ts";
import { ANALYTICS_DAYS, type AnalyticsResult, dateKey, type SeriesName } from "./analytics.ts";
import {
  type Line,
  PLATFORM_USD,
  PRICED,
  PRICED_METERS,
  type Priced,
  type PricedMeter,
  p95,
  r2StorageUsdPerGb,
  resolveLines,
  resolveTrips,
  tripLine,
} from "./caps.ts";
import type { History, Snapshot, TripRow } from "./meters.ts";
import type { Brake } from "./public.ts";

const SERIES_OF: Partial<Record<PricedMeter, SeriesName>> = {
  r2_class_a: "r2ClassA",
  r2_class_b: "r2ClassB",
  d1_writes: "d1RowsWritten",
};
/** Days of history the report asks the guard for: the longest month plus today. */
export const REPORT_DAYS = 32;

interface MeterRow {
  meter: PricedMeter;
  label: string;
  unit: string;
  today: number;
  last7: number;
  last30: number;
  monthToDate: number;
  monthToDateUsd: number;
  /** Trailing p95 of completed days, 0 until there is any history. */
  p95: number;
  /** Completed days the p95 was taken over; under the minimum the line is the floor. */
  historyDays: number;
  floor: number;
  ceiling: number;
  tripLine: number;
  warnLine: number;
  /** What k times the p95 asks for, as a percent of the ceiling: at the watch percent the digest suggests a raise. */
  wantPctOfCeiling: number;
  nearCeiling: boolean;
  suggestedCeiling: number;
  /** The var that raises the ceiling. */
  ceilingVar: string;
}

export interface SpendReport {
  at: number;
  month: string;
  budgetUsd: number;
  monthToDateUsd: number;
  projectedUsd: number;
  percentOfBudget: number;
  meters: MeterRow[];
  gauges: { name: string; value: number; warnAt: number; stopAt: number; usd: number }[];
  /** Workers and Durable Objects: priced only to size their platform spend limits; absent without analytics. */
  platform?: { monthToDateUsd: number; projectedUsd: number; suggestedLimitUsd: number };
  /** Visitors of public pages, on a budget of their own and in no figure above; absent while there are no such pages. */
  visitors?: Brake & { dayLineUsd: number; monthLineUsd: number };
  trips: TripRow[];
  /** What no meter reads yet. */
  unmeasured: string[];
  sources: string;
  nextReview: string;
  adminUrl: string;
}

export interface ReportInput {
  now: number;
  vars: Readonly<Record<string, unknown>>;
  history: History;
  snapshot: Snapshot;
  analytics?: AnalyticsResult;
  visitors?: Brake;
  /** Whether public pages are on: what they may cost is in the suggested limit, also while they are unread. */
  publicPages?: boolean;
  adminUrl: string;
  sources: string;
}

const sum = (xs: readonly number[]) => xs.reduce((a, b) => a + b, 0);
const round2 = (n: number) => Math.round(n * 100) / 100;
const daysInMonth = (at: number) =>
  new Date(Date.UTC(new Date(at).getUTCFullYear(), new Date(at).getUTCMonth() + 1, 0)).getUTCDate();
const roundUp = (n: number, step: number) => Math.ceil(n / step) * step;

/** First Monday of the month containing `at`, as a UTC day start. */
function firstMonday(year: number, month: number): number {
  const first = Date.UTC(year, month, 1);
  return first + ((8 - new Date(first).getUTCDay()) % 7) * DAY_MS;
}

/** The next monthly review: the first Monday of this month if it is today or later, else of next month. */
function nextReviewDate(now: number): string {
  const d = new Date(now);
  const today = now - (now % DAY_MS);
  let when = firstMonday(d.getUTCFullYear(), d.getUTCMonth());
  if (when < today) when = firstMonday(d.getUTCFullYear(), d.getUTCMonth() + 1);
  return dateKey(when);
}

export const isMonday = (now: number): boolean => new Date(now).getUTCDay() === 1;

export function buildReport(input: ReportInput): SpendReport {
  const { now, vars, history, analytics } = input;
  const t = resolveTrips(vars);
  const lines = resolveLines(vars, t, input.snapshot.caps);
  const dayOfMonth = new Date(now).getUTCDate();
  const month = dateKey(now).slice(0, 7);

  const meters = PRICED_METERS.map((meter): MeterRow => {
    const p: Priced = PRICED[meter];
    const seriesName = SERIES_OF[meter];
    const theirs = seriesName ? analytics?.daily[seriesName] : undefined;
    // Counted by bloop or read from Cloudflare, whichever saw more that day.
    const days = Array.from({ length: REPORT_DAYS }, (_, i) =>
      Math.max(history.series[meter][i] ?? 0, theirs ? (theirs[dateKey(now - i * DAY_MS)] ?? 0) : 0),
    );
    const completedAvailable = theirs ? ANALYTICS_DAYS - 1 : history.ageDays;
    // Every completed day on hand, newest first: the line is built day by day so its growth is bounded.
    const all = days.slice(1, 1 + Math.min(REPORT_DAYS - 1, completedAvailable));
    const completed = all.slice(0, t.history_days);
    const line: Line = lines[meter];
    const trip = tripLine(line, all, t);
    const pct = completed.length >= t.history_min_days ? ((t.k * p95(completed)) / line.ceiling) * 100 : 0;
    const mtd = sum(days.slice(0, dayOfMonth));
    return {
      meter,
      label: p.label,
      unit: p.unit,
      today: days[0] ?? 0,
      last7: sum(days.slice(0, 7)),
      last30: sum(days.slice(0, 30)),
      monthToDate: mtd,
      monthToDateUsd: round2(mtd * p.unitUsd),
      p95: p95(completed),
      historyDays: completed.length,
      floor: line.floor,
      ceiling: line.ceiling,
      tripLine: trip,
      warnLine: (trip * t.warn_pct) / 100,
      wantPctOfCeiling: Math.round(pct),
      nearCeiling: !!p.flip && pct >= t.ceiling_watch_pct,
      suggestedCeiling: line.ceiling * 2,
      ceilingVar: p.ceilingVar,
    };
  });

  const storageBytes = analytics?.r2StorageBytes;
  const usdPerGb = r2StorageUsdPerGb(now);
  // The line is money, so it holds fewer bytes when the price rises. The stop allows the whole guest budget on
  // top, so that guest files do not bring it on for members. What is stored comes off the month's budget before the
  // monthly stop, up to that reserve (all of it while there is no reading): together they never pass the budget.
  const guestBytes = Number(vars.GUEST_STORAGE_BUDGET_BYTES) || 0;
  const guestUsd = (guestBytes / 1e9) * usdPerGb;
  const lineUsd = Math.min(t.storage_month_usd, Math.max(0, t.budget_month_usd - guestUsd - 1));
  const reservedUsd = lineUsd + guestUsd;
  const storedUsd = storageBytes === undefined ? reservedUsd : Math.min((storageBytes / 1e9) * usdPerGb, reservedUsd);
  const stopUsd = Math.floor((t.budget_month_usd - storedUsd) * 100) / 100;
  const lineBytes = (lineUsd / usdPerGb) * 1e9;
  const storageWarn = Math.round((lineBytes * t.month_warn_pct) / 100);
  const storageStop = Math.floor(lineBytes + guestBytes);
  const gauges =
    storageBytes === undefined
      ? []
      : [
          {
            name: "r2_storage_bytes",
            value: storageBytes,
            warnAt: storageWarn,
            stopAt: storageStop,
            usd: round2((storageBytes / 1e9) * usdPerGb),
          },
        ];

  // Summed unrounded, so the total does not drift from the rows by their rounding.
  const metered = sum(meters.map((m) => m.monthToDate * PRICED[m.meter].unitUsd));
  // Stored files are not in the total: the monthly stop is cleared by no new month while they stay (`stopAt`).
  const monthToDateUsd = round2(metered);
  const projectedUsd = round2((metered / dayOfMonth) * daysInMonth(now));

  const report: SpendReport = {
    at: now,
    month,
    budgetUsd: stopUsd,
    monthToDateUsd,
    projectedUsd,
    percentOfBudget: Math.round((monthToDateUsd / stopUsd) * 100),
    meters,
    gauges,
    trips: input.snapshot.trips,
    unmeasured: [
      "log ingest (no dataset read yet)",
      ...(analytics?.unknown ?? []).map((action) => `R2 operation ${action} (no known price class)`),
    ],
    sources: input.sources,
    nextReview: nextReviewDate(now),
    adminUrl: input.adminUrl,
  };
  const { visitors } = input;
  if (visitors) {
    report.visitors = {
      state: visitors.state,
      todayUsd: round2(visitors.todayUsd),
      monthUsd: round2(visitors.monthUsd),
      dayLineUsd: t.public_budget_day_usd,
      monthLineUsd: t.public_budget_month_usd,
    };
  }
  // Switched off, what visitors spent this month still counts on the account's one limit.
  const visitorsUsd = input.publicPages ? t.public_budget_month_usd : (visitors?.monthUsd ?? 0);
  const platform = platformCost(analytics, now, visitorsUsd);
  if (platform) report.platform = platform;
  return report;
}

/**
 * Month-to-date, projected and a suggested platform spend limit for Workers plus Durable Objects together. The limit is
 * one for the account and stops the rooms too, so it leaves room for all that visitors may cost (`visitorsUsd`).
 */
function platformCost(
  a: AnalyticsResult | undefined,
  now: number,
  visitorsUsd: number,
): SpendReport["platform"] | undefined {
  if (!a?.daily.workersRequests && !a?.daily.doRequests) return undefined;
  const day = new Date(now).getUTCDate();
  const monthSum = (name: SeriesName) => {
    const s = a.daily[name];
    let total = 0;
    for (let i = 0; i < day; i++) total += s?.[dateKey(now - i * DAY_MS)] ?? 0;
    return total;
  };
  const usd =
    (monthSum("workersRequests") / 1e6) * PLATFORM_USD.workersPerMillion +
    (monthSum("doRequests") / 1e6) * PLATFORM_USD.doRequestsPerMillion +
    (monthSum("doGbSeconds") / 1e6) * PLATFORM_USD.doGbSecondsPerMillion;
  const projected = (usd / day) * daysInMonth(now);
  return {
    monthToDateUsd: round2(usd),
    projectedUsd: round2(projected),
    // About twice the month's expected cost, never under the $10 the dashboard limits start at.
    suggestedLimitUsd: Math.max(10, roundUp(2 * (projected + visitorsUsd), 5)),
  };
}

const n = (v: number) => Math.round(v).toLocaleString("en-US");

/** The Monday email: plain text, numbers only. Ends with the next review date and the admin link. */
export function digestText(r: SpendReport): { subject: string; text: string } {
  const lines = [
    `bloop spend, week of ${dateKey(r.at)}`,
    "",
    `Month to date ${r.month}: $${r.monthToDateUsd.toFixed(2)} of $${r.budgetUsd.toFixed(2)} (${r.percentOfBudget} percent); projected $${r.projectedUsd.toFixed(2)}.`,
    `Sources: ${r.sources}.`,
    "",
  ];
  for (const m of r.meters) {
    lines.push(
      `${m.label}: 7 days ${n(m.last7)} ${m.unit}; month $${m.monthToDateUsd.toFixed(2)}; trip line ${n(m.tripLine)} a day (floor ${n(m.floor)}, ceiling ${n(m.ceiling)}); ${m.historyDays} days of history.`,
    );
  }
  for (const g of r.gauges)
    lines.push(
      `R2 storage: ${n(g.value / 1e9)} GB, warns at ${n(g.warnAt / 1e9)} GB, new uploads stop at ${n(g.stopAt / 1e9)} GB; $${g.usd.toFixed(2)} a month, counted apart from the total above.`,
    );
  for (const u of r.unmeasured) lines.push(`Not measured: ${u}.`);
  const near = r.meters.filter((m) => m.nearCeiling);
  if (near.length > 0) {
    lines.push(
      "",
      "Growth: these meters want a trip line near their ceiling. Raise the ceiling before the line binds.",
    );
    for (const m of near)
      lines.push(
        `  ${m.label}: wants ${m.wantPctOfCeiling} percent of its ceiling. Suggest ${m.ceilingVar} ${n(m.suggestedCeiling)} (double).`,
      );
    lines.push("  Raise the matching Workers and Durable Objects platform spend limits and the budget alerts in step.");
  }
  if (r.visitors)
    lines.push(
      "",
      `Public pages (${r.visitors.state}): month $${r.visitors.monthUsd.toFixed(2)} of $${r.visitors.monthLineUsd.toFixed(2)}, their own budget and in no figure above; past it visitors get "back soon".`,
    );
  if (r.platform)
    lines.push(
      "",
      `Workers and Durable Objects: month to date $${r.platform.monthToDateUsd.toFixed(2)}, projected $${r.platform.projectedUsd.toFixed(2)}. Suggested platform spend limit $${r.platform.suggestedLimitUsd} each.`,
    );
  if (r.trips.length > 0)
    lines.push(
      "",
      `Latched trips: ${r.trips.map((t) => `${t.switch}=${t.value}`).join(", ")}. Reset in /admin when ready.`,
    );
  lines.push("", `Next monthly review: ${r.nextReview} (first Monday).`, `Admin: ${r.adminUrl}`);
  return { subject: `bloop spend digest ${isoWeek(r.at)}`, text: lines.join("\n") };
}
