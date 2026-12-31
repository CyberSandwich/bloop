// What is counted for the admins' usage figures. Project `worker`.
import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { dbOf } from "../src/worker/auth/db.ts";
import { fail } from "../src/worker/http.ts";
import { countRefusal } from "../src/worker/refusals.ts";
import { usageWeeks } from "../src/worker/usage-d1.ts";
import { admin, api, d1 } from "./harness.ts";

const rows = (cause: string, from: number) =>
  d1("SELECT mode, at FROM metric_event WHERE name = 'limit' AND cause = ? AND at >= ?", cause, from);

const DAY = 86_400_000;
/** A Friday far from every other test's rows: the two weeks end here. */
const NOW = Date.UTC(2035, 5, 15, 12);
const WEEK = NOW - 7 * DAY;
const BOTH = NOW - 14 * DAY;

let seq = 0;
const metric = (at: number, name: string, o: { mode?: string; cause?: string; ms?: number } = {}) =>
  d1(
    "INSERT INTO metric_event (at, mode, kind, name, ms, cause) VALUES (?, ?, '', ?, ?, ?)",
    at,
    o.mode ?? "live",
    name,
    o.ms ?? null,
    o.cause ?? null,
  );
async function session(at: number, kind: "owner" | "guest", types: string[], mode = "live") {
  const id = `usage-${++seq}`;
  await d1(
    "INSERT INTO session (id, screen_ref, mode, kind, claimed_at, file_name) VALUES (?, ?, ?, ?, ?, 'Secret Plan.pdf')",
    id,
    `screen-${id}`,
    mode,
    kind,
    at,
  );
  for (const type of types)
    await d1(`INSERT INTO audit_event (session_id, at, actor, type) VALUES (?, ?, 'phone', ?)`, id, at, type);
}
const converted = (at: number, ms: number, status = "done", error: string | null = null) =>
  d1(
    `INSERT INTO derived (file_id, version, owner_kind, status, error, created_at, updated_at)
     VALUES (?, 1, 'library', ?, ?, ?, ?)`,
    `usage-${++seq}`,
    status,
    error,
    at - ms,
    at,
  );

describe("the usage figures", () => {
  it("name nobody, and sum and rank each week exactly up to its borders", async () => {
    // Each border: the first and last moment of each week, and one just outside on either side.
    for (const at of [BOTH - 1, BOTH, WEEK - 1, WEEK, NOW - 1, NOW]) {
      await session(at, "guest", ["claimed", "approved"]);
      await metric(at, "code_shown");
      await metric(at, "limit", { mode: "", cause: "session_full" });
      await converted(at, 1000, "failed", "encrypted");
    }
    await session(WEEK, "owner", ["claimed"]);
    await session(WEEK, "owner", ["claimed", "approved"]);
    await session(WEEK, "owner", ["claimed", "approved"], "demo");
    await metric(WEEK, "code_shown", { mode: "demo" });
    await metric(WEEK, "file_brought", { cause: "pdf" });
    await metric(WEEK, "file_brought", { cause: "pdf" });
    await metric(WEEK, "file_brought", { cause: "video", mode: "demo" });
    await metric(WEEK, "start_ok");
    await metric(WEEK, "start_failed", { cause: "timeout" });
    // Ten times in the last 7 days: the 5th and 9th are p50 and p90. One in the week before.
    for (let i = 10; i >= 1; i--) {
      await metric(WEEK + i, "scan_to_open_ms", { ms: i * 100 });
      await converted(WEEK + i, i * 1000);
    }
    await converted(WEEK, 0, "skipped", "daily_limit");
    await metric(BOTH, "scan_to_open_ms", { ms: 7 });
    for (const [pseudonym, week] of [
      ["a", "2035-W24"],
      ["b", "2035-W24"],
      ["a", "2035-W23"],
    ])
      await d1("INSERT INTO metric_user_week (pseudonym, iso_week) VALUES (?, ?)", pseudonym, week);

    const [now, before] = await usageWeeks(dbOf(env.DB), NOW);
    expect(now).toEqual({
      from: WEEK,
      sessions: { guest: 2, member: 1 },
      activeWeek: { from: Date.UTC(2035, 5, 11), members: 2 },
      codesShown: 2,
      connected: 4,
      presented: 3,
      opened: 1,
      notOpened: [{ name: "timeout", n: 1 }],
      files: { pdf: 2, picture: 0, powerpoint: 0, video: 0, other: 0 },
      limits: [{ name: "session_full", n: 2 }],
      conversionsFailed: [
        { name: "encrypted", n: 2 },
        { name: "daily_limit", n: 1 },
      ],
      scanToOpen: { n: 10, p50Ms: 500, p90Ms: 900 },
      convert: { n: 10, p50Ms: 5000, p90Ms: 9000 },
    });
    expect(before).toMatchObject({
      from: BOTH,
      sessions: { guest: 2, member: 0 },
      activeWeek: { from: Date.UTC(2035, 5, 4), members: 1 },
      codesShown: 2,
      connected: 2,
      limits: [{ name: "session_full", n: 2 }],
      conversionsFailed: [{ name: "encrypted", n: 2 }],
      scanToOpen: { n: 1, p50Ms: 7, p90Ms: 7 },
      convert: { n: 0, p50Ms: null, p90Ms: null },
    });

    const { sid } = await admin();
    const res = await api("/api/admin/usage", { headers: { Cookie: `__Host-bloop_sid=${sid}` } });
    expect(res.status).toBe(200);
    expect(JSON.stringify([res.body, now, before])).not.toMatch(/Secret|usage-|screen-|@/);
  });
});

describe("a flood of refusals", () => {
  it("writes no more than its code's ceiling a minute, even past one isolate's memory of it", async () => {
    // A minute of its own: the table is shared with every other test.
    const at = Date.UTC(2041, 0, 1);
    await Promise.all(Array.from({ length: 5 }, () => countRefusal(env, fail("rate_limited"), at)));
    expect(await rows("rate_limited", at)).toHaveLength(1);
    // Another isolate remembers nothing, so the insert itself holds the bound.
    await d1(
      `INSERT INTO metric_event (at, mode, kind, name, cause) SELECT ?, '', '', 'limit', 'session_full'
       FROM json_each(?)`,
      at + 60_000,
      JSON.stringify(Array.from({ length: 10 }, (_, i) => i)),
    );
    await countRefusal(env, fail("session_full"), at + 60_001);
    expect(await rows("session_full", at + 60_000)).toHaveLength(10);
    await countRefusal(env, fail("session_full"), at + 120_000);
    expect(await rows("session_full", at + 60_000)).toHaveLength(11);
  });

  it("counts nothing for a refusal that says no limit was reached", async () => {
    const at = Date.UTC(2042, 0, 1);
    await countRefusal(env, fail("not_found"), at);
    expect(await d1("SELECT 1 FROM metric_event WHERE at = ?", at)).toEqual([]);
  });
});
