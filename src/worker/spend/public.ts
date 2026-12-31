// The brakes of the public pages. What visitors cause is told apart by the name of the public Worker and its bucket in
// Cloudflare's own numbers, so that members' sums hold none of it, and is held to a day's line and a month's budget of
// its own: past either, visitors get "back soon" (`busy` in control.json). Pure: no Workers module, no clock but `now`.
import type { Control } from "../../shared/public/manifest.ts";
import { PLATFORM_USD, PRICED, periodKey, type Trips } from "./caps.ts";

const PUBLIC_NAME = "bloop-public";
export const isPublicWorker = (scriptName: string): boolean => scriptName === PUBLIC_NAME;
/** Cloudflare's numbers put the jurisdiction before the name of a bucket that has one: `eu_bloop-public`. */
export const isPublicBucket = (bucketName: string): boolean => bucketName.replace(/^eu_/, "") === PUBLIC_NAME;

/**
 * One answer's rows in two. Nothing is subtracted: a row is a visitor's only by the exact name, every other row stays
 * with members, and both halves come from the same read, so a late or failed one cannot leave a wrong rest.
 */
export function part<T>(
  rows: readonly T[],
  nameOf: (row: T) => string,
  isPublic: (name: string) => boolean,
): { members: T[]; visitors: T[] } {
  const members: T[] = [];
  const visitors: T[] = [];
  for (const row of rows) (isPublic(nameOf(row)) ? visitors : members).push(row);
  return { members, visitors };
}

/**
 * Billed requests for each one counted. The gateway asks cached entrypoints, each billed as a request also when the cache
 * answers: one for a page, two for a picture, which with the gateway itself is 3 at most (the test counts them in the
 * real gateway). Whether those answers are in Cloudflare's count is not documented, so they are taken as missing from
 * it: if they are in, the lines come early, never late.
 */
const BILLED_PER_COUNTED = 3;
/** A guess, on the high side, of the gateway's CPU: 2 ms at $0.02 per million ms. */
const CPU_USD_PER_MILLION = 0.04;
const REQUEST_USD = (BILLED_PER_COUNTED * PLATFORM_USD.workersPerMillion + CPU_USD_PER_MILLION) / 1e6;

/** UTC date to that day's total, as in analytics.ts. */
type Series = Readonly<Record<string, number>>;

/**
 * The app's requests of a day without the visits it only handed on (public/forward.ts), which are in the public Worker's
 * count as well. One visit can be up to `BILLED_PER_COUNTED` there, so no more than that part is known to be a visit: a
 * member's figure may come out too high and warn early, never too low.
 */
export const withoutVisits = (app: Series, visits: Series): Record<string, number> =>
  Object.fromEntries(
    Object.entries(app).map(([date, n]) => [
      date,
      Math.max(0, n - Math.floor((visits[date] ?? 0) / BILLED_PER_COUNTED)),
    ]),
  );

/** What visitors and the copies made for them used. A figure that was never read is absent. */
export interface PublicUse {
  requests?: Series;
  classA?: Series;
  classB?: Series;
  storedBytes?: number;
}

export interface BrakeInput {
  now: number;
  /** This run's figures, the last good one in place of each that failed. */
  use: PublicUse;
  /** Whether every figure is from this run: a held one has no today, so it must never open the pages again. */
  read: boolean;
  /** Whether figures have been missing for longer than a passing failure: then what is not read closes the pages. */
  blind: boolean;
  lines: Pick<Trips, "public_budget_day_usd" | "public_budget_month_usd">;
  /** R2 storage, USD per GB-month, on this day. */
  storageUsdPerGb: number;
  /** The switch `public` in force; undefined when it cannot be read: then nothing opens and nothing is shut by it. */
  asked: string | undefined;
  /** What control.json says now. */
  state: Control["state"];
}

export interface Brake {
  /** What control.json is to say; write it only when it differs. */
  state: Control["state"];
  todayUsd: number;
  /** Visits since the first of the month, and a whole month of what is stored now. */
  monthUsd: number;
}

/**
 * Prices are without the free amounts, which members and visitors share. `busy` lifts by itself, below 98 percent of
 * both lines, so an estimate that moves around a line writes nothing. `off` is a person's word and stays; the switch
 * says it too, for when its writer could not reach the file. The copies
 * are in this budget alone, and `busy` stops visits, not copying: that is bound by members' own storage limits.
 */
export function publicBrake({ now, use, read, blind, lines, storageUsdPerGb, asked, state }: BrakeInput): Brake {
  /** The cost of the days whose date starts with `period`. */
  const visits = (period: string): number => {
    const total = (series: Series = {}) =>
      Object.entries(series).reduce((sum, [date, n]) => (date.startsWith(period) ? sum + n : sum), 0);
    return (
      total(use.requests) * REQUEST_USD +
      total(use.classA) * PRICED.r2_class_a.unitUsd +
      total(use.classB) * PRICED.r2_class_b.unitUsd
    );
  };
  const today = periodKey("day", now).slice(1);
  const todayUsd = visits(today);
  const monthUsd = visits(today.slice(0, 7)) + ((use.storedBytes ?? 0) / 1e9) * storageUsdPerGb;
  const used = Math.max(todayUsd / lines.public_budget_day_usd, monthUsd / lines.public_budget_month_usd);

  let next = state;
  if (asked === "off") next = "off";
  else if (state === "on" && (used >= 1 || (blind && !read))) next = "busy";
  else if (state === "busy" && asked !== undefined && read && used < 0.98) next = "on";
  return { state: next, todayUsd, monthUsd };
}
