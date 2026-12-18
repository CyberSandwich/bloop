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
import { holdFiles, holdKey, settleHolds } from "../src/worker/library/hold.ts";
import { LATE_WRITE_WINDOW_MS, purgeDueFiles } from "../src/worker/library/purge.ts";
import { runLibraryRetention } from "../src/worker/library/retention.ts";
import { fileRow, libDbOf, makeDue, rename, restore, trash } from "../src/worker/library/store.ts";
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
const FAREWELL = "Your bloop Account Was Deleted";
const WARNING = /^Your bloop Account Will Be Deleted on /;

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const tag = () => crypto.randomUUID().replaceAll("-", "").slice(0, 12);
const keysUnder = async (bucket: R2Bucket, prefix: string) =>
  (await bucket.list({ prefix })).objects.map((o) => o.key).sort();
const one = async (sql: string, ...binds: unknown[]) => (await d1(sql, ...binds))[0];
const count = async (sql: string, ...binds: unknown[]) => Number((await one(sql, ...binds))?.n);
/** The signed-in phone's own same-origin call, as the account routes require. */
const mine = (sid: string, o: { method?: string; vars?: Record<string, string> } = {}) =>
  Object.assign({ body: {}, headers: { Cookie: `__Host-bloop_sid=${sid}`, "Sec-Fetch-Site": "same-origin" } }, o);
const config = (over: Record<string, string> = {}) => {
  const r = configFor({ ...env, ...over });
  if (!r.ok) throw new Error(r.problems.join());
  return r.config;
};
const subjects = (to: string) => readDevMailbox(to).map((m) => m.subject);

/** A ready library file of `userId` whose CRC is that of the default content, "hello"; `prefix` holds all its keys. */
async function libFile(userId: string, over: Record<string, string | number | null> = {}, content = "hello") {
  const f = await libraryFile(userId, { crc32: 907_060_870, ...over }, content);
  return { ...f, prefix: `u/${userId}/${f.id}/` };
}

const noop = async () => {};
const quiet = { cancelConversion: noop, endScreens: noop, closeSessions: noop, eraseObject: noop, farewell: noop };
const purgeDeps = (now = NOW, over: Partial<AccountPurgeDeps> = {}): AccountPurgeDeps =>
  Object.assign({ ...quiet, exporting: async () => false, abortUploads: async () => false, now: () => now }, over);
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
  type Drop = Awaited<ReturnType<typeof drop>>;
  const closed = async (key: string) =>
    (await one("SELECT deleted_at FROM guest_item WHERE r2_key = ?", key))?.deleted_at !== null;

  const ok = async (res: Promise<{ status: number }>) => (await res).status === 200;
  const alarmAfter = (d: Drop, ms: number) => {
    later(ms);
    return runDurableObjectAlarm(screenObject(d.scr.ref));
  };
  const ends: [string, boolean, (d: Drop) => Promise<boolean>][] = [
    ["screen End", true, (d) => ok(api("/api/screen/end", { body: {}, auth: d.scr.sid }))],
    ["phone Cancel", false, (d) => ok(api("/api/cancel", { body: {}, auth: d.pid }))],
    ["Start Over", false, (d) => ok(api("/api/screen/restart", { body: {}, auth: d.scr.sid }))],
    ["an offer nobody clicks expires", false, (d) => alarmAfter(d, 10 * MINUTE)],
    ["the session limit ends an opened drop", true, (d) => alarmAfter(d, 3 * HOUR)],
  ];
  it.each(ends)(
    "DROP-07 after %s the object is gone from R2, the row is closed and audited guest.deleted",
    async (_n, open, end) => {
      const d = await drop(open);
      expect(await end(d)).toBe(true);
      expect([await env.GUEST_FILES.head(d.key), await closed(d.key)]).toEqual([null, true]);
      const audited = "SELECT count(*) AS n FROM audit_event WHERE type = 'guest.deleted' AND session_id = ?";
      expect(await count(audited, d.sessionId)).toBe(1);
      d.sock.close();
    },
  );

  it("CONV-12 a guest session end cancels its conversion before it deletes, deletes the converted outputs under the file's key and nothing of another file", async () => {
    const guest = new R2GuestDrop(bucketOf(env.GUEST_FILES), dbOf(env.DB), 1e9);
    const sessionId = `s-${tag()}`;
    const r = await guest.reserve(sessionId, 10, "a.pptx", "pptx");
    if (!r.ok) throw new Error("reserve");
    const [twin, other] = [`${r.r2Key}x`, `g/other-${tag()}/d/t.webp`];
    for (const k of [
      r.r2Key,
      `${r.r2Key}/d/s/1920.pack`,
      `${r.r2Key}/d/deck.pptx`,
      `${r.r2Key}/n/notes.json`,
      twin,
      other,
    ])
      await env.GUEST_FILES.put(k, "x");
    const order: string[] = [];
    const purge = async (s: string | null, ref: string | null) => {
      order.push("purge");
      return guest.purge(s, ref);
    };
    const deps = {
      drop: { purge, itemIds: (s: string) => guest.itemIds(s) },
      audit: { record: async () => {} },
      now: () => 5,
      cancelConversion: async (id: string) => void order.push(`cancel ${id}`),
    };
    await purgeGuest(deps, { sessionId, file: { source: "guest", ref: r.r2Key, name: "a.pptx", type: "pptx" } });
    expect(order).toEqual([`cancel ${sessionId}`, "purge"]);
    expect((await keysUnder(env.GUEST_FILES, r.r2Key)).filter((k) => k !== twin)).toEqual([]);
    expect([await env.GUEST_FILES.head(twin), await env.GUEST_FILES.head(other)]).not.toContain(null);
  });

  // Break: a guest conversion's restart context (IP hash, owner's account id) stays on its derived row after the session
  // ends, or after a file closed some other way.
  it("RES-03 a guest session end and the daily job null a guest conversion's IP hash and account id", async () => {
    const guest = new R2GuestDrop(bucketOf(env.GUEST_FILES), dbOf(env.DB), 1e9);
    const sessionId = `s-${tag()}`;
    const key = `g/item-${tag()}`;
    const itemId = `item-${tag()}`;
    await d1(
      "INSERT INTO guest_item (id, session_id, r2_key, bytes, type, sha256, name, created_at) VALUES (?, ?, ?, 1, 'pptx', 'h', 'a.pptx', 1)",
      itemId,
      sessionId,
      key,
    );
    const orphan = `orphan-${tag()}`;
    for (const id of [itemId, orphan]) {
      await d1(
        `INSERT INTO derived (file_id, version, owner_kind, status, attempts, created_at, updated_at, guest_screen, guest_scope, guest_user)
         VALUES (?, 1, 'guest', 'skipped', 0, 1, 1, 'screen', 'ip-hash', 'user-id')`,
        id,
      );
    }
    const left = (id: string) => one("SELECT guest_screen, guest_scope, guest_user FROM derived WHERE file_id = ?", id);
    await guest.purge(sessionId, null);
    expect(await left(itemId)).toEqual({ guest_screen: null, guest_scope: null, guest_user: null });
    expect((await left(orphan))?.guest_scope).toBe("ip-hash");
    await runRetention(env, config(), NOW);
    expect(await left(orphan)).toEqual({ guest_screen: null, guest_scope: null, guest_user: null });
  });

  it("DROP-07 the hourly sweep keeps an object inside its window, then deletes it past the window and closes its row", async () => {
    const key = `g/sweep-${tag()}`;
    await env.GUEST_FILES.put(key, "x");
    await d1(
      "INSERT INTO guest_file (session_id, r2_key, bytes, type, sha256, name, created_at) VALUES (?, ?, 1, 'pdf', 'h', 'n', ?)",
      ...[`sw-${tag()}`, key, Date.now()],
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
    const object = screenObject(scr.ref);
    const dump = () => runInDurableObject(object, (_, state) => JSON.stringify([...state.storage.kv.list()]));
    const token = url.split("/f/")[1]?.split("/")[0] as string;
    const kept = await dump();
    for (const secret of [token, scr.sid, pid, DEMO_ITEMS.deck.id, "ms-powerpoint"])
      expect(kept, secret).not.toContain(secret);
    // The 10 minutes run from the last socket: the object notices the close, then the alarm deletes everything.
    screenSock.close();
    const sockets = () =>
      runInDurableObject(object, (_, state) => state.storage.kv.get<{ sockets: number }>("machine")?.sockets);
    await vi.waitFor(async () => expect(await sockets()).toBe(0), { timeout: 5000, interval: 5 });
    later(11 * MINUTE);
    const emptied = async () => {
      await runDurableObjectAlarm(object);
      expect(await dump()).toBe("[]");
    };
    await vi.waitFor(emptied, { timeout: 5000, interval: 5 });
  });
});

describe("retention", () => {
  const seed = async (id: string, age: number, mode: "live" | "demo" = "live") => {
    const at = NOW - age * DAY;
    await d1(
      "INSERT INTO session (id, screen_ref, mode, kind, claimed_at, ended_at) VALUES (?, 'r', ?, 'owner', ?, ?)",
      ...[id, mode, at, at + 1000],
    );
    await d1("INSERT INTO audit_event (session_id, at, actor, type) VALUES (?, ?, 'phone', 'claimed')", id, at);
    await d1(
      "INSERT INTO guest_file (session_id, r2_key, bytes, type, sha256, name, created_at, deleted_at) VALUES (?, ?, 1, 'pdf', 'h', 'n', ?, ?)",
      ...[id, `k-${id}`, at, at + 1000],
    );
  };
  const sessions = async (ids: string[]) =>
    (
      await d1("SELECT id FROM session WHERE id IN (SELECT value FROM json_each(?)) ORDER BY id", JSON.stringify(ids))
    ).map((r) => r.id);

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
      ...[`old-${t}`, host.id, NOW - 1, `new-${t}`, host.id, NOW + DAY],
    );
    await d1("UPDATE app_user SET last_seen_at = ? WHERE id = ?", NOW, host.id);
    const first = await runRetention(env, config(), NOW);
    expect(await sessions(Object.values(ids))).toEqual([ids.auditOk, ids.demoOk].sort());
    // Guest rows go 30 days after their deletion: both 179 and 181 day seeds are past it.
    const guestRows = "SELECT count(*) AS n FROM guest_file WHERE session_id IN (?, ?)";
    expect(await count(guestRows, ids.auditOld, ids.auditOk)).toBe(0);
    expect(await count("SELECT count(*) AS n FROM guest_pass WHERE id_hash IN (?, ?)", `old-${t}`, `new-${t}`)).toBe(1);
    expect(first.guestPasses).toBeGreaterThanOrEqual(1);
    const again = await runRetention(env, config(), NOW);
    expect([again.auditRows, again.guestPasses, again.guestFileRows]).toEqual([0, 0, 0]);
  });

  // biome-ignore format: one record kind per line
  it.each([
    ["report", "id", "INSERT INTO report (id, created_at, channel, category, detail, status, resolved_at) VALUES (?1, 0, 'site', 'other', 'x', 'resolved', ?2)", 365],
    ["report", "id", "INSERT INTO report (id, created_at, channel, category, detail, nca_ref) VALUES (?1, ?2, 'site', 'other', 'x', 'N')", 1826],
    ["admin_action", "reason", "INSERT INTO admin_action (reason, at, action, target_kind, target_id) VALUES (?1, ?2, 'a', 'user', 'u')", 730],
    ["invite", "id", "INSERT INTO invite (id, token_hash, email_norm, email, created_at, expires_at, accepted_at) VALUES (?1, ?1, ?1, ?1, 0, 0, ?2)", 90],
    ["email_code", "id", "INSERT INTO email_code (id, email_norm, purpose, code_mac, created_at, expires_at) VALUES (?1, 'c@example.test', 'signin', 'm', 0, ?2)", 1],
    ["waitlist", "id", "INSERT INTO waitlist (id, email_norm, email, created_at, invited_at) VALUES (?1, ?1, ?1, 0, ?2)", 90],
    ["webhook_event", "id", "INSERT INTO webhook_event (id, at) VALUES (?1, ?2)", 3],
  ])("DATA-02 %s: a record is deleted once its stated period has passed, and kept inside it (%#)", async (table, key, insert, days) => {
    const [past, inside] = [`p-${tag()}`, `i-${tag()}`];
    await d1(insert, past, NOW - (days + 1) * DAY);
    await d1(insert, inside, NOW - (days - 1) * DAY);
    await runRetention(env, config(), NOW);
    expect(await d1(`SELECT ${key} AS k FROM ${table} WHERE ${key} IN (?, ?)`, past, inside)).toEqual([{ k: inside }]);
  });

  it("DATA-02 a report held for the NCA loses its text and reporter after a year and keeps its row and reference; an open report is kept however old", async () => {
    const [past, inside, open] = [`p-${tag()}`, `i-${tag()}`, `o-${tag()}`];
    const insert =
      "INSERT INTO report (id, created_at, channel, category, detail, reporter_email, nca_ref) VALUES (?1, ?2, 'site', 'other', 'words', 'r@example.test', 'N')";
    await d1(insert, past, NOW - 366 * DAY);
    await d1(insert, inside, NOW - 364 * DAY);
    const openReport =
      "INSERT INTO report (id, created_at, channel, category, detail) VALUES (?, 0, 'site', 'other', 'x')";
    await d1(openReport, open);
    await runRetention(env, config(), NOW);
    const query = "SELECT id, detail, reporter_email, nca_ref FROM report WHERE id IN (?, ?, ?) ORDER BY id";
    // The id prefixes sort i, o, p.
    expect(await d1(query, past, inside, open)).toEqual([
      { id: inside, detail: "words", reporter_email: "r@example.test", nca_ref: "N" },
      { id: open, detail: "x", reporter_email: null, nca_ref: null },
      { id: past, detail: "", reporter_email: null, nca_ref: "N" },
    ]);
  });

  it("DATA-02 the NCA clocks run from the filing: an old report filed recently keeps its text, and writing nca_ref stamps the filing time", async () => {
    const [recent, stale, stamped] = [`r-${tag()}`, `s-${tag()}`, `t-${tag()}`];
    const insert =
      "INSERT INTO report (id, created_at, channel, category, detail, reporter_email, nca_ref, nca_filed_at) VALUES (?1, ?2, 'site', 'other', 'words', 'r@example.test', 'N', ?3)";
    await d1(insert, recent, NOW - 3000 * DAY, NOW - 10 * DAY);
    await d1(insert, stale, NOW - 3000 * DAY, NOW - 1827 * DAY);
    await d1(
      "INSERT INTO report (id, created_at, channel, category, detail) VALUES (?, 0, 'site', 'other', 'x')",
      stamped,
    );
    const before = Date.now();
    await d1("UPDATE report SET nca_ref = 'N' WHERE id = ?", stamped);
    const filedAt = Number((await d1("SELECT nca_filed_at FROM report WHERE id = ?", stamped))[0]?.nca_filed_at);
    expect(filedAt).toBeGreaterThanOrEqual(before - 1000);
    expect(filedAt).toBeLessThanOrEqual(Date.now() + 1000);
    await runRetention(env, config(), NOW);
    expect(await d1("SELECT id, detail FROM report WHERE id IN (?, ?)", recent, stale)).toEqual([
      { id: recent, detail: "words" },
    ]);
  });

  it("DATA-02 the periods come from config vars: set one low and see it applied; metrics roll up after 90 days", async () => {
    const t = tag();
    await seed(`old-${t}`, 40);
    await seed(`new-${t}`, 5);
    const metric = "INSERT INTO metric_event (at, mode, kind, name, ms) VALUES (?, 'live', 'owner', ?, ?)";
    await d1(metric, NOW - 40 * DAY, `m-${t}`, 1);
    await d1(metric, NOW - 5 * DAY, `m-${t}`, 2);
    await runRetention(env, config({ AUDIT_RETENTION_DAYS: "30", METRICS_RETENTION_DAYS: "3" }), NOW);
    expect(await sessions([`old-${t}`, `new-${t}`])).toEqual([`new-${t}`]);
    expect(await count("SELECT count(*) AS n FROM metric_event WHERE name = ?", `m-${t}`)).toBe(0);
  });

  it("DATA-02 the 0 * * * * and 30 3 * * * triggers run their jobs through scheduled", async () => {
    const run = (cron: string) => worker.scheduled(createScheduledController({ cron, scheduledTime: Date.now() }), env);
    const host = await member();
    const pass = `p-${tag()}`;
    const expired = "INSERT INTO guest_pass (id_hash, host_user_id, expires_at) VALUES (?, ?, ?)";
    await d1(expired, pass, host.id, Date.now() - 1);
    const due = await libFile(host.id, { trashed_at: 1, purge_after: Date.now() - 1 });
    await run("30 3 * * *");
    expect(await count("SELECT count(*) AS n FROM guest_pass WHERE id_hash = ?", pass)).toBe(0);
    await run("0 * * * *");
    expect((await one("SELECT status FROM library_file WHERE id = ?", due.id))?.status).toBe("purged");
    expect(await keysUnder(env.LIBRARY, due.prefix)).toEqual([]);
  });
});

describe("audit and erasure", () => {
  const ctx = (userId: string | null) =>
    ({ screenRef: "ref1", roomId: null, mode: "live", kind: "owner", userId }) as SessionContext;
  const ev = (sessionId: string, type: AuditEvent["type"], at: number, over: Partial<AuditEvent> = {}) =>
    ({ sessionId, at, actor: "phone", type, detail: {}, ...over }) as AuditEvent;
  const log = () => new D1AuditLog(dbOf(env.DB));
  async function fullSession(id: string, userId: string | null) {
    const base = { sessionId: id, session: ctx(userId) };
    await log().record(ev(id, "claimed", NOW, base));
    await log().record(ev(id, "approved", NOW + 1000, { ...base, detail: { fileName: "Plan.pptx", source: "graph" } }));
    await log().record(ev(id, "ended", NOW + 3000, { ...base, detail: { reason: "phone" } }));
  }
  const detailOf = async (sessionId: string) =>
    (await one("SELECT detail FROM audit_event WHERE session_id = ? AND type = 'approved'", sessionId))?.detail;

  it("DATA-04 erasure clears user id and file name, leaves other users; audit detail keys outside the allowed set are dropped", async () => {
    const [a, b] = [await member(), await member()];
    const [sa, sb] = [`sa-${tag()}`, `sb-${tag()}`];
    await fullSession(sa, a.id);
    await fullSession(sb, b.id);
    await log().record(ev(userScope(a.id), "grant.created", NOW));
    expect(await log().anonymizeUser(a.id)).toBeGreaterThanOrEqual(1);
    const erased = { user_id: null, file_name: null, approved_at: NOW + 1000 };
    expect(await one("SELECT user_id, file_name, approved_at FROM session WHERE id = ?", sa)).toEqual(erased);
    expect(await detailOf(sa)).toBe('{"source":"graph"}');
    expect((await one("SELECT file_name FROM session WHERE id = ?", sb))?.file_name).toBe("Plan.pptx");
    expect(await log().forUser(a.id, 10)).toEqual([]);
    expect(await count("SELECT count(*) AS n FROM audit_event WHERE session_id = ?", userScope(a.id))).toBe(0);
    expect(await log().anonymizeUser(a.id)).toBe(0);
    // Detail keys outside the allowed set never reach the write.
    const id = `s-${tag()}`;
    const detail = { fileName: "a.pptx", token: "SECRET-TOKEN", ip: "203.0.113.9" } as AuditEvent["detail"];
    await log().record(ev(id, "approved", NOW, { session: ctx(null), detail }));
    expect(JSON.parse(String(await detailOf(id)))).toEqual({ fileName: "a.pptx" });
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
    for (const who of [u, other])
      await d1("INSERT INTO account_pref (user_id, prefs, updated_at) VALUES (?, '{}', 0)", who.id);
    await env.LIBRARY.put(`h/keep-${u.id}`, "hold");
    // A link in a folder, with a stored picture: the rows go by cascade and the picture with the prefix (LINK-04).
    await d1(
      "INSERT INTO library_folder (id, user_id, name, created_at, updated_at) VALUES (?, ?, 'Reading', 1, 1)",
      `fo-${u.id}`,
      u.id,
    );
    await d1(
      "INSERT INTO library_link (id, user_id, folder_id, url, name, pic_key, created_at, updated_at) VALUES (?, ?, ?, 'https://site.example/', 'Site', ?, 1, 1)",
      `li-${u.id}`,
      u.id,
      `fo-${u.id}`,
      `u/${u.id}/l/li-${u.id}/pic.png`,
    );
    await env.LIBRARY.put(`u/${u.id}/l/li-${u.id}/pic.png`, "png");
    const calls: string[] = [];
    const deps = purgeDeps(NOW, {
      endScreens: async (id) => void calls.push(`screens:${id}`),
      eraseObject: async (id) => void calls.push(`erase:${id}`),
    });
    expect(await purgeUser(env, u.id, budget(), deps)).toBe("purged");
    expect(await keysUnder(env.LIBRARY, `u/${u.id}/`)).toEqual([]);
    expect(await count("SELECT count(*) AS n FROM library_link WHERE user_id = ?", u.id)).toBe(0);
    expect(await keysUnder(env.LIBRARY, keep.prefix)).toEqual([keep.key]);
    expect(await env.LIBRARY.head(`h/keep-${u.id}`)).not.toBeNull();
    expect(await count("SELECT count(*) AS n FROM app_user WHERE id = ?", u.id)).toBe(0);
    expect(await count("SELECT count(*) AS n FROM library_file WHERE id = ?", f.id)).toBe(0);
    expect(await count("SELECT count(*) AS n FROM account_pref WHERE user_id = ?", u.id)).toBe(0);
    expect(await count("SELECT count(*) AS n FROM account_pref WHERE user_id = ?", other.id)).toBe(1);
    expect(calls).toEqual([`screens:${u.id}`, `erase:${u.id}`]);
    const stone = await env.LIBRARY.get(`purged/${u.id}`);
    expect(await stone?.json()).toEqual({ purgedAt: NOW, resweepAfter: NOW + LATE_WRITE_WINDOW_MS });
  });

  it("DATA-05 purgeUser removes the member's file names and user link from the session records, leaves another member's, and a second run changes nothing", async () => {
    const [u, other] = [await member(), await member()];
    await dueUser(u.id, `, email_norm = '${u.id}@x.test'`);
    const [su, so] = [`su-${tag()}`, `so-${tag()}`];
    const record = async (sessionId: string, userId: string) => {
      await d1(
        "INSERT INTO session (id, screen_ref, mode, kind, user_id, claimed_at, file_name) VALUES (?, 'r', 'live', 'owner', ?, ?, 'Plan.pptx')",
        sessionId,
        userId,
        NOW,
      );
      await d1(
        'INSERT INTO audit_event (session_id, at, actor, type, detail) VALUES (?, ?, \'phone\', \'approved\', \'{"fileName":"Plan.pptx","source":"library"}\')',
        sessionId,
        NOW,
      );
    };
    await record(su, u.id);
    await record(so, other.id);
    const deps = purgeDeps(NOW, {});
    expect(await purgeUser(env, u.id, budget(), deps)).toBe("purged");
    expect(await one("SELECT user_id, file_name FROM session WHERE id = ?", su)).toEqual({
      user_id: null,
      file_name: null,
    });
    const detail = "SELECT detail FROM audit_event WHERE session_id = ?";
    expect((await one(detail, su))?.detail).toBe('{"source":"library"}');
    expect((await one("SELECT file_name FROM session WHERE id = ?", so))?.file_name).toBe("Plan.pptx");
    expect((await one(detail, so))?.detail).toContain("Plan.pptx");
    expect(await purgeUser(env, u.id, budget(), deps)).toBe("skipped");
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

  it("LIB-09 trash past TRASH_DAYS is purged, inside it kept, other owners untouched", async () => {
    const [u, bystander] = [await member(), await member()];
    const due = await libFile(u.id, { trashed_at: NOW - 10, purge_after: NOW - 1 });
    const notYet = await libFile(u.id, { trashed_at: NOW, purge_after: NOW + 1000 });
    const live = await libFile(bystander.id);
    await purgeDueFiles(env, { userId: u.id, budget: budget() }, purgeDeps());
    expect(await keysUnder(env.LIBRARY, due.prefix)).toEqual([]);
    expect(await fileRow(dbOf(env.DB), u.id, notYet.id)).not.toBeNull();
    expect(await env.LIBRARY.head(live.key)).not.toBeNull();
    await purgeDueFiles(env, { userId: u.id, budget: budget() }, purgeDeps(NOW + LATE_WRITE_WINDOW_MS + 1));
    expect(await fileRow(dbOf(env.DB), u.id, due.id)).toBeNull();
  });

  it("META-01 what a conversion read from a file (camera, moment taken) goes with its row in both purges, and no other owner's does", async () => {
    const [u, bystander] = [await member(), await member()];
    const meta = (camera: string) => JSON.stringify({ w: 4032, h: 3024, camera, taken: "2026-11-24T14:41:05" });
    const withMeta = async (userId: string, camera: string, over: Record<string, string | number | null> = {}) => {
      const f = await libFile(userId, over);
      await d1(
        `INSERT INTO derived (file_id, version, owner_kind, status, meta, attempts, created_at, updated_at)
         VALUES (?, 1, 'library', 'done', ?, 0, 1, 1)`,
        f.id,
        meta(camera),
      );
      return f;
    };
    const cameras = (name: string) => count("SELECT count(*) AS n FROM derived WHERE meta LIKE ?", `%${name}%`);
    const trashed = await withMeta(u.id, `Camera Trash ${tag()}`, { trashed_at: NOW - 10, purge_after: NOW - 1 });
    await withMeta(bystander.id, "Camera Bystander");
    await purgeDueFiles(env, { userId: u.id, budget: budget() }, purgeDeps());
    await purgeDueFiles(env, { userId: u.id, budget: budget() }, purgeDeps(NOW + LATE_WRITE_WINDOW_MS + 1));
    expect(await count("SELECT count(*) AS n FROM derived WHERE file_id = ?", trashed.id)).toBe(0);
    const kept = await withMeta(u.id, "Camera Account");
    await dueUser(u.id, `, email_norm = '${u.id}@x.test'`);
    expect(await cameras("Camera Account")).toBe(1);
    expect(await purgeUser(env, u.id, budget(), purgeDeps())).toBe("purged");
    expect(await count("SELECT count(*) AS n FROM derived WHERE file_id = ?", kept.id)).toBe(0);
    expect(await cameras("Camera Account")).toBe(0);
    expect(await cameras("Camera Bystander")).toBe(1);
  });

  describe("the notices around a deletion", () => {
    it("LIB-09 an inactive member is mailed the warning before the deletion clock starts, and with mail off nobody is marked", async () => {
      clearDevMailbox();
      const stale = await member(undefined, { last_seen_at: 1 });
      // A warning that was not sent waits a day, so the run with mail on is a day later.
      const run = async (vars: Record<string, string>, at = Date.now()) => {
        const over = { ...env, ...vars } as typeof env;
        const deps = await retentionDepsFor(over, config());
        return runLibraryRetention(over, config().account, { ...deps, now: () => at }, { daily: true });
      };
      const marked = async () =>
        (await one("SELECT inactive_warned_at AS at FROM app_user WHERE id = ?", stale.id))?.at;
      await run({ SWITCH_EMAIL: "off" });
      expect([await marked(), subjects(stale.email)]).toEqual([null, []]);
      await run({}, Date.now() + 86_400_000);
      expect(await marked()).not.toBeNull();
      expect(subjects(stale.email)).toEqual([expect.stringMatching(WARNING)]);
    });

    it("LIB-09 an address the warning cannot reach backs off a day, doubling to a month, and is warned once the mail goes", async () => {
      const stale = await member(undefined, { last_seen_at: 1 });
      const base = await retentionDepsFor(env, config());
      const sent: number[] = [];
      let accept = false;
      const run = (at: number) =>
        runLibraryRetention(
          env,
          config().account,
          {
            ...base,
            now: () => at,
            warn: async (user) => {
              if (user.id === stale.id) sent.push(at);
              return accept;
            },
          },
          { daily: true },
        );
      const DAY = 86_400_000;
      await run(NOW);
      await run(NOW + DAY / 2);
      expect(sent).toEqual([NOW]);
      // The day before each retry is due and the day itself: a run every day of the 200 takes seconds and proves no more.
      for (const due of [1, 3, 7, 15, 31, 61, 91, 121, 151, 181])
        for (const day of [due - 1, due]) await run(NOW + day * DAY);
      expect(sent.map((at) => (at - NOW) / DAY)).toEqual([0, 1, 3, 7, 15, 31, 61, 91, 121, 151, 181]);
      accept = true;
      await run(NOW + 211 * DAY);
      expect((await one("SELECT inactive_warned_at AS at FROM app_user WHERE id = ?", stale.id))?.at).not.toBeNull();
    });

    it("DATA-05 LIB-08 DELETE /api/me needs a fresh proof, marks the member deleting and ends the other sessions; a restore keeps the data, and the purge after the grace removes it and mails the farewell", async () => {
      clearDevMailbox();
      const m = await member();
      const f = await libFile(m.id);
      const stale = await session(m.id, null);
      const vars = { CODE_PEPPER: "p".repeat(40) };
      const status = async () => (await one("SELECT status FROM app_user WHERE id = ?", m.id))?.status;
      expect((await api("/api/me", mine(stale, { method: "DELETE", vars }))).status).toBe(401);
      expect(await status()).toBe("active");
      expect((await api("/api/me", mine(m.sid, { method: "DELETE", vars }))).status).toBe(200);
      expect(await status()).toBe("deleting");
      expect(await count("SELECT count(*) AS n FROM phone_session WHERE user_id = ?", m.id)).toBe(1);
      expect(subjects(m.email)).toEqual([expect.stringMatching(WARNING)]);

      expect((await api("/api/me/restore", mine(m.sid, { vars }))).status).toBe(200);
      expect(await status()).toBe("active");
      expect(await fileRow(dbOf(env.DB), m.id, f.id)).not.toBeNull();
      expect(await env.LIBRARY.head(f.key)).not.toBeNull();

      expect((await api("/api/me", mine(m.sid, { method: "DELETE", vars }))).status).toBe(200);
      await d1("UPDATE app_user SET delete_after = ? WHERE id = ?", Date.now() - 1, m.id);
      expect(await purgeUser(env, m.id, budget(), await retentionDepsFor(env, config()))).toBe("purged");
      expect(await count("SELECT count(*) AS n FROM app_user WHERE id = ?", m.id)).toBe(0);
      expect(await keysUnder(env.LIBRARY, `u/${m.id}/`)).toEqual([]);
      expect(subjects(m.email)).toContain(FAREWELL);
    });

    it("LIB-08 two purges of one account at once mail the farewell once", async () => {
      clearDevMailbox();
      const m = await member();
      await d1("UPDATE app_user SET status = 'purging' WHERE id = ?", m.id);
      const deps = await retentionDepsFor(env, config());
      await Promise.all([purgeUser(env, m.id, budget(), deps), purgeUser(env, m.id, budget(), deps)]);
      expect(subjects(m.email).filter((s) => s === FAREWELL)).toHaveLength(1);
    });
  });

  it("LIB-03 a disabled file is refused at fetch time with file_disabled, a trashed one is not_found, and a signed-out session cannot mint", async () => {
    const m = await member();
    const disabled = await libFile(m.id, { disabled_at: 1 });
    const trashed = await libFile(m.id, { trashed_at: 1, purge_after: Date.now() + DAY });
    const mint = (id: string, sid?: string) =>
      api<{ code: string }>(`/api/library/${id}/preview`, { body: { asset: "bundle" }, ...(sid ? cookie(sid) : {}) });
    expect((await mint(disabled.id, m.sid)).body.code).toBe("file_disabled");
    expect((await mint(trashed.id, m.sid)).status).toBe(404);
    expect((await mint(disabled.id)).status).toBe(401);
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
      ...[pending, u.id, `h/${pending}`, NOW + 1000],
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

  it("OSA-02 a hold whose copy keeps failing backs off so a newer pending hold is settled, and is left alone after eight tries", async () => {
    const u = await member();
    const [bad, good] = [await libFile(u.id, {}, "source"), await libFile(u.id, {}, "source")];
    const insert = (id: string, fileId: string, created: number) =>
      d1(
        "INSERT INTO hold (id, file_id, owner_user_id, bucket, r2_key, created_at, release_after) VALUES (?, ?, ?, 'library', ?, ?, ?)",
        ...[id, fileId, u.id, `h/${id}`, created, NOW * 10],
      );
    const [badId, goodId] = [`hb-${tag()}`, `hg-${tag()}`];
    await insert(badId, bad.id, 1);
    await insert(goodId, good.id, 2);
    let puts = 0;
    const lib = {
      head: (k: string) => env.LIBRARY.head(k),
      get: (k: string) => env.LIBRARY.get(k),
      put: (k: string, v: ReadableStream) => {
        if (k !== holdKey(badId)) return env.LIBRARY.put(k, v);
        puts++;
        return Promise.reject(new Error("r2 down"));
      },
    };
    const settle = (at: number) => settleHolds({ DB: env.DB, GUEST_FILES: env.GUEST_FILES, LIBRARY: lib }, at);
    expect((await settle(NOW)).settled).toBe(1);
    expect(await env.LIBRARY.head(holdKey(goodId))).not.toBeNull();
    for (let day = 2; day <= 24; day += 2) await settle(NOW + day * 86_400_000);
    expect([puts, (await one("SELECT attempts FROM hold WHERE id = ?", badId))?.attempts]).toEqual([8, 8]);
  });

  it("LIB-12 a restore racing a purge never resurrects a trashed row, in every order, sequential or concurrent", async () => {
    const u = await member();
    const db = libDbOf(env.DB);
    const ops = {
      rename: (id: string) => rename(db, u.id, id, "Renamed"),
      trash: (id: string) => trash(db, u.id, id, NOW, 30),
      restore: (id: string) => restore(db, u.id, id, NOW),
      due: (id: string) => makeDue(db, u.id, [id], NOW),
    };
    const orders = (list: string[]): string[][] =>
      list.length < 2 ? [list] : list.flatMap((x, i) => orders(list.filter((_, j) => j !== i)).map((o) => [x, ...o]));
    for (const order of orders(Object.keys(ops))) {
      for (const concurrent of [false, true]) {
        const f = await libFile(u.id);
        const run = order.map((k) => () => ops[k as keyof typeof ops](f.id));
        if (concurrent) await Promise.all(run.map((go) => go()));
        else for (const go of run) await go();
        const row = await one("SELECT name, trashed_at, purge_after FROM library_file WHERE id = ?", f.id);
        // Every file the loop renames shares the user, so a later rename keeps its twin and takes a suffix (D20).
        expect(String(row?.name), order.join()).toMatch(new RegExp(`^(${f.id}|Renamed( \\d+)?)\\.pptx$`));
        expect(row?.trashed_at === null, order.join()).toBe(row?.purge_after === null);
      }
    }
  });

  it("LIB-07 the export zip holds every file of the user with its CRC, nothing of another user, and is byte-identical across runs", async () => {
    const get = (sid: string) =>
      exports.default.fetch(
        new Request(`http://localhost:8787/api/me/export.zip?k=key-${tag()}`, { headers: mine(sid).headers }),
      );
    // One character per byte: TextDecoder's latin1 is windows-1252 and would turn 0x86 into another code point.
    const text = (bytes: Uint8Array) => String.fromCharCode(...bytes);
    const [eve, fay] = [await member(), await member()];
    await libFile(eve.id, { name: "Lecture.pptx" });
    await libFile(eve.id, { name: "Old.pptx", trashed_at: 1, purge_after: Date.now() + DAY });
    await libFile(fay.id, { name: "Secret.pptx" });
    for (const [who, pin] of [
      [eve, "pin-of-eve"],
      [fay, "pin-of-fay"],
    ] as const)
      await d1("INSERT INTO account_pref (user_id, prefs, updated_at) VALUES (?, ?, 0)", who.id, `{"pins":["${pin}"]}`);
    const first = await get(eve.sid);
    const head = (h: string) => first.headers.get(h);
    expect([first.status, head("content-type"), head("cache-control")]).toEqual([200, "application/zip", "no-store"]);
    expect(head("etag")).toMatch(/^"[0-9a-f]{32}"$/);
    expect(head("content-disposition")).toMatch(
      /^attachment; filename="bloop-export-\d{4}-\d\d-\d\d\.zip"; filename\*=UTF-8''bloop-export-\d{4}-\d\d-\d\d\.zip$/,
    );
    const a = new Uint8Array(await first.arrayBuffer());
    expect([...a.slice(0, 4)]).toEqual([0x50, 0x4b, 0x03, 0x04]);
    // The end-of-central-directory record closes the archive and counts its four entries.
    expect(a.slice(-22, -18)).toEqual(new Uint8Array([0x50, 0x4b, 0x05, 0x06]));
    expect(new DataView(a.buffer, a.byteOffset).getUint16(a.length - 12, true)).toBe(4);
    for (const n of ["README.txt", "Files/Lecture.pptx", "Trash/Old.pptx", "data.json"])
      expect(text(a), n).toContain(n);
    expect(text(a)).not.toContain("Secret");
    expect(text(a)).toContain("pin-of-eve");
    expect(text(a)).not.toContain("pin-of-fay");
    // CRC-32 of "hello" is 0x3610a686, little-endian in the entry headers.
    expect(text(a)).toContain("\x86\xa6\x10\x36");
    // The first stream's lease (15 minutes) lapses with the clock, and the proof is renewed at the new time.
    later(16 * MINUTE);
    await d1("UPDATE phone_session SET reauth_at = ? WHERE user_id = ?", Date.now(), eve.id);
    const second = await get(eve.sid);
    expect([second.status, second.status === 200 ? "" : await second.clone().text()]).toEqual([200, ""]);
    expect(new Uint8Array(await second.arrayBuffer())).toEqual(a);
    expect(second.headers.get("etag")).toBe(head("etag"));
  });

  it("LIB-07 the export writes each live file under its folder chain, keeps the trash flat, and a hostile folder name cannot escape", async () => {
    const m = await member();
    const folder = async (name: string, parent: string | null) => {
      const id = `fo${tag()}`;
      await d1(
        "INSERT INTO library_folder (id, user_id, parent_id, name, created_at, updated_at) VALUES (?, ?, ?, ?, 1, 1)",
        ...[id, m.id, parent, name],
      );
      return id;
    };
    const teaching = await folder("Teaching", null);
    const week1 = await folder("Week 1", teaching);
    const [dots, slash] = [await folder("../x", null), await folder("a\\b", null)];
    await libFile(m.id, { name: "Slides.pptx", folder_id: week1 });
    await libFile(m.id, { name: "Slides.pptx", folder_id: slash });
    await libFile(m.id, { name: "Dots.pptx", folder_id: dots });
    await libFile(m.id, { name: "Top.pptx" });
    await libFile(m.id, { name: "Gone.pptx", folder_id: week1, trashed_at: 1, purge_after: Date.now() + DAY });
    const res = await exports.default.fetch(
      new Request(`http://localhost:8787/api/me/export.zip?k=key-${tag()}`, { headers: mine(m.sid).headers }),
    );
    const zip = String.fromCharCode(...new Uint8Array(await res.arrayBuffer()));
    for (const n of [
      "Files/Teaching/Week 1/Slides.pptx",
      "Files/a_b/Slides.pptx",
      "Files/.._x/Dots.pptx",
      "Files/Top.pptx",
      "Trash/Gone.pptx",
    ])
      expect(zip, n).toContain(n);
    expect(zip).not.toContain("../x");
    expect(zip).not.toContain("a\\b");
  });

  it("LIB-07 the export lists a user's links in data.json, live or trashed, and never another user's", async () => {
    const [m, other] = [await member(), await member()];
    const link = (user: string, url: string, trashed: number | null) =>
      d1(
        "INSERT INTO library_link (id, user_id, url, name, created_at, updated_at, trashed_at, purge_after) VALUES (?, ?, ?, 'x', 1, 1, ?, ?)",
        `l${tag()}`,
        user,
        url,
        trashed,
        trashed === null ? null : Date.now() + DAY,
      );
    await link(m.id, "https://live.example/a", null);
    await link(m.id, "https://trashed.example/b", 1);
    await link(other.id, "https://foreign.example/c", null);
    const res = await exports.default.fetch(
      new Request(`http://localhost:8787/api/me/export.zip?k=key-${tag()}`, { headers: mine(m.sid).headers }),
    );
    const zip = String.fromCharCode(...new Uint8Array(await res.arrayBuffer()));
    expect([
      zip.includes("live.example/a"),
      zip.includes("trashed.example/b"),
      zip.includes("foreign.example"),
    ]).toEqual([true, true, false]);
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
    return { m, pid, file, fetch: () => fetchOnLibrary(url) };
  }

  /** What breaks the served file, whether the converter may still locate it, and whether the phone is then no one's. */
  // biome-ignore format: one change per line
  const broken: [string, (m: { id: string }, f: { id: string }) => Promise<unknown>, boolean, boolean][] = [
    ["file trashed", (_m, f) => d1("UPDATE library_file SET trashed_at = 1 WHERE id = ?", f.id), false, false],
    ["file disabled", (_m, f) => d1("UPDATE library_file SET disabled_at = 1 WHERE id = ?", f.id), false, false],
    ["file still checking", (_m, f) => d1("UPDATE library_file SET status = 'checking' WHERE id = ?", f.id), false, false],
    ["file at a newer version", (_m, f) => d1("UPDATE library_file SET version = 2 WHERE id = ?", f.id), false, false],
    ["owner suspended", (m) => d1("UPDATE app_user SET suspended_at = 1 WHERE id = ?", m.id), false, true],
    ["owner deleting", (m) => d1("UPDATE app_user SET status = 'deleting' WHERE id = ?", m.id), false, true],
    ["owner signed out", (m) => d1("DELETE FROM phone_session WHERE user_id = ?", m.id), true, true],
  ];

  it.each(broken)(
    "LIB-03 LIB-14 OSA-05 a %s after approve: the link is not served at the next fetch, the converter's locate agrees, and an owner gone makes the phone no one's",
    async (_name, change, locatable, noOnes) => {
      const { m, pid, file, fetch } = await approvedOne();
      const converting = async () => (await locate(dbOf(env.DB), "library", file.id, 1)) !== null;
      expect([await (await fetch()).text(), await converting()]).toEqual(["hello", true]);
      await change(m, file);
      expect([(await fetch()).status, await converting()]).toEqual([404, locatable]);
      const list = await listed(pid, m.sid);
      const code = (list.body as unknown as { code?: string }).code;
      expect([list.status, code].join() === "401,auth_required").toBe(noOnes);
    },
  );

  it("OSA-01 an admin's disable of a reported file stops its approved link at the next fetch, holds the evidence and logs against the report", async () => {
    const { file, fetch } = await approvedOne();
    const owner = await admin();
    const report = crypto.randomUUID().replaceAll("-", "").slice(0, 22);
    await d1(
      "INSERT INTO report (id, created_at, channel, category, detail, file_id) VALUES (?, ?, 'screen', 'illegal', 'x', ?)",
      ...[report, Date.now(), file.id],
    );
    expect((await fetch()).status).toBe(200);
    const resolve = async (action: string) =>
      (await api(`/api/admin/reports/${report}/resolve`, { body: { action, reason: "x" }, ...cookie(owner.sid) }))
        .status;
    expect(await resolve("disable")).toBe(200);
    expect((await fetch()).status).toBe(404);
    const logged =
      "SELECT r.status, r.resolution, a.action, a.admin_user_id FROM report r JOIN admin_action a ON a.report_id = r.id WHERE r.id = ?";
    const want = { status: "resolved", resolution: "disabled", action: "report.disabled", admin_user_id: owner.id };
    expect(await d1(logged, report)).toEqual([want]);
    const holds = "SELECT count(*) AS n FROM hold WHERE file_id = ? AND report_id = ? AND copied_at IS NOT NULL";
    expect(await count(holds, file.id, report)).toBe(1);
    // A resolved report is closed: a second answer finds nothing to act on.
    expect(await resolve("dismiss")).toBe(404);
  });

  it("OSA-05 an admin's NCA filing writes nca_ref, starts the filing clock and logs the reference against the report; a second filing, a bad reference or an unknown report changes nothing", async () => {
    const owner = await admin();
    const report = crypto.randomUUID().replaceAll("-", "").slice(0, 22);
    await d1(
      "INSERT INTO report (id, created_at, channel, category, detail) VALUES (?, 0, 'site', 'other', 'x')",
      report,
    );
    const file = (id: string, reference: string) =>
      api(`/api/admin/reports/${id}/nca`, { body: { reference }, ...cookie(owner.sid) });
    expect((await file(report, "bad ref!")).status).toBe(400);
    expect((await file("A".repeat(22), "NCA-1")).status).toBe(404);
    expect((await file(report, " NCA-2026/1 ")).status).toBe(200);
    expect((await file(report, "NCA-OTHER")).status).toBe(400);
    const row = (await d1("SELECT nca_ref, nca_filed_at > 0 AS filed FROM report WHERE id = ?", report))[0];
    expect(row).toEqual({ nca_ref: "NCA-2026/1", filed: 1 });
    expect(await d1("SELECT action, admin_user_id, reason FROM admin_action WHERE report_id = ?", report)).toEqual([
      { action: "report.nca_filed", admin_user_id: owner.id, reason: "NCA reference NCA-2026/1" },
    ]);
  });

  it("LIB-15 renaming onto a name the owner already has keeps both: the second gets 2, then 3, without case or trash counting; a name at the length limit is cut to fit its suffix", async () => {
    const u = await member();
    const db = libDbOf(env.DB);
    const [a, b, c] = [await libFile(u.id, { name: "Talk.pptx" }), await libFile(u.id), await libFile(u.id)];
    await libFile(u.id, { name: "Trashed.pptx", trashed_at: 1, purge_after: Date.now() + DAY });
    const renamed = async (id: string, name: string) => {
      expect(await rename(db, u.id, id, name)).toBe("ok");
      return (await one("SELECT name FROM library_file WHERE id = ?", id))?.name;
    };
    expect(await renamed(b.id, "talk")).toBe("talk 2.pptx");
    expect(await renamed(c.id, "TALK")).toBe("TALK 3.pptx");
    expect(await renamed(a.id, "Talk")).toBe("Talk.pptx");
    expect(await renamed(b.id, "Trashed")).toBe("Trashed.pptx");
    const stem = "x".repeat(195);
    await libFile(u.id, { name: `${stem}.pptx` });
    expect(await renamed(c.id, stem)).toBe(`${"x".repeat(193)} 2.pptx`);
  });

  it("LIB-15 two uploads with the same name settle as Deck.pptx and Deck 2.pptx; a non-ASCII name folds the same way", async () => {
    const u = await member();
    const settle = async (name: string) => {
      const [id, fileId] = [`up-${tag()}`, `f${tag()}`];
      await d1(
        `INSERT INTO upload (id, owner_kind, user_id, file_id, bucket, r2_key, r2_upload_id, name, ext, bytes, part_bytes, parts,
           fingerprint, created_at, expires_at, completing_at) VALUES (?, 'library', ?, ?, 'LIBRARY', ?, 'x', ?, 'pptx', 5, 5, 1, ?, 1, ?, 7)`,
        ...[id, u.id, fileId, `u/${u.id}/${fileId}/v1/orig`, name, id, Date.now() + DAY],
      );
      expect(await settleLibrary(dbOf(env.DB), { id, userId: u.id, fileId, bytes: 5 }, 7, Date.now())).toBe(true);
      return (await one("SELECT name FROM library_file WHERE id = ?", fileId))?.name;
    };
    const names = [await settle("Deck.pptx"), await settle("Deck.pptx"), await settle("deck.pptx")];
    expect(names).toEqual(["Deck.pptx", "Deck 2.pptx", "deck 3.pptx"]);
    expect([await settle("Été.pptx"), await settle("été.pptx")]).toEqual(["Été.pptx", "été 2.pptx"]);
  });
});
