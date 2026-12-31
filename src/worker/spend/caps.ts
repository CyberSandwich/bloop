// Every cap, pool size and breaker threshold in one place, each with a default, a Worker var that can lower or raise
// it at deploy time, and the reason for the number.
// None of these vars is in wrangler.jsonc: the default below is the value until a deploy sets the var. config/spend.ts
// declares one optional var per entry, generated from these registries.

import { GIB } from "../../../public/js/shared/units.js";
import { GUEST_LIMITS } from "./guest-limits.ts";
import type { SettingsSnapshot, SwitchName } from "./switches.ts";

export type Period = "hour" | "day" | "month";

export interface NumberSpec {
  readonly var: string;
  readonly default: number;
  readonly reason: string;
  /** A zero or negative var would turn a line into zero (an instant trip) or divide by it: the default is used. */
  readonly positive?: true;
  /** A deploy-time floor: a var below it fails the config. A row in /admin may still lower the cap at runtime, and a
   * job whose deadline then exceeds it is refused at admission as too_large, so only the deploy is guarded. */
  readonly min?: number;
}

/** The longest job's stage timeouts plus transfers (container/README.md "Stages and timeouts"); a shorter lease would
 * expire under a job that is still inside its own limits. */
const CONVERT_LEASE_FLOOR_SECONDS = 1770;

/** What one crashed conversion adds to `convert_user_fault`. The meter's only read is a take of 1 handed straight back
 * (convert/start.ts), so a crash must dwarf the takes of starts that ask at the same moment. */
export const CRASH_UNITS = 1000;

/** Hard ceilings the guard refuses past. A row `cap.<name>` in D1 can only lower one (the var is the maximum). */
export const CAPS = {
  pool_convert: {
    var: "CAP_POOL_CONVERT",
    default: 6,
    reason:
      "account conversions at once, for a lecture-hour peak: 30 decks take 10 minutes at 2 minutes a deck, which is an estimate the release checks against the measured average",
  },
  pool_convert_public: {
    var: "CAP_POOL_CONVERT_PUBLIC",
    default: GUEST_LIMITS.atOnce,
    reason:
      "guest and demo conversions at once, few enough that the public cannot starve accounts, enough that a room's decks do not wait behind one",
  },
  pool_export: {
    var: "CAP_POOL_EXPORT",
    default: 4,
    reason: "exports at once account-wide; each streams a library in Worker CPU",
  },
  pool_export_per_scope: { var: "CAP_POOL_EXPORT_PER_USER", default: 1, reason: "one export at a time per user" },
  lease_max_convert_seconds: {
    var: "CAP_LEASE_CONVERT_SECONDS",
    default: 1800,
    min: CONVERT_LEASE_FLOOR_SECONDS,
    reason:
      "longest a conversion lease may be asked for: the longest chain is a video's, inspect 30 s plus the video stage's 1440 s plus 300 s for the transfers, 1770 s",
  },
  lease_max_export_seconds: {
    var: "CAP_LEASE_EXPORT_SECONDS",
    default: 900,
    reason: "longest an export lease may be asked for",
  },
  lease_grace_seconds: {
    var: "CAP_LEASE_GRACE_SECONDS",
    default: 300,
    reason:
      "an unreleased lease keeps its slot this long past its deadline (the Converter destroys the container at the deadline), then is dropped and counted overdue",
  },
  container_seconds_day: {
    var: "CAP_CONTAINER_SECONDS_DAY",
    default: 21600,
    reason: "6 instance-hours a day: at most about $0.77 a day on standard-2",
  },
  container_seconds_month: {
    var: "CAP_CONTAINER_SECONDS_MONTH",
    default: GUEST_LIMITS.containerSecondsMonth,
    reason:
      "container seconds in a UTC month for everyone, priced under what the budget leaves after stored files, so conversion waits before the budget stops uploads and joining too. Some 2,500 decks of 2 minutes. Raise it with the month's budget",
  },
  container_seconds_user_day: {
    var: "CAP_CONTAINER_SECONDS_USER_DAY",
    default: 7200,
    reason:
      "container seconds a day for one account's conversions, a third of container_seconds_day: its 40 decks at 2 minutes are 4,800, and a video of 12 minutes on the larger instance is 2,250. A run is admitted while the time used is under this, so a day passes it by at most one run",
  },
  convert_user_day: {
    var: "CAP_CONVERT_USER_DAY",
    default: 40,
    reason:
      "conversions per account per day; a heavy day is 5 to 10 decks, and a deck added on the phone counts twice (the session's copy and the Library's)",
  },
  convert_user_fault_day: {
    var: "CAP_CONVERT_USER_FAULT_DAY",
    default: 2 * CRASH_UNITS - 1,
    reason:
      "crashed conversions of one account a day before its next ones wait, in CRASH_UNITS each: two, so one account alone stays at the breaker's 20 percent of 10, not past it",
  },
  convert_admin_day: {
    var: "CAP_CONVERT_ADMIN_DAY",
    default: 100,
    reason:
      "an admin's conversions per day, on the convert_user meter in place of convert_user_day: testing runs about 6 a smoke pass",
  },
  convert_guest_day: {
    var: "CAP_CONVERT_GUEST_DAY",
    default: 100,
    reason: "conversions of guests' own files per day, all guests",
  },
  convert_guest_net_day: {
    var: "CAP_CONVERT_GUEST_NET_DAY",
    default: GUEST_LIMITS.netDecksDay,
    reason:
      "guests' conversions per client network per day (an IPv4 address, an IPv6 /48): a building of 30 rooms, one deck each",
  },
  guest_container_seconds_day: {
    var: "CAP_GUEST_CONTAINER_SECONDS_DAY",
    default: GUEST_LIMITS.secondsDay,
    reason:
      "container seconds a day for guests' and demo conversions, out of container_seconds_day, so members keep the rest: some 60 decks of 2 minutes, and a month of such days fits in the strangers' month share. A run is admitted while the time used is under this, so a day passes it by at most one run's hold",
  },
  pool_hash: {
    var: "CAP_POOL_HASH",
    default: 1,
    reason: "hash jobs of publicly shown files at once; hash_container_seconds admits by what is used, which needs one",
  },
  hash_container_seconds_day: {
    var: "CAP_HASH_CONTAINER_SECONDS_DAY",
    default: 1800,
    reason:
      "container seconds a day for hashing publicly shown files, out of container_seconds_day, so conversions keep the rest; about $2 a month if used every day. A day passes it by at most one job's hold",
  },
  hash_user_day: {
    var: "CAP_HASH_USER_DAY",
    default: 20,
    reason:
      "hash jobs per account per day, so one account cannot use everyone's; a guess until real decks are measured",
  },
  strangers_month_cents: {
    var: "CAP_STRANGERS_MONTH_CENTS",
    default: GUEST_LIMITS.monthCents,
    reason:
      "what guests, demo visitors and people with no account may cost together in a month, out of the month's budget, so members keep the rest; above a month of guest_container_seconds_day, so the days end before the month does. Raise it with the month's budget",
  },
  // Campus in a month of 20 teaching days: claims 1,500 a day = $0.60, uploads of 3,000 operations a day $0.27,
  // conversions of 3,600 s a day = $2.58, together $3.45.
  strangers_net_month_cents: {
    var: "CAP_STRANGERS_NET_MONTH_CENTS",
    default: GUEST_LIMITS.netMonthCents,
    reason: "what one network's guests and demo visitors may cost in a month, out of strangers_month_cents",
  },
  account_r2_a_day: {
    var: "CAP_ACCOUNT_R2_A_DAY",
    default: 1500,
    reason: "R2 class A operations one account may cause in a day; an honest day of 10 GiB takes about 750",
  },
  accounts_r2_a_day: {
    var: "CAP_ACCOUNTS_R2_A_DAY",
    default: 4500,
    reason:
      "the same for all accounts together: 60 GiB of uploads. With guest_r2_a_day it stays under the day's line that turns uploads off, so past it uploads wait until 00:00 UTC and nothing stays off",
  },
  guest_r2_a_day: {
    var: "CAP_GUEST_R2_A_DAY",
    default: 5500,
    reason: "R2 class A operations a day for guests' uploads, at most half the day's line that stops members' uploads",
  },
  guest_r2_b_day: {
    var: "CAP_GUEST_R2_B_DAY",
    default: 10_000,
    reason: "R2 class B operations a day for all guests' files together past which the admin is told",
  },
  // The limits of one client network. A campus is one network: each comment has its sum and the bill.
  // Guests' reads. Campus: 30 rooms x 10 lectures x 10 guest files x 5 reads = 15,000. Bill: 20,000 a day for 31 days
  // at $0.36 a million = $0.22.
  guest_r2_b_net_day: {
    var: "CAP_GUEST_R2_B_NET_DAY",
    default: 20_000,
    reason: "R2 class B operations a day for one network's guests",
  },
  // Guests' uploads. Campus: 30 rooms x 5 lessons x 3 guest files x 5 operations = 2,250, and guest_drop_net_day's
  // 400 files are 2,000. Bill: 3,000 a day for 31 days at $4.50 a million = $0.42.
  guest_r2_a_net_day: {
    var: "CAP_GUEST_R2_A_NET_DAY",
    default: GUEST_LIMITS.netWritesDay,
    reason: "R2 class A operations a day for one network's guests' uploads",
  },
  // Guests' conversions. Campus: 30 runs of 120 s. The shares bound the money.
  guest_container_seconds_net_day: {
    var: "CAP_GUEST_CONTAINER_SECONDS_NET_DAY",
    default: GUEST_LIMITS.netSecondsDay,
    reason:
      "container seconds a day for one network's guests' and demo conversions: the decks of convert_guest_net_day",
  },
  // Guest and demo claims. Campus: 30 rooms x 10 lectures x 5 guest claims = 1,500 a day, 150 an hour. The hour is
  // four times that. The day has a number of its own: 3,000 x 31 x $0.00002 = $1.86.
  guest_claim_net_hour: {
    var: "CAP_GUEST_CLAIM_NET_HOUR",
    default: 600,
    reason: "guest and demo claims one client network may make in an hour",
  },
  guest_claim_net_day: {
    var: "CAP_GUEST_CLAIM_NET_DAY",
    default: 3000,
    reason: "guest and demo claims one client network may make in a day",
  },
  // Demo screens. Campus: 30 lecturers x 5 tries = 150.
  demo_net_day: {
    var: "CAP_DEMO_NET_DAY",
    default: 500,
    reason: "demo sessions one client network may open in a day",
  },
  // Passkey sign-ins begun, open to anyone, three D1 rows each. Campus: 30 lecturers x 10 = 300. Bill: 3,000 a day
  // for 31 days at three rows and a dollar a million = $0.28.
  passkey_options_net_day: {
    var: "CAP_PASSKEY_OPTIONS_NET_DAY",
    default: 3000,
    reason: "passkey sign-ins one client network may begin in a day",
  },
  screen_net_hour: {
    var: "CAP_SCREEN_NET_HOUR",
    default: 1800,
    reason: "screens one client network may open in an hour, beside the platform's count a minute",
  },
  convert_demo_day: { var: "CAP_CONVERT_DEMO_DAY", default: 200, reason: "demo conversions per day, all visitors" },
  convert_demo_net_day: {
    var: "CAP_CONVERT_DEMO_NET_DAY",
    default: 10,
    reason: "demo conversions per client network per day",
  },
  r2_class_a_month: {
    var: "CAP_R2_CLASS_A_MONTH",
    default: 1_500_000,
    reason: "class A operations per UTC month: 0.5M over the free 1M costs $2.25",
  },
  r2_class_b_month: {
    var: "CAP_R2_CLASS_B_MONTH",
    default: 15_000_000,
    reason: "class B operations per UTC month: 5M over the free 10M costs $1.80",
  },
  upload_user_day: { var: "CAP_UPLOAD_USER_DAY", default: 50, reason: "library uploads per account per day" },
  upload_user_bytes_day: {
    var: "CAP_UPLOAD_USER_BYTES_DAY",
    default: 10 * GIB,
    reason: "bytes uploaded per account per day; a purge does not give them back, so upload, purge, repeat is bounded",
  },
  guest_drop_net_day: {
    var: "CAP_GUEST_DROP_NET_DAY",
    default: GUEST_LIMITS.netFilesDay,
    reason:
      "new guest files per client network per day, sized for a whole building behind one address: 30 rooms, 5 lessons, 2 to 3 files each",
  },
  guest_drop_bytes_net_day: {
    var: "CAP_GUEST_DROP_BYTES_NET_DAY",
    default: GUEST_LIMITS.netBytesDay,
    reason:
      "bytes of new guest files per client network per day, so one network's large files leave most of the guest space to others",
  },
  email_hour: { var: "CAP_EMAIL_HOUR", default: 60, reason: "sends per hour account-wide" },
  email_day: {
    var: "CAP_EMAIL_DAY",
    default: 180,
    reason:
      "sends per day account-wide; platform quota 200/day until raised; raise this cap only after Cloudflare raises the quota",
  },
  email_code_ip_day: {
    var: "CAP_EMAIL_CODE_IP_DAY",
    default: 40,
    reason:
      "sign-in code mails per IP hash per day: a building of 30 lecturers behind one address, and ten second tries",
  },
  email_stranger_hour: {
    var: "CAP_EMAIL_STRANGER_HOUR",
    default: 20,
    reason: "sign-up codes per hour to addresses with no account and no invite, out of email_hour",
  },
  email_stranger_day: {
    var: "CAP_EMAIL_STRANGER_DAY",
    default: 60,
    reason: "sign-up codes per day to addresses with no account and no invite, out of email_day",
  },
  email_address_day: {
    var: "CAP_EMAIL_ADDRESS_DAY",
    default: 20,
    reason: "mails to one address a day, whatever they say, admins' addresses apart: ten codes and as much again",
  },
  email_way_back_day: {
    var: "CAP_EMAIL_WAY_BACK_DAY",
    default: 1,
    reason: "notices a day to one address that its account's email was changed, outside the two numbers for members",
  },
  email_member_hour: {
    var: "CAP_EMAIL_MEMBER_HOUR",
    default: 45,
    reason:
      "mails an hour to everyone but admins, out of email_hour, so an admin's code and report mails keep 15: a workshop of 30 logging in, and 15 second tries",
  },
  email_member_day: {
    var: "CAP_EMAIL_MEMBER_DAY",
    default: 140,
    reason: "the same by the day, out of email_day: admins keep 40",
  },
  email_report_hour: {
    var: "CAP_EMAIL_REPORT_HOUR",
    default: 10,
    reason: "mails about reports per admin per hour, out of email_hour; every report waits in /admin",
  },
  email_report_day: {
    var: "CAP_EMAIL_REPORT_DAY",
    default: 20,
    reason: "mails about reports per admin per day, out of email_day",
  },
  email_report_more_hour: {
    var: "CAP_EMAIL_REPORT_MORE_HOUR",
    default: 1,
    reason: "mails per admin per hour that say report mails are being held back, child safety counted apart",
  },
  email_report_thanks_day: {
    var: "CAP_EMAIL_REPORT_THANKS_DAY",
    default: 3,
    reason: "mails per address per day that say a report has arrived; the address is what somebody typed",
  },
  email_report_thanks_all_hour: {
    var: "CAP_EMAIL_REPORT_THANKS_ALL_HOUR",
    default: 5,
    reason: "mails per hour to all addresses together that say a report has arrived, out of the members' share",
  },
  email_report_thanks_all_day: {
    var: "CAP_EMAIL_REPORT_THANKS_ALL_DAY",
    default: 20,
    reason: "the same by the day",
  },
  email_report_held_day: {
    var: "CAP_EMAIL_REPORT_HELD_DAY",
    default: 1,
    reason: "times a day one held report mail is announced, however often it is tried again",
  },
  link_check_user_day: {
    var: "CAP_LINK_CHECK_USER_DAY",
    default: 200,
    reason:
      "new links of one account asked about at the list of unsafe addresses in a day, out of the month's free calls: as many as a page has room for. Past it they wait",
  },
  page_write_user_day: {
    var: "CAP_PAGE_WRITE_USER_DAY",
    default: 5000,
    reason:
      "writes to the public pages' bucket that one account's changes may cause in a day: a full page shown, copied and turned over several times. What takes something off a page is never refused",
  },
  library_rows_user_day: {
    var: "CAP_LIBRARY_ROWS_USER_DAY",
    default: 50_000,
    reason:
      "database rows one account's library changes may write in a day, each index counted: a library of 2,000 files moved, trashed or brought back some 6 times over, one of 300 some 40 times. Past it changes wait and reads go on",
  },
  library_rows_day: {
    var: "CAP_LIBRARY_ROWS_DAY",
    default: 500_000,
    reason:
      "the same for all accounts: ten full accounts, and $0.50 a day as the month's budget counts it, so a day of it does not bring the budget's stop",
  },
  export_user_day: { var: "CAP_EXPORT_USER_DAY", default: 3, reason: "exports per account per day" },
  demo_session_day: { var: "CAP_DEMO_SESSION_DAY", default: 2000, reason: "demo sessions per day, all visitors" },
  r2_block_ops: {
    var: "CAP_R2_BLOCK_OPS",
    default: 100,
    reason:
      "R2 operations of one class an isolate reserves from the guard at a time and spends locally; leftovers are never returned, so the count errs high",
  },
  // Phones that join by code: each opening counts, a reload too. They are no strangers of `strangers_month_cents`: a
  // flood at one never stops the other.
  join_owner_day: {
    var: "CAP_JOIN_OWNER_DAY",
    default: 6000,
    reason: "phones one account's sessions may let in a day: five lectures of 300, four openings each",
  },
  join_owner_month: {
    var: "CAP_JOIN_OWNER_MONTH",
    default: 12_000,
    reason: "the same in a UTC month, a fifth of join_month: ten lectures of 300, four openings each",
  },
  join_net_day: {
    var: "CAP_JOIN_NET_DAY",
    default: 24_000,
    reason: "phones that may join from one network in a day: a campus with 20 halls of 300, four openings each",
  },
  join_month: {
    var: "CAP_JOIN_MONTH",
    default: 50 * 300 * 4,
    reason:
      "phones that may join in a UTC month, all accounts: 50 lectures of 300, four openings each. Raise it with use",
  },
  join_block: {
    var: "CAP_JOIN_BLOCK",
    default: 100,
    reason:
      "phones a room takes from the counts above at a time, at most, and ten the first time (do/crowd-rules.ts lotOf); what is left of a lot is never given back",
  },
  isolate_open_email_day: {
    var: "CAP_ISOLATE_OPEN_EMAIL_DAY",
    default: 20,
    reason: "sends per day one Worker isolate allows while the guard is unreachable (email fails open, bounded here)",
  },
  isolate_open_email_code_ip_day: {
    var: "CAP_ISOLATE_OPEN_EMAIL_CODE_IP_DAY",
    default: 10,
    reason: "code requests per IP hash per day one isolate allows while the guard is unreachable",
  },
  isolate_open_demo_session_day: {
    var: "CAP_ISOLATE_OPEN_DEMO_SESSION_DAY",
    default: 200,
    reason:
      "demo sessions per day one isolate allows while the guard is unreachable (the demo fails open, bounded here)",
  },
} as const satisfies Record<string, NumberSpec>;

/** Breaker lines. Raising one needs a deploy; there is no row for them. */
export const TRIPS = {
  warn_pct: {
    var: "BREAKER_WARN_PCT",
    default: 50,
    reason: "a capped daily meter at this percent of its cap sends a warning",
  },
  convert_user_warn: {
    var: "BREAKER_CONVERT_USER_WARN",
    default: 30,
    reason: "an account past this many conversions in a day sends a warning, before convert_user_day (40) stops it",
  },
  month_warn_pct: {
    var: "BREAKER_MONTH_WARN_PCT",
    default: 80,
    reason: "a monthly meter, or stored files, at this percent of its cap or line sends a warning",
  },
  convert_failed_pct: {
    var: "BREAKER_CONVERT_FAILED_PCT",
    default: 20,
    reason:
      "failed conversions as a percent of the day's: bloop's own failures past it turn conversion off, all failures past it warn",
  },
  convert_failed_min: {
    var: "BREAKER_CONVERT_FAILED_MIN",
    default: 10,
    reason: "conversions needed in a day before the failure percent counts",
  },
  budget_month_usd: {
    var: "BREAKER_BUDGET_MONTH_USD",
    default: GUEST_LIMITS.budgetMonthUsd,
    positive: true,
    reason:
      "what a month without a platform cap may cost, stored files included: what is stored comes out of it (at most the storage line and the guest space), and at the rest the breaker flips every costly switch",
  },
  storage_month_usd: {
    var: "BREAKER_STORAGE_MONTH_USD",
    default: 4,
    positive: true,
    reason:
      "R2 storage a month at the day's price, out of the month budget: past it new uploads stop until space is freed. $4 holds 266 GB, 216 GB from 15 March 2027, and the guest space on top",
  },
  public_budget_month_usd: {
    var: "PUBLIC_BUDGET_MONTH_USD",
    default: 5,
    positive: true,
    reason: "what public pages may cost in a UTC month, stored copies included; apart from the members' budget",
  },
  public_budget_day_usd: {
    var: "PUBLIC_BUDGET_DAY_USD",
    default: 1,
    positive: true,
    reason: "what visits may cost in a UTC day, out of the month's budget",
  },
  k: {
    var: "BREAKER_K",
    default: 3,
    reason: "a daily trip line follows this multiple of the trailing p95 of that meter's daily usage",
  },
  history_days: { var: "BREAKER_HISTORY_DAYS", default: 14, reason: "completed days the p95 is taken over" },
  history_min_days: {
    var: "BREAKER_HISTORY_MIN_DAYS",
    default: 7,
    reason: "completed days of history needed before the p95 counts; fewer and the floor is the line",
  },
  ceiling_multiple: {
    var: "BREAKER_CEILING_MULTIPLE",
    default: 5,
    reason: "default ceiling of a trip line as a multiple of its floor; only the owner raises it",
  },
  line_growth_multiple: {
    var: "BREAKER_LINE_GROWTH_MULTIPLE",
    default: 2,
    positive: true,
    reason: "a trip line rises at most this multiple of the day before's line, so one abuse day cannot jump it",
  },
  ceiling_watch_pct: {
    var: "BREAKER_CEILING_WATCH_PCT",
    default: 70,
    reason: "a meter whose p95 reaches this percent of its ceiling is flagged in the weekly digest",
  },
  share_logs_pct: {
    var: "BREAKER_SHARE_LOGS",
    default: 10,
    reason: "share of the monthly budget set aside for log ingest, which has no meter yet",
  },
  workers_requests_day_warn: {
    var: "BREAKER_WORKERS_REQ_DAY_WARN",
    default: 1_000_000,
    reason: "Worker requests in a day: warn",
  },
  workers_spike_multiple: {
    var: "BREAKER_WORKERS_SPIKE_MULTIPLE",
    default: 3,
    reason: "Worker requests in a day over this multiple of the trailing 7-day mean: warn",
  },
  workers_spike_floor: {
    var: "BREAKER_WORKERS_SPIKE_FLOOR",
    default: 50_000,
    reason: "a spike must also pass this many requests, so a quiet week does not alarm on small numbers",
  },
  do_requests_day_warn: {
    var: "BREAKER_DO_REQ_DAY_WARN",
    default: 150_000,
    reason: "Durable Object requests in a day: warn",
  },
  do_gb_seconds_day_warn: {
    var: "BREAKER_DO_GBS_DAY_WARN",
    default: 30_000,
    reason: "Durable Object duration in GB-seconds in a day: warn",
  },
  analytics_fail_runs: {
    var: "BREAKER_ANALYTICS_FAIL_RUNS",
    default: 3,
    reason: "consecutive runs with a failed analytics read before one alert",
  },
} as const satisfies Record<string, NumberSpec>;

export type CapName = keyof typeof CAPS;
type TripName = keyof typeof TRIPS;
export type Caps = Record<CapName, number>;
export type Trips = Record<TripName, number>;

type Vars = Readonly<Record<string, unknown>>;

/** A var that is a finite number of at least 0, or undefined. */
function numberVar(vars: Vars, name: string): number | undefined {
  const raw = vars[name];
  if (raw === undefined || raw === "") return undefined;
  const n = Number(raw);
  return Number.isFinite(n) && n >= 0 ? n : undefined;
}

const rejected = new Set<string>();

/** Like `numberVar` but above zero; a var that is set and not above zero is logged once and ignored. */
function positiveVar(vars: Vars, name: string): number | undefined {
  const n = numberVar(vars, name);
  if (n === undefined || n > 0) return n;
  if (!rejected.has(name)) {
    rejected.add(name);
    console.error(JSON.stringify({ evt: "spend_var_rejected", var: name, why: "must be greater than 0" }));
  }
  return undefined;
}

/** The var when it is a valid number, else the default. A garbage var must not open or close a cap by accident. */
export function resolveTrips(vars: Vars): Trips {
  const out = {} as Trips;
  for (const [name, s] of Object.entries(TRIPS) as [TripName, NumberSpec][])
    out[name] = (s.positive ? positiveVar(vars, s.var) : numberVar(vars, s.var)) ?? s.default;
  return out;
}

/** The var (or default) as the maximum, lowered by a row override when one is set. */
export function resolveCaps(vars: Vars, overrides: Readonly<Partial<Record<CapName, number>>> = {}): Caps {
  const out = {} as Caps;
  for (const [name, s] of Object.entries(CAPS) as [CapName, NumberSpec][]) {
    const ceiling = numberVar(vars, s.var) ?? s.default;
    const override = overrides[name];
    out[name] =
      override !== undefined && Number.isFinite(override) && override >= 0 ? Math.min(ceiling, override) : ceiling;
  }
  return out;
}

/** The `cap.<name>` rows of a settings snapshot as numbers: only known caps, only finite values of at least 0. */
export function capOverridesOf(settings: SettingsSnapshot): Partial<Record<CapName, number>> {
  const out: Partial<Record<CapName, number>> = {};
  for (const name of Object.keys(CAPS) as CapName[]) {
    const raw = settings[`cap.${name}`];
    const n = raw === undefined || raw === "" ? Number.NaN : Number(raw);
    if (Number.isFinite(n) && n >= 0) out[name] = n;
  }
  return out;
}

export interface Limit {
  readonly period: Period;
  readonly cap: CapName;
  /** The cap an admin's scope is held to in place of `cap`; the meter's counters are the same. */
  readonly adminCap?: CapName;
  /** `MeterDef.underCap` for this limit alone. */
  readonly underCap?: boolean;
}
export interface MeterDef {
  /**
   * What one unit costs people with no account, in hundredths of a millionth of a dollar: counted on `stranger_spend`
   * with every take, record and refund. `refuses`: past the month's share the take is refused.
   */
  readonly strangers?: { readonly each: number; readonly refuses: boolean };
  /**
   * Admit while the count is under the cap, whatever is asked for, so it passes the cap by at most one take. For a
   * take that holds far more than is used and gives the rest back; with several holders at once it also needs `holds`.
   */
  readonly underCap?: boolean;
  /** A take reserves far more than is used: a limit reached only with what running work may give back is refused as `held`. */
  readonly holds?: boolean;
  /** Checked against the all-scopes counter. */
  readonly global?: readonly Limit[];
  /** Checked against the counter of the scope the caller names (user id, IP hash). */
  readonly perScope?: readonly Limit[];
  /** A caller that names no scope is held to `global` alone; without this it is a bug, and throws. */
  readonly scopeOptional?: boolean;
}

const day = (cap: CapName, adminCap?: CapName): Limit => ({ period: "day", cap, ...(adminCap && { adminCap }) });

/**
 * Every counter the guard keeps. A scoped meter also keeps its all-scopes counter, which is what the breaker reads.
 * A meter with no limits only counts.
 */
export const METERS = {
  // The scope is the account of a member's run. Guests and hashing name none: each has a share of its own below.
  container_seconds: {
    global: [day("container_seconds_day"), { period: "month", cap: "container_seconds_month" }],
    perScope: [{ ...day("container_seconds_user_day"), underCap: true }],
    scopeOptional: true,
    holds: true,
  },
  convert_user: { perScope: [day("convert_user_day", "convert_admin_day")] },
  convert_guest: { global: [day("convert_guest_day")], perScope: [day("convert_guest_net_day")] },
  convert_demo: { global: [day("convert_demo_day")], perScope: [day("convert_demo_net_day")] },
  conversion_done: {},
  conversion_failed: {},
  // The failed ones that are not the file's own doing (convert/codes.ts): what the breaker trips on.
  conversion_fault: {},
  // The same per account, in CRASH_UNITS: past its cap that account's next conversions wait for the next day.
  convert_user_fault: { perScope: [day("convert_user_fault_day")] },
  r2_class_a: { global: [{ period: "month", cap: "r2_class_a_month" }] },
  r2_class_b: { global: [{ period: "month", cap: "r2_class_b_month" }] },
  upload_user: { perScope: [day("upload_user_day")] },
  upload_user_bytes: { perScope: [day("upload_user_bytes_day")] },
  guest_drop: { perScope: [day("guest_drop_net_day")] },
  guest_drop_bytes: { perScope: [day("guest_drop_bytes_net_day")] },
  email: { global: [{ period: "hour", cap: "email_hour" }, day("email_day")] },
  email_code: { perScope: [day("email_code_ip_day")] },
  link_check_user: { perScope: [day("link_check_user_day")] },
  // Taken before the change by what it is expected to write (routes/public.ts).
  page_write_user: { perScope: [day("page_write_user_day")] },
  // What a change really wrote, recorded after it (spend/rows.ts); asked before the next one.
  library_rows: { global: [day("library_rows_day")], perScope: [day("library_rows_user_day")], underCap: true },
  export_user: { perScope: [day("export_user_day")] },
  demo_session: { global: [day("demo_session_day")] },
  // Guests' and demo visitors' own share of what members also use: spent, it refuses them alone until 00:00 UTC.
  guest_container_seconds: {
    global: [day("guest_container_seconds_day")],
    perScope: [day("guest_container_seconds_net_day")],
    underCap: true,
    // Several runs at once (pool_convert_public): a day only their holds fill makes the next one wait.
    holds: true,
    strangers: { each: 3580, refuses: true },
  },
  // Hashing the files members show publicly: a share of its own beside conversions', and a count for each account.
  hash_container_seconds: { global: [day("hash_container_seconds_day")], underCap: true },
  hash_user: { perScope: [day("hash_user_day")] },
  guest_r2_a: {
    global: [day("guest_r2_a_day")],
    perScope: [day("guest_r2_a_net_day")],
    strangers: { each: 450, refuses: true },
  },
  account_r2_a: { global: [day("accounts_r2_a_day")], perScope: [day("account_r2_a_day")] },
  // Reads are counted and never refused by the month: a file already in a room keeps showing.
  guest_r2_b: { perScope: [day("guest_r2_b_net_day")], strangers: { each: 36, refuses: false } },
  // A sign-up code to an address with no account. The send itself counts on `email` too, as every mail here does.
  stranger_mail: {
    global: [{ period: "hour", cap: "email_stranger_hour" }, day("email_stranger_day")],
    strangers: { each: 35_000, refuses: true },
  },
  // Every mail to an address that is no admin's: by the address (a hash), and all of them together.
  mail_address: { perScope: [day("email_address_day")] },
  mail_way_back: { perScope: [day("email_way_back_day")] },
  mail_members: { global: [{ period: "hour", cap: "email_member_hour" }, day("email_member_day")] },
  // Mails to one admin about reports, and the one that stands for those past it.
  report_mail: { perScope: [{ period: "hour", cap: "email_report_hour" }, day("email_report_day")] },
  report_mail_more: { perScope: [{ period: "hour", cap: "email_report_more_hour" }] },
  report_mail_more_child: { perScope: [{ period: "hour", cap: "email_report_more_hour" }] },
  // Scoped by the admin and the mail's words: one already held, tried again, brings nothing new.
  report_mail_held: { perScope: [day("email_report_held_day")] },
  // Taken before `mail_members` (auth/email.ts), so a stranger's reports take little of what members' codes need.
  report_thanks: {
    global: [{ period: "hour", cap: "email_report_thanks_all_hour" }, day("email_report_thanks_all_day")],
    perScope: [day("email_report_thanks_day")],
  },
  stranger_spend: {
    global: [{ period: "month", cap: "strangers_month_cents" }],
    perScope: [{ period: "month", cap: "strangers_net_month_cents" }],
  },
  screen_create: { perScope: [{ period: "hour", cap: "screen_net_hour" }] },
  // A guest's or demo claim, and its cancel, write about 20 D1 rows.
  guest_claim: {
    perScope: [{ period: "hour", cap: "guest_claim_net_hour" }, day("guest_claim_net_day")],
    strangers: { each: 2000, refuses: true },
  },
  demo_network: { perScope: [day("demo_net_day")] },
  // Scoped by the room's owner, and by the phones' network once a room has a crowd from there (do/crowd.ts).
  joined: {
    global: [{ period: "month", cap: "join_month" }],
    perScope: [day("join_owner_day"), { period: "month", cap: "join_owner_month" }],
  },
  joined_net: { perScope: [day("join_net_day")] },
  passkey_options: { perScope: [day("passkey_options_net_day")] },
  // Read from analytics only: no caller records it, so without CF_ANALYTICS_TOKEN its line cannot trip.
  d1_writes: {},
} as const satisfies Record<string, MeterDef>;

export type MeterName = keyof typeof METERS;
export const isMeter = (name: string): name is MeterName => Object.hasOwn(METERS, name);
/** The meters whose take hands back a refund ticket: the work a caller can start and then not do. */
const REFUNDABLE_METERS = [
  "container_seconds",
  "guest_drop",
  "guest_drop_bytes",
  "upload_user",
  "upload_user_bytes",
  "convert_user",
  "convert_guest",
  "convert_demo",
  "convert_user_fault",
  "guest_container_seconds",
  "hash_container_seconds",
  "hash_user",
] as const;
export type RefundableMeter = (typeof REFUNDABLE_METERS)[number];
export const isRefundable = (name: MeterName): name is RefundableMeter =>
  (REFUNDABLE_METERS as readonly string[]).includes(name);
/** A meter with a per-scope limit: its calls name a scope, and must unless `scopeOptional`. */
export const isScoped = (name: MeterName): boolean => ((METERS[name] as MeterDef).perScope?.length ?? 0) > 0;
export const needsScope = (name: MeterName): boolean => isScoped(name) && !(METERS[name] as MeterDef).scopeOptional;

export interface PoolDef {
  readonly cap: CapName;
  readonly perScopeCap?: CapName;
  readonly maxSeconds: CapName;
}

export const POOLS = {
  convert: { cap: "pool_convert", maxSeconds: "lease_max_convert_seconds" },
  convert_public: { cap: "pool_convert_public", maxSeconds: "lease_max_convert_seconds" },
  hash: { cap: "pool_hash", maxSeconds: "lease_max_convert_seconds" },
  export: { cap: "pool_export", perScopeCap: "pool_export_per_scope", maxSeconds: "lease_max_export_seconds" },
} as const satisfies Record<string, PoolDef>;

export type PoolName = keyof typeof POOLS;
export const isPool = (name: string): name is PoolName => Object.hasOwn(POOLS, name);

/** Counter periods are UTC; each key sorts in time order. */
export function periodKey(period: Period, at: number): string {
  const iso = new Date(at).toISOString();
  return period === "hour" ? `h${iso.slice(0, 13)}` : period === "day" ? `d${iso.slice(0, 10)}` : `m${iso.slice(0, 7)}`;
}

/** Milliseconds from `at` to the start of the next period. */
export function msToPeriodEnd(period: Period, at: number): number {
  const d = new Date(at);
  const next =
    period === "hour"
      ? Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate(), d.getUTCHours() + 1)
      : period === "day"
        ? Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() + 1)
        : Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 1);
  return next - at;
}

// The money side: a monthly budget split across the meters that have no platform spend limit, each priced per unit.
// Prices are the overage rates of the v4 cost plan (kept outside the repo), with free allowances NOT subtracted, so
// the estimate and the lines err toward tripping early.

export interface Priced {
  readonly label: string;
  readonly unit: string;
  /** Overage price of one unit, USD. container_seconds is standard-2 at full CPU, the upper bound. */
  readonly unitUsd: number;
  /** Percent of the monthly budget; with logs the shares add to 95. Stored files have their own line. */
  readonly share: { readonly var: string; readonly default: number };
  /** Optional absolute replacements for the derived floor and the default ceiling (units per day). */
  readonly floorVar: string;
  readonly ceilingVar: string;
  /** A daily hard cap on the same unit: the default ceiling never exceeds it, so the line and the cap agree. */
  readonly capDay?: CapName;
  /** A line with no flip and no cap behind it: past it the admin is told. */
  readonly nothingStops?: boolean;
  /**
   * Tripped when the day's usage reaches the line. Absent: the line is `capDay` itself and only warns, since the cap
   * already refuses past it and reopens at 00:00 UTC, while a trip would stay latched for everyone.
   */
  readonly flip?: { readonly switch: SwitchName; readonly value: string };
}

export const PRICED = {
  container_seconds: {
    label: "Containers",
    unit: "instance-seconds",
    unitUsd: 0.0000358,
    share: { var: "BREAKER_SHARE_CONTAINERS", default: 45 },
    floorVar: "BREAKER_FLOOR_CONTAINERS",
    ceilingVar: "BREAKER_CEILING_CONTAINERS",
    // No flip: the meter holds a run's whole deadline until it ends, so a few runs at once would look like a day's spend.
    capDay: "container_seconds_day",
  },
  r2_class_a: {
    label: "R2 class A",
    unit: "operations",
    unitUsd: 0.0000045,
    share: { var: "BREAKER_SHARE_R2_CLASS_A", default: 15 },
    floorVar: "BREAKER_FLOOR_R2_CLASS_A",
    ceilingVar: "BREAKER_CEILING_R2_CLASS_A",
    flip: { switch: "uploads", value: "readonly" },
  },
  r2_class_b: {
    label: "R2 class B",
    unit: "operations",
    unitUsd: 0.00000036,
    share: { var: "BREAKER_SHARE_R2_CLASS_B", default: 5 },
    floorVar: "BREAKER_FLOOR_R2_CLASS_B",
    ceilingVar: "BREAKER_CEILING_R2_CLASS_B",
    flip: { switch: "previews", value: "off" },
  },
  d1_writes: {
    label: "D1 writes",
    unit: "rows",
    unitUsd: 0.000001,
    share: { var: "BREAKER_SHARE_D1", default: 10 },
    floorVar: "BREAKER_FLOOR_D1",
    ceilingVar: "BREAKER_CEILING_D1",
    nothingStops: true,
  },
  email: {
    label: "Email",
    unit: "sends",
    unitUsd: 0.00035,
    share: { var: "BREAKER_SHARE_EMAIL", default: 10 },
    floorVar: "BREAKER_FLOOR_EMAIL",
    ceilingVar: "BREAKER_CEILING_EMAIL",
    // No flip: the cap refuses past it and reopens at 00:00 UTC. The month's budget stop leaves mail on (COSTLY_FLIPS).
    capDay: "email_day",
  },
} as const satisfies Record<string, Priced>;

export type PricedMeter = keyof typeof PRICED;
export const PRICED_METERS = Object.keys(PRICED) as PricedMeter[];

/** R2 storage, USD per GB-month, by the UTC day a price starts. Subscriptions older than 2027 change on 15 March. */
const R2_STORAGE_PRICES = [
  [0, 0.015],
  [Date.UTC(2027, 2, 15), 0.0185],
] as const;
export const r2StorageUsdPerGb = (at: number): number =>
  R2_STORAGE_PRICES.reduce<number>((price, [from, usd]) => (at >= from ? usd : price), 0);
/** Workers and Durable Objects have platform spend limits; their usage is priced only to suggest those limits. */
export const PLATFORM_USD = { workersPerMillion: 0.3, doRequestsPerMillion: 0.15, doGbSecondsPerMillion: 12.5 };

/** What the month-to-date total stop flips: every switch whose feature costs money, but not `email`: its daily cap
 * bounds what it costs, and sign-in needs it. */
export const COSTLY_FLIPS: readonly { readonly switch: SwitchName; readonly value: string }[] = [
  { switch: "convert", value: "off" },
  { switch: "uploads", value: "readonly" },
  { switch: "demo_drop", value: "off" },
  { switch: "guest_drop", value: "off" },
  { switch: "export", value: "off" },
  { switch: "previews", value: "off" },
  { switch: "crowd", value: "off" },
];

export interface Line {
  readonly floor: number;
  readonly ceiling: number;
}

/**
 * Per-day floor and ceiling of each priced meter. The floor is the meter's share of budget / 30 days, in units
 * (or its var); the ceiling is its var, or `ceiling_multiple` times the floor (at most the meter's daily cap, when it
 * has one), and never below the floor. A meter with no flip has its daily cap as both.
 */
export function resolveLines(vars: Vars, trips: Trips, caps: Caps = resolveCaps(vars)): Record<PricedMeter, Line> {
  const out = {} as Record<PricedMeter, Line>;
  for (const m of PRICED_METERS) {
    const p: Priced = PRICED[m];
    const share = positiveVar(vars, p.share.var) ?? p.share.default;
    const derived =
      !p.flip && p.capDay ? caps[p.capDay] : Math.round(((share / 100) * trips.budget_month_usd) / 30 / p.unitUsd);
    const floor = positiveVar(vars, p.floorVar) ?? derived;
    const byMultiple = floor * trips.ceiling_multiple;
    const ceiling = positiveVar(vars, p.ceilingVar) ?? (p.capDay ? Math.min(byMultiple, caps[p.capDay]) : byMultiple);
    out[m] = { floor, ceiling: Math.max(floor, ceiling) };
  }
  return out;
}

/** Nearest-rank 95th percentile; 0 for no values. */
export function p95(values: readonly number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.max(0, Math.ceil(0.95 * sorted.length) - 1)] as number;
}

/**
 * Today's trip line from the completed days, newest first. Each day's line is k times the p95 of the `history_days`
 * ending at the day before, clamped to [floor, ceiling], and at most `line_growth_multiple` times the line the day
 * before (never under the floor), so one abuse day cannot lift it past a step. With fewer than `history_min_days`
 * days behind it the p95 is not trusted and that day's line is the floor.
 */
export function tripLine(
  line: Line,
  completed: readonly number[],
  t: Pick<Trips, "k" | "history_days" | "history_min_days" | "line_growth_multiple">,
): number {
  let day = line.floor;
  for (let i = completed.length - 1; i >= 0; i--) {
    const window = completed.slice(i, i + t.history_days);
    if (window.length < t.history_min_days) {
      day = line.floor;
      continue;
    }
    const wanted = Math.min(line.ceiling, Math.max(line.floor, t.k * p95(window)));
    day = Math.min(wanted, Math.max(line.floor, day * t.line_growth_multiple));
  }
  return day;
}
