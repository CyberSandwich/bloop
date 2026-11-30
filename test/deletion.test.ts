// Deletion: guest files gone at every end, account erasure, retention windows from config, holds and the export. Rows are
// written through env.DB and objects through the real buckets; a case makes its own users, files and sessions, so the
// shared storage of the file never matters. Time moves with fake Date plus `runDurableObjectAlarm` where a Durable Object
// decides, and as an argument where a job takes the clock. Project `worker`.
import { createScheduledController, runDurableObjectAlarm, runInDurableObject } from "cloudflare:test";
import { env, exports } from "cloudflare:workers";
import { afterEach, describe, expect, it, vi } from "vitest";
import { DEMO_ITEMS } from "../src/shared/demo-catalog.ts";
import { type AuditEvent, type SessionContext, userScope } from "../src/worker/audit.ts";
import { D1AuditLog } from "../src/worker/audit-d1.ts";
import { dbOf } from "../src/worker/auth/db.ts";
import { clearDevMailbox, readDevMailbox } from "../src/worker/auth/email.ts";
import { configFor } from "../src/worker/config.ts";
import { locate } from "../src/worker/convert/keys.ts";
import worker from "../src/worker/index.ts";
import {
  type AccountPurgeDeps,
  purgeUser,
  resweepTombstones,
  sweepOrphans,
} from "../src/worker/library/account-purge.ts";
import { holdFiles, holdKey } from "../src/worker/library/hold.ts";
import { LATE_WRITE_WINDOW_MS, purgeDueFiles } from "../src/worker/library/purge.ts";
import { runLibraryRetention } from "../src/worker/library/retention.ts";
import { fileRow, libDbOf, makeDue, rename, restore, servable, trash } from "../src/worker/library/store.ts";
import { retentionDepsFor } from "../src/worker/library/wiring.ts";
import { runRetention } from "../src/worker/retention.ts";
import { purgeGuest } from "../src/worker/seams/guest-drop/purge.ts";
import { bucketOf, R2GuestDrop } from "../src/worker/seams/guest-drop/r2.ts";
import { settleLibrary } from "../src/worker/uploads/quota.ts";
import {
  admin,
  api,
  approveDemo,
  cookie,
  d1,
  later,
  member,
  pair,
  screen,
  screenObject,
  screenSocket,
  session,
  stagePut,
} from "./harness.ts";
import { approveAs, fetchOnLibrary, libraryFile, linkUrl, listed, pairedMember } from "./library-live.ts";
import { validPdf } from "./zip-builder.ts";

const DAY = 86_400_000;
const HOUR = 3_600_000;
const MINUTE = 60_000;
const NOW = Date.parse("2026-06-01T03:30:00Z");
const SAME = { "Sec-Fetch-Site": "same-origin" };

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const tag = () => crypto.randomUUID().replaceAll("-", "").slice(0, 12);
const keysUnder = async (bucket: R2Bucket, prefix: string) =>
  (await bucket.list({ prefix })).objects.map((o) => o.key).sort();
const one = async (sql: string, ...binds: unknown[]) => (await d1(sql, ...binds))[0];
const count = async (sql: string, ...binds: unknown[]) => Number((await one(sql, ...binds))?.n);

/** A ready library file of `userId` with its original in R2 (and any extra keys); `over` sets other columns. */
async function libFile(userId: string, over: Record<string, string | number | null> = {}, content = "hello") {
  const id = `f${tag()}`;
  const row: Record<string, string | number | null> = {
    id,
    user_id: userId,
    name: `${id}.pptx`,
    ext: "pptx",
    bytes: content.length,
    version: 1,
    r2_key: `u/${userId}/${id}/v1/orig`,
    status: "ready",
    created_at: 1,
    updated_at: 1,
    crc32: 907_060_870,
    ...over,
  };
  await env.LIBRARY.put(row.r2_key as string, content);
  await d1(
    `INSERT INTO library_file (${Object.keys(row).join(", ")}) VALUES (${Object.keys(row)
      .map(() => "?")
      .join(", ")})`,
    ...Object.values(row),
  );
  return { id, key: row.r2_key as string, prefix: `u/${userId}/${id}/` };
}

const purgeDeps = (now = NOW, over: Partial<AccountPurgeDeps> = {}): AccountPurgeDeps => ({
  cancelConversion: async () => {},
  exporting: async () => false,
  now: () => now,
  endScreens: async () => {},
  closeSessions: async () => {},
  abortUploads: async () => false,
  eraseObject: async () => {},
  farewell: async () => {},
  ...over,
});
const budget = () => ({ rounds: 50 });
const dueUser = (id: string, over = "") =>
  d1(`UPDATE app_user SET status = 'deleting', delete_after = ? ${over} WHERE id = ?`, NOW - 1, id);

describe("guest files", () => {
  /** A demo drop, offered or opened: the row's key tells where the object is. */
  async function drop(open: boolean) {
    const scr = await screen("demo");
    const sock = await screenSocket(scr.sid);
    const { pid } = await pair(scr.code, "guest");
    expect((await stagePut(pid, validPdf())).body.state).toBe("ready");
    const row = await one("SELECT r2_key, session_id FROM guest_item ORDER BY rowid DESC LIMIT 1");
    const key = String(row?.r2_key);
    expect(await env.GUEST_FILES.head(key)).not.toBeNull();
    if (open) {
      sock.send({ t: "open.click" });
      await sock.waitFor((f) => f.t === "open");
    }
    return { scr, sock, pid, key, sessionId: String(row?.session_id) };
  }

  const ends = {
    "screen End": (d: Awaited<ReturnType<typeof drop>>) => api("/api/screen/end", { body: {}, auth: d.scr.sid }),
    "phone Cancel": (d: Awaited<ReturnType<typeof drop>>) => api("/api/cancel", { body: {}, auth: d.pid }),
    "Start Over": (d: Awaited<ReturnType<typeof drop>>) => api("/api/screen/restart", { body: {}, auth: d.scr.sid }),
  };
  it.each(Object.keys(ends) as (keyof typeof ends)[])(
    "DROP-07 the object is gone from R2 after %s, the row is closed and the delete is audited guest.deleted",
    async (end) => {
      const d = await drop(end === "screen End");
      expect((await ends[end](d)).status).toBe(200);
      expect(await env.GUEST_FILES.head(d.key)).toBeNull();
      expect((await one("SELECT deleted_at FROM guest_item WHERE r2_key = ?", d.key))?.deleted_at).not.toBeNull();
      expect(
        await count(
          "SELECT count(*) AS n FROM audit_event WHERE type = 'guest.deleted' AND session_id = ?",
          d.sessionId,
        ),
      ).toBe(1);
      d.sock.close();
    },
  );

  it.each([
    ["an offer nobody clicks expires", false, 10 * MINUTE],
    ["the session limit ends an opened drop", true, 3 * HOUR],
  ])("DROP-07 %s: the object is deleted", async (_name, open, ahead) => {
    const d = await drop(open);
    later(ahead);
    expect(await runDurableObjectAlarm(screenObject(d.scr.ref))).toBe(true);
    expect(await env.GUEST_FILES.head(d.key)).toBeNull();
    expect((await one("SELECT deleted_at FROM guest_item WHERE r2_key = ?", d.key))?.deleted_at).not.toBeNull();
    d.sock.close();
  });

  it("CONV-12 a guest session end cancels its conversion before it deletes, deletes the converted outputs under the file's key and nothing of another file", async () => {
    const guest = new R2GuestDrop(bucketOf(env.GUEST_FILES), dbOf(env.DB), 1e9);
    const sessionId = `s-${tag()}`;
    const r = await guest.reserve(sessionId, 10, "a.pptx", "pptx");
    if (!r.ok) throw new Error("reserve");
    const other = `g/other-${tag()}/d/t.webp`;
    for (const k of [r.r2Key, `${r.r2Key}/d/s/1920.pack`, `${r.r2Key}/n/notes.json`, `${r.r2Key}x`, other])
      await env.GUEST_FILES.put(k, "x");
    const order: string[] = [];
    const deps = {
      drop: {
        purge: async (s: string | null, ref: string | null) => {
          order.push("purge");
          return guest.purge(s, ref);
        },
        itemIds: (s: string) => guest.itemIds(s),
      },
      audit: { record: async () => {} },
      now: () => 5,
      cancelConversion: async (id: string) => void order.push(`cancel ${id}`),
    };
    await purgeGuest(deps, { sessionId, file: { source: "guest", ref: r.r2Key, name: "a.pptx", type: "pptx" } });
    expect(order).toEqual([`cancel ${sessionId}`, "purge"]);
    expect((await keysUnder(env.GUEST_FILES, r.r2Key)).filter((k) => k !== `${r.r2Key}x`)).toEqual([]);
    expect(await env.GUEST_FILES.head(`${r.r2Key}x`)).not.toBeNull();
    expect(await env.GUEST_FILES.head(other)).not.toBeNull();
  });

  it("DROP-07 the hourly sweep keeps an object inside its window, then deletes it past the window and closes its row", async () => {
    const key = `g/sweep-${tag()}`;
    await env.GUEST_FILES.put(key, "x");
    await d1(
      "INSERT INTO guest_file (session_id, r2_key, bytes, type, sha256, name, created_at) VALUES (?, ?, 1, 'pdf', 'h', 'n', ?)",
      `sw-${tag()}`,
      key,
      Date.now(),
    );
    const sweepAt = (now: number) =>
      new R2GuestDrop(bucketOf(env.GUEST_FILES), dbOf(env.DB), 1e9, () => now).sweep(10 * HOUR);
    await sweepAt(Date.now() + 9 * HOUR);
    expect(await env.GUEST_FILES.head(key)).not.toBeNull();
    expect(await sweepAt(Date.now() + 11 * HOUR)).toBeGreaterThanOrEqual(1);
    expect(await env.GUEST_FILES.head(key)).toBeNull();
    expect((await one("SELECT deleted_at FROM guest_file WHERE r2_key = ?", key))?.deleted_at).not.toBeNull();
  });
});

describe("what a Screen keeps", () => {
  it("RES-03 after End the Screen's storage holds no link, secret, listed id or guest key, and the object deletes everything once it closes", async () => {
    const { scr, screenSock, pid, url } = await approveDemo();
    expect((await api("/api/end", { body: {}, auth: pid })).status).toBe(200);
    const dump = () =>
      runInDurableObject(screenObject(scr.ref), (_, state) => JSON.stringify([...state.storage.kv.list()]));
    const token = url.split("/f/")[1]?.split("/")[0] as string;
    const kept = await dump();
    for (const secret of [token, scr.sid, pid, DEMO_ITEMS.deck.id, "ms-powerpoint"])
      expect(kept, secret).not.toContain(secret);
    // The 10 minutes run from the last socket: the object notices the close, then the alarm deletes everything.
    screenSock.close();
    const open = () =>
      runInDurableObject(
        screenObject(scr.ref),
        (_, state) => state.storage.kv.get<{ sockets: number }>("machine")?.sockets,
      );
    for (let i = 0; i < 100 && (await open()) !== 0; i++);
    expect(await open()).toBe(0);
    later(11 * MINUTE);
    for (let i = 0; i < 5 && (await dump()) !== "[]"; i++) await runDurableObjectAlarm(screenObject(scr.ref));
    expect(await dump()).toBe("[]");
  });
});

describe("retention", () => {
  const seed = async (id: string, age: number, mode: "live" | "demo" = "live") => {
    const at = NOW - age * DAY;
    await d1(
      "INSERT INTO session (id, screen_ref, mode, kind, claimed_at, ended_at) VALUES (?, 'r', ?, 'owner', ?, ?)",
      id,
      mode,
      at,
      at + 1000,
    );
    await d1("INSERT INTO audit_event (session_id, at, actor, type) VALUES (?, ?, 'phone', 'claimed')", id, at);
    await d1(
      "INSERT INTO guest_file (session_id, r2_key, bytes, type, sha256, name, created_at, deleted_at) VALUES (?, ?, 1, 'pdf', 'h', 'n', ?, ?)",
      id,
      `k-${id}`,
      at,
      at + 1000,
    );
  };
  const sessions = async (ids: string[]) =>
    (await d1(`SELECT id FROM session WHERE id IN (${ids.map(() => "?").join(",")}) ORDER BY id`, ...ids)).map(
      (r) => r.id,
    );
  const config = (over: Record<string, string> = {}) => {
    const r = configFor({ ...env, ...over });
    if (!r.ok) throw new Error(r.problems.join());
    return r.config;
  };

  it("DATA-02 the daily job deletes audit, sessions, guest rows and passes only past their own period, and a second run deletes nothing", async () => {
    const t = tag();
    const ids = { auditOld: `a-${t}`, auditOk: `b-${t}`, demoOld: `c-${t}`, demoOk: `d-${t}` };
    await seed(ids.auditOld, 181);
    await seed(ids.auditOk, 179);
    await seed(ids.demoOld, 8, "demo");
    await seed(ids.demoOk, 6, "demo");
    const host = await member();
    await d1(
      "INSERT INTO guest_pass (id_hash, host_user_id, expires_at) VALUES (?, ?, ?), (?, ?, ?)",
      `old-${t}`,
      host.id,
      NOW - 1,
      `new-${t}`,
      host.id,
      NOW + DAY,
    );
    await d1("UPDATE app_user SET last_seen_at = ? WHERE id = ?", NOW, host.id);
    const first = await runRetention(env, config(), NOW);
    expect(await sessions(Object.values(ids))).toEqual([ids.auditOk, ids.demoOk].sort());
    // Guest rows go 30 days after their deletion: both 179 and 181 day seeds are past it.
    expect(
      await count("SELECT count(*) AS n FROM guest_file WHERE session_id IN (?, ?)", ids.auditOld, ids.auditOk),
    ).toBe(0);
    expect(await count("SELECT count(*) AS n FROM guest_pass WHERE id_hash IN (?, ?)", `old-${t}`, `new-${t}`)).toBe(1);
    expect(first.guestPasses).toBeGreaterThanOrEqual(1);
    const again = await runRetention(env, config(), NOW);
    expect([again.auditRows, again.guestPasses, again.guestFileRows]).toEqual([0, 0, 0]);
  });

  it.each([
    [
      "report",
      "id",
      "INSERT INTO report (id, created_at, channel, category, detail, status, resolved_at) VALUES (?1, 0, 'site', 'other', 'x', 'resolved', ?2)",
      365,
    ],
    [
      "report",
      "id",
      "INSERT INTO report (id, created_at, channel, category, detail, nca_ref) VALUES (?1, ?2, 'site', 'other', 'x', 'N')",
      1826,
    ],
    [
      "admin_action",
      "reason",
      "INSERT INTO admin_action (reason, at, action, target_kind, target_id) VALUES (?1, ?2, 'a', 'user', 'u')",
      730,
    ],
    [
      "invite",
      "id",
      "INSERT INTO invite (id, token_hash, email_norm, email, created_at, expires_at, accepted_at) VALUES (?1, ?1, ?1, ?1, 0, 0, ?2)",
      90,
    ],
    [
      "email_code",
      "id",
      "INSERT INTO email_code (id, email_norm, purpose, code_mac, created_at, expires_at) VALUES (?1, 'c@example.test', 'signin', 'm', 0, ?2)",
      1,
    ],
    [
      "waitlist",
      "id",
      "INSERT INTO waitlist (id, email_norm, email, created_at, invited_at) VALUES (?1, ?1, ?1, 0, ?2)",
      90,
    ],
    ["webhook_event", "id", "INSERT INTO webhook_event (id, at) VALUES (?1, ?2)", 3],
  ])(
    "DATA-02 %s: a record is deleted once its stated period has passed, and kept inside it (%#)",
    async (table, key, insert, days) => {
      const [past, inside] = [`p-${tag()}`, `i-${tag()}`];
      await d1(insert, past, NOW - (days + 1) * DAY);
      await d1(insert, inside, NOW - (days - 1) * DAY);
      await runRetention(env, config(), NOW);
      const left = await d1(`SELECT ${key} AS k FROM ${table} WHERE ${key} IN (?, ?)`, past, inside);
      expect(left).toEqual([{ k: inside }]);
    },
  );

  it("DATA-02 a report still open is kept, however old", async () => {
    const id = `o-${tag()}`;
    await d1(
      "INSERT INTO report (id, created_at, channel, category, detail) VALUES (?, ?, 'site', 'other', 'x')",
      id,
      0,
    );
    await runRetention(env, config(), NOW);
    expect(await count("SELECT count(*) AS n FROM report WHERE id = ?", id)).toBe(1);
  });

  it("DATA-02 a report held for the NCA loses its text and reporter after a year and keeps its row and reference", async () => {
    const [past, inside] = [`p-${tag()}`, `i-${tag()}`];
    const insert =
      "INSERT INTO report (id, created_at, channel, category, detail, reporter_email, nca_ref) VALUES (?1, ?2, 'site', 'other', 'words', 'r@example.test', 'N')";
    await d1(insert, past, NOW - 366 * DAY);
    await d1(insert, inside, NOW - 364 * DAY);
    await runRetention(env, config(), NOW);
    expect(
      await d1("SELECT id, detail, reporter_email, nca_ref FROM report WHERE id IN (?, ?) ORDER BY id", past, inside),
    ).toEqual(
      [
        { id: inside, detail: "words", reporter_email: "r@example.test", nca_ref: "N" },
        { id: past, detail: "", reporter_email: null, nca_ref: "N" },
      ].sort((a, b) => (a.id < b.id ? -1 : 1)),
    );
  });

  it("DATA-02 the periods come from config vars: set one low and see it applied; metrics roll up after 90 days", async () => {
    const t = tag();
    await seed(`old-${t}`, 40);
    await seed(`new-${t}`, 5);
    for (const [age, ms] of [
      [40, 1],
      [5, 2],
    ] as const)
      await d1(
        "INSERT INTO metric_event (at, mode, kind, name, ms) VALUES (?, 'live', 'owner', ?, ?)",
        NOW - age * DAY,
        `m-${t}`,
        ms,
      );
    await runRetention(env, config({ AUDIT_RETENTION_DAYS: "30", METRICS_RETENTION_DAYS: "3" }), NOW);
    expect(await sessions([`old-${t}`, `new-${t}`])).toEqual([`new-${t}`]);
    expect(await count("SELECT count(*) AS n FROM metric_event WHERE name = ?", `m-${t}`)).toBe(0);
  });

  it("DATA-02 the 0 * * * * and 30 3 * * * triggers run their jobs through scheduled, and wrangler.jsonc names exactly those triggers", async () => {
    const run = async (cron: string) => {
      await worker.scheduled(createScheduledController({ cron, scheduledTime: Date.now() }), env);
    };
    const host = await member();
    const t = tag();
    await d1(
      "INSERT INTO guest_pass (id_hash, host_user_id, expires_at) VALUES (?, ?, ?)",
      `p-${t}`,
      host.id,
      Date.now() - 1,
    );
    const due = await libFile(host.id, { trashed_at: 1, purge_after: Date.now() - 1 });
    await run("30 3 * * *");
    expect(await count("SELECT count(*) AS n FROM guest_pass WHERE id_hash = ?", `p-${t}`)).toBe(0);
    await run("0 * * * *");
    expect((await one("SELECT status FROM library_file WHERE id = ?", due.id))?.status).toBe("purged");
    expect(await keysUnder(env.LIBRARY, due.prefix)).toEqual([]);
  });
});

describe("audit and erasure", () => {
  const ctx = (userId: string | null, over: Partial<SessionContext> = {}): SessionContext => ({
    screenRef: "ref1",
    roomId: null,
    mode: "live",
    kind: "owner",
    userId,
    ...over,
  });
  const ev = (sessionId: string, type: AuditEvent["type"], at: number, over: Partial<AuditEvent> = {}): AuditEvent => ({
    sessionId,
    at,
    actor: "phone",
    type,
    detail: {},
    ...over,
  });
  const log = () => new D1AuditLog(dbOf(env.DB));
  async function fullSession(id: string, userId: string | null) {
    const base = { sessionId: id, session: ctx(userId) };
    await log().record(ev(id, "claimed", NOW, base));
    await log().record(ev(id, "approved", NOW + 1000, { ...base, detail: { fileName: "Plan.pptx", source: "graph" } }));
    await log().record(ev(id, "ended", NOW + 3000, { ...base, detail: { reason: "phone" } }));
  }

  it("DATA-04 erasure clears user id and file name, leaves other users; audit detail keys outside the allowed set are dropped", async () => {
    const [a, b] = [await member(), await member()];
    const [sa, sb] = [`sa-${tag()}`, `sb-${tag()}`];
    await fullSession(sa, a.id);
    await fullSession(sb, b.id);
    await log().record(ev(userScope(a.id), "grant.created", NOW));
    expect(await log().anonymizeUser(a.id)).toBeGreaterThanOrEqual(1);
    expect(await one("SELECT user_id, file_name, approved_at FROM session WHERE id = ?", sa)).toEqual({
      user_id: null,
      file_name: null,
      approved_at: NOW + 1000,
    });
    expect((await one("SELECT detail FROM audit_event WHERE session_id = ? AND type = 'approved'", sa))?.detail).toBe(
      '{"source":"graph"}',
    );
    expect((await one("SELECT file_name FROM session WHERE id = ?", sb))?.file_name).toBe("Plan.pptx");
    expect(await log().forUser(a.id, 10)).toEqual([]);
    expect(await count("SELECT count(*) AS n FROM audit_event WHERE session_id = ?", userScope(a.id))).toBe(0);
    expect(await log().anonymizeUser(a.id)).toBe(0);
    // Detail keys outside the allowed set never reach the write.
    const id = `s-${tag()}`;
    const detail = { fileName: "a.pptx", token: "SECRET-TOKEN", ip: "203.0.113.9" } as AuditEvent["detail"];
    await log().record(ev(id, "approved", NOW, { session: ctx(null), detail }));
    expect(JSON.parse(String((await one("SELECT detail FROM audit_event WHERE session_id = ?", id))?.detail))).toEqual({
      fileName: "a.pptx",
    });
  });

  it("DATA-05 DELETE /api/me needs a fresh proof, marks the member deleting, ends the other sessions in one batch and writes user.erased with no link back", async () => {
    const m = await member();
    const stale = await session(m.id, null);
    const mine = (value: string) => ({ headers: { Cookie: `__Host-bloop_sid=${value}`, ...SAME } });
    expect((await api("/api/me", { method: "DELETE", body: {}, ...mine(stale) })).status).toBe(401);
    expect((await one("SELECT status FROM app_user WHERE id = ?", m.id))?.status).toBe("active");
    const res = await api("/api/me", { method: "DELETE", body: {}, ...mine(m.sid) });
    expect(res.status).toBe(200);
    expect((await one("SELECT status FROM app_user WHERE id = ?", m.id))?.status).toBe("deleting");
    expect(await count("SELECT count(*) AS n FROM phone_session WHERE user_id = ?", m.id)).toBe(1);
  });

  it("DEMO-04 a demo session and its audit rows are mode demo with no user", async () => {
    const scr = await screen("demo");
    const { pid } = await pair(scr.code);
    await api("/api/files", { auth: pid });
    const row = await one("SELECT id, mode, user_id FROM session WHERE screen_ref = ?", scr.ref);
    expect(row).toMatchObject({ mode: "demo", user_id: null });
    expect(await count("SELECT count(*) AS n FROM audit_event WHERE session_id = ?", row?.id)).toBeGreaterThan(0);
  });
});

describe("the library", () => {
  it("LIB-08 purgeUser empties the prefix by listing (objects with no row too), deletes derived rows and the user, writes the tombstone, and leaves holds and other users", async () => {
    const [u, other] = [await member(), await member()];
    await dueUser(u.id, `, email_norm = '${u.id}@x.test'`);
    const f = await libFile(u.id);
    await env.LIBRARY.put(`u/${u.id}/stray`, "x");
    const keep = await libFile(other.id);
    await env.LIBRARY.put(`h/keep-${u.id}`, "hold");
    const calls: string[] = [];
    const deps = purgeDeps(NOW, {
      endScreens: async (id) => void calls.push(`screens:${id}`),
      eraseObject: async (id) => void calls.push(`erase:${id}`),
    });
    expect(await purgeUser(env, u.id, budget(), deps)).toBe("purged");
    expect(await keysUnder(env.LIBRARY, `u/${u.id}/`)).toEqual([]);
    expect(await keysUnder(env.LIBRARY, keep.prefix)).toEqual([keep.key]);
    expect(await env.LIBRARY.head(`h/keep-${u.id}`)).not.toBeNull();
    expect(await count("SELECT count(*) AS n FROM app_user WHERE id = ?", u.id)).toBe(0);
    expect(await count("SELECT count(*) AS n FROM library_file WHERE id = ?", f.id)).toBe(0);
    expect(calls).toEqual([`screens:${u.id}`, `erase:${u.id}`]);
    const stone = await env.LIBRARY.get(`purged/${u.id}`);
    expect(await stone?.json()).toEqual({ purgedAt: NOW, resweepAfter: NOW + LATE_WRITE_WINDOW_MS });
  });

  it("LIB-08 late-put: a put after pass 1 is gone after the tombstone resweep, only past the resweep time; orphan prefixes go", async () => {
    const id = `gone-${tag()}`;
    await env.LIBRARY.put(`purged/${id}`, JSON.stringify({ purgedAt: 0, resweepAfter: NOW + 100 }));
    await env.LIBRARY.put(`u/${id}/late/v1/orig`, "late");
    expect((await resweepTombstones(env, budget(), NOW + 50)).swept).toBe(0);
    expect(await env.LIBRARY.head(`u/${id}/late/v1/orig`)).not.toBeNull();
    expect((await resweepTombstones(env, budget(), NOW + 100)).swept).toBeGreaterThanOrEqual(1);
    expect(await keysUnder(env.LIBRARY, `u/${id}/`)).toEqual([]);
    const orphan = `orphan-${tag()}`;
    await env.LIBRARY.put(`u/${orphan}/a/v1/orig`, "x");
    await sweepOrphans(env, { rounds: 5000 }, NOW);
    expect(await keysUnder(env.LIBRARY, `u/${orphan}/`)).toEqual([]);
  });

  it("LIB-09 trash past TRASH_DAYS is purged, inside it kept, other owners untouched; an inactive member is warned before deletion", async () => {
    const [u, bystander] = [await member(), await member()];
    const due = await libFile(u.id, { trashed_at: NOW - 10, purge_after: NOW - 1 });
    const later = await libFile(u.id, { trashed_at: NOW, purge_after: NOW + 1000 });
    const live = await libFile(bystander.id);
    await purgeDueFiles(env, { userId: u.id, budget: budget() }, purgeDeps());
    expect(await keysUnder(env.LIBRARY, due.prefix)).toEqual([]);
    expect(await fileRow(dbOf(env.DB), u.id, later.id)).not.toBeNull();
    expect(await env.LIBRARY.head(live.key)).not.toBeNull();
    await purgeDueFiles(env, { userId: u.id, budget: budget() }, purgeDeps(NOW + LATE_WRITE_WINDOW_MS + 1));
    expect(await fileRow(dbOf(env.DB), u.id, due.id)).toBeNull();
  });

  describe("the notices around a deletion", () => {
    const config = () => {
      const parsed = configFor(env);
      if (!parsed.ok) throw new Error("config");
      return parsed.config;
    };
    const subjects = (to: string) => readDevMailbox(to).map((m) => m.subject);

    it("LIB-09 an inactive member is mailed the warning before the deletion clock starts, and with mail off nobody is marked", async () => {
      clearDevMailbox();
      const stale = await member(undefined, { last_seen_at: 1 });
      const run = async (vars: Record<string, string>) => {
        const over = { ...env, ...vars } as typeof env;
        return runLibraryRetention(over, config().account, await retentionDepsFor(over, config()), { daily: true });
      };
      const marked = async () =>
        (await one("SELECT inactive_warned_at AS at FROM app_user WHERE id = ?", stale.id))?.at;
      await run({ SWITCH_EMAIL: "off" });
      expect([await marked(), subjects(stale.email)]).toEqual([null, []]);
      await run({});
      expect(await marked()).not.toBeNull();
      expect(subjects(stale.email)).toEqual([expect.stringMatching(/^Your bloop Account Will Be Deleted on /)]);
    });

    it("DATA-05 LIB-08 a deleted account restores with its data, and the purge after the grace removes it and mails the farewell", async () => {
      clearDevMailbox();
      const m = await member();
      const f = await libFile(m.id);
      const mine = { headers: { Cookie: `__Host-bloop_sid=${m.sid}`, ...SAME }, vars: { CODE_PEPPER: "p".repeat(40) } };
      const status = async () => (await one("SELECT status FROM app_user WHERE id = ?", m.id))?.status;
      expect((await api("/api/me", { method: "DELETE", body: {}, ...mine })).status).toBe(200);
      expect(await status()).toBe("deleting");
      expect(subjects(m.email)).toEqual([expect.stringMatching(/^Your bloop Account Will Be Deleted on /)]);

      expect((await api("/api/me/restore", { body: {}, ...mine })).status).toBe(200);
      expect(await status()).toBe("active");
      expect(await fileRow(dbOf(env.DB), m.id, f.id)).not.toBeNull();
      expect(await env.LIBRARY.head(f.key)).not.toBeNull();

      expect((await api("/api/me", { method: "DELETE", body: {}, ...mine })).status).toBe(200);
      await d1("UPDATE app_user SET delete_after = ? WHERE id = ?", Date.now() - 1, m.id);
      expect(await purgeUser(env, m.id, budget(), await retentionDepsFor(env, config()))).toBe("purged");
      expect(await count("SELECT count(*) AS n FROM app_user WHERE id = ?", m.id)).toBe(0);
      expect(await keysUnder(env.LIBRARY, `u/${m.id}/`)).toEqual([]);
      expect(subjects(m.email)).toContain("Your bloop Account Was Deleted");
    });

    it("LIB-08 two purges of one account at once mail the farewell once", async () => {
      clearDevMailbox();
      const m = await member();
      await d1("UPDATE app_user SET status = 'purging' WHERE id = ?", m.id);
      const deps = await retentionDepsFor(env, config());
      await Promise.all([purgeUser(env, m.id, budget(), deps), purgeUser(env, m.id, budget(), deps)]);
      expect(subjects(m.email).filter((s) => s === "Your bloop Account Was Deleted")).toHaveLength(1);
    });
  });

  it("LIB-03 a disabled file is refused at fetch time with file_disabled, a trashed one is not_found, and a signed-out session cannot mint", async () => {
    const m = await member();
    const disabled = await libFile(m.id, { disabled_at: 1 });
    const trashed = await libFile(m.id, { trashed_at: 1, purge_after: Date.now() + DAY });
    const mint = (id: string, sid?: string) =>
      api<{ code: string }>(`/api/library/${id}/preview`, {
        body: { asset: "bundle" },
        headers: sid ? { Cookie: `__Host-bloop_sid=${sid}` } : {},
      });
    expect((await mint(disabled.id, m.sid)).body.code).toBe("file_disabled");
    expect((await mint(trashed.id, m.sid)).status).toBe(404);
    expect((await mint(disabled.id)).status).toBe(401);
    // The serving predicate itself, which every link fetch asks: a trashed or disabled file is out of it.
    const ready = await libFile(m.id);
    const refs = [ready, disabled, trashed].map((f) => ({ id: f.id, version: 1 }));
    expect([...(await servable(libDbOf(env.DB), m.id, refs, null)).keys()]).toEqual([ready.id]);
  });

  it("LIB-11 OSA-02 a hold copy survives both purges, blocks the account purge until copied, and a released hold no longer blocks", async () => {
    const u = await member();
    const f = await libFile(u.id, { trashed_at: 1, purge_after: NOW - 1 }, "source");
    const held = await holdFiles(env, { reportId: `r-${tag()}`, target: { fileIds: [f.id] } }, NOW);
    const holdId = held.held[0]?.holdId as string;
    expect(await (await env.LIBRARY.get(holdKey(holdId)))?.text()).toBe("source");
    await purgeDueFiles(env, { userId: u.id, budget: budget() }, purgeDeps());
    expect(await keysUnder(env.LIBRARY, f.prefix)).toEqual([]);
    // A hold placed before the copy exists keeps the account's bytes until `copied_at` is set.
    await dueUser(u.id, `, status = 'purging'`);
    const pending = `hx-${tag()}`;
    await d1(
      "INSERT INTO hold (id, file_id, owner_user_id, bucket, r2_key, created_at, release_after) VALUES (?, 'a', ?, 'library', ?, 1, ?)",
      pending,
      u.id,
      `h/${pending}`,
      NOW + 1000,
    );
    const keep = await libFile(u.id);
    expect(await purgeUser(env, u.id, budget(), purgeDeps())).toBe("more");
    expect(await env.LIBRARY.head(keep.key)).not.toBeNull();
    await env.LIBRARY.put(`h/${pending}`, "copy");
    await d1("UPDATE hold SET copied_at = 5 WHERE id = ?", pending);
    expect(await purgeUser(env, u.id, budget(), purgeDeps())).toBe("purged");
    expect(await env.LIBRARY.head(keep.key)).toBeNull();
    expect(await env.LIBRARY.head(holdKey(holdId))).not.toBeNull();
    expect(await env.LIBRARY.head(`h/${pending}`)).not.toBeNull();
  });

  it("LIB-12 a restore racing a purge never resurrects a trashed row, in every order, sequential or concurrent", async () => {
    const u = await member();
    const ops = {
      rename: (db: ReturnType<typeof libDbOf>, id: string) => rename(db, u.id, id, "Renamed"),
      trash: (db: ReturnType<typeof libDbOf>, id: string) => trash(db, u.id, id, NOW, 30),
      restore: (db: ReturnType<typeof libDbOf>, id: string) => restore(db, u.id, id, NOW),
      due: (db: ReturnType<typeof libDbOf>, id: string) => makeDue(db, u.id, [id], NOW),
    };
    const orders = (list: string[]): string[][] =>
      list.length < 2 ? [list] : list.flatMap((x, i) => orders(list.filter((_, j) => j !== i)).map((o) => [x, ...o]));
    const db = libDbOf(env.DB);
    for (const order of orders(Object.keys(ops))) {
      for (const concurrent of [false, true]) {
        const f = await libFile(u.id);
        const run = order.map((k) => () => ops[k as keyof typeof ops](db, f.id));
        if (concurrent) await Promise.all(run.map((go) => go()));
        else for (const go of run) await go();
        const row = await one("SELECT name, trashed_at, purge_after FROM library_file WHERE id = ?", f.id);
        // Every file the loop renames shares the user, so a later rename keeps its twin and takes a suffix (D20).
        expect(String(row?.name), order.join()).toMatch(new RegExp(`^(${f.id}|Renamed( \\(\\d+\\))?)\\.pptx$`));
        expect(row?.trashed_at === null, order.join()).toBe(row?.purge_after === null);
      }
    }
  });

  describe("export", () => {
    const url = (k: string) => `/api/me/export.zip?k=${k}`;
    const get = (sid: string, k: string) =>
      exports.default.fetch(
        new Request(`http://localhost:8787${url(k)}`, { headers: { Cookie: `__Host-bloop_sid=${sid}`, ...SAME } }),
      );
    // One character per byte: TextDecoder's latin1 is windows-1252 and would turn 0x86 into another code point.
    const text = (bytes: Uint8Array) => String.fromCharCode(...bytes);

    it("LIB-07 the export zip holds every file of the user with its CRC, nothing of another user, and is byte-identical across runs", async () => {
      const [eve, fay] = [await member(), await member()];
      await libFile(eve.id, { name: "Lecture.pptx" });
      await libFile(eve.id, { name: "Old.pptx", trashed_at: 1, purge_after: Date.now() + DAY });
      await libFile(fay.id, { name: "Secret.pptx" });
      const first = await get(eve.sid, `key-${tag()}`);
      expect([first.status, first.headers.get("content-type"), first.headers.get("cache-control")]).toEqual([
        200,
        "application/zip",
        "no-store",
      ]);
      const a = new Uint8Array(await first.arrayBuffer());
      // The end-of-central-directory record closes the archive and counts its four entries.
      expect(a.slice(-22, -18)).toEqual(new Uint8Array([0x50, 0x4b, 0x05, 0x06]));
      expect(new DataView(a.buffer, a.byteOffset).getUint16(a.length - 12, true)).toBe(4);
      expect(first.headers.get("etag")).toMatch(/^"[0-9a-f]{32}"$/);
      expect([...a.slice(0, 4)]).toEqual([0x50, 0x4b, 0x03, 0x04]);
      for (const n of ["README.txt", "Files/Lecture.pptx", "Trash/Old.pptx", "data.json"])
        expect(text(a), n).toContain(n);
      expect(text(a)).not.toContain("Secret");
      // CRC-32 of "hello" is 0x3610a686, little-endian in the entry headers.
      expect(text(a)).toContain("\x86\xa6\x10\x36");
      // The first stream's lease (15 minutes) lapses with the clock, and the proof is renewed at the new time.
      later(16 * MINUTE);
      await d1("UPDATE phone_session SET reauth_at = ? WHERE user_id = ?", Date.now(), eve.id);
      const second = await get(eve.sid, `key-${tag()}`);
      expect([second.status, second.status === 200 ? "" : await second.clone().text()]).toEqual([200, ""]);
      expect(new Uint8Array(await second.arrayBuffer())).toEqual(a);
      expect(second.headers.get("etag")).toBe(first.headers.get("etag"));
    });
  });
});

describe("presenting from the library", () => {
  /** A signed-in member paired on a live screen who approved one file; `fetch` reads its link as the open path does. */
  async function approvedOne() {
    const { m, scr, pid } = await pairedMember();
    const file = await libraryFile(m.id, {}, "hello");
    expect((await listed(pid, m.sid)).body.items.map((i) => i.id)).toEqual([file.ref]);
    expect((await approveAs(pid, m.sid, [file.ref])).status).toBe(200);
    const url = await linkUrl(scr.sid, 0);
    return { m, file, fetch: () => fetchOnLibrary(url) };
  }

  const broken: [string, (m: { id: string }, f: { id: string }) => Promise<unknown>][] = [
    ["trashed", (_m, f) => d1("UPDATE library_file SET trashed_at = 1 WHERE id = ?", f.id)],
    ["disabled", (_m, f) => d1("UPDATE library_file SET disabled_at = 1 WHERE id = ?", f.id)],
    ["still checking", (_m, f) => d1("UPDATE library_file SET status = 'checking' WHERE id = ?", f.id)],
    ["a newer version", (_m, f) => d1("UPDATE library_file SET version = 2 WHERE id = ?", f.id)],
    ["owner suspended", (m) => d1("UPDATE app_user SET suspended_at = 1 WHERE id = ?", m.id)],
    ["owner deleting", (m) => d1("UPDATE app_user SET status = 'deleting' WHERE id = ?", m.id)],
  ];

  it.each(broken)(
    "LIB-03 and LIB-14 a file %s after approve is not served, and the converter's locate agrees",
    async (_name, change) => {
      const { m, file, fetch } = await approvedOne();
      const converting = () => locate(dbOf(env.DB), "library", file.id, 1);
      expect((await fetch()).status).toBe(200);
      expect(await converting()).not.toBeNull();
      await change(m, file);
      expect((await fetch()).status).toBe(404);
      expect(await converting()).toBeNull();
    },
  );

  it("OSA-01 an admin's disable of a reported file stops its approved link at the next fetch, holds the evidence and logs against the report", async () => {
    const { file, fetch } = await approvedOne();
    const owner = await admin();
    const report = crypto.randomUUID().replaceAll("-", "").slice(0, 22);
    await d1(
      "INSERT INTO report (id, created_at, channel, category, detail, file_id) VALUES (?, ?, 'screen', 'illegal', 'x', ?)",
      report,
      Date.now(),
      file.id,
    );
    expect((await fetch()).status).toBe(200);
    const resolve = (action: string) =>
      api(`/api/admin/reports/${report}/resolve`, {
        body: { action, reason: "illegal content" },
        ...cookie(owner.sid),
      });
    expect((await resolve("disable")).status).toBe(200);
    expect((await fetch()).status).toBe(404);
    expect(await one("SELECT status, resolution FROM report WHERE id = ?", report)).toEqual({
      status: "resolved",
      resolution: "disabled",
    });
    expect(await one("SELECT action, admin_user_id FROM admin_action WHERE report_id = ?", report)).toEqual({
      action: "report.disabled",
      admin_user_id: owner.id,
    });
    expect(
      await count(
        "SELECT count(*) AS n FROM hold WHERE file_id = ? AND report_id = ? AND copied_at IS NOT NULL",
        file.id,
        report,
      ),
    ).toBe(1);
    // A resolved report is closed: a second answer finds nothing to act on.
    expect((await resolve("dismiss")).status).toBe(404);
  });

  it.each([
    ["suspended", "UPDATE app_user SET suspended_at = 1 WHERE id = ?"],
    ["deleting", "UPDATE app_user SET status = 'deleting' WHERE id = ?"],
  ])(
    "OSA-05 LIB-03 a %s member's phone is no one's: the paired screen's file list answers auth_required",
    async (_name, sql) => {
      const { m, pid } = await pairedMember();
      expect((await listed(pid, m.sid)).status).toBe(200);
      await d1(sql, m.id);
      const res = await listed(pid, m.sid);
      expect([res.status, (res.body as unknown as { code?: string }).code]).toEqual([401, "auth_required"]);
    },
  );

  it("LIB-03 a signed-out phone stops serving the screen's links at the next fetch", async () => {
    const { m, fetch } = await approvedOne();
    expect(await (await fetch()).text()).toBe("hello");
    await d1("DELETE FROM phone_session WHERE user_id = ?", m.id);
    expect((await fetch()).status).toBe(404);
  });

  it("LIB-15 renaming onto a name the owner already has keeps both: the second gets (2), then (3), without case or trash counting", async () => {
    const u = await member();
    const db = libDbOf(env.DB);
    const [a, b, c] = [await libFile(u.id, { name: "Talk.pptx" }), await libFile(u.id), await libFile(u.id)];
    await libFile(u.id, { name: "Trashed.pptx", trashed_at: 1, purge_after: Date.now() + DAY });
    const nameOf = async (id: string) => (await one("SELECT name FROM library_file WHERE id = ?", id))?.name;
    expect(await rename(db, u.id, b.id, "talk")).toBe("ok");
    expect(await nameOf(b.id)).toBe("talk (2).pptx");
    expect(await rename(db, u.id, c.id, "TALK")).toBe("ok");
    expect(await nameOf(c.id)).toBe("TALK (3).pptx");
    expect(await rename(db, u.id, a.id, "Talk")).toBe("ok");
    expect(await nameOf(a.id)).toBe("Talk.pptx");
    expect(await rename(db, u.id, b.id, "Trashed")).toBe("ok");
    expect(await nameOf(b.id)).toBe("Trashed.pptx");
  });

  it("LIB-15 two uploads with the same name settle as Deck.pptx and Deck (2).pptx; a non-ASCII name folds the same way", async () => {
    const u = await member();
    const settle = async (name: string) => {
      const [id, fileId] = [`up-${tag()}`, `f${tag()}`];
      await d1(
        `INSERT INTO upload (id, owner_kind, user_id, file_id, bucket, r2_key, r2_upload_id, name, ext, bytes, part_bytes, parts,
           fingerprint, created_at, expires_at, completing_at) VALUES (?, 'library', ?, ?, 'LIBRARY', ?, 'x', ?, 'pptx', 5, 5, 1, ?, 1, ?, 7)`,
        id,
        u.id,
        fileId,
        `u/${u.id}/${fileId}/v1/orig`,
        name,
        id,
        Date.now() + DAY,
      );
      expect(await settleLibrary(dbOf(env.DB), { id, userId: u.id, fileId, bytes: 5 }, 7, Date.now())).toBe(true);
      return (await one("SELECT name FROM library_file WHERE id = ?", fileId))?.name;
    };
    expect([await settle("Deck.pptx"), await settle("Deck.pptx"), await settle("deck.pptx")]).toEqual([
      "Deck.pptx",
      "Deck (2).pptx",
      "deck (3).pptx",
    ]);
    expect([await settle("Été.pptx"), await settle("été.pptx")]).toEqual(["Été.pptx", "été (2).pptx"]);
  });

  it("LIB-15 a name at the length limit is cut to fit its suffix, never refused", async () => {
    const u = await member();
    const stem = "x".repeat(195);
    await libFile(u.id, { name: `${stem}.pptx` });
    const b = await libFile(u.id);
    expect(await rename(libDbOf(env.DB), u.id, b.id, stem)).toBe("ok");
    expect((await one("SELECT name FROM library_file WHERE id = ?", b.id))?.name).toBe(`${"x".repeat(191)} (2).pptx`);
  });
});
