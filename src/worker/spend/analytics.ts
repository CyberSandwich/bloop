// What bloop cannot count itself (Worker and Durable Object requests, D1 rows), and R2 as its bill sees it, comes from
// Cloudflare's GraphQL Analytics API as daily totals. One query per dataset, so one wrong field name costs one
// series, not all of them. What visitors of public pages cause is kept apart (public.ts): `scriptName` and
// `bucketName`, which tell it, are documented. The other names below are unverified against a live token.

import { DAY_MS, dayStart } from "../../../public/js/shared/units.js";
import { isPublicBucket, isPublicWorker, type PublicUse, part, withoutVisits } from "./public.ts";

const ENDPOINT = "https://api.cloudflare.com/client/v4/graphql";
const TIMEOUT_MS = 10_000;
/** Days read, today and 30 before: the most D1 and R2 answer for, and every day of the longest month. */
export const ANALYTICS_DAYS = 31;
/** Members' and guests' buckets: a storage answer without one of them is no reading. */
const BUCKETS = ["bloop-guest-files", "bloop-library"];
/** Durable Object duration bills wall-clock at 128 MB: 0.125 GB per second awake. */
const DO_GB_PER_SECOND = 0.125;

export type SeriesName = "workersRequests" | "doRequests" | "doGbSeconds" | "r2ClassA" | "r2ClassB" | "d1RowsWritten";
/** UTC date (`2026-11-25`) to that day's total. */
type DailySeries = Record<string, number>;
type Daily = Partial<Record<SeriesName, DailySeries>>;

export interface AnalyticsResult {
  daily: Daily;
  /** Newest bytes stored across members' and guests' buckets. */
  r2StorageBytes?: number;
  /** What visitors of public pages caused, in none of the figures above; one that was not read is absent. */
  visitors?: PublicUse;
  /** R2 operation names in neither price class: not counted, and said so. */
  unknown: string[];
  /** Datasets whose read failed, with the reason; their series are absent. */
  failed: { dataset: string; error: string }[];
}

/** Today's figures and the trailing mean, in the shape the rules read. */
export interface Readings {
  workersRequests?: number;
  /** Mean requests per day over the 7 full UTC days before today. */
  workersRequests7dMean?: number;
  doRequests?: number;
  doGbSeconds?: number;
}

export interface AnalyticsDeps {
  token: string;
  accountId: string;
  now: number;
  fetch: typeof fetch;
  /** Whether visitors reach the public pages through the app, whose requests then hold their visits too. */
  forwarded?: boolean;
}

// R2 bills these as class A; HeadObject and GetObject as class B; deletes and aborts are free.
const R2_CLASS_A = new Set([
  "ListBuckets",
  "PutBucket",
  "ListObjects",
  "PutObject",
  "CopyObject",
  "CompleteMultipartUpload",
  "CreateMultipartUpload",
  "ListMultipartUploads",
  "UploadPart",
  "UploadPartCopy",
  "ListParts",
  "PutBucketEncryption",
  "PutBucketCors",
  "PutBucketLifecycleConfiguration",
]);
const R2_CLASS_B = new Set([
  "HeadBucket",
  "HeadObject",
  "GetObject",
  "UsageSummary",
  "GetBucketEncryption",
  "GetBucketLocation",
  "GetBucketCors",
  "GetBucketLifecycleConfiguration",
]);

// Cloudflare does not bill these.
const R2_FREE = new Set(["DeleteObject", "DeleteBucket", "AbortMultipartUpload"]);

const iso = (at: number) => new Date(at).toISOString();
export const dateKey = (at: number) => iso(at).slice(0, 10);

type Row = Record<string, unknown>;
const num = (v: unknown) => Number(v) || 0;
const sub = (row: Row, key: string, field: string) => num(((row[key] ?? {}) as Row)[field]);
const dim = (row: Row, field: string) => String(((row.dimensions ?? {}) as Row)[field]);

async function gql(deps: AnalyticsDeps, query: string, variables: Record<string, unknown>): Promise<Row> {
  const res = await deps.fetch(ENDPOINT, {
    method: "POST",
    headers: { authorization: `Bearer ${deps.token}`, "content-type": "application/json" },
    body: JSON.stringify({ query, variables: { account: deps.accountId, ...variables } }),
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  if (!res.ok) throw new Error(`http ${res.status}`);
  const body = (await res.json()) as {
    data?: { viewer?: { accounts?: Row[] } };
    errors?: { message?: string }[];
  };
  if (body.errors?.length) throw new Error(String(body.errors[0]?.message ?? "graphql error").slice(0, 200));
  const account = body.data?.viewer?.accounts?.[0];
  if (!account) throw new Error("no account in response");
  return account;
}

const firstDay = (deps: AnalyticsDeps) => dayStart(deps.now) - (ANALYTICS_DAYS - 1) * DAY_MS;
const window = (deps: AnalyticsDeps) => ({ from: iso(firstDay(deps)), to: iso(deps.now) });

function add(series: DailySeries, date: string, value: number): void {
  series[date] = (series[date] ?? 0) + value;
}

const rows = (account: Row, key: string): Row[] => (Array.isArray(account[key]) ? (account[key] as Row[]) : []);

type Read = Daily & Pick<AnalyticsResult, "r2StorageBytes" | "visitors"> & { unknown?: string[] };
type Reader = (deps: AnalyticsDeps) => Promise<Read>;

const readers: Record<string, Reader> = {
  async workers(deps) {
    const account = await gql(
      deps,
      `query ($account: String!, $from: Time!, $to: Time!) {
        viewer { accounts(filter: {accountTag: $account}) {
          w: workersInvocationsAdaptive(limit: 10000, filter: {datetime_geq: $from, datetime_leq: $to}) { sum { requests } dimensions { date scriptName } }
        } }
      }`,
      window(deps),
    );
    const requests = (some: Row[]) => {
      const s: DailySeries = {};
      for (const r of some) add(s, dim(r, "date"), sub(r, "sum", "requests"));
      return s;
    };
    const { members, visitors } = part(rows(account, "w"), (r) => dim(r, "scriptName"), isPublicWorker);
    // bloop's own cron and buckets always have rows: an answer without any says nothing about visitors either.
    const [app, visits] = [requests(members), requests(visitors)];
    return {
      workersRequests: deps.forwarded ? withoutVisits(app, visits) : app,
      ...(members.length > 0 && { visitors: { requests: visits } }),
    };
  },
  // The Durable Object pages show only `date_gt`, and state neither `activeTime` nor its unit: what rests on them is
  // an estimate. The request count includes incoming WebSocket messages, which billing divides by 20.
  async doRequests(deps) {
    const account = await gql(
      deps,
      `query ($account: String!, $after: Date!) {
        viewer { accounts(filter: {accountTag: $account}) {
          req: durableObjectsInvocationsAdaptiveGroups(limit: 10000, filter: {date_gt: $after}) { sum { requests } dimensions { date } }
        } }
      }`,
      { after: dateKey(firstDay(deps) - DAY_MS) },
    );
    const s: DailySeries = {};
    for (const r of rows(account, "req")) add(s, dim(r, "date"), sub(r, "sum", "requests"));
    return { doRequests: s };
  },
  async doDuration(deps) {
    const account = await gql(
      deps,
      `query ($account: String!, $after: Date!) {
        viewer { accounts(filter: {accountTag: $account}) {
          active: durableObjectsPeriodicGroups(limit: 10000, filter: {date_gt: $after}) { sum { activeTime } dimensions { date } }
        } }
      }`,
      { after: dateKey(firstDay(deps) - DAY_MS) },
    );
    const s: DailySeries = {};
    // activeTime read as microseconds.
    for (const r of rows(account, "active"))
      add(s, dim(r, "date"), (sub(r, "sum", "activeTime") / 1_000_000) * DO_GB_PER_SECOND);
    return { doGbSeconds: s };
  },
  async r2Operations(deps) {
    const account = await gql(
      deps,
      `query ($account: String!, $from: Time!, $to: Time!) {
        viewer { accounts(filter: {accountTag: $account}) {
          ops: r2OperationsAdaptiveGroups(limit: 10000, filter: {datetime_geq: $from, datetime_leq: $to}) {
            sum { requests } dimensions { date actionType bucketName }
          }
        } }
      }`,
      window(deps),
    );
    const unknown = new Set<string>();
    const classes = (some: Row[]) => {
      const classA: DailySeries = {};
      const classB: DailySeries = {};
      for (const r of some) {
        const action = dim(r, "actionType");
        if (R2_CLASS_A.has(action)) add(classA, dim(r, "date"), sub(r, "sum", "requests"));
        else if (R2_CLASS_B.has(action)) add(classB, dim(r, "date"), sub(r, "sum", "requests"));
        else if (!R2_FREE.has(action)) unknown.add(action);
      }
      return { classA, classB };
    };
    const { members, visitors } = part(rows(account, "ops"), (r) => dim(r, "bucketName"), isPublicBucket);
    const { classA, classB } = classes(members);
    const open = classes(visitors);
    if (unknown.size) console.error(JSON.stringify({ evt: "r2_operation_unknown", actions: [...unknown] }));
    return {
      r2ClassA: classA,
      r2ClassB: classB,
      ...(members.length > 0 && { visitors: open }),
      unknown: [...unknown],
    };
  },
  async r2Storage(deps) {
    const account = await gql(
      deps,
      `query ($account: String!, $from: Time!, $to: Time!) {
        viewer { accounts(filter: {accountTag: $account}) {
          storage: r2StorageAdaptiveGroups(limit: 10000, filter: {datetime_geq: $from, datetime_leq: $to}, orderBy: [datetime_DESC]) {
            max { payloadSize metadataSize } dimensions { datetime bucketName }
          }
        } }
      }`,
      { from: iso(deps.now - DAY_MS), to: iso(deps.now) },
    );
    // The newest sample of each bucket. One with a jurisdiction is named with it in front (`eu_name`).
    const newest = new Map<string, Row>();
    for (const r of rows(account, "storage")) {
      const bucket = dim(r, "bucketName").replace(/^eu_/, "");
      if (!newest.has(bucket)) newest.set(bucket, r);
    }
    const { members, visitors } = part([...newest], ([bucket]) => bucket, isPublicBucket);
    const total = (some: [string, Row][]) =>
      some.reduce((sum, [, r]) => sum + sub(r, "max", "payloadSize") + sub(r, "max", "metadataSize"), 0);
    const bytes = total(members);
    // An answer with a bucket missing, or nothing in any, must never read as an emptied store: it would lift the stop.
    if (!BUCKETS.every((b) => newest.has(b)) || bytes === 0) throw new Error("storage answer is incomplete");
    return { r2StorageBytes: bytes, ...(visitors.length > 0 && { visitors: { storedBytes: total(visitors) } }) };
  },
  async d1(deps) {
    const account = await gql(
      deps,
      `query ($account: String!, $from: Date!, $to: Date!) {
        viewer { accounts(filter: {accountTag: $account}) {
          d1: d1AnalyticsAdaptiveGroups(limit: 10000, filter: {date_geq: $from, date_leq: $to}) { sum { rowsWritten } dimensions { date } }
        } }
      }`,
      { from: dateKey(firstDay(deps)), to: dateKey(deps.now) },
    );
    const s: DailySeries = {};
    for (const r of rows(account, "d1")) add(s, dim(r, "date"), sub(r, "sum", "rowsWritten"));
    return { d1RowsWritten: s };
  },
};

/** Reads every dataset; a failing one is listed in `failed` and leaves its series absent. Never throws. */
export async function readAnalytics(deps: AnalyticsDeps): Promise<AnalyticsResult> {
  const settled = await Promise.allSettled(Object.values(readers).map((read) => read(deps)));
  const out: AnalyticsResult = { daily: {}, unknown: [], failed: [] };
  settled.forEach((outcome, i) => {
    if (outcome.status === "fulfilled") {
      const { r2StorageBytes, visitors, unknown, ...series } = outcome.value;
      if (unknown) out.unknown.push(...unknown);
      Object.assign(out.daily, series);
      if (visitors) out.visitors = { ...out.visitors, ...visitors };
      if (r2StorageBytes !== undefined) out.r2StorageBytes = r2StorageBytes;
    } else
      out.failed.push({
        dataset: Object.keys(readers)[i] as string,
        error: outcome.reason instanceof Error ? outcome.reason.message : "failed",
      });
  });
  return out;
}

/** The value of a series on `at`'s UTC day; undefined when the series was not read. */
function dayValue(result: AnalyticsResult, name: SeriesName, at: number): number | undefined {
  const series = result.daily[name];
  return series === undefined ? undefined : (series[dateKey(at)] ?? 0);
}

/** Today's figures and the trailing 7-day mean, for the rules that read one day at a time. */
export function readingsOf(result: AnalyticsResult, now: number): Readings {
  const out: Readings = {};
  for (const name of ["workersRequests", "doRequests", "doGbSeconds"] as const) {
    const v = dayValue(result, name, now);
    if (v !== undefined) out[name] = v;
  }
  const w = result.daily.workersRequests;
  if (w) {
    let total = 0;
    for (let i = 1; i <= 7; i++) total += w[dateKey(now - i * DAY_MS)] ?? 0;
    out.workersRequests7dMean = total / 7;
  }
  return out;
}
