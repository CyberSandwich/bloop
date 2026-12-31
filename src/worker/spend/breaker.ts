// The automatic breaker the */5 cron runs: reads the SpendGuard's exact counters and, when a token is set, the
// analytics API; builds the spend report; flips the matching switch row when a daily line or the month's budget is
// crossed; latches the flip until the owner resets it (the storage line alone lifts by itself); sends one alert per trip and a digest on Mondays. Imports no
// Workers module, so the unit tests run it as is.
import { MINUTE_MS } from "../../../public/js/shared/units.js";
import type { Db } from "../auth/db.ts";
import { errorName } from "../cron.ts";
import { isoWeek } from "../metrics.ts";
import type { PagesControl } from "../public/control.ts";
import { RESTRICTIVE, type Settings } from "../settings.ts";
import { type AnalyticsResult, type Readings, readingsOf } from "./analytics.ts";
import {
  COSTLY_FLIPS,
  capOverridesOf,
  type MeterName,
  PRICED,
  type Priced,
  r2StorageUsdPerGb,
  resolveCaps,
  resolveTrips,
  type Trips,
} from "./caps.ts";
import { PUBLIC_METERS, type SpendRpc } from "./client.ts";
import type { History, Snapshot, TripRow } from "./meters.ts";
import { type Brake, type PublicUse, publicBrake } from "./public.ts";
import { buildReport, digestText, isMonday, REPORT_DAYS, type SpendReport } from "./report.ts";
import { effectiveSwitch, restrictiveness, type SettingsSnapshot, SWITCHES, type SwitchName } from "./switches.ts";

const BREAKER_ACTOR = "breaker";
/** Writes the storage stop's row: it lifts only a row of its own, and a trip does not take one for the owner's value. */
const STORAGE_ACTOR = "storage";
/** Stored as a trip's prior when the row could not be read at latch; no switch has this value. */
const PRIOR_UNKNOWN = "?";

interface Flip {
  switch: SwitchName;
  value: string;
}

export interface Alert {
  kind: "trip" | "warn" | "would_trip" | "analytics_down" | "public_unreadable" | "config_invalid" | "reset";
  /** The rule that fired; stable, so an alert rule can match it. */
  rule: string;
  switch?: SwitchName;
  value?: string;
  /** Every switch one trip flipped (the month's budget flips several): one alert, not one per switch. */
  flips?: Flip[];
  /** False on a trip whose switch row could not be written (D1 down): the latch holds, but nothing is flipped yet. */
  applied?: false;
  /** Plain numbers only: no file names, addresses or user data. */
  readings: Record<string, number>;
  /** Which sources fed this run, so an alert from counters alone says it saw only counters. */
  sources: string;
}

/** The Monday email: logged and mailed to ADMIN_EMAILS like every alert. */
export interface DigestMessage {
  kind: "digest";
  subject: string;
  text: string;
  report: SpendReport;
}

/** `key` is the message's once-a-day identity (the announce key), so a consumer's own claims never merge two events. */
export type Notify = (message: Alert | DigestMessage, key: string) => Promise<void>;

/** The structured log line every message also gets (an Observability alert matches `evt`); the cron adds mail. */
export const logNotify: Notify = async (message) => {
  console.log(JSON.stringify({ evt: "breaker", ...message }));
};

export interface SwitchStore {
  get(name: SwitchName): Promise<string | undefined>;
  /** The row with its writer, so a reset can tell a row the breaker wrote from one the owner set to the same value. */
  row(name: SwitchName): Promise<{ value: string; by: string | null } | undefined>;
  set(name: SwitchName, value: string, actor: string, reason: string): Promise<void>;
}

/** The D1 `setting` and `admin_action` tables. */
export function d1SwitchStore(db: Db, now: () => number): SwitchStore {
  const row: SwitchStore["row"] = async (name) => {
    const found = await db
      .prepare("SELECT value, updated_by FROM setting WHERE key = ?")
      .bind(name)
      .first<{ value: string; updated_by: string | null }>();
    return found ? { value: found.value, by: found.updated_by } : undefined;
  };
  return {
    row,
    get: async (name) => (await row(name))?.value,
    async set(name, value, actor, reason) {
      const at = now();
      await db
        .prepare(
          "INSERT INTO setting (key, value, updated_at, updated_by) VALUES (?1, ?2, ?3, ?4) ON CONFLICT (key) DO UPDATE SET value = ?2, updated_at = ?3, updated_by = ?4",
        )
        .bind(name, value, at, actor)
        .run();
      await db
        .prepare(
          "INSERT INTO admin_action (at, admin_user_id, action, target_kind, target_id, reason) VALUES (?, ?, 'switch_flip', 'setting', ?, ?)",
        )
        .bind(at, actor, name, `${name}=${value}: ${reason}`)
        .run();
    },
  };
}

/**
 * The settings reader as the breaker uses it. F's reader serves RESTRICTIVE, not an error, when D1 cannot be read; the
 * breaker must treat that as a failed read, or it would push empty cap rows and lift every lowered cap.
 */
export function settingsOf(read: () => Promise<Settings>): () => Promise<SettingsSnapshot> {
  return async () => {
    const settings = await read();
    if (settings === RESTRICTIVE) throw new Error("settings unreadable");
    return settings;
  };
}

interface Finding {
  rule: string;
  level: "warn" | "trip";
  flips?: Flip[];
  readings: Record<string, number>;
  reason: string;
}

// Day caps with no trip: each refuses past it and reopens at 00:00 UTC by itself, so the admin is only told.
const DAY_CAPS = [
  ["demo_session", "demo_session_day", "demo sessions"],
  ["convert_demo", "convert_demo_day", "demo conversions"],
  ["convert_guest", "convert_guest_day", "guest conversions"],
  ["guest_container_seconds", "guest_container_seconds_day", "guests' container seconds"],
  ["hash_container_seconds", "hash_container_seconds_day", "container seconds for hashing public files"],
  ["guest_r2_a", "guest_r2_a_day", "guests' R2 class A operations"],
  ["account_r2_a", "accounts_r2_a_day", "accounts' R2 class A operations"],
  ["stranger_mail", "email_stranger_day", "sign-up codes"],
  ["mail_members", "email_member_day", "mails to everyone but admins"],
  ["library_rows", "library_rows_day", "database rows written by library changes"],
] as const;

const pct = (used: number, of: number) => (of > 0 ? (used / of) * 100 : 0);

interface EvalContext {
  vars: Readonly<Record<string, unknown>>;
  /** Meters whose counters could not be read this run: their rules are skipped, never evaluated as zero. */
  unread?: readonly MeterName[];
}

/** The pure decision: which warnings and trips this reading calls for. */
function evaluate(
  snap: Snapshot,
  readings: Readings | undefined,
  t: Trips,
  report: SpendReport,
  ctx: EvalContext,
): Finding[] {
  const unread = ctx.unread ?? [];
  const out: Finding[] = [];
  const warn = (rule: string, reason: string, r: Record<string, number>) =>
    out.push({ rule, level: "warn", reason, readings: r });
  const trip = (rule: string, flips: Flip[], reason: string, r: Record<string, number>) =>
    out.push({ rule, level: "trip", flips, reason, readings: r });
  // A guard still on the version before a meter answers without it.
  const day = (m: MeterName) => snap.counters[m]?.day ?? 0;

  for (const row of report.meters) {
    if (unread.includes(row.meter as MeterName)) continue;
    const r = { today: Math.round(row.today), line: Number.isFinite(row.tripLine) ? Math.round(row.tripLine) : -1 };
    // A line that is zero or not a number is a broken configuration, not a free pass: it trips at once.
    const broken = !Number.isFinite(row.tripLine) || row.tripLine <= 0;
    const { flip, nothingStops }: Priced = PRICED[row.meter];
    if (flip && (broken || row.today >= row.tripLine))
      trip(`${row.meter}_day`, [flip], `${row.label} reached its daily trip line`, r);
    // Nothing trips at a cap that reopens by itself, so the admin is told that it now refuses.
    else if (!broken && row.today >= row.tripLine)
      warn(
        `${row.meter}_day_full`,
        nothingStops
          ? `${row.label} reached its daily line`
          : `${row.label} reached its daily cap and refuses until 00:00 UTC`,
        r,
      );
    else if (!broken && row.today >= row.warnLine)
      warn(`${row.meter}_day_warn`, `${row.label} is past ${t.warn_pct} percent of its trip line`, r);
  }

  if (snap.convertUserTop > t.convert_user_warn)
    warn("account_conversions", "an account is near its daily conversions", {
      most: snap.convertUserTop,
      cap: snap.caps.convert_user_day,
    });

  const month = { monthToDateUsd: report.monthToDateUsd, budgetUsd: report.budgetUsd };
  if (report.monthToDateUsd >= report.budgetUsd)
    trip("month_budget", [...COSTLY_FLIPS], "month-to-date cost reached the budget", month);
  else if (pct(report.monthToDateUsd, report.budgetUsd) >= t.month_warn_pct)
    warn("month_budget_warn", `month-to-date cost is past ${t.month_warn_pct} percent of the budget`, month);

  for (const g of report.gauges)
    if (g.value >= g.stopAt)
      warn("r2_storage_full", "R2 bytes stored: new uploads stop until space is freed", {
        value: g.value,
        line: g.stopAt,
      });
    else if (g.value >= g.warnAt) warn(`${g.name}_warn`, "R2 bytes stored", { value: g.value, line: g.warnAt });

  for (const [meter, capName, what] of DAY_CAPS) {
    if (unread.includes(meter)) continue;
    const at = { used: day(meter), cap: snap.caps[capName] };
    if (at.cap > 0 && at.used >= at.cap)
      warn(`${meter}_full`, `${what} reached their daily cap and refuse until 00:00 UTC`, at);
    else if (pct(at.used, at.cap) >= t.warn_pct)
      warn(`${meter}_warn`, `${what} are past ${t.warn_pct} percent of their daily cap`, at);
  }

  // Guests' reads together: past the day's number the admin is told.
  const reads = { used: unread.includes("guest_r2_b") ? 0 : day("guest_r2_b"), cap: snap.caps.guest_r2_b_day };
  if (reads.cap > 0 && reads.used >= reads.cap)
    warn("guest_r2_b_full", "guests' R2 class B operations are past the day's number", reads);

  const strangers = { used: snap.counters.stranger_spend.month, cap: snap.caps.strangers_month_cents * 1e6 };
  if (strangers.cap > 0 && pct(strangers.used, strangers.cap) >= t.month_warn_pct)
    warn(
      "strangers_month",
      "people with no account have used most of their month's share; past it they wait",
      strangers,
    );

  // A guard still on the version before this meter answers without it.
  const joined = { used: snap.counters.joined?.month ?? 0, cap: snap.caps.join_month ?? 0 };
  if (joined.cap > 0 && pct(joined.used, joined.cap) >= t.month_warn_pct)
    warn("joined_month", "phones that joined by code are near the month's number; past it nobody new joins", joined);

  for (const m of ["container_seconds", "r2_class_a", "r2_class_b"] as const) {
    const used = snap.counters[m].month;
    const cap = snap.caps[`${m}_month`];
    if (pct(used, cap) >= t.month_warn_pct)
      warn(`${m}_month`, `${m} is past ${t.month_warn_pct} percent of its monthly cap`, { used, cap });
  }

  const live = snap.pools.convert.live + snap.pools.convert_public.live;
  // The pools as the vars set them, not as a row lowered them: a lowered pool with leases still running is no leak.
  const poolCaps = resolveCaps(ctx.vars);
  const liveMax = poolCaps.pool_convert + poolCaps.pool_convert_public;
  if (live > liveMax)
    trip("leases_live", [{ switch: "convert", value: "off" }], "more live conversion leases than the pools allow", {
      live,
      line: liveMax,
    });
  // Only a lease dropped past deadline plus grace (one inside the grace is a release in flight), and only one
  // dropped since the owner's last reset, so a reset is not undone by the day's old count.
  const newDrops = snap.leasesDroppedToday - snap.leasesDroppedSeen;
  if (newDrops > 0)
    trip(
      "leases_overdue",
      [{ switch: "convert", value: "off" }],
      "a conversion lease outlived its deadline and grace: a container may be running",
      { overdue: newDrops },
    );

  const failed = day("conversion_failed");
  const total = failed + day("conversion_done");
  // A guard still on the version before this meter answers without it: its run must not lose every other rule.
  const fault = snap.counters.conversion_fault?.day ?? 0;
  if (total >= t.convert_failed_min) {
    if (pct(fault, total) > t.convert_failed_pct)
      trip("convert_failed", [{ switch: "convert", value: "off" }], "conversions bloop failed in a day", {
        fault,
        total,
      });
    else if (pct(failed, total) > t.convert_failed_pct)
      warn(
        "convert_failed_files",
        "failed conversions in a day, most from the files or a converter that did not start",
        { failed, total },
      );
    // Too few to judge by a percent, and still a converter that finishes nothing: each account stops after two crashes.
  } else if (fault >= 3 && failed === total)
    warn("convert_none_done", "bloop failed conversions today and finished none", { fault, total });

  if (readings) {
    const { workersRequests: w, workersRequests7dMean: mean, doRequests, doGbSeconds } = readings;
    if (w !== undefined && w >= t.workers_requests_day_warn)
      warn("workers_requests", "Worker requests in a day", { w, line: t.workers_requests_day_warn });
    if (w !== undefined && mean !== undefined && w >= Math.max(t.workers_spike_floor, t.workers_spike_multiple * mean))
      warn("workers_spike", "Worker requests far above the trailing 7-day mean", { w, mean: Math.round(mean) });
    if (doRequests !== undefined && doRequests >= t.do_requests_day_warn)
      warn("do_requests", "Durable Object requests in a day", { doRequests, line: t.do_requests_day_warn });
    if (doGbSeconds !== undefined && doGbSeconds >= t.do_gb_seconds_day_warn)
      warn("do_duration", "Durable Object duration in a day", {
        doGbSeconds: Math.round(doGbSeconds),
        line: t.do_gb_seconds_day_warn,
      });
  }
  return out;
}

export interface BreakerDeps {
  guard: SpendRpc;
  /** The second instance holding the public meters (`PUBLIC_METERS`); absent, `guard` holds them too. */
  publicGuard?: SpendRpc;
  store: SwitchStore;
  notify: Notify;
  /** The settings snapshot: its `cap.<name>` rows are pushed to the guard each run, where they can only lower a cap. */
  settings?: () => Promise<SettingsSnapshot>;
  vars: Readonly<Record<string, unknown>>;
  now: () => number;
  /** Where the digest and the report point: `<origin>/admin`. */
  adminUrl: string;
  /** Absent when `CF_ANALYTICS_TOKEN` or the account id is unset: the run uses counters only and says so. */
  analytics?: () => Promise<AnalyticsResult>;
  /** What the public pages are told; absent without their bucket. */
  pages?: PagesControl | undefined;
  /** The failed starts to tell today, the first of each cause. */
  startAlerts?: (now: number) => Promise<readonly { cause: string; at: number }[]>;
  /** Names (never values) of the Worker vars that failed validation: the run still protects, and one alert a day says so. */
  configProblems?: readonly string[];
}

export interface BreakerReport {
  findings: number;
  tripped: SwitchName[];
  alerts: number;
  digestSent: boolean;
  sources: string;
}

/** The value in force of a switch whose row is `row`. */
function inForce(d: BreakerDeps, name: SwitchName, row: string | undefined): string {
  const v = d.vars[SWITCHES[name].var];
  return effectiveSwitch(name, typeof v === "string" ? v : undefined, row);
}

/** True while the owner has not set the breaker to alert_only (switch `breaker`). */
async function automatic(d: BreakerDeps): Promise<boolean> {
  // D1 down: the var alone decides, and the row writes below fail and retry; the latch and the alerts still work.
  const row = await d.store.get("breaker").catch(() => undefined);
  return inForce(d, "breaker", row) === "auto";
}

/** Whether visitors can cost anything; unread, they can, unless the var says off: too high a limit stops no room. */
async function publicOn(d: BreakerDeps): Promise<boolean> {
  return inForce(d, "public", await d.store.get("public").catch(() => "on")) !== "off";
}

const logError = (what: string, e: unknown, extra: Record<string, unknown> = {}) =>
  console.error(JSON.stringify({ evt: "breaker_error", what, ...extra, error: errorName(e) }));

export async function runBreaker(d: BreakerDeps): Promise<BreakerReport> {
  const trips = resolveTrips(d.vars);
  const now = d.now();
  let alerts = 0;
  /**
   * Claims `key` (once a UTC day, and across overlapping runs), sends, and releases the claim if the send fails so
   * the next run tries again. A failed send never stops the run: latched trips still apply.
   */
  const announce = async (key: string, message: Alert | DigestMessage): Promise<boolean> => {
    if (!(await d.guard.alertOnce(key))) return false;
    try {
      await d.notify(message, key);
      alerts++;
      return true;
    } catch (e) {
      await d.guard.unalert(key).catch(() => undefined);
      logError("notify", e, { key });
      return false;
    }
  };

  let sources = "counters only (no CF_ANALYTICS_TOKEN)";
  // The storage stop acts on this run's reading alone; the held one only prices the month.
  let storageRead = false;
  let analytics: AnalyticsResult | undefined;
  let read: PublicUse = {};
  /** Runs in a row without figures; undefined when the guard, which counts them, does not answer. */
  let streak: number | undefined = 0;
  if (d.analytics) {
    const fresh = await d.analytics().catch(
      (e): AnalyticsResult => ({
        daily: {},
        unknown: [],
        failed: [{ dataset: "all", error: e instanceof Error ? e.message : "" }],
      }),
    );
    storageRead = fresh.r2StorageBytes !== undefined;
    // A dataset that failed keeps its last good series and the last storage reading, and the report takes the larger
    // of that and the counters: a failed read never lowers the picture of spend.
    const last = await readLastAnalytics(d.guard);
    analytics = {
      daily: { ...last?.daily, ...fresh.daily },
      ...(fresh.r2StorageBytes !== undefined || last?.r2StorageBytes !== undefined
        ? { r2StorageBytes: (fresh.r2StorageBytes ?? last?.r2StorageBytes) as number }
        : {}),
      visitors: { ...last?.visitors, ...fresh.visitors },
      unknown: fresh.unknown,
      failed: fresh.failed,
    };
    await d.guard
      .setLastAnalytics(
        JSON.stringify({
          daily: analytics.daily,
          r2StorageBytes: analytics.r2StorageBytes,
          visitors: analytics.visitors,
        }),
      )
      .catch((e) => logError("store analytics", e));
    const failedNames = analytics.failed.map((f) => f.dataset);
    sources = failedNames.length
      ? `counters plus analytics (failed: ${failedNames.join(", ")}; last good figures held)`
      : "counters plus analytics";
    read = fresh.visitors ?? {};
    // An answer without rows is no figure either. Storage is left out: a new bucket has no sample yet.
    const unseen = d.pages !== undefined && !(read.requests && read.classB);
    streak = await d.guard.analyticsRun(failedNames.length > 0 || unseen).catch((e) => {
      logError("count runs", e);
      return undefined;
    });
  }
  // Before any alert: an alert needs the guard, and the pages are told without it.
  const blind = !d.analytics || streak === undefined || streak >= trips.analytics_fail_runs;
  const warnPages = (rule: string, readings: Alert["readings"]) =>
    announce(`warn:${rule}`, { kind: "warn", rule, readings, sources });
  const visitors = await inTime(holdPages(d, trips, now, analytics?.visitors ?? {}, read, blind)).catch(async (e) => {
    logError("public pages", e);
    await warnPages("public_brake_failed", {});
    return undefined;
  });
  if (streak !== undefined && streak >= trips.analytics_fail_runs)
    await announce("analytics_down", {
      kind: "analytics_down",
      rule: "analytics_down",
      readings: { runs: streak },
      sources,
    });
  if (visitors) {
    const { state, todayUsd, monthUsd } = visitors;
    if (state === "busy") await warnPages("public_busy", { todayUsd, monthUsd });
    // A second mail on the same day, at three times the day's budget.
    if (todayUsd >= 3 * trips.public_budget_day_usd) await warnPages("public_flood", { todayUsd, monthUsd });
  }
  const readings = analytics ? readingsOf(analytics, now) : undefined;
  const publicGuard = d.publicGuard ?? d.guard;
  // A failed read leaves the overrides the guards already hold: they only lower caps, so stale is safe.
  if (d.settings) {
    const rows = await d.settings().catch((e) => {
      logError("read settings", e);
      return undefined;
    });
    if (rows)
      for (const g of new Set([d.guard, publicGuard]))
        await g.setOverrides(capOverridesOf(rows) as Record<string, number>).catch((e) => logError("push caps", e));
  }

  const [global, open] = await Promise.all([
    readState(d.guard),
    d.publicGuard
      ? readState(d.publicGuard).catch((e) => {
          logError("read public guard", e);
          return undefined;
        })
      : undefined,
  ]);
  const { snap, history } = mergePublic(global, open);
  // An unreadable public instance leaves its meters unevaluated, and the report, the digest and one alert say so.
  const unread = d.publicGuard && !open ? PUBLIC_METERS : [];
  if (unread.length) {
    sources += `; public guard unreadable (${unread.join(", ")} not evaluated)`;
    await announce("public_guard_unreadable", {
      kind: "public_unreadable",
      rule: "public_guard_unreadable",
      readings: {},
      sources,
    });
  }
  if (d.configProblems) {
    const names = d.configProblems.join(",") || "unknown";
    sources += `; config invalid (${names})`;
    // Keyed by the names, so a second var broken later the same day still alerts.
    await announce(`config_invalid:${names}`, {
      kind: "config_invalid",
      rule: "config_invalid",
      readings: {},
      sources,
    });
  }
  const report = buildReport({
    now,
    vars: d.vars,
    history,
    snapshot: snap,
    ...(analytics ? { analytics } : {}),
    ...(visitors ? { visitors } : {}),
    publicPages: d.pages !== undefined && (await publicOn(d)),
    adminUrl: d.adminUrl,
    sources,
  });
  await d.guard.setReport(JSON.stringify(report)).catch((e) => logError("store report", e));

  const auto = await automatic(d);
  const findings = evaluate(snap, readings, trips, report, { vars: d.vars, unread });

  for (const f of findings) {
    if (f.level === "trip" && f.flips && auto) {
      // The guard's latch is the source of truth; a trip already latched at this value or stricter is not new.
      for (const flip of f.flips) {
        const held = snap.trips.find((t) => t.switch === flip.switch);
        const latched = held && restrictiveness(flip.switch, held.value) >= restrictiveness(flip.switch, flip.value);
        // The row as it is before the breaker first tightens it, so a reset can put it back.
        const prior = latched
          ? ""
          : await d.store.row(flip.switch).then(
              (row) => (row && row.by !== STORAGE_ACTOR ? row.value : ""),
              () => PRIOR_UNKNOWN,
            );
        await d.guard.latchTrip(flip.switch, flip.value, f.rule, JSON.stringify(f.readings), prior, snap.at);
      }
    } else {
      const flip = f.flips?.[0];
      await announce(`${f.level}:${f.rule}`, {
        kind: f.level === "trip" ? "would_trip" : "warn",
        rule: f.rule,
        ...(flip ? { switch: flip.switch, value: flip.value } : {}),
        ...(f.flips && f.flips.length > 1 ? { flips: f.flips } : {}),
        readings: f.readings,
        sources,
      });
    }
  }

  // Before the latched trips, so that a lift never opens what a trip holds. No reading, no change.
  const stored = report.gauges[0];
  if (storageRead && stored) await holdStorage(d, stored, auto).catch((e) => logError("storage stop", e));

  // Apply every latched trip, then announce the new ones: all switches one rule flipped in one alert. A trip whose
  // row could not be written is still announced, marked not applied, since that is when the owner must act by
  // deploy; it is marked alerted, and so announced as applied, only once the row is written. The latch holds it.
  const latched = (await d.guard.snapshot()).trips;
  const fresh = new Map<string, typeof latched>();
  const unapplied = new Map<string, typeof latched>();
  for (const t of latched) {
    let applied = true;
    if (auto) {
      try {
        if (!(await applyTrip(d, t))) continue;
      } catch (e) {
        applied = false;
        logError("apply trip", e, { switch: t.switch });
      }
    }
    if (!t.alerted) {
      const into = applied ? fresh : unapplied;
      into.set(t.reason, [...(into.get(t.reason) ?? []), t]);
    }
  }
  for (const [groups, applied] of [
    [fresh, true],
    [unapplied, false],
  ] as const)
    for (const [rule, group] of groups) {
      const first = group[0];
      if (!first) continue;
      try {
        const sent = await announce(`${trippedKey(first.switch, first.value)}${applied ? "" : UNAPPLIED}`, {
          kind: "trip",
          rule,
          switch: first.switch,
          value: first.value,
          ...(group.length > 1 ? { flips: group.map((t) => ({ switch: t.switch, value: t.value })) } : {}),
          ...(applied ? {} : { applied: false as const }),
          readings: parseReading(first.reading),
          sources,
        });
        if (sent && applied) for (const t of group) await d.guard.markAlerted(t.switch, t.value);
      } catch (e) {
        logError("mark trip alerted", e, { rule });
      }
    }

  let digestSent = false;
  if (isMonday(now)) {
    const { subject, text } = digestText(report);
    digestSent = await announce(`digest:${isoWeek(now)}`, { kind: "digest", subject, text, report });
  }
  // Last: a read that is slow or never answers must hold up no trip and no other mail.
  const failedStarts = await d.startAlerts?.(now).catch((e) => logError("failed starts", e));
  for (const { cause, at } of failedStarts ?? []) {
    // No colon: the mail drops one from a rule's name.
    const rule = `start_failed_${cause}`;
    const readings = { minutesAgo: Math.round((now - at) / MINUTE_MS) };
    await announce(`warn:${rule}`, { kind: "warn", rule, readings, sources });
  }

  return {
    findings: findings.length,
    tripped: (await d.guard.snapshot()).trips.map((t) => t.switch),
    alerts,
    digestSent,
    sources,
  };
}

const trippedKey = (name: SwitchName, value: string) => `trip:${name}:${value}`;
/** Mail tries per alert key per UTC day; past them the alert stays a log line until tomorrow. */
const ALERT_MAIL_TRIES = 6;
/** The claims a notify holds for one alert key besides the key itself: its log line and its mail tries. */
export const deliveryClaims = (key: string): { log: string; mail: string[] } => ({
  log: `log:${key}`,
  mail: Array.from({ length: ALERT_MAIL_TRIES }, (_, i) => `mail:${key}:${i + 1}`),
});
/** Appended to the claim of the alert sent while the row could not be written, so the applied one is still sent. */
const UNAPPLIED = ":unapplied";

/** The members' checks wait for this, and a bucket's answer has no time limit of its own. */
async function inTime<T>(work: Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error("timed out")), 10_000);
  });
  try {
    return await Promise.race([work, late]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

const FIGURES = ["requests", "classA", "classB", "storedBytes"] as const satisfies (keyof PublicUse)[];

/**
 * Tells the public pages "busy" past the visitors' own budget, and "on" again below it. It flips no switch and latches
 * nothing, so members never notice, and it acts under `alert_only` too: that is about what stops members. `blind` says
 * "busy" as well, until the next whole read. Undefined while there are no public pages.
 */
async function holdPages(
  d: BreakerDeps,
  lines: Trips,
  now: number,
  use: PublicUse,
  fresh: PublicUse,
  blind: boolean,
): Promise<Brake | undefined> {
  const held = await d.pages?.read();
  if (!d.pages || !held) return undefined;
  const read = FIGURES.every((name) => fresh[name] !== undefined);
  const storageUsdPerGb = r2StorageUsdPerGb(now);
  // After the file: an admin opens the row first, so a file that is open here has its row already.
  const wordOn = (name: "public" | "public_files") =>
    d.store.get(name).then(
      (row) => inForce(d, name, row),
      () => undefined,
    );
  const asked = await wordOn("public");
  // A file that says files are open while their switch is off is put right here: an `off` that never reached it. At
  // `owner` that switch is off and files are open: its accounts' own.
  const files = held.told.files && (asked === "owner" || (await wordOn("public_files")) !== "off");
  const brake = publicBrake({ now, use, read, blind, lines, storageUsdPerGb, asked, state: held.told.state });
  // Not written: somebody wrote since it was read. Theirs stands, and the next run reads it.
  const told =
    (brake.state === held.told.state && files === held.told.files) ||
    (await d.pages.write({ state: brake.state, files }, held.etag));
  return { ...brake, state: told ? brake.state : held.told.state };
}

/**
 * New uploads stop while stored files are past their line and open again below 98 percent of it, so a reading that
 * moves around the line writes nothing. A breaker that only alerts still lifts. A row anyone else wrote stands.
 */
async function holdStorage(d: BreakerDeps, g: { value: number; stopAt: number }, auto: boolean): Promise<void> {
  const full = g.value >= g.stopAt;
  const row = await d.store.row("uploads");
  if (full && auto) {
    const varValue = d.vars[SWITCHES.uploads.var];
    const held = effectiveSwitch("uploads", typeof varValue === "string" ? varValue : undefined, row?.value);
    if (restrictiveness("uploads", held) < restrictiveness("uploads", "readonly"))
      await d.store.set("uploads", "readonly", STORAGE_ACTOR, "stored files past their line");
  } else if (g.value < g.stopAt * 0.98 && row?.by === STORAGE_ACTOR && row.value === "readonly") {
    await d.store.set("uploads", SWITCHES.uploads.default, STORAGE_ACTOR, "stored files below their line");
  }
}

/**
 * Writes the row when the value in force (the stricter of the var and the row; an unknown row value counts as the
 * strictest) is looser than the trip. False when a reset cleared the latch since this run read it: the write must
 * not undo the reset.
 */
async function applyTrip(d: BreakerDeps, t: TripRow): Promise<boolean> {
  const varValue = d.vars[SWITCHES[t.switch].var];
  const held = effectiveSwitch(
    t.switch,
    typeof varValue === "string" ? varValue : undefined,
    await d.store.get(t.switch),
  );
  if (restrictiveness(t.switch, held) >= restrictiveness(t.switch, t.value)) return true;
  const latched = (await d.guard.snapshot()).trips;
  if (!latched.some((x) => x.switch === t.switch && x.value === t.value)) return false;
  await d.store.set(t.switch, t.value, BREAKER_ACTOR, t.reason);
  return true;
}

interface State {
  snap: Snapshot;
  history: History;
}

async function readState(guard: SpendRpc): Promise<State> {
  const [snap, history] = await Promise.all([guard.snapshot(), guard.history(REPORT_DAYS), guard.prune()]);
  return { snap, history };
}

/**
 * The public meters' counters and history come from the public instance. If it cannot be read they stay as the
 * global instance holds them (zero), and the log line says so.
 */
function mergePublic(global: State, open: State | undefined): State {
  if (!open) return global;
  const counters = { ...global.snap.counters };
  for (const m of PUBLIC_METERS) counters[m] = open.snap.counters[m];
  return {
    snap: { ...global.snap, counters },
    history: { ...global.history, series: { ...global.history.series, email: open.history.series.email } },
  };
}

type LastAnalytics = Pick<AnalyticsResult, "daily" | "r2StorageBytes" | "visitors">;

async function readLastAnalytics(guard: SpendRpc): Promise<LastAnalytics | undefined> {
  try {
    const json = await guard.lastAnalytics();
    return json ? (JSON.parse(json) as LastAnalytics) : undefined;
  } catch {
    return undefined;
  }
}

function parseReading(text: string): Record<string, number> {
  try {
    return JSON.parse(text) as Record<string, number>;
  } catch {
    return {};
  }
}

/**
 * The owner's reset: puts the row back to what it was before the trip, then clears the latch, as one logged action.
 * Only a row the breaker wrote (still holding the trip's value, with `updated_by` the breaker) is restored: a row
 * someone set since stands, even to the same value, so a reset never loosens past a decision the breaker did not
 * make. The row goes first, so a failure leaves the latch. Checks no auth: the caller must verify an admin session
 * (and CSRF for a POST).
 */
async function resetBreaker(
  d: Pick<BreakerDeps, "guard" | "store" | "notify">,
  name: SwitchName,
  actor: string,
): Promise<boolean> {
  const trip = (await d.guard.snapshot()).trips.find((t) => t.switch === name);
  let restored: string | undefined;
  const row = trip ? await d.store.row(name) : undefined;
  if (trip && row?.value === trip.value && row.by === BREAKER_ACTOR) {
    // An unknown prior (the row could not be read at latch) restores nothing: the default could loosen the owner's row.
    if (trip.prior !== PRIOR_UNKNOWN) {
      restored = trip.prior || SWITCHES[name].default;
      await d.store.set(name, restored, actor, "breaker reset");
    }
  }
  // The same trip later the same day is a new event and gets its own alert, log line and mail tries. The claims go
  // before the latch, so a failed release throws with the trip still latched and a retried reset releases them.
  if (trip) {
    const keys = [trippedKey(name, trip.value), trippedKey(name, trip.value) + UNAPPLIED];
    await d.guard.unalertMany(
      keys.flatMap((key) => {
        const { log, mail } = deliveryClaims(key);
        return [key, log, ...mail];
      }),
    );
  }
  const was = await d.guard.resetTrip(name);
  if (was)
    await d.notify(
      {
        kind: "reset",
        rule: "reset",
        switch: name,
        value: restored ?? "unchanged",
        readings: {},
        sources: actor,
      },
      `reset:${name}:${restored ?? "unchanged"}`,
    );
  return was;
}

/**
 * Resets every latched trip: what the owner does after raising the budget or a ceiling. Checks no auth: see `resetBreaker`.
 */
export async function resetAllBreakers(
  d: Pick<BreakerDeps, "guard" | "store" | "notify">,
  actor: string,
): Promise<SwitchName[]> {
  const names = (await d.guard.snapshot()).trips.map((t) => t.switch);
  for (const name of names) await resetBreaker(d, name, actor);
  return names;
}
