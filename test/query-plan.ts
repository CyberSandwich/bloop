// Fails the test that first runs a Worker statement reading a whole big table (imported for its effect by harness.ts).
// The plans are SQLite's defaults: no migration leaves ANALYZE rows on the empty test database, so every run agrees.
import { env } from "cloudflare:workers";
import { onTestFinished, TestRunner } from "vitest";
import { READS } from "../src/worker/library/restore-tables.ts";

const BIG = "session|audit_event|metric_event|library_file|app_user|report|derived|guest_item";

/** Partial indexes that hold the live rows only, so a walk of one does not grow with the table. */
const LIVE_ONLY = new Set(["idx_session_open", "idx_guest_item_live"]);

/** Full reads that stand, by a piece of the statement: a job meant to read all, or an admin page. */
const ALLOWED: [piece: string, reason: string][] = [
  ["DELETE FROM audit_event WHERE at < ?1", "daily retention"],
  ["WHERE a.id > ?1 AND a.at >= ?2 AND a.at < ?3", "the audit export reads all, page by page"],
  ["SELECT * FROM audit_event WHERE (id) > (?)", "the daily copy reads all, slice by slice"],
  ["DELETE FROM app_user WHERE last_seen_at < ?", "daily retention"],
  [
    "UPDATE derived SET guest_screen = NULL, guest_scope = NULL, guest_user = NULL WHERE owner_kind = 'guest' AND guest_scope",
    "daily retention",
  ],
  ["DELETE FROM report WHERE resolved_at < ?1", "daily retention"],
  ["UPDATE report SET detail = ''", "daily retention"],
  ["DELETE FROM report WHERE COALESCE(nca_filed_at, created_at) < ?1", "daily retention"],
  ["SELECT id FROM app_user WHERE status = 'purging'", "the account purge's cron"],
  ["FROM app_user WHERE email_norm IS NOT NULL AND (?1 IS NULL", "admin member list, read in index order to its LIMIT"],
  ["FROM report WHERE ?1 IS NULL OR (status = 'open'", "admin report list; reports are few"],
  ["FROM report WHERE file_id = ? AND nca_ref IS NOT NULL", "admin re-enable; reports are few"],
  [
    "SELECT 1 FROM report r WHERE (r.category = 'child_safety' OR r.nca_ref IS NOT NULL)",
    "admin suspend, close and disable; reports are few",
  ],
  ["AND user_id IN (SELECT id FROM app_user WHERE suspended_at IS NULL", "folder purge job"],
];

const pending = new Set<string>();
const seen = new Set<string>();
const watched = new WeakSet<object>();

const proto = Object.getPrototypeOf(env.DB) as { prepare(sql: string): D1PreparedStatement };
const prepare = proto.prepare;
proto.prepare = function (this: D1Database, sql: string) {
  // A statement is the Worker's when src/ is on the stack; the tests' own setup and asserts are not.
  if (!seen.has(sql) && new Error().stack?.includes("/src/")) {
    seen.add(sql);
    pending.add(sql);
  }
  // Per test, not a hook at import: the `sockets` project evaluates this module once for all its files.
  const test = TestRunner.getCurrentTest();
  if (test && pending.size > 0 && !watched.has(test)) {
    watched.add(test);
    onTestFinished(check);
  }
  return prepare.call(this, sql);
};

async function check(): Promise<void> {
  const found: string[] = [];
  for (const sql of pending) {
    pending.delete(sql);
    // The daily copy reads whole tables by design; matched whole, so it excuses no other statement on them.
    if (READS.includes(sql)) continue;
    const text = sql.replace(/\s+/g, " ");
    if (ALLOWED.some(([piece]) => text.includes(piece))) continue;
    const bare = text.replace(/'[^']*'/g, "''");
    const numbered = [...bare.matchAll(/\?(\d+)/g)].map((m) => Number(m[1]));
    const binds = numbered.length ? Math.max(...numbered) : bare.split("?").length - 1;
    const { results } = await prepare
      .call(env.DB, `EXPLAIN QUERY PLAN ${sql}`)
      .bind(...new Array(binds).fill(null))
      .all<{ detail: string }>();
    // The plan names a table by its alias where the statement gives it one.
    const names = new Map(BIG.split("|").map((table) => [table, table]));
    for (const m of bare.matchAll(new RegExp(`\\b(${BIG})\\s+(?:AS\\s+)?([a-z]\\w*)`, "gi")))
      names.set(m[2] as string, m[1] as string);
    // SCAN walks every row, or every entry of an index, covering or not; SEARCH goes to the rows asked for, except by
    // a range of row ids: that walks all from there until the LIMIT is full.
    for (const { detail } of results) {
      const [verb, name = ""] = detail.split(" ");
      const table = names.get(name);
      const index = /USING (?:COVERING )?INDEX (\w+)/.exec(detail)?.[1] ?? "";
      const walks = verb === "SCAN" || detail.includes("PRIMARY KEY (rowid<") || detail.includes("PRIMARY KEY (rowid>");
      if (walks && table && !LIVE_ONLY.has(index)) found.push(`full read of ${table} (${detail}) by:\n  ${text}`);
    }
  }
  if (found.length > 0)
    throw new Error(
      `${found.join("\n")}\nGive it an index (a migration) or a WHERE that can use one; a job meant to read the whole table goes on ALLOWED in test/query-plan.ts with its reason.`,
    );
}
