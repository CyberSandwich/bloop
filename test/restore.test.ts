// The restore rehearsal: a working day, the database put back to the morning, the Worker's own jobs run over it, then
// tools/after-restore.mjs's own statements, the lift, and the jobs again. The restore is every table's rows written
// back, as D1 does in place; R2 and the objects keep the evening's state, as they would. Project `worker`.
import { createScheduledController } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { expect, it } from "vitest";
import { clearDevMailbox, readDevMailbox } from "../src/worker/auth/email.ts";
import { configFor } from "../src/worker/config.ts";
import worker from "../src/worker/index.ts";
import { purgeUser } from "../src/worker/library/account-purge.ts";
import { retentionDepsFor } from "../src/worker/library/wiring.ts";
import { api, cookie, d1, fetchLink, member, session } from "./harness.ts";
import { libraryFile } from "./library-live.ts";

type Row = Record<string, unknown>;
type Rows = Record<string, Row[]>;
type Saved = { takenAt: number; guard?: unknown; copy?: true; schema?: string; tables: Rows };
type Plan = { purge: string[]; newer: number; steps: { table: string; put: Row[]; remove: Row[] }[] };
type Tool = {
  READS: string[];
  BLOBS: Record<string, string[]>;
  LIFT: string;
  rowsOf(results: Row[][]): Rows;
  APPLIED: string;
  planAfterRestore(saved: Saved, rows: Rows, o?: object): Plan;
  readsOf(skip?: string[]): { names: string[]; sql: string[] };
  farOff(saved: Saved, rows: Rows, o?: object): string | null;
  countOff(found: number, known: number): string | null;
  notAsListed(saved: Saved, rows: Rows, o?: object): string | null;
  GUARD: string;
  takenAfter(saved: { guard?: unknown }, guard: unknown): string | null;
  wrongTarget(saved: Saved, found: { guard: unknown; schema?: unknown; rows: number }, o?: object): string | null;
  heldBack(saved: Saved, now: number): Saved;
  usedUp(saved: { takenAt: number }, applied: unknown): string | null;
  markApplied(saved: { takenAt: number }): string;
  statementsFor(plan: Plan): string[];
};
// A glob, not an import: the test project's Worker types cannot check a tool's node code.
type Glob = { glob: (p: string, o: object) => object };
const files = (import.meta as unknown as Glob).glob("../tools/after-restore.mjs", { eager: true });
const tool = Object.values(files)[0] as Tool;

const DAY = 86_400_000;
const past = () => Date.now() - 1000;
const read = async () => tool.rowsOf(await Promise.all(tool.READS.map((sql) => d1(sql))));
const one = async (sql: string, ...binds: unknown[]) => (await d1(sql, ...binds))[0];
const cron = (expression: string) =>
  worker.scheduled(createScheduledController({ cron: expression, scheduledTime: Date.now() }), env);
/** Two days of the jobs that delete. */
const jobs = async () => {
  for (const c of ["*/5 * * * *", "0 * * * *", "30 3 * * *", "*/5 * * * *", "0 * * * *", "30 3 * * *"]) await cron(c);
};
const objects = async () => (await env.LIBRARY.list({ prefix: "u/" })).objects.map((o) => o.key).sort();
const health = async () => (await api("/api/health")).status;
const sizes = (plan: Plan) => plan.steps.reduce((n, s) => n + s.put.length + s.remove.length, plan.purge.length);

/** Every table as it is now, and the way back to it. */
async function snapshot(): Promise<() => Promise<void>> {
  const names = (
    await d1("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT GLOB '_cf*' AND name NOT GLOB 'sqlite*'")
  ).map((r) => String(r.name));
  const kept = await Promise.all(names.map(async (name) => ({ name, rows: await d1(`SELECT * FROM ${name}`) })));
  return async () => {
    await env.DB.batch([
      env.DB.prepare("PRAGMA defer_foreign_keys = ON"),
      ...names.map((name) => env.DB.prepare(`DELETE FROM ${name}`)),
      ...kept.flatMap(({ name, rows }) =>
        rows.map((row) => {
          const columns = Object.keys(row);
          const marks = columns.map(() => "?").join(", ");
          return env.DB.prepare(`INSERT INTO ${name} (${columns.join(", ")}) VALUES (${marks})`).bind(
            ...columns.map((c) => (Array.isArray(row[c]) ? new Uint8Array(row[c] as number[]) : row[c])),
          );
        }),
      ),
    ]);
  };
}

async function morning() {
  const [amy, ben, dan, eve] = [await member(), await member(), await member(), await member()];
  const trashed = await libraryFile(ben.id, { trashed_at: past() - 30 * DAY, purge_after: past() });
  const emptied =
    "INSERT INTO library_folder (id, user_id, parent_id, name, created_at, updated_at) VALUES ('ben-old', ?, NULL, 'Old', 1, 1)";
  await d1(emptied, ben.id);
  const shown = await libraryFile(ben.id, { folder_id: "ben-old" });
  const removed = await libraryFile(ben.id);
  const key = `u/${eve.id}/up/v1/orig`;
  const multi = await env.LIBRARY.createMultipartUpload(key);
  await d1(
    `INSERT INTO upload (id, owner_kind, user_id, file_id, bucket, r2_key, r2_upload_id, name, ext, bytes, part_bytes, parts, fingerprint, created_at, expires_at)
     VALUES ('up', 'library', ?, 'up', 'library', ?, ?, 'Talk.pdf', 'pdf', 5, 5, 1, 'f', 1, 2)`,
    ...[eve.id, key, multi.uploadId],
  );
  await d1("INSERT INTO passkey VALUES ('lost-phone', ?, x'00ff', 0, NULL, NULL, 1, 'Phone', 1, NULL)", ben.id);
  await d1(
    "INSERT INTO invite (id, token_hash, email_norm, email, created_at, expires_at) VALUES ('inv', 'h', 'i@x.test', 'i@x.test', 1, ?)",
    Date.now() + DAY,
  );
  await d1("UPDATE app_user SET status = 'deleting', delete_after = ? WHERE id = ?", past(), dan.id);
  const danFile = await libraryFile(dan.id);
  const amyFile = await libraryFile(amy.id);
  return { amy, ben, dan, eve, trashed, shown, removed, multi, upload: key, danFile, amyFile };
}

async function workingDay(m: Awaited<ReturnType<typeof morning>>) {
  const config = configFor(env);
  if (!config.ok) throw new Error("config");
  // Amy's account is erased, and the same person joins again.
  await d1("UPDATE app_user SET status = 'purging' WHERE id = ?", m.amy.id);
  expect(await purgeUser(env, m.amy.id, { rounds: 50 }, await retentionDepsFor(env, config.config))).toBe("purged");
  const again = await member(m.amy.email);
  const againFile = await libraryFile(again.id);
  // Cat joins, with a folder in a folder and a file in it.
  const cat = await member();
  const folder =
    "INSERT INTO library_folder (id, user_id, parent_id, name, created_at, updated_at) VALUES (?, ?, ?, ?, 1, 1)";
  await d1(folder, "a-in", cat.id, null, "In");
  await d1(folder, "z-top", cat.id, null, "It's");
  await d1("UPDATE library_folder SET parent_id = 'z-top' WHERE id = 'a-in'");
  const catFile = await libraryFile(cat.id, { folder_id: "a-in" }, "cat's");
  // Ben: a file out of the trash, one disabled, one deleted for good, a lost phone's passkey removed, suspended.
  await d1("UPDATE library_file SET trashed_at = NULL, purge_after = NULL WHERE id = ?", m.trashed.id);
  await d1("UPDATE library_file SET disabled_at = 7, disabled_reason = 'report' WHERE id = ?", m.shown.id);
  await d1("UPDATE library_file SET folder_id = NULL WHERE id = ?", m.shown.id);
  await d1("DELETE FROM library_folder WHERE id = 'ben-old'");
  await d1("DELETE FROM library_file WHERE id = ?", m.removed.id);
  await env.LIBRARY.delete(m.removed.key);
  await d1("DELETE FROM passkey WHERE id = 'lost-phone'");
  await d1("INSERT INTO passkey VALUES ('new-phone', ?, x'00ff10', 0, NULL, NULL, 1, 'New', 2, NULL)", m.ben.id);
  await d1("UPDATE app_user SET suspended_at = 9 WHERE id = ?", m.ben.id);
  // Dan cancels the deletion; Eve's upload finishes.
  await d1("UPDATE app_user SET status = 'active', delete_after = NULL WHERE id = ?", m.dan.id);
  await m.multi.complete([await m.multi.uploadPart(1, "hello")]);
  await d1("UPDATE upload SET completed_at = 3 WHERE id = 'up'");
  await d1(
    `INSERT INTO library_file (id, user_id, name, ext, bytes, r2_key, status, created_at, updated_at, crc32)
     SELECT 'up', user_id, name, ext, bytes, r2_key, 'ready', 3, 3, 1 FROM upload WHERE id = 'up'`,
  );
  const withdrawn = Date.now();
  // An invite is withdrawn, an address blocked, a report made with a hold, a switch turned off.
  await d1("UPDATE invite SET revoked_at = ? WHERE id = 'inv'", withdrawn);
  await d1("INSERT INTO email_block VALUES ('hash', 'abuse', 1)");
  await d1(
    "INSERT INTO report (id, created_at, channel, category, detail) VALUES ('rep', 1, 'form', 'other', 'It''s bad')",
  );
  await d1(
    "INSERT INTO hold (id, file_id, bucket, r2_key, created_at, release_after, copied_at) VALUES ('hol', 'x', 'library', 'h/hol', 1, 9e15, 1)",
  );
  await d1("INSERT INTO setting (key, value, updated_at) VALUES ('switch.uploads', 'off', 1)");
  return { again, againFile, cat, catFile, withdrawn };
}

it("LIB-08 a restore, the jobs, the tool, the lift and the jobs again: nobody loses a file, and nobody erased, barred or signed out is back", async () => {
  const m = await morning();
  await cron("*/5 * * * *");
  const putBack = await snapshot();
  const day = await workingDay(m);
  // A later raise of the guard than the morning's.
  await new Promise((r) => setTimeout(r, 5));
  await cron("*/5 * * * *");
  const saved = { takenAt: Date.now(), tables: await read() };
  const evening = await objects();
  clearDevMailbox();

  await putBack();
  await jobs();
  expect([await health(), await objects()]).toEqual([503, evening]);
  expect((await one("SELECT status FROM app_user WHERE id = ?", m.dan.id))?.status).toBe("deleting");

  const plan = tool.planAfterRestore(saved, await read());
  expect([plan.purge, plan.newer]).toEqual([[m.amy.id], 0]);
  for (const sql of tool.statementsFor(plan)) await d1(sql);
  expect(sizes(tool.planAfterRestore(saved, await read()))).toBe(0);
  expect(await d1("SELECT * FROM phone_session")).toEqual([]);

  await d1(tool.LIFT);
  await jobs();
  expect(await objects()).toEqual(evening);
  expect(await one("SELECT id FROM app_user WHERE id = ?", m.amy.id)).toBeUndefined();
  expect(readDevMailbox(m.amy.email)).toEqual([]);
  expect(await one("SELECT status, suspended_at FROM app_user WHERE id = ?", m.ben.id)).toEqual({
    status: "active",
    suspended_at: 9,
  });
  expect((await one("SELECT disabled_at FROM library_file WHERE id = ?", m.shown.id))?.disabled_at).toBe(7);
  expect(await d1("SELECT id, public_key FROM passkey WHERE user_id = ? AND name != 'Passkey'", m.ben.id)).toEqual([
    { id: "new-phone", public_key: [0, 255, 16] },
  ]);
  expect((await one("SELECT revoked_at FROM invite WHERE id = 'inv'"))?.revoked_at).toBe(day.withdrawn);
  expect((await one("SELECT value FROM setting WHERE key = 'switch.uploads'"))?.value).toBe("off");

  // Who joined after the restore point signs in and opens the file.
  for (const [who, file, body] of [
    [day.cat, day.catFile, "cat's"],
    [day.again, day.againFile, "hello"],
  ] as const) {
    const sid = await session(who.id);
    const made = await api<{ base: string }>(`/api/library/${file.id}/preview`, {
      ...cookie(sid),
      body: { asset: "original" },
    });
    expect(made.status, JSON.stringify(made.body)).toBe(200);
    expect(await (await fetchLink(new URL(made.body.base, "http://localhost:8787").href)).text()).toBe(body);
  }
});

it("LIB-08 the tool refuses a list of other accounts, and repairs one table alone by adding what is missing", async () => {
  const m = await member();
  const lost = await libraryFile(m.id, { trashed_at: 1, purge_after: 2 });
  const changed = await libraryFile(m.id);
  const old = { takenAt: Date.now(), tables: await read() };
  await d1("DELETE FROM library_file WHERE id = ?", lost.id);
  await d1("UPDATE library_file SET name = 'New.pptx' WHERE id = ?", changed.id);
  const later = await libraryFile(m.id);
  const rows = await read();
  const plan = tool.planAfterRestore(old, rows, { only: ["library_file"], missing: true });
  expect(plan.steps.map((s) => [s.table, s.put.map((r) => r.id), s.remove.length])).toEqual([
    ["library_file", [lost.id], 0],
  ]);
  for (const sql of tool.statementsFor(plan)) await d1(sql);
  // In the Trash then, its date long past: it is not deleted the moment it is back.
  expect((await one("SELECT purge_after AS at FROM library_file WHERE id = ?", lost.id))?.at).toBeGreaterThan(
    past() + 29 * DAY,
  );
  const names = await d1("SELECT id, name FROM library_file WHERE user_id = ? ORDER BY rowid", m.id);
  expect(names.map((r) => r.id).sort()).toEqual([lost.id, changed.id, later.id].sort());
  expect(names.find((r) => r.id === changed.id)?.name).toBe("New.pptx");
  const other = { takenAt: old.takenAt, tables: { ...old.tables, app_user: [] } };
  expect(() => tool.planAfterRestore(other, rows)).toThrow("share no account");
});

it("LIB-08 every BLOB column the tool copies is read as hex, and every table it knows exists", async () => {
  const found: Record<string, string[]> = {};
  for (const sql of tool.READS) {
    const table = / FROM (\w+)/.exec(sql)?.[1] ?? "";
    const columns = await d1(`SELECT name, type FROM pragma_table_info('${table}')`);
    expect(columns.length, table).toBeGreaterThan(0);
    const blobs = columns.filter((c) => c.type === "BLOB").map((c) => String(c.name));
    if (blobs.length) found[table] = blobs;
  }
  expect(tool.BLOBS).toEqual(found);
});

const people = (n: number, from = 0) => Array.from({ length: n }, (_, i) => ({ id: `u${from + i}`, created_at: 1 }));
const papers = (n: number, user: string) =>
  Array.from({ length: n }, (_, i) => ({ id: `${user}-f${i}`, user_id: user, created_at: 1 }));
const list = (app_user: Row[], library_file: Row[] = []) => ({ takenAt: 1000, tables: { app_user, library_file } });

it("LIB-08 a list far off from the database, in accounts or in files of people who are still members, is refused", () => {
  const far = (saved: Saved, rows: Saved, o?: object) => tool.farOff(saved, rows.tables, o);
  // Saved from a damaged table: 39 of 40 accounts look deleted since.
  expect(far(list(people(1)), list(people(40)))).toMatch(/39 of the 40 accounts in the database are missing/);
  // Restored to the wrong moment, or the wrong database.
  expect(far(list(people(40)), list(people(1)))).toMatch(/39 of the 40 accounts in the list are missing/);
  // A few deletions are the ordinary case, however small or large the site is.
  expect(far(list(people(2)), list(people(5)))).toBeNull();
  expect(far(list(people(90)), list(people(100)))).toBeNull();
  expect(far(list(people(89)), list(people(100)))).toMatch(/11 of the 100/);
  // Accounts made after the list was taken are not deletions.
  const later = people(20, 20).map((p) => ({ ...p, created_at: 2000 }));
  expect(far(list(people(20)), list([...people(20), ...later]))).toBeNull();

  // Fifty files gone from a member who stayed; then the same fifty gone with the account that held them.
  const files = [...papers(50, "u0"), ...papers(60, "u1")];
  const damaged = list(people(20), papers(60, "u1"));
  expect(far(damaged, list(people(20), files))).toMatch(/50 of the 110 files in the database are missing/);
  expect(far(damaged, list(people(20), files), { skip: ["library_file"] })).toBeNull();
  expect(far(list(people(19, 1), papers(60, "u1")), list(people(20), files))).toBeNull();
  // Adding rows back deletes nothing, and is for a database that lost many.
  expect(far(list(people(40)), list(people(1)), { missing: true })).toBeNull();

  expect(tool.countOff(1, 40)).toMatch(/holds 1 accounts, 40 were last known/);
  expect([tool.countOff(38, 40), tool.countOff(43, 40)]).toEqual([null, null]);
});

it("LIB-08 a list whose lift was written is refused from then on, and the mark is never copied into a list", async () => {
  const applied = async () => (await one(tool.APPLIED))?.value;
  expect(tool.usedUp({ takenAt: 1000 }, await applied())).toBeNull();
  await d1(tool.markApplied({ takenAt: 1000 }));
  await d1(tool.markApplied({ takenAt: 1000 }));
  expect(tool.usedUp({ takenAt: 1000 }, await applied())).toMatch(/already applied/);
  expect(tool.usedUp({ takenAt: 999 }, await applied())).toMatch(/already applied/);
  expect(tool.usedUp({ takenAt: 1001 }, await applied())).toBeNull();
  expect((await read()).setting?.map((r) => r.key)).not.toContain("after_restore_list");
});

it("LIB-08 a list saved after the restore never lifts the hold: it equals the database, so nothing else would show it", async () => {
  await cron("*/5 * * * *");
  const guard = async () => (await one(tool.GUARD))?.value;
  const today = { guard: await guard() };
  expect(Number(today.guard)).toBeGreaterThan(1);
  await d1("UPDATE setting SET value = '1' WHERE key = 'restore_guard'");
  const then = { guard: await guard() };
  expect(tool.takenAfter(then, await guard())).toMatch(/not saved before this restore/);
  expect(tool.takenAfter({}, await guard())).toMatch(/not saved before this restore/);
  expect(tool.takenAfter({ guard: null }, undefined)).toMatch(/not saved before this restore/);
  expect(tool.takenAfter(today, await guard())).toBeNull();
  // Restored to before the guard's first run.
  expect(tool.takenAfter(today, undefined)).toBeNull();
  await d1("UPDATE setting SET value = ? WHERE key = 'restore_guard'", today.guard);
});

it("LIB-08 the lift is refused while a row that decides a deletion differs from the list", async () => {
  const u = await member();
  const f = await libraryFile(u.id);
  const saved = { takenAt: Date.now(), tables: await read() };
  expect(tool.notAsListed(saved, await read())).toBeNull();
  await d1("UPDATE library_file SET trashed_at = 1, purge_after = 2 WHERE id = ?", f.id);
  expect(tool.notAsListed(saved, await read())).toMatch(/library_file \(1\)/);
  expect(tool.notAsListed(saved, await read(), { skip: ["library_file"] })).toBeNull();
  await d1("UPDATE library_file SET trashed_at = NULL, purge_after = NULL WHERE id = ?", f.id);
  // The jobs write settings and conversions while the hold lasts: those never stop a lift.
  await d1("INSERT OR REPLACE INTO setting (key, value, updated_at) VALUES ('switch.export', 'off', 1)");
  expect(tool.notAsListed(saved, await read())).toBeNull();
  await d1("DELETE FROM setting WHERE key = 'switch.export'");
  const erased = { takenAt: saved.takenAt, tables: { ...saved.tables } };
  erased.tables.app_user = (saved.tables.app_user ?? []).filter((r) => r.id !== u.id);
  erased.tables.library_file = (saved.tables.library_file ?? []).filter((r) => r.user_id !== u.id);
  expect(tool.notAsListed(erased, await read())).toMatch(/app_user \(1\)/);
});

it("LIB-08 a table that cannot be read is left out of the list, and then has to be left out of the plan", async () => {
  const { names, sql } = tool.readsOf(["library_link", "app_user"]);
  expect([names.length, sql.length]).toEqual([tool.READS.length - 2, tool.READS.length - 2]);
  expect(sql.join()).not.toMatch(/ FROM (library_link|app_user)/);
  const tables = await read();
  const { library_link: _, app_user: __, ...rest } = tables;
  const saved = { takenAt: Date.now(), tables: rest };
  expect(() => tool.planAfterRestore(saved, tables, { skip: ["app_user"] })).toThrow("no library_link");
  expect(() => tool.planAfterRestore(saved, tables, { skip: ["library_link"] })).toThrow("no app_user");
  expect(sizes(tool.planAfterRestore(saved, tables, { skip: ["library_link", "app_user"] }))).toBe(0);
  expect(() => tool.readsOf(["library_lnk"])).toThrow("no such table");
});

// Break: write the names in the list's order, and the index that allows an account one current name refuses the new one.
it("LIB-08 an account that changed its public name since the restore point has the new one again", async () => {
  const m = await member();
  const name =
    "INSERT INTO public_name (skeleton, name, user_id, current, until, created_at) VALUES (?1, ?1, ?2, ?3, ?4, 1)";
  await d1(name, "a-new-name", m.id, 1, null);
  await d1(name, "the-old-name", m.id, 0, 9);
  const saved = { takenAt: Date.now(), tables: await read() };
  await d1("DELETE FROM public_name WHERE skeleton = 'a-new-name'");
  await d1("UPDATE public_name SET current = 1, until = NULL WHERE skeleton = 'the-old-name'");
  for (const sql of tool.statementsFor(tool.planAfterRestore(saved, await read()))) await d1(sql);
  expect(sizes(tool.planAfterRestore(saved, await read()))).toBe(0);
});

// Break: a list is written over a live database that nobody restored, and a day of members' changes is gone.
it("LIB-08 a list is refused by a database that was not restored, and a copy by any but an empty one at its own migration", () => {
  const listed: Saved = { takenAt: 1, guard: "5", tables: {} };
  const copy: Saved = { ...listed, copy: true, schema: "0031" };
  const fresh = { guard: undefined, schema: "0031", rows: 0 };
  expect(tool.wrongTarget(listed, { guard: "4", rows: 9 })).toBeNull();
  expect(tool.wrongTarget(listed, { guard: "5", rows: 9 })).toMatch(/not saved before this restore/);
  expect(tool.wrongTarget(listed, { guard: "6", rows: 9 }, { missing: true })).toBeNull();
  expect(tool.wrongTarget(listed, { guard: undefined, rows: 9 }, { missing: true })).toMatch(/never run/);
  expect(tool.wrongTarget({ ...listed, guard: null }, { guard: undefined, rows: 9 })).toMatch(/no number/);
  expect(tool.wrongTarget(copy, fresh)).toBeNull();
  for (const o of [{}, { missing: true }])
    expect(tool.wrongTarget(copy, { ...fresh, guard: "4", rows: 1 }, o)).toMatch(/new database only/);
  expect(tool.wrongTarget(copy, { ...fresh, schema: "0032" })).toMatch(
    /after migration 0031, this database is at 0032/,
  );
  expect(tool.wrongTarget({ ...copy, guard: null }, fresh)).toMatch(/no number/);
});

// Break: a file or an account its owner took back after the copy is deleted by the first job after the lift.
it("LIB-08 nothing a copy brings back is due for deletion within 30 days, and later dates stay", () => {
  const now = Date.now();
  const tables = {
    app_user: [{ id: "u", delete_after: 1 }],
    library_file: [
      { id: "f", purge_after: now },
      { id: "g", purge_after: now + 40 * DAY },
      { id: "h", purge_after: null },
    ],
    // A copy of a reported file, kept longer since; 0 says it is already being deleted.
    hold: [
      { id: "k", release_after: 1 },
      { id: "l", release_after: 0 },
    ],
  };
  expect(tool.heldBack({ takenAt: 1, tables }, now).tables).toEqual({
    app_user: [{ id: "u", delete_after: now + 30 * DAY }],
    library_file: [
      { id: "f", purge_after: now + 30 * DAY },
      { id: "g", purge_after: now + 40 * DAY },
      { id: "h", purge_after: null },
    ],
    hold: [
      { id: "k", release_after: now + 30 * DAY },
      { id: "l", release_after: 0 },
    ],
  });
});
