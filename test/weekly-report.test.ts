// What the owner is told about faults: the Monday lines and the alert at a first failed start. Project `node`.
import { expect, it } from "vitest";
import {
  type FaultRow,
  reportFaults,
  type StartRow,
  startAlerts,
  startFaults,
  weeklyLines,
} from "../src/worker/weekly.ts";

const [MINUTE, DAY] = [60_000, 86_400_000];
/** A Monday, 09:00 UTC. */
const NOW = Date.UTC(2027, 0, 11, 9);
const rows = (fault: FaultRow["fault"], daysAgo: number, count = 1): FaultRow[] =>
  Array.from({ length: count }, (_, i) => ({ fault, at: NOW - daysAgo * DAY + i, ref: `${fault}-${daysAgo}-${i}` }));
const lines = (found: FaultRow[], missing: string[] = []) =>
  weeklyLines({ now: NOW, rows: found, sessions: 12, missing });

it("the worst three of five faults, a broken promise first, each with last week's count and the latest example", () => {
  const found = [
    ...rows("never_approved", 1, 9),
    ...rows("never_approved", 8, 2),
    ...rows("start.timeout", 2, 4),
    ...rows("start.timeout", 20),
    ...rows("mail_failed", 3),
    ...rows("mail_failed", 9),
    ...rows("convert_failed", 1, 2),
    ...rows("start.fetch_refused", 1),
  ];
  expect(lines(found)).toEqual([
    "Mail failed: 1 (last week 1), for example mail_failed-3-0 at 2027-01-08 09:00 UTC",
    "Paired but never approved: 9 (last week 2), for example never_approved-1-8 at 2027-01-10 09:00 UTC",
    "Failed start (timeout): 4 (last week 0), for example start.timeout-2-3 at 2027-01-09 09:00 UTC",
  ]);
});

it("a fault absent for the four weeks before is back again; one seen in them is not", () => {
  const back = [...rows("job_late", 1), ...rows("job_late", 40)];
  expect(lines(back)[0]).toMatch(/, back again$/);
  expect(lines([...rows("job_late", 1), ...rows("job_late", 30)])[0]).not.toContain("back again");
});

it("no fault is one line; a source that could not be read is named and never counts as nothing wrong", () => {
  expect(lines([])).toEqual(["Nothing wrong in 12 sessions."]);
  expect(lines([], ["mail", "jobs"])).toEqual(["Not counted: mail, jobs."]);
  expect(lines(rows("job_late", 1), ["mail"])).toHaveLength(2);
});

// Break: a report nobody answers drops out of the mail a week after it came in, or one answered in time is in it.
it("a report counts in each week it was open past its first 24 hours", () => {
  const report = (ref: string, daysAgo: number, resolvedDaysAgo: number | null = null) => ({
    ref,
    at: NOW - daysAgo * DAY,
    resolved: resolvedDaysAgo === null ? null : NOW - resolvedDaysAgo * DAY,
  });
  const told = (...found: Parameters<typeof reportFaults>[0]) => lines(reportFaults(found, NOW))[0];
  expect(told(report("new", 0.5), report("in-time", 3, 2.5))).toBe("Nothing wrong in 12 sessions.");
  expect(told(report("late", 3, 1))).toBe(
    "Reports open over 24 hours: 1 (last week 0), for example late at 2027-01-09 09:00 UTC, back again",
  );
  expect(told(report("forgotten", 60))).toMatch(/^Reports open over 24 hours: 1 \(last week 1\), .* UTC$/);
  expect(told(report("answered-last-week", 12, 9))).toBe("Nothing wrong in 12 sessions.");
});

const start = (cause: StartRow["cause"], at: number, firstOpenAt: number | null = null): StartRow => ({
  cause,
  at,
  firstOpenAt,
  ref: `${cause}@${at}`,
});

it("alerts for the first failed start of each cause in a day, never one opened late, ended by hand or too new", () => {
  const found = [
    start("timeout", NOW - 30 * MINUTE),
    start("timeout", NOW - 60 * MINUTE),
    start("fetch_refused", NOW - 60 * MINUTE, NOW - 59 * MINUTE),
    start("ended_early", NOW - 60 * MINUTE),
    start("fo_fallback", NOW - MINUTE),
    start("launch_no_fetch", NOW - DAY),
  ];
  expect(startAlerts(found, NOW)).toEqual([
    {
      key: "start_failed:timeout:2027-01-11",
      cause: "timeout",
      at: NOW - 60 * MINUTE,
      ref: `timeout@${NOW - 3_600_000}`,
    },
  ]);
  expect(startFaults(found, NOW).map((r) => r.fault)).toEqual([
    "start.timeout",
    "start.timeout",
    "start.launch_no_fetch",
  ]);
});

it("a start that fails near midnight mails once, over the runs the job makes and a claim that lasts a day", () => {
  const midnight = Date.UTC(2027, 0, 11);
  for (const before of [1, 4, 6, 12, 20, 60]) {
    const found = [start("timeout", midnight - before * MINUTE)];
    const claimed = new Set<string>();
    // Every five minutes, a run now and then up to five minutes late.
    for (const late of [0, 5]) {
      claimed.clear();
      for (let run = midnight - 90 * MINUTE; run <= midnight + 26 * 60 * MINUTE; run += 5 * MINUTE) {
        const now = run + late * MINUTE;
        const day = Math.floor(now / DAY);
        for (const { key } of startAlerts(found, now)) claimed.add(`${key} claimed on ${day}`);
      }
      expect(claimed.size, `${before} min before, runs ${late} min late`).toBe(1);
    }
  }
});
