// The numbers content/ states, read from the Worker's own parsed config (src/worker/config.ts over wrangler.jsonc's
// vars), so a page cannot say "30 days" while the code says something else. Content writes `{{retention.trash}}`;
// build-pages fails on a slot with no fact here and on a fact no page uses.
import { readFileSync } from "node:fs";
import { REPORT_DAYS } from "../public/js/core/copy-report.js";
import { parseConfig } from "../src/worker/config.ts";
import { wranglerConfig } from "./wrangler-config.mjs";

const UNITS = /** @type {const} */ ([
  ["day", 86_400],
  ["hour", 3600],
  ["minute", 60],
  ["second", 1],
]);

/** The largest whole unit: 43200 seconds is "12 hours", 90 seconds is "90 seconds". @param {number} seconds */
export function duration(seconds) {
  const [unit, size] = UNITS.find(([, s]) => seconds % s === 0) ?? UNITS[3];
  const n = seconds / size;
  return `${n} ${unit}${n === 1 ? "" : "s"}`;
}

/** Whole GB, else whole MB. @param {number} bytes */
export function bytesText(bytes) {
  for (const [unit, size] of /** @type {const} */ ([
    ["GB", 1024 ** 3],
    ["MB", 1024 ** 2],
  ])) {
    if (bytes % size === 0) return `${bytes / size} ${unit}`;
  }
  throw new Error(`${bytes} bytes is not a whole MB`);
}

/** @returns {Record<string, Record<string, string>>} */
export function contentFacts() {
  const vars = wranglerConfig(readFileSync(new URL("../wrangler.jsonc", import.meta.url), "utf8")).vars;
  const parsed = parseConfig({ ...vars, HASH_PEPPER: "x".repeat(43) });
  if (!parsed.ok) throw new Error(`wrangler.jsonc vars do not parse: ${parsed.problems.join("; ")}`);
  const c = parsed.config;
  return {
    // Said in seconds, as the pairing screen counts it down.
    code: { ttl: `${c.machine.codeTtlSeconds} seconds` },
    hosts: { files: new URL(c.library.fileOrigin ?? "").host },
    link: {
      firstFetch: duration(c.links.firstFetchSeconds),
      window: duration(c.links.fetchWindowSeconds),
      maxFetches: String(c.links.maxFetches),
    },
    session: {
      default: duration(c.sessionIdleMinutes * 60),
      apart: duration(c.machine.apartSeconds),
      max: duration(c.sessionMaxMinutes * 60),
      demoMax: duration(c.demoMaxMinutes * 60),
    },
    retention: {
      audit: duration(c.auditRetentionDays * 86_400),
      demo: duration(c.demoRetentionDays * 86_400),
      metrics: duration(c.metricsRetentionDays * 86_400),
      trash: duration(c.library.trashDays * 86_400),
      trashDays: String(c.library.trashDays),
      deleteGrace: duration(c.account.deleteGraceDays * 86_400),
      inactiveGrace: duration(c.account.inactiveGraceDays * 86_400),
      invite: duration(c.account.inviteTtlDays * 86_400),
    },
    report: { days: duration(REPORT_DAYS * 86_400) },
    limits: {
      quota: bytesText(c.library.quotaBytes),
      file: bytesText(c.library.maxFileBytes),
      emailCode: duration(c.account.codeTtlSeconds),
    },
  };
}

/** @param {Record<string, any>} facts @returns {string[]} every `a.b` path */
export const factPaths = (facts) => Object.entries(facts).flatMap(([k, v]) => Object.keys(v).map((n) => `${k}.${n}`));
