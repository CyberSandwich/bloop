// The day the release takes effect, written once: `releaseDay` ("2027-03-01") in content/site.json, empty until it is
// agreed. The privacy notice and the terms read it as `{{releaseDay}}` (build-pages.mjs); while it is empty they build
// with a stand-in, and nothing ships.
//   node tools/release-day.mjs     exits 1 while the day is unset; the deploy step runs it first
import { readFileSync } from "node:fs";
import { isPastDay } from "../src/worker/public/gate.ts";
import { fail, ROOT } from "./lib.mjs";

/** What a page shows while the day is unset: a date nobody takes for the real one. */
export const STAND_IN = "2000-01-01";

/**
 * @param {string} site content/site.json
 * @returns {string | null} null while the day is unset, not a day of the calendar, or no later than the stand-in
 */
export function releaseDay(site) {
  const day = JSON.parse(site).releaseDay;
  // Any day may be the release's, a coming one too, so the check has no `now`.
  return typeof day === "string" && isPastDay(day, Number.POSITIVE_INFINITY) && day > STAND_IN ? day : null;
}

if (process.argv[1]?.endsWith("release-day.mjs") && !releaseDay(readFileSync(`${ROOT}content/site.json`, "utf8")))
  fail('releaseDay in content/site.json is not set: put the day there, as "YYYY-MM-DD"');
