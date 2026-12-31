// Deletion: guest files gone at every end, account erasure, retention windows from config, holds and the export. Rows are
// written through env.DB and objects through the real buckets; a case makes its own users, files and sessions, so the
// shared storage of the file never matters. Time moves with fake Date plus `runDurableObjectAlarm` where a Durable Object
// decides, and as an argument where a job takes the clock. Project `worker`.
import {
  createScheduledController,
  evictDurableObject,
  runDurableObjectAlarm,
  runInDurableObject,
} from "cloudflare:test";
import { env } from "cloudflare:workers";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DEMO_ITEMS } from "../src/shared/demo-catalog.ts";
import { type AuditEvent, type SessionContext, userScope } from "../src/worker/audit.ts";
import { D1AuditLog } from "../src/worker/audit-d1.ts";
import { dbOf } from "../src/worker/auth/db.ts";
import { clearDevMailbox, readDevMailbox } from "../src/worker/auth/email.ts";
import { configFor } from "../src/worker/config.ts";
import { convertDepsFor } from "../src/worker/convert/deps.ts";
import { locate } from "../src/worker/convert/keys.ts";
import { startConversion } from "../src/worker/convert/start.ts";
import { type EffectDeps, runEffects } from "../src/worker/do/effects.ts";
import worker from "../src/worker/index.ts";
import {
  type AccountPurgeDeps,
  purgeUser,
  resweepTombstones,
  sweepOrphans,
} from "../src/worker/library/account-purge.ts";
import { holdFiles, releaseHolds, settleHolds } from "../src/worker/library/hold.ts";
import { LATE_WRITE_WINDOW_MS, purgeDueFiles } from "../src/worker/library/purge.ts";
import { guardState, mayDelete, tickGuard } from "../src/worker/library/restore-guard.ts";
import { runLibraryRetention } from "../src/worker/library/retention.ts";
import { fileRow, libDbOf, makeDue, rename, restoreStatement, trashStatement } from "../src/worker/library/store.ts";
import { retentionDepsFor } from "../src/worker/library/wiring.ts";
import { forgetOldScreens } from "../src/worker/live-screens.ts";
import type { Effect, Machine } from "../src/worker/machine.ts";
import { runRetention } from "../src/worker/retention.ts";
import { purgeGuest } from "../src/worker/seams/guest-drop/purge.ts";
import { bucketOf, R2GuestDrop } from "../src/worker/seams/guest-drop/r2.ts";
import { spendFor } from "../src/worker/spend/guard.ts";
import { directoryStub, userLibraryStub } from "../src/worker/stubs.ts";
import { uploadDepsFor } from "../src/worker/uploads/deps.ts";
import { settleLibrary } from "../src/worker/uploads/quota.ts";
import { sweepUploads } from "../src/worker/uploads/sweep.ts";
import type { Meta } from "../src/worker/views.ts";
import {
  admin,
  api,
  approve,
  approveDemo,
  call,
  cookie,
  d1,
  fetchLink,
  type Links,
  later,
  logs,
  member,
  opened,
  pair,
  phoneSocket,
  recorded,
  screen,
  screenDb,
  screenObject,
  screenSocket,
  session,
  stagePut,
  urlOf,
  type View,
} from "./harness.ts";
import { approveAs, fetchOnLibrary, libraryFile, linkUrl, listed, pairedMember } from "./library-live.ts";
import { validPdf } from "./zip-builder.ts";

const DAY = 86_400_000;
const HOUR = 3_600_000;
const MINUTE = 60_000;
const NOW = Date.parse("2026-06-01T03:30:00Z");
const FAREWELL = "Your Bloop Account Was Deleted";
const WARNING = /^Your Bloop Account Will Be Deleted on /;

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
const quiet = { cancelConversion: noop, endScreens: noop, eraseObject: noop, farewell: noop };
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
    const staged = await stagePut(pid, validPdf());
    expect(staged.body.state).toBe("ready");
    const row = await one("SELECT r2_key, session_id FROM guest_item ORDER BY rowid DESC LIMIT 1");
    const key = String(row?.r2_key);
    expect(await env.GUEST_FILES.head(key)).not.toBeNull();
    if (open) {
      expect((await approve(pid, [], [staged.fileId as string])).status).toBe(200);
      await sock.waitFor((f) => f.t === "open");
    }
    return { scr, sock, pid, key, fileId: staged.fileId, sessionId: String(row?.session_id) };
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
      await recorded(d.scr.ref);
      expect(await count(audited, d.sessionId)).toBe(1);
      d.sock.close();
    },
  );

  // Break: the screen keeps the slide, or waits without a code, until the database and the storage have answered.
  const told: [string, boolean, string, (d: Drop) => Promise<boolean>][] = [
    ["Revoke", true, "ended", (d) => ok(api("/api/end", { body: {}, auth: d.pid }))],
    ["the screen's End", true, "ended", (d) => ok(api("/api/screen/end", { body: {}, auth: d.scr.sid }))],
    ["Cancel", false, "waiting", (d) => ok(api("/api/cancel", { body: {}, auth: d.pid }))],
    ["Start Over", false, "waiting", (d) => ok(api("/api/screen/restart", { body: {}, auth: d.scr.sid }))],
  ];
  it.each(told)(
    "DROP-07 %s clears the screen while D1 answers nothing: the end is stored, the file is out of reach, and the writes follow",
    async (_n, open, state, end) => {
      const d = await drop(open);
      const link = d.sock.frames.find((f) => f.t === "open")?.links as Links | undefined;
      const phone = await phoneSocket(d.pid);
      const onPhone = async () => (await api(`/api/stage/${d.fileId}`, { auth: d.pid })).status;
      if (!open) expect(await onPhone()).toBe(200);
      await recorded(d.scr.ref);
      const db = await screenDb(d.scr.ref, "slow");
      const mark = d.sock.frames.length;
      const answer = end(d);
      await d.sock.stateWhere((v) => v.state === state, 5000, mark);

      const [stored, links] = await runInDurableObject(screenObject(d.scr.ref), (_, { storage: { kv } }) => [
        kv.get<Machine>("machine"),
        kv.get<{ revoked: boolean }[]>("links") ?? [],
      ]);
      expect([stored?.state, stored?.session]).toEqual([state, null]);
      expect(links.map((l) => l.revoked)).toEqual(open ? [true] : []);
      // The object is still there: the refusal is the ended session's, not the missing file's.
      expect(await env.GUEST_FILES.head(d.key)).not.toBeNull();
      const fetched = link && fetchLink(link.view ?? urlOf(link));
      expect(await onPhone()).toBeGreaterThanOrEqual(400);
      // A canceled pairing's phone is gone before the next code can be claimed.
      if (state === "waiting") {
        const next = await d.sock.stateWhere((v) => v.code && v.code.code !== d.scr.code, 5000, mark);
        expect((next.view as View).state).toBe("waiting");
        await phone.waitClosed();
      }

      db.mode = "up";
      expect(await answer).toBe(true);
      if (fetched) expect((await fetched).status).toBe(410);
      expect([await env.GUEST_FILES.head(d.key), await closed(d.key)]).toEqual([null, true]);
      await recorded(d.scr.ref);
      const ending = "type IN ('ended', 'canceled', 'guest.deleted')";
      const types = await d1(
        `SELECT type FROM audit_event WHERE session_id = ? AND ${ending} ORDER BY id`,
        d.sessionId,
      );
      expect(types.map((r) => r.type)).toEqual([open ? "ended" : "canceled", "guest.deleted"]);
      d.sock.close();
    },
  );

  it("DROP-07 Revoke clears the screen and kills the link while D1 fails every call, and its row is made good afterwards", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const d = await drop(true);
    const link = d.sock.frames.find((f) => f.t === "open")?.links as Links;
    await recorded(d.scr.ref);
    const db = await screenDb(d.scr.ref, "down");
    expect((await api("/api/end", { body: {}, auth: d.pid })).status).toBe(200);
    await d.sock.stateWhere((v) => v.state === "ended");
    expect((await fetchLink(link.view ?? urlOf(link))).status).toBe(410);
    const row = "SELECT count(*) AS n FROM audit_event WHERE session_id = ? AND type = 'ended'";
    expect(await count(row, d.sessionId)).toBe(0);
    db.mode = "up";
    await runDurableObjectAlarm(screenObject(d.scr.ref));
    await recorded(d.scr.ref);
    expect(await count(row, d.sessionId)).toBe(1);
    d.sock.close();
  });

  it("CONV-12 a guest session end cancels its conversion before it deletes, deletes the converted outputs under the file's key and nothing of another file", async () => {
    const guest = new R2GuestDrop(
      bucketOf(env.GUEST_FILES),
      dbOf(env.DB),
      Date.now,
      spendFor(env, () => ({})),
    );
    const sessionId = `s-${tag()}`;
    const [itemId, r2Key] = [`i-${tag()}`, `g/end-${tag()}`];
    await d1(
      "INSERT INTO guest_item (id, session_id, r2_key, bytes, type, sha256, name, created_at) VALUES (?, ?, ?, 10, 'pptx', 'h', 'a.pptx', 1)",
      ...[itemId, sessionId, r2Key],
    );
    const [twin, other] = [`${r2Key}x`, `g/other-${tag()}/d/t.webp`];
    for (const k of [r2Key, `${r2Key}/d/s/1920.pack`, `${r2Key}/d/deck.pptx`, `${r2Key}/n/notes.json`, twin, other])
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
    await purgeGuest(deps, { sessionId, file: { source: "guest", ref: r2Key, name: "a.pptx", type: "pptx" } });
    expect(order).toEqual([`cancel ${itemId}`, "purge"]);
    expect((await keysUnder(env.GUEST_FILES, r2Key)).filter((k) => k !== twin)).toEqual([]);
    expect([await env.GUEST_FILES.head(twin), await env.GUEST_FILES.head(other)]).not.toContain(null);
  });

  // Break: a guest conversion's restart context (IP hash, owner's account id) stays on its derived row after the session
  // ends, or after a file closed some other way.
  it("RES-03 a guest session end and the daily job null a guest conversion's IP hash and account id", async () => {
    const guest = new R2GuestDrop(
      bucketOf(env.GUEST_FILES),
      dbOf(env.DB),
      Date.now,
      spendFor(env, () => ({})),
    );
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
      "INSERT INTO guest_item (id, session_id, r2_key, bytes, type, sha256, name, created_at) VALUES (?, 's', ?, 1, 'pdf', 'h', 'n', ?)",
      ...[`sw-${tag()}`, key, Date.now()],
    );
    const sweepAt = (now: number) =>
      new R2GuestDrop(
        bucketOf(env.GUEST_FILES),
        dbOf(env.DB),
        () => now,
        spendFor(env, () => ({})),
      ).sweep(10 * HOUR);
    await sweepAt(Date.now() + 9 * HOUR);
    expect(await env.GUEST_FILES.head(key)).not.toBeNull();
    expect(await sweepAt(Date.now() + 11 * HOUR)).toBeGreaterThanOrEqual(1);
    expect(await env.GUEST_FILES.head(key)).toBeNull();
    expect((await one("SELECT deleted_at FROM guest_item WHERE r2_key = ?", key))?.deleted_at).not.toBeNull();
  });

  // Break: a session used for longer than the window loses its files on the wall.
  it("DROP-07 the sweep spares the files of a session that is open, their converted copies too, and takes them once its row is closed", async () => {
    const [id, sessionId] = [`su-${tag()}`, `ses-${tag()}`];
    const key = `g/${id}`;
    for (const k of [key, `${key}/d/1`]) await env.GUEST_FILES.put(k, "x");
    await d1(
      "INSERT INTO session (id, screen_ref, mode, kind, claimed_at) VALUES (?, 'ref', 'live', 'guest', 1)",
      sessionId,
    );
    await d1(
      "INSERT INTO guest_item (id, session_id, r2_key, bytes, type, sha256, name, created_at) VALUES (?, ?, ?, 1, 'pdf', 'h', 'n', 1)",
      ...[id, sessionId, key],
    );
    const sweep = () =>
      new R2GuestDrop(
        bucketOf(env.GUEST_FILES),
        dbOf(env.DB),
        () => Date.now() + 11 * HOUR,
        spendFor(env, () => ({})),
      ).sweep(10 * HOUR);
    const left = async () => [
      (await env.GUEST_FILES.list({ prefix: key })).objects.length,
      (await one("SELECT deleted_at FROM guest_item WHERE id = ?", id))?.deleted_at === null,
    ];
    await sweep();
    expect(await left()).toEqual([2, true]);
    await d1("UPDATE session SET ended_at = 2 WHERE id = ?", sessionId);
    await sweep();
    expect(await left()).toEqual([0, false]);
  });

  it("OSA-02 the sweep spares a guest file while its report's copy is pending, and takes it once copied", async () => {
    const [reported, other] = [`sp-${tag()}`, `so-${tag()}`];
    const [key, spareless] = [`g/${reported}`, `g/${other}`];
    for (const [id, k] of [
      [reported, key],
      [other, spareless],
    ] as const) {
      await env.GUEST_FILES.put(k, "x");
      await d1(
        "INSERT INTO guest_item (id, session_id, r2_key, bytes, type, sha256, name, created_at) VALUES (?, 's', ?, 1, 'pdf', 'h', 'n', 1)",
        ...[id, k],
      );
    }
    await env.GUEST_FILES.put(`${key}/d/1`, "converted");
    await holdFiles(env, { reportId: `r-${tag()}`, target: { fileIds: [reported] }, pendingOnly: true }, Date.now());
    const lib = {
      head: (k: string) => env.LIBRARY.head(k),
      get: (k: string) => env.LIBRARY.get(k),
      put: () => Promise.reject(new Error("r2 down")),
    };
    await settleHolds({ DB: env.DB, GUEST_FILES: env.GUEST_FILES, LIBRARY: lib }, Date.now() + HOUR);
    const sweep = () =>
      new R2GuestDrop(
        bucketOf(env.GUEST_FILES),
        dbOf(env.DB),
        () => Date.now() + 11 * HOUR,
        spendFor(env, () => ({})),
      ).sweep(10 * HOUR);
    const closed = async (k: string) =>
      (await one("SELECT deleted_at FROM guest_item WHERE r2_key = ?", k))?.deleted_at != null;
    await sweep();
    expect([await env.GUEST_FILES.head(key), await closed(key)]).toEqual([expect.anything(), false]);
    expect([await env.GUEST_FILES.head(spareless), await closed(spareless)]).toEqual([null, true]);
    expect(await env.GUEST_FILES.head(`${key}/d/1`)).toBeNull();
    await settleHolds(env, Date.now() + DAY);
    await sweep();
    expect([await env.GUEST_FILES.head(key), await closed(key)]).toEqual([null, true]);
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

  // Break: a deploy takes the sockets, nobody says that they closed, and what the Screen kept stays for good.
  it.each([
    ["before the end", 0],
    ["after it", DAY],
  ])("RES-03 a Screen that lost its sockets with its memory %s deletes everything all the same", async (_n, look) => {
    const { scr, pid } = await approveDemo();
    const object = screenObject(scr.ref);
    const stored = () => runInDurableObject(object, (_, { storage }) => storage.kv.get<Machine>("machine"));
    const end = async () => expect((await api("/api/end", { body: {}, auth: pid })).status).toBe(200);
    if (look) await end();
    await recorded(scr.ref);
    await evictDurableObject(object, { webSockets: "close" });
    expect((await stored())?.sockets).toBe(1);
    if (!look) await end();
    // Nobody asks the object for anything any more: only its own alarms are left.
    for (const ms of look ? [look, 11 * MINUTE] : [11 * MINUTE]) {
      later(ms);
      expect(await runDurableObjectAlarm(object)).toBe(true);
    }
    expect(await runInDurableObject(object, (_, { storage }) => [...storage.kv.list()])).toEqual([]);
  });

  // Break: the Directory sweeps ever later, and keeps the hash of a mistyped code's network past the page's ten minutes.
  it("DATA-02 the hash of who mistyped a code goes as its ten minutes end", async () => {
    const dir = env.DIRECTORY.get(env.DIRECTORY.idFromName(tag())) as unknown as ReturnType<typeof directoryStub>;
    const start = Date.now();
    await dir.lookup("QQQQQQ", "net-hash", start, { kind: "owner", signedIn: true, guestRefusal: null });
    const next = () => runInDurableObject(dir, (_, { storage }) => storage.getAlarm());
    for (let due = await next(); due !== null; due = await next()) {
      expect(due - start).toBeLessThanOrEqual(11 * MINUTE);
      later(due - Date.now());
      await runDurableObjectAlarm(dir);
    }
    const misses = "SELECT count(*) AS n FROM miss";
    expect(await runInDurableObject(dir, (_, { storage }) => storage.sql.exec(misses).one())).toEqual({ n: 0 });
  });

  /** From here this Screen's every call to the Directory fails, as when that object restarts under it. */
  const cutDirectory = (ref: string) =>
    runInDurableObject(screenObject(ref), (instance) => {
      const down = async () => {
        throw new Error("unreachable");
      };
      const stub = { put: down, remove: down, demoRelease: down };
      const DIRECTORY = { idFromName: () => "directory", get: () => stub };
      Object.assign(instance, { env: { ...env, DIRECTORY } });
    });

  it("RES-03 with the Directory unreachable an End still answers, clears the screen, revokes the link, deletes the guest file and arms the close", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const { scr, sock, pid, url } = await opened(validPdf(), "Talk.pdf", { mode: "demo" });
    const [file] = await d1("SELECT r2_key FROM guest_item ORDER BY rowid DESC LIMIT 1");
    await cutDirectory(scr.ref);
    expect((await api("/api/end", { body: {}, auth: pid })).status).toBe(200);
    expect((await sock.stateWhere((v) => v.state === "ended")).t).toBe("state");
    expect((await fetchLink(url)).status).toBe(410);
    expect(await env.GUEST_FILES.head(String(file?.r2_key))).toBeNull();
    sock.close();
    const armed = () => runInDurableObject(screenObject(scr.ref), (_, state) => state.storage.getAlarm());
    // The close, not the daily look at the sockets, which an open screen has too.
    const soon = async () => expect(await armed()).toBeLessThanOrEqual(Date.now() + 10 * MINUTE);
    await vi.waitFor(soon, { timeout: 5000, interval: 5 });
  });

  it("RES-03 with the Directory unreachable a waiting screen's End still deletes its storage", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const scr = await screen("live");
    await cutDirectory(scr.ref);
    expect((await api("/api/screen/end", { body: {}, auth: scr.sid })).status).toBe(200);
    const kept = await runInDurableObject(screenObject(scr.ref), (_, state) => [...state.storage.kv.list()].length);
    expect(kept).toBe(0);
  });

  it("RES-03 a revoke that throws still purges, audits and clears the screen, then fails the call so an account end is tried again", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const ran: string[] = [];
    const ok = (name: string) => async () => void ran.push(name);
    const revokeLinks = async () => {
      throw new Error("storage");
    };
    const deps = {
      directory: { put: async () => "ok", remove: ok("remove") },
      audit: { record: ok("audit") },
      metrics: { record: ok("metric"), activeWeek: ok("week") },
      seams: { revokeLinks, purge: ok("purge") },
      push: () => void ran.push("push"),
      deleteAll: ok("deleteAll"),
    } as unknown as EffectDeps;
    const m = { pairing: { sessionId: "s", kind: "owner", userId: null }, session: null } as unknown as Machine;
    const ctx = { meta: { mode: "live", screenRef: "r", roomId: null } as Meta, prev: m, next: m, now: NOW };
    const effects: Effect[] = [
      { fx: "revokeLinks" },
      { fx: "purge", file: null },
      { fx: "audit", type: "ended", actor: "phone" },
      { fx: "push", to: "both" },
    ];
    await expect(runEffects(effects, ctx, deps)).rejects.toThrow("storage");
    expect(ran).toEqual(["audit", "purge", "push"]);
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
      "INSERT INTO guest_item (id, session_id, r2_key, bytes, type, sha256, name, created_at, deleted_at) VALUES (?1, ?1, ?2, 1, 'pdf', 'h', 'n', ?3, ?4)",
      ...[id, `k-${id}`, at, at + 1000],
    );
    await d1(
      "INSERT INTO guest_file (session_id, r2_key, bytes, type, sha256, name, created_at, deleted_at) VALUES (?1, ?2, 1, 'pdf', 'h', 'n', ?3, ?4)",
      ...[id, `f-${id}`, at, at + 1000],
    );
  };
  const sessions = async (ids: string[]) =>
    (
      await d1("SELECT id FROM session WHERE id IN (SELECT value FROM json_each(?)) ORDER BY id", JSON.stringify(ids))
    ).map((r) => r.id);

  it("DATA-02 the daily job deletes audit, sessions and guest rows only past their own period, and a second run deletes nothing", async () => {
    const t = tag();
    const ids = { auditOld: `a-${t}`, auditOk: `b-${t}`, demoOld: `c-${t}`, demoOk: `d-${t}` };
    await seed(ids.auditOld, 181);
    await seed(ids.auditOk, 179);
    await seed(ids.demoOld, 8, "demo");
    await seed(ids.demoOk, 6, "demo");
    await runRetention(env, config(), NOW);
    expect(await sessions(Object.values(ids))).toEqual([ids.auditOk, ids.demoOk].sort());
    // Guest rows go 30 days after their deletion: both 179 and 181 day seeds are past it.
    for (const table of ["guest_item", "guest_file"])
      expect(
        await count(`SELECT count(*) AS n FROM ${table} WHERE session_id IN (?, ?)`, ids.auditOld, ids.auditOk),
      ).toBe(0);
    const again = await runRetention(env, config(), NOW);
    expect([again.auditRows, again.guestFileRows]).toEqual([0, 0]);
  });

  // Break: a member who presented a few times keeps those rows for good, or one whose end was never heard; or the job forgets
  // one inside its period; or with more members than one run takes, the same ones are left out each day.
  it("DATA-02 the daily job forgets a member's screens and games past the period, their end heard or not, everybody in turn", async () => {
    const [first, second] = [await member(), await member()];
    const at = (days: number) => NOW - days * DAY;
    const rows = async (id: string, run: (sql: SqlStorage) => void = () => {}) =>
      runInDurableObject(userLibraryStub(env, id), (_, { storage: { sql } }) => {
        run(sql);
        return sql
          .exec("SELECT session_id FROM screen ORDER BY session_id")
          .toArray()
          .map((r) => r.session_id);
      });
    const kept = Array(2).fill(["recent", "recent, unheard"]);
    const put = (id: string) =>
      rows(id, (sql) => {
        for (const [name, ref, started, ended] of [
          ["ended", "r1", at(181), at(181)],
          ["game", "game:r2", at(181), at(181)],
          ["unheard", "r3", at(181), null],
          ["unheard game", "game:r4", at(181), null],
          ["recent", "r5", at(100), at(100)],
          ["recent, unheard", "r6", at(100), null],
        ])
          sql.exec("INSERT INTO screen VALUES (?, ?, 'p', 'l', '[]', ?, ?)", name, ref, started, ended);
      });
    await put(first.id);
    await put(second.id);
    await forgetOldScreens(env, config(), NOW, 100_000);
    await forgetOldScreens(env, config(), NOW, 100_000);
    expect([await rows(first.id), await rows(second.id)]).toEqual(kept);

    await rows(first.id, (sql) => void sql.exec("DELETE FROM screen"));
    await rows(second.id, (sql) => void sql.exec("DELETE FROM screen"));
    await put(first.id);
    await put(second.id);
    const runs = Math.ceil((await count("SELECT count(*) AS n FROM app_user")) / 3);
    for (let day = 0; day < runs; day++) await forgetOldScreens(env, config(), NOW + day * DAY, 3);
    expect([await rows(first.id), await rows(second.id)]).toEqual(kept);
  });

  // Break: a row whose Screen fails each day stays for good, and nobody sees it.
  it("DATA-02 an old screen or game that cannot be asked for its end keeps its row, and one log line each says so", async () => {
    const { id } = await member();
    const said = vi.spyOn(console, "error").mockImplementation(() => {});
    const lost = { idFromName: () => "", get: () => ({ endFromOwner: () => Promise.reject(new Error("r3 is down")) }) };
    const left = await runInDurableObject(userLibraryStub(env, id), async (inst, { storage: { sql } }) => {
      for (const ref of ["r3", "game:r4"])
        sql.exec("INSERT INTO screen VALUES (?1, ?1, 'p', 'l', '[]', ?2, NULL)", ref, NOW - 181 * DAY);
      Object.assign(inst, { env: { ...env, SCREEN: lost, CROWD: lost } });
      await inst.forgetScreens(id, NOW - 180 * DAY);
      return sql.exec("SELECT session_id FROM screen").toArray().length;
    });
    expect([left, said.mock.calls.map(([line]) => JSON.parse(line))]).toEqual([
      2,
      ["screen", "game"].map((kind) => ({ evt: "end_screen_failed", kind, error: "unreachable" })),
    ]);
    said.mockRestore();
  });

  // biome-ignore format: one record kind per line
  it.each([
    ["report", "id","INSERT INTO report (id, created_at, channel, category, detail, status, resolved_at) VALUES (?1, 0, 'site', 'other', 'x', 'resolved', ?2)", 365],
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
    const hook = `p-${tag()}`;
    await d1("INSERT INTO webhook_event (id, at) VALUES (?, 1)", hook);
    const due = await libFile(host.id, { trashed_at: 1, purge_after: Date.now() - 1 });
    await run("30 3 * * *");
    expect(await count("SELECT count(*) AS n FROM webhook_event WHERE id = ?", hook)).toBe(0);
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
    await recorded(scr.ref);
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
    expect(await stone?.json()).toEqual({ purgedAt: NOW, resweepAfter: NOW + 1_860_000, gone: true });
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

  it("LIB-08 late-put: a put after pass 1 is gone after the tombstone resweep, only past the resweep time, and one after that by the daily scan", async () => {
    const id = `gone-${tag()}`;
    await env.LIBRARY.put(`purged/${id}`, JSON.stringify({ purgedAt: NOW, resweepAfter: NOW + 100 }));
    await env.LIBRARY.put(`u/${id}/late/v1/orig`, "late");
    expect((await resweepTombstones(env, budget(), NOW + 50)).swept).toBe(0);
    expect(await env.LIBRARY.head(`u/${id}/late/v1/orig`)).not.toBeNull();
    expect((await resweepTombstones(env, budget(), NOW + 100)).swept).toBeGreaterThanOrEqual(1);
    expect(await keysUnder(env.LIBRARY, `u/${id}/`)).toEqual([]);
    await env.LIBRARY.put(`u/${id}/later/v1/orig`, "later");
    await sweepOrphans(env, { rounds: 5000 }, NOW);
    expect(await keysUnder(env.LIBRARY, `u/${id}/`)).toEqual([]);
  });

  it("LIB-08 files with no owner and no mark stay, and the daily report names their folder", async () => {
    const id = `left-${tag()}`;
    await env.LIBRARY.put(`u/${id}/a/v1/orig`, "x");
    const { leftovers } = await sweepOrphans(env, { rounds: 5000 }, NOW);
    expect(leftovers).toContain(id);
    expect(await keysUnder(env.LIBRARY, `u/${id}/`)).toHaveLength(1);
  });

  it("LIB-08 a purge's mark stays 31 days, past every point the database can go back to", async () => {
    const u = await member();
    await dueUser(u.id);
    expect(await purgeUser(env, u.id, budget(), purgeDeps())).toBe("purged");
    const marked = async (days: number) => {
      await resweepTombstones(env, budget(), NOW + days * DAY);
      return (await env.LIBRARY.head(`purged/${u.id}`)) !== null;
    };
    expect([await marked(1), await marked(30), await marked(32)]).toEqual([true, true, false]);
  });

  it("LIB-08 an account a restore brought back is purged again by its mark, suspended or not, with no second farewell", async () => {
    const [u, bystander] = [await member(), await member()];
    const mails: string[] = [];
    const deps = purgeDeps(Date.now(), { farewell: async (to) => void mails.push(to) });
    const row = (await one("SELECT * FROM app_user WHERE id = ?", u.id)) as Record<string, unknown>;
    await dueUser(u.id);
    expect(await purgeUser(env, u.id, budget(), deps)).toBe("purged");
    expect(mails).toEqual([u.email]);
    await putBack("app_user", { ...row, suspended_at: 5 });
    const f = await libFile(u.id);
    const all = { ...(await retentionDepsFor(env, config())), ...deps };
    await runLibraryRetention(env, config().account, all, { daily: false });
    expect(await count("SELECT count(*) AS n FROM app_user WHERE id = ?", u.id)).toBe(0);
    expect(await env.LIBRARY.head(f.key)).toBeNull();
    expect(mails).toEqual([u.email]);
    expect((await one("SELECT status FROM app_user WHERE id = ?", bystander.id))?.status).toBe("active");
  });

  it("LIB-08 a purge that stopped after its mark still mails the farewell when it is finished", async () => {
    const u = await member();
    const mails: string[] = [];
    await dueUser(u.id);
    await env.LIBRARY.put(`purged/${u.id}`, JSON.stringify({ purgedAt: 1, resweepAfter: 2 }));
    await purgeUser(env, u.id, budget(), purgeDeps(NOW, { farewell: async (to) => void mails.push(to) }));
    expect(mails).toEqual([u.email]);
  });

  // Break: the last mail tells of a decision that a child abuse report kept from them.
  it("LIB-08 an account a child abuse report is about gets no farewell", async () => {
    const u = await member();
    const mails: string[] = [];
    await dueUser(u.id);
    await d1(
      "INSERT INTO report (id, created_at, channel, category, detail, public_user_id) VALUES (?1, 0, 'site', 'child_safety', 'x', ?1)",
      u.id,
    );
    expect(await purgeUser(env, u.id, budget(), purgeDeps(NOW, { farewell: async (to) => void mails.push(to) }))).toBe(
      "purged",
    );
    expect(mails).toEqual([]);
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
      await d1(
        "INSERT INTO hash_job (file_id, version, status, created_at, updated_at) VALUES (?, 1, 'done', 1, 1)",
        f.id,
      );
      return f;
    };
    const cameras = (name: string) => count("SELECT count(*) AS n FROM derived WHERE meta LIKE ?", `%${name}%`);
    const jobs = (id: string) => count("SELECT count(*) AS n FROM hash_job WHERE file_id = ?", id);
    const trashed = await withMeta(u.id, `Camera Trash ${tag()}`, { trashed_at: NOW - 10, purge_after: NOW - 1 });
    const other = await withMeta(bystander.id, "Camera Bystander");
    await purgeDueFiles(env, { userId: u.id, budget: budget() }, purgeDeps());
    await purgeDueFiles(env, { userId: u.id, budget: budget() }, purgeDeps(NOW + LATE_WRITE_WINDOW_MS + 1));
    expect(await count("SELECT count(*) AS n FROM derived WHERE file_id = ?", trashed.id)).toBe(0);
    const kept = await withMeta(u.id, "Camera Account");
    await dueUser(u.id, `, email_norm = '${u.id}@x.test'`);
    expect(await cameras("Camera Account")).toBe(1);
    expect(await purgeUser(env, u.id, budget(), purgeDeps())).toBe("purged");
    expect(await count("SELECT count(*) AS n FROM derived WHERE file_id = ?", kept.id)).toBe(0);
    expect([await jobs(trashed.id), await jobs(kept.id), await jobs(other.id)]).toEqual([0, 0, 1]);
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

    // Break: the warning goes out, the mark cannot be written, and every run of the day mails the member again.
    it("LIB-09 a member is warned once a day at most, and the deletion clock starts from the warning that was marked", async () => {
      const stale = await member(undefined, { last_seen_at: 1 });
      const base = await retentionDepsFor(env, config());
      const sent: number[] = [];
      let markable = false;
      const db = new Proxy(env.DB, {
        get(target, key) {
          if (key !== "prepare") return Reflect.get(target, key).bind(target);
          return (sql: string) => {
            if (!markable && sql.includes("SET inactive_warned_at")) throw new Error("away");
            return target.prepare(sql);
          };
        },
      });
      const run = (at: number) =>
        runLibraryRetention(
          { ...env, DB: db },
          config().account,
          {
            ...base,
            now: () => at,
            warn: async ({ id, deleteAfter }) => {
              if (id === stale.id) sent.push(deleteAfter);
              return id === stale.id;
            },
          },
          { daily: true },
        );
      const HOUR = 3_600_000;
      for (const hour of [0, 1, 2, 6, 12]) await run(NOW + hour * HOUR).catch(() => undefined);
      expect(sent).toHaveLength(1);
      expect(await one("SELECT delete_after AS due FROM app_user WHERE id = ?", stale.id)).toEqual({ due: null });
      markable = true;
      await Promise.all([run(NOW + 24 * HOUR), run(NOW + 24 * HOUR)]);
      expect(sent).toHaveLength(2);
      const grace = config().account.inactiveGraceDays * 24 * HOUR;
      expect(sent[1]).toBe(NOW + 24 * HOUR + grace);
      expect(await one("SELECT delete_after AS due FROM app_user WHERE id = ?", stale.id)).toEqual({ due: sent[1] });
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
    expect(await (await env.LIBRARY.get(`h/${holdId}`))?.text()).toBe("source");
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
    expect(await env.LIBRARY.head(`h/${holdId}`)).not.toBeNull();
    expect(await env.LIBRARY.head(`h/${pending}`)).not.toBeNull();
  });

  it("OSA-02 a hold whose copy keeps failing backs off so a newer pending hold is settled, and is tried again for as long as it takes", async () => {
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
    let [reads, told] = [0, 0];
    let meanwhile = async () => {};
    const lib = {
      // A read that throws is a failed try as well, and the files after it are still copied.
      head: (k: string) => {
        if (k !== `h/${badId}`) return env.LIBRARY.head(k);
        reads++;
        return meanwhile().then(() => Promise.reject(new Error("r2 down")));
      },
      get: (k: string) => env.LIBRARY.get(k),
      put: (k: string, v: ReadableStream) => env.LIBRARY.put(k, v),
    };
    const settle = (at: number) =>
      settleHolds({ DB: env.DB, GUEST_FILES: env.GUEST_FILES, LIBRARY: lib }, at, async () => void told++);
    expect((await settle(NOW)).settled).toBe(1);
    expect(await env.LIBRARY.head(`h/${goodId}`)).not.toBeNull();
    for (let day = 2; day <= 24; day += 2) await settle(NOW + day * 86_400_000);
    expect([reads, (await one("SELECT attempts FROM hold WHERE id = ?", badId))?.attempts, told]).toEqual([13, 13, 1]);
    // From there on once a day, however often the job runs.
    for (let hour = 1; hour <= 24; hour++) await settle(NOW + 24 * 86_400_000 + hour * 3_600_000);
    expect(reads).toBe(14);
    // Ended by an admin while a try runs, it stays ended.
    const last = NOW + 26 * 86_400_000;
    meanwhile = async () => void (await d1("UPDATE hold SET release_after = ? WHERE id = ?", last + 5, badId));
    await settle(last);
    expect([reads, await one("SELECT release_after AS ends FROM hold WHERE id = ?", badId)]).toEqual([
      15,
      { ends: last + 5 },
    ]);
  });

  // Break: a copy that still fails at its hold's own end is given up unseen, or a hold an admin ended comes back.
  it("OSA-02 a hold whose copy keeps failing outlasts its own end, and goes at the next clean-up once an admin ends it", async () => {
    const u = await member();
    const f = await libFile(u.id, {}, "source");
    const id = `he-${tag()}`;
    await d1(
      "INSERT INTO hold (id, file_id, owner_user_id, bucket, r2_key, created_at, release_after) VALUES (?, ?, ?, 'library', ?, 1, ?)",
      ...[id, f.id, u.id, `h/${id}`, NOW + 2 * DAY],
    );
    const lib = {
      head: (k: string) => (k === `h/${id}` ? Promise.reject(new Error("r2 down")) : env.LIBRARY.head(k)),
      get: (k: string) => env.LIBRARY.get(k),
      put: (k: string, v: ReadableStream) => env.LIBRARY.put(k, v),
    };
    // As the hourly job: the copies first, then what is over.
    const run = async (at: number) => {
      await settleHolds({ DB: env.DB, GUEST_FILES: env.GUEST_FILES, LIBRARY: lib }, at);
      await releaseHolds(env, at);
      return (await one("SELECT release_after AS ends FROM hold WHERE id = ?", id))?.ends;
    };
    for (let day = 0; day <= 5; day++)
      expect(await run(NOW + day * DAY), `day ${day}`).toBeGreaterThan(NOW + day * DAY);
    await d1("UPDATE hold SET release_after = ? WHERE id = ?", NOW + 5 * DAY + HOUR, id);
    expect(await run(NOW + 6 * DAY)).toBeUndefined();
  });

  it("OSA-02 a report's copy that fails mails the admin at once, once a day, and again if the original goes", async () => {
    const u = await member();
    const f = await libFile(u.id, {}, "source");
    const reportId = `r-${tag()}`;
    await d1(
      "INSERT INTO report (id, created_at, channel, category, detail) VALUES (?, 1, 'site', 'other', 'x')",
      reportId,
    );
    await holdFiles(env, { reportId, target: { fileIds: [f.id] }, pendingOnly: true }, NOW - 3_600_000);
    const lib = {
      head: (k: string) => env.LIBRARY.head(k),
      get: (k: string) => env.LIBRARY.get(k),
      put: () => Promise.reject(new Error("r2 down")),
    };
    const { copyFailing } = await retentionDepsFor(env, config());
    const settle = (at: number) =>
      settleHolds({ DB: env.DB, GUEST_FILES: env.GUEST_FILES, LIBRARY: lib }, at, copyFailing);
    const mails = () => readDevMailbox("admin@example.test").filter((m) => m.text.includes(reportId));
    await settle(NOW);
    await settle(NOW + 2 * 3_600_000);
    expect(mails()).toHaveLength(1);
    for (const secret of [f.id, f.key, u.id]) expect(mails()[0]?.text).not.toContain(secret);
    await env.LIBRARY.delete(f.key);
    await settle(NOW + 8 * 3_600_000);
    expect(mails().map((m) => m.text.includes("the original is gone"))).toEqual([false, true]);
    // Final, and on the report's row: nothing is left to try.
    expect(await one("SELECT copy_refused FROM report WHERE id = ?", reportId)).toEqual({ copy_refused: 2 });
    expect(await one("SELECT 1 FROM hold WHERE report_id = ?", reportId)).toBeFalsy();
  });

  // Break: a filing lands after the due rows are selected, and the copy it extended is deleted anyway.
  it("OSA-02 a hold extended while a release runs keeps its copy and row", async () => {
    const [first, second] = [`ra-${tag()}`, `rb-${tag()}`];
    for (const id of [first, second]) {
      await d1(
        "INSERT INTO hold (id, file_id, bucket, r2_key, created_at, release_after, copied_at) VALUES (?, 'a', 'library', ?, 1, 1, 1)",
        ...[id, `h/${id}`],
      );
      await env.LIBRARY.put(`h/${id}`, "copy");
    }
    const lib = {
      get: (k: string) => env.LIBRARY.get(k),
      delete: async (k: string) => {
        await d1("UPDATE hold SET release_after = ? WHERE id = ?", NOW, second);
        await env.LIBRARY.delete(k);
      },
    };
    expect((await releaseHolds({ DB: env.DB, LIBRARY: lib }, 2)).released).toBe(1);
    expect(await env.LIBRARY.head(`h/${first}`)).toBeNull();
    expect(await env.LIBRARY.head(`h/${second}`)).not.toBeNull();
    expect(await one("SELECT release_after FROM hold WHERE id = ?", second)).toEqual({ release_after: NOW });
    await d1("DELETE FROM hold WHERE id = ?", second);
  });

  it("LIB-12 a restore racing a purge never resurrects a trashed row, in every order, sequential or concurrent", async () => {
    const u = await member();
    const db = libDbOf(env.DB);
    const ops = {
      rename: (id: string) => rename(db, u.id, id, "Renamed", NOW),
      trash: (id: string) => trashStatement(db, u.id, id, NOW, 30).run(),
      restore: (id: string) => restoreStatement(db, u.id, id, NOW).run(),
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
    const get = (sid: string, k = `key-${tag()}`, range: Record<string, string> = {}) =>
      call(
        new Request(`http://localhost:8787/api/me/export.zip?k=${k}`, { headers: { ...mine(sid).headers, ...range } }),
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
    const key = `key-${tag()}`;
    const second = await get(eve.sid, key);
    expect([second.status, second.status === 200 ? "" : await second.clone().text()]).toEqual([200, ""]);
    expect(new Uint8Array(await second.arrayBuffer())).toEqual(a);
    expect(second.headers.get("etag")).toBe(head("etag"));
    // A browser that lost the connection asks for the rest under the same key.
    later(16 * MINUTE);
    const rest = await get(eve.sid, key, { Range: "bytes=4-", "If-Range": head("etag") as string });
    expect(rest.status).toBe(206);
    expect(new Uint8Array(await rest.arrayBuffer())).toEqual(a.slice(4));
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
    const res = await call(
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
    const res = await call(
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

  // Break: the held copy goes a year after it was made, months before the filing's own year is over.
  it("OSA-02 an NCA filing keeps the report's copies a year from the filing; a longer hold and another report's stay as they are", async () => {
    const owner = await admin();
    const [report, other] = [crypto.randomUUID(), crypto.randomUUID()].map((u) => u.replaceAll("-", "").slice(0, 22));
    const far = Date.now() + 4000 * DAY;
    const rows = [
      [`soon-${report}`, report, 5],
      [`far-${report}`, report, far],
      [`other-${report}`, other, 5],
    ] as const;
    for (const id of [report, other])
      await d1(
        "INSERT INTO report (id, created_at, channel, category, detail) VALUES (?, 0, 'site', 'other', 'x')",
        id,
      );
    for (const [id, of, until] of rows)
      await d1(
        "INSERT INTO hold (id, file_id, bucket, r2_key, report_id, created_at, release_after, copied_at) VALUES (?, 'f', 'library', 'k', ?, 1, ?, 1)",
        ...[id, of, until],
      );
    const file = (reference: string) =>
      api(`/api/admin/reports/${report}/nca`, { body: { reference }, ...cookie(owner.sid) });
    expect((await file("NCA-1")).status).toBe(200);
    const filed = Number((await d1("SELECT nca_filed_at AS at FROM report WHERE id = ?", report))[0]?.at);
    const until = async () => {
      const found = await d1("SELECT id, release_after FROM hold WHERE id LIKE ?", `%-${report}`);
      return Object.fromEntries(found.map((r) => [String(r.id).split("-")[0], r.release_after]));
    };
    const want = { soon: filed + 365 * DAY, far, other: 5 };
    expect(await until()).toEqual(want);
    // A second filing is refused and moves nothing.
    expect((await file("NCA-2")).status).toBe(400);
    expect(await until()).toEqual(want);
    await d1("DELETE FROM hold WHERE id LIKE ?", `%-${report}`);
  });

  it("LIB-15 renaming onto a name the owner already has keeps both: the second gets 2, then 3, without case or trash counting; a name at the length limit is cut to fit its suffix", async () => {
    const u = await member();
    const db = libDbOf(env.DB);
    const [a, b, c] = [await libFile(u.id, { name: "Talk.pptx" }), await libFile(u.id), await libFile(u.id)];
    await libFile(u.id, { name: "Trashed.pptx", trashed_at: 1, purge_after: Date.now() + DAY });
    const renamed = async (id: string, name: string) => {
      expect(await rename(db, u.id, id, name, Date.now())).toBe("ok");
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

type Glob = { glob: (p: string, o: object) => object };
/** The restore, as D1 leaves it: the row as it was at the restore point, over whatever is there now. */
async function putBack(table: "app_user" | "library_file" | "upload", row: Record<string, unknown>) {
  const names = Object.keys(row);
  await d1(`DELETE FROM ${table} WHERE id = ?`, row.id);
  await d1(
    `INSERT INTO ${table} (${names.join(", ")}) VALUES (${names.map(() => "?").join(", ")})`,
    ...names.map((n) => row[n]),
  );
}
/** What a restore does to the guard: its D1 number is an earlier one. */
const afterRestore = () => d1("UPDATE setting SET value = '1' WHERE key = 'restore_guard'");
const tick = (at = Date.now()) => tickGuard(env, directoryStub(env), at);
const allowed = () => mayDelete(env);

describe("after a database restore no job deletes a file until the database is reconciled", () => {
  // Each case starts with the pair of a running service, whatever the last one left.
  beforeEach(async () => {
    await d1("DELETE FROM setting WHERE key LIKE 'restore_guard%'");
    await d1("INSERT INTO setting (key, value, updated_at) VALUES ('restore_guard', '1000', 1)");
    await env.LIBRARY.put("guard/restore", "1000");
    logs();
  });
  afterAll(async () => {
    await d1("UPDATE setting SET value = '1000' WHERE key = 'restore_guard'");
    await env.LIBRARY.put("guard/restore", "1000");
  });
  const sweep = async () => sweepUploads(await uploadDepsFor(env, config()), 50);

  it.each(["the hourly job", "the member's own alarm"])(
    "LIB-08 a file in Trash at the restore point and put back since outlives %s",
    async (who) => {
      const u = await member();
      const past = Date.now() - 1000;
      const f = await libFile(u.id, { trashed_at: past - 30 * DAY, purge_after: past });
      const atT = (await one("SELECT * FROM library_file WHERE id = ?", f.id)) as Record<string, unknown>;
      expect((await restoreStatement(dbOf(env.DB), u.id, f.id, past - DAY).run()).meta.changes).toBe(1);
      await putBack("library_file", atT);
      await afterRestore();
      if (who === "the hourly job") {
        await purgeDueFiles(env, { budget: budget() }, purgeDeps(Date.now()));
      } else {
        const stub = userLibraryStub(env, u.id);
        await stub.kickPurge(u.id);
        await runDurableObjectAlarm(stub);
      }
      expect(await env.LIBRARY.head(f.key)).not.toBeNull();
    },
  );

  it("LIB-08 an upload open at the restore point and finished since keeps its file", async () => {
    const u = await member();
    const [id, fileId] = [tag(), tag()];
    const key = `u/${u.id}/${fileId}/v1/orig`;
    const multi = await env.LIBRARY.createMultipartUpload(key);
    const atT = {
      ...{ id, owner_kind: "library", user_id: u.id, file_id: fileId, bucket: "library", r2_key: key },
      ...{ r2_upload_id: multi.uploadId, name: "Talk.pdf", ext: "pdf", bytes: 5, part_bytes: 5, parts: 1 },
      ...{ fingerprint: tag(), created_at: 1, expires_at: 2 },
    };
    await multi.complete([await multi.uploadPart(1, "hello")]);
    await putBack("upload", atT);
    await afterRestore();
    await sweep();
    expect(await env.LIBRARY.head(key)).not.toBeNull();
  });

  it("LIB-08 a file still being checked at the restore point and ready since is not refused", async () => {
    const u = await member();
    const f = await libFile(u.id, { created_at: Date.now() - 2 * DAY });
    const now = (await one("SELECT * FROM library_file WHERE id = ?", f.id)) as Record<string, unknown>;
    await putBack("library_file", { ...now, status: "checking", updated_at: Date.now() - 2 * DAY });
    await afterRestore();
    await sweep();
    expect(await env.LIBRARY.head(f.key)).not.toBeNull();
  });

  it.each([
    ["asked for and canceled", "status = 'deleting'"],
    ["warned as unused and come back", "inactive_warned_at = last_seen_at + 1"],
  ])("LIB-08 an account %s since the restore point is not deleted", async (_name, atT) => {
    const u = await member();
    const f = await libFile(u.id);
    await d1(`UPDATE app_user SET ${atT}, delete_after = ? WHERE id = ?`, Date.now() - 1, u.id);
    await afterRestore();
    const deps = { ...(await retentionDepsFor(env, config())), ...quiet };
    await runLibraryRetention(env, config().account, deps, { daily: true });
    expect(await purgeUser(env, u.id, budget(), deps)).toBe("skipped");
    expect(await count("SELECT count(*) AS n FROM app_user WHERE id = ?", u.id)).toBe(1);
    expect(await env.LIBRARY.head(f.key)).not.toBeNull();
  });

  it("LIB-11 a hold's copy past its date outlives a restore", async () => {
    const id = `hr-${tag()}`;
    await env.LIBRARY.put(`h/${id}`, "copy");
    await d1(
      "INSERT INTO hold (id, file_id, bucket, r2_key, created_at, release_after, copied_at) VALUES (?, 'a', 'library', ?, 1, 2, 1)",
      ...[id, `h/${id}`],
    );
    await afterRestore();
    await releaseHolds(env, Date.now());
    expect(await env.LIBRARY.head(`h/${id}`)).not.toBeNull();
  });

  // The conversion, driven by hand: `derived` is the row, `job` the Converter's own record of its run.
  type Derived = Record<string, unknown>;
  const converter = (id: string) => convertDepsFor(env).converter(id, 1) as unknown as DurableObjectStub;
  const derived = async (id: string) => (await one("SELECT * FROM derived WHERE file_id = ?", id)) as Derived;
  const putDerived = async (row: Derived) => {
    const names = Object.keys(row);
    await d1("DELETE FROM derived WHERE file_id = ?", row.file_id);
    await d1(
      `INSERT INTO derived (${names.join(", ")}) VALUES (${names.map(() => "?").join(", ")})`,
      ...names.map((n) => row[n]),
    );
  };
  const job = (id: string) =>
    runInDurableObject(converter(id), (_, state) => state.storage.get<{ phase: string; written: string[] }>("job"));
  const drive = async (id: string, until: () => Promise<boolean>) => {
    for (let i = 0; i < 80 && !(await until()); i++) await runDurableObjectAlarm(converter(id));
  };
  const convert = (userId: string, fileId: string) =>
    startConversion(convertDepsFor(env), {
      ...{ ownerKind: "library", fileId, version: 1, profile: "full", scope: userId },
      target: { kind: "library", userId },
    });
  const cron = (expression: string) =>
    worker.scheduled(createScheduledController({ cron: expression, scheduledTime: Date.now() }), env);

  it.each(["storing", "publish"])(
    "LIB-08 a deck waiting at the restore point and converted since keeps its slides when the database returns to today, the sweep's run being at %s",
    async (when) => {
      const u = await member();
      const f = await libraryFile(u.id);
      await convert(u.id, f.id);
      await drive(f.id, async () => (await derived(f.id)).status === "done");
      const today = await derived(f.id);
      const slides = await keysUnder(env.LIBRARY, `u/${u.id}/`);
      expect(slides.length).toBeGreaterThan(1);
      // The Converter forgets a run an hour after it ended.
      await drive(f.id, async () => (await job(f.id)) === undefined);

      await afterRestore();
      await putDerived({ ...today, status: "skipped", error: "queue_full", outputs: null, run_id: "t", updated_at: 1 });
      await cron("*/5 * * * *");
      await drive(f.id, async () => {
        const run = await job(f.id);
        return run === undefined || (when === "storing" ? run.written.length > 1 : run.phase === "publish");
      });
      await putDerived(today);
      await d1("UPDATE setting SET value = '1000' WHERE key = 'restore_guard'");
      await drive(f.id, async () => ["done", undefined].includes((await job(f.id))?.phase));
      expect(await keysUnder(env.LIBRARY, `u/${u.id}/`)).toEqual(slides);
    },
  );

  it("LIB-08 a conversion that ends during the hold starts no waiting deck; the sweep starts it once the hold is over", async () => {
    const u = await member();
    const [running, waiting] = [await libraryFile(u.id), await libraryFile(u.id)];
    await convert(u.id, running.id);
    await putDerived({
      ...(await derived(running.id)),
      file_id: waiting.id,
      status: "skipped",
      error: "queue_full",
      updated_at: 1,
    });
    await afterRestore();
    await drive(running.id, async () => (await job(running.id))?.phase === "done");
    expect([(await derived(running.id)).status, (await derived(waiting.id)).status]).toEqual(["done", "skipped"]);
    await d1("UPDATE setting SET value = '1000' WHERE key = 'restore_guard'");
    await cron("*/5 * * * *");
    expect((await derived(waiting.id)).status).not.toBe("skipped");
  });

  it("LIB-09 a member who came back since the restore point gets no deletion warning during the hold", async () => {
    const u = await member(undefined, { last_seen_at: 1 });
    await afterRestore();
    let warned = 0;
    const deps = { ...(await retentionDepsFor(env, config())), ...quiet, warn: async () => ++warned > 0 };
    await runLibraryRetention(env, config().account, deps, { daily: true });
    const row = await one("SELECT inactive_warned_at AS at, delete_after AS due FROM app_user WHERE id = ?", u.id);
    expect([warned, row]).toEqual([0, { at: null, due: null }]);
  });

  it("LIB-08 the second sweep of an erased account and the scan for ownerless folders wait for the hold to end", async () => {
    const id = `erased-${tag()}`;
    await env.LIBRARY.put(`u/${id}/a/v1/orig`, "x");
    await env.LIBRARY.put(`purged/${id}`, JSON.stringify({ purgedAt: Date.now(), resweepAfter: 1 }));
    const left = async () => (await keysUnder(env.LIBRARY, `u/${id}/`)).length;
    await afterRestore();
    await resweepTombstones(env, budget(), Date.now());
    expect(await left(), "resweepTombstones").toBe(1);
    await sweepOrphans(env, { rounds: 5000 }, Date.now());
    expect(await left(), "sweepOrphans").toBe(1);
    await env.LIBRARY.delete(`purged/${id}`);
    await env.LIBRARY.delete(`u/${id}/a/v1/orig`);
  });

  it("LIB-08 the Status page says that deletion is held after a restore", async () => {
    const owner = await admin();
    const held = async () =>
      (await api<{ restoreHeld: boolean }>("/api/admin/status", cookie(owner.sid))).body.restoreHeld;
    expect(await held()).toBe(false);
    await afterRestore();
    expect(await held()).toBe(true);
  });

  it("LIB-08 an unchecked lift needs a reason, and the Worker logs it", async () => {
    const files = (import.meta as unknown as Glob).glob("../tools/after-restore.mjs", { eager: true });
    const tool = Object.values(files)[0] as { liftBecause(reason: string): string };
    expect(() => tool.liftBecause(" ")).toThrow("reason");
    await afterRestore();
    await d1(tool.liftBecause("it's only the stored number"));
    const warned = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    expect(await tick()).toBe("clear");
    expect(warned.mock.calls).toEqual([
      [JSON.stringify({ evt: "restore_guard_lifted", unchecked: "it's only the stored number" })],
    ]);
  });

  it("LIB-08 the cron never raises the number over a restore; undoing the restore ends the hold by itself", async () => {
    expect([await tick(), await allowed()]).toEqual(["clear", true]);
    const newest = (await one("SELECT value FROM setting WHERE key = 'restore_guard'"))?.value;
    await afterRestore();
    expect([await tick(), await tick(), await allowed()]).toEqual(["held", "held", false]);
    await d1("UPDATE setting SET value = ? WHERE key = 'restore_guard'", newest);
    expect([await allowed(), await tick()]).toEqual([true, "clear"]);
  });

  it("LIB-08 a tick that stopped between its two writes is made good by the next one", async () => {
    await d1("UPDATE setting SET value = '2000' WHERE key = 'restore_guard'");
    expect([await allowed(), await tick(3000)]).toEqual([true, "clear"]);
    expect(await (await env.LIBRARY.get("guard/restore"))?.text()).toBe("3000");
  });

  const broken = () => {
    throw new Error("down");
  };
  it.each([
    ["the database is unreadable", async () => ({ ...env, DB: { prepare: broken } })],
    ["the bucket is unreadable", async () => ({ ...env, LIBRARY: { get: broken } })],
    ["the stored object is empty", async () => void (await env.LIBRARY.put("guard/restore", ""))],
    ["the stored object is gone", async () => void (await env.LIBRARY.delete("guard/restore"))],
    ["the database number is gone", () => d1("DELETE FROM setting WHERE key = 'restore_guard'")],
    ["the database number is no number", () => d1("UPDATE setting SET value = 'x' WHERE key = 'restore_guard'")],
  ])("LIB-08 nothing is deleted while %s", async (_name, spoil) => {
    const made = await spoil();
    expect(await mayDelete((Array.isArray(made) ? env : (made ?? env)) as typeof env)).toBe(false);
  });

  it("LIB-08 the first run ever starts the pair and deletes nothing before it; a pair lost later is never started again", async () => {
    const lose = async () => {
      await d1("DELETE FROM setting WHERE key = 'restore_guard'");
      await env.LIBRARY.delete("guard/restore");
    };
    let ran = false;
    const startGuard = async () => {
      ran = true;
    };
    const witness = { guardStarted: async () => ran, startGuard };
    await lose();
    expect([await guardState(env, witness), await allowed()]).toEqual(["new", false]);
    expect([await tickGuard(env, witness, 5000), await allowed(), ran]).toEqual(["clear", true, true]);
    await lose();
    expect([await tickGuard(env, witness, 6000), await tickGuard(env, witness, 7000)]).toEqual(["held", "held"]);
    expect([await guardState(env, witness), await allowed()]).toEqual(["held", false]);
    // The real witness is the Directory's: this file's first tick told it.
    expect(await directoryStub(env).guardStarted()).toBe(true);
  });

  it("LIB-08 the tool's lift ends the hold at the next tick, even with both numbers lost, and deletion resumes; an old lift does nothing", async () => {
    const files = (import.meta as unknown as Glob).glob("../tools/after-restore.mjs", { eager: true });
    const { LIFT } = Object.values(files)[0] as { LIFT: string };
    const u = await member();
    const f = await libFile(u.id, { trashed_at: 1, purge_after: 2 });
    const purge = () => purgeDueFiles(env, { userId: u.id, budget: budget() }, purgeDeps(Date.now()));
    await d1("DELETE FROM setting WHERE key = 'restore_guard'");
    await env.LIBRARY.delete("guard/restore");
    await d1(LIFT);
    await d1("UPDATE setting SET value = CAST(value - 3700000 AS TEXT) WHERE key = 'restore_guard_lift'");
    expect(await tick()).toBe("held");
    await d1(LIFT);
    await purge();
    expect(await env.LIBRARY.head(f.key)).not.toBeNull();
    expect(await tick()).toBe("clear");
    await purge();
    expect(await env.LIBRARY.head(f.key)).toBeNull();
    // Taken once: the next restore is held again.
    await afterRestore();
    expect(await tick()).toBe("held");
  });
});
