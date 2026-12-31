// After a database restore: brings the restored database back to what a list saved just BEFORE the restore says, table by
// table. Accounts erased since are marked `purging`, so the Worker's hourly job erases them again; members, files,
// folders, links, passkeys, sign-ins, reports, holds and settings made since come back, and what was removed since goes.
// Everyone is signed out. `save` also reads rows out of an old state, to repair today's database from (`--only`,
// `--missing`). The list holds personal data: keep it in a private folder outside the repo and delete it when done.
//   node tools/after-restore.mjs save  --db <name> --list <new file> <where> --known <accounts last seen>    before it
//   node tools/after-restore.mjs plan  --db <name> --list <file> <where>        after it: counts, writes nothing
//   node tools/after-restore.mjs apply --db <name> --list <file> <where> --expect <rows to delete, from plan>
//   node tools/after-restore.mjs fetch --copy <time> --list <new file> <where>  a daily copy (src/worker/library/db-copy.ts) as a list
//   node tools/after-restore.mjs lift  --db <name> --list <file> <where>        last: lets the Worker delete files again
// <where> is `--local <persist dir>` or `--remote`; writing to the database wrangler.jsonc names also needs `--live`.
// `--skip a,b` leaves out tables the damage is in; `--only a,b` takes no others; `--missing` only adds rows that are gone,
// with 30 days before a deletion date of theirs counts.
// Refused: writing to a database that was not restored since the list was saved, unless rows are only added (`--missing`);
// a copy for any database but an empty one at the copy's own migration, which no flag changes; a list far off from the database or the known count (`--many` when that is right), a list used before, and a lift while rows still differ (`--unchecked "<reason>"` when there is no list; the Worker logs the reason).
// `apply` writes all or nothing, from `<list>.sql`: one that stopped is run again, from `plan` on; if none is, delete that file.
// Exit 0 done, 1 refused or failed. Keep the site closed from before `save` until `lift` has worked. Wait six
// minutes before a restore, with the site closed. After a restore the
// Worker deletes no file (src/worker/library/restore-guard.ts); `lift` ends that, so a wrong row then costs a file.
import { spawnSync } from "node:child_process";
import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { parseArgs } from "node:util";
import { BLOBS, GUARD, joinCopy, NAMES, READS, rowsOf, SCHEMA, TABLES } from "../src/worker/library/restore-tables.ts";
import { fail, ROOT } from "./lib.mjs";
import { configArgs, wranglerEntry } from "./pinned-wrangler.mjs";

export { BLOBS, GUARD, READS, rowsOf };

/** @typedef {import("../src/worker/library/restore-tables.ts").Row} Row */
/** @typedef {import("../src/worker/library/restore-tables.ts").Rows} Rows */
/** @typedef {import("../src/worker/library/restore-tables.ts").Saved} Saved */
/** @typedef {{table: string, put: Row[], remove: Row[]}} Step */
/** @typedef {{purge: string[], steps: Step[], newer: number}} Plan */
/** @typedef {{only?: string[] | undefined, skip?: string[] | undefined, missing?: boolean | undefined}} Options */

/** Rows of these are pointed to by rows that only a later write moves away, so theirs are removed last. */
const REMOVED_LAST = ["library_folder", "room", "org"];
/** @param {string[]} tables */
function known(tables) {
  const unknown = tables.find((t) => !NAMES.includes(t));
  if (unknown !== undefined) throw new Error(`no such table here: ${unknown}`);
}
/** The reads without the tables left out: one that cannot be read would stop them all. @param {string[]} [skip] */
export function readsOf(skip = []) {
  known(skip);
  const names = NAMES.filter((t) => !skip.includes(t));
  return { names, sql: names.map((t) => /** @type {string} */ (READS[NAMES.indexOf(t)])) };
}
/** A row added back to today's database, or loaded from a copy, gets this long before its own deletion date counts again. */
const GRACE_MS = 30 * 86_400_000;
/** The Worker's next five-minute run takes it; the database's own clock dates it, and it counts for an hour.
 * @param {string} by a SQL value: why the check was skipped, for the Worker's log, or NULL */
const lift = (by) =>
  `INSERT OR REPLACE INTO setting (key, value, updated_at, updated_by) VALUES ('restore_guard_lift', CAST(unixepoch() * 1000 AS TEXT), unixepoch() * 1000, ${by})`;
export const LIFT = lift("NULL");
/** The lift without a list to check against, as when only the guard's stored number is lost.
 * @param {string} reason */
export function liftBecause(reason) {
  if (!/^[^\p{Cc}]{5,200}$/u.test(reason.trim()))
    throw new Error("--unchecked needs the reason in words, 5 to 200 characters");
  return lift(literal(reason.trim()));
}
/** What decides whether a file is deleted. The jobs go on writing to the other tables while the hold lasts. */
const DECIDES = ["app_user", "library_folder", "library_file", "library_link", "upload", "hold"];
/** D1 takes 100 KB a statement. */
const STATEMENT_BYTES = 90_000;
/** D1 answers a query with 50 MB at most; a file with its conversion is about 2 KB, a row never over 2 MB. */
const PAGE_ROWS = 4000;

/** @param {Row} row @param {number} now @returns {Row} */
function notYetDue(row, now) {
  const out = { ...row };
  for (const c of ["purge_after", "delete_after"])
    if (typeof out[c] === "number" && out[c] < now + GRACE_MS) out[c] = now + GRACE_MS;
  // A hold at 0 is already on its way out.
  if (Number(out.release_after) > 0) out.release_after = Math.max(Number(out.release_after), now + GRACE_MS);
  return out;
}

/** A copy's list with no deletion due for 30 days: its owner may have taken the file or account back since the copy.
 * Done once, as the list is written, so that what is loaded equals the list. @param {Saved} saved @param {number} now @returns {Saved} */
export const heldBack = (saved, now) => ({
  ...saved,
  tables: Object.fromEntries(Object.entries(saved.tables).map(([t, rows]) => [t, rows.map((r) => notYetDue(r, now))])),
});

/** @param {string} table @param {Row} row */
const keyOf = (table, row) =>
  JSON.stringify(TABLES[/** @type {keyof typeof TABLES} */ (table)].map((/** @type {string} */ k) => row[k]));

/** Folders with each parent before its children. @param {Row[]} rows @returns {Row[]} */
function parentsFirst(rows) {
  const left = new Map(rows.map((r) => [r.id, r]));
  /** @type {Row[]} */
  const out = [];
  const take = (/** @type {Row | undefined} */ row) => {
    if (!row || !left.delete(row.id)) return;
    take(left.get(row.parent_id));
    out.push(row);
  };
  for (const row of rows) take(row);
  return out;
}

/** The order the rows can be written in. An account has one current name, so the one it left goes before the new one.
 * @param {string} table @param {Row[]} rows @returns {Row[]} */
function inOrder(table, rows) {
  if (table === "library_folder") return parentsFirst(rows);
  return table === "public_name" ? rows.toSorted((a, b) => Number(a.current === 1) - Number(b.current === 1)) : rows;
}

/** What the restored rows need to match the list.
 * @param {Saved} saved @param {Rows} restored @param {Options} [options] @returns {Plan} */
export function planAfterRestore(saved, restored, { only, skip = [], missing = false } = {}) {
  known([...(only ?? []), ...skip]);
  const was = saved.tables.app_user && new Set(saved.tables.app_user.map((a) => a.id));
  const accounts = restored.app_user ?? [];
  // Nothing in common means a wrong or empty list, and following it would erase every account.
  if (was && accounts.length > 0 && !accounts.some((a) => was.has(a.id)))
    throw new Error("the list and the database share no account: wrong list or wrong database");
  /** @type {Plan} */
  const plan = { purge: [], steps: [], newer: 0 };
  for (const table of NAMES.filter((t) => (only?.includes(t) ?? true) && !skip.includes(t))) {
    const rows = saved.tables[table];
    if (!rows) throw new Error(`the list has no ${table}`);
    const now = new Map((restored[table] ?? []).map((r) => [keyOf(table, r), r]));
    const kept = new Set(rows.map((r) => keyOf(table, r)));
    const changed = rows.filter((r) => {
      const at = now.get(keyOf(table, r));
      return !at || (!missing && Object.keys(r).some((c) => JSON.stringify(r[c]) !== JSON.stringify(at[c])));
    });
    const put = missing ? changed.map((r) => notYetDue(r, Date.now())) : changed;
    let remove = missing ? [] : [...now].flatMap(([key, r]) => (kept.has(key) ? [] : [r]));
    if (table === "app_user") {
      // An account made after the list was taken is new, not erased.
      plan.newer = remove.filter((a) => Number(a.created_at) > saved.takenAt).length;
      plan.purge = remove
        .filter((a) => Number(a.created_at) <= saved.takenAt && !(a.status === "purging" && a.email_norm === null))
        .map((a) => String(a.id));
      remove = [];
    }
    plan.steps.push({ table, put: inOrder(table, put), remove });
  }
  return plan;
}

/** A handful is ordinary at any size; past that, more than a tenth is a damaged list or the wrong database.
 * @param {number} off @param {number} of */
const tooMany = (off, of) => off > 3 && off > of / 10;

/** Why this list must not be followed, or null: one saved from a damaged table takes accounts or files that are fine.
 * @param {Saved} saved @param {Rows} restored @param {Options} [options] @returns {string | null} */
export function farOff(saved, restored, { only, skip = [], missing = false } = {}) {
  if (missing) return null;
  const inScope = (/** @type {string} */ t) => (only?.includes(t) ?? true) && !skip.includes(t);
  const ids = (/** @type {Row[] | undefined} */ rows) => new Set((rows ?? []).map((r) => r.id));
  const [listed, held] = [ids(saved.tables.app_user), ids(restored.app_user)];
  if (inScope("app_user")) {
    const gone = (restored.app_user ?? []).filter((a) => Number(a.created_at) <= saved.takenAt && !listed.has(a.id));
    if (tooMany(gone.length, held.size))
      return `${gone.length} of the ${held.size} accounts in the database are missing from the list: was it saved from a damaged table?`;
    const lost = [...listed].filter((id) => !held.has(id)).length;
    if (tooMany(lost, listed.size))
      return `${lost} of the ${listed.size} accounts in the list are missing from the database: wrong restore point or wrong database?`;
  }
  if (inScope("library_file")) {
    const files = ids(saved.tables.library_file);
    const now = restored.library_file ?? [];
    // An erased account takes its files along; only a member who stayed can lose them by mistake.
    const members = saved.tables.app_user ? listed : held;
    const gone = now.filter((f) => members.has(f.user_id) && !files.has(f.id)).length;
    if (tooMany(gone, now.length))
      return `${gone} of the ${now.length} files in the database are missing from the list, though their owners are not: was it saved from a damaged table?`;
  }
  return null;
}

/** @param {number} found @param {number} last @returns {string | null} */
export const countOff = (found, last) =>
  tooMany(Math.abs(found - last), last)
    ? `the database holds ${found} accounts, ${last} were last known: is the table damaged?`
    : null;

/** Why the hold must not end yet, or null. @param {Saved} saved @param {Rows} restored @param {Options} [options]
 * @returns {string | null} */
export function notAsListed(saved, restored, { skip = [] } = {}) {
  const plan = planAfterRestore(saved, restored, { only: DECIDES, skip });
  const differ = plan.steps
    .map(({ table, put, remove }) => ({
      table,
      n: put.length + remove.length + (table === "app_user" ? plan.purge.length : 0),
    }))
    .filter(({ n }) => n > 0);
  return differ.length
    ? `the database is not as the list says in ${differ.map(({ table, n }) => `${table} (${n})`).join(", ")}: run plan and apply first`
    : null;
}

/** Only a list from before the restore holds a higher number than the database does now.
 * @param {{guard?: unknown}} saved @param {unknown} guard @returns {string | null} */
export const takenAfter = (saved, guard) =>
  Number(saved.guard ?? 0) > Number(guard ?? 0)
    ? null
    : "this list was not saved before this restore, so it cannot show what the restore changed";

/** Why this list must not be written to this database, or null. `--missing` takes nothing away, so there the guard only has to run.
 * @param {Saved} saved @param {{guard: unknown, schema?: unknown, rows: number}} found the database's own; `rows` of all but settings
 * @param {Options} [options] @returns {string | null} */
export function wrongTarget(saved, { guard, schema, rows }, { missing = false } = {}) {
  if (missing && !saved.copy)
    return Number(guard) > 0
      ? null
      : "the restore guard has never run on this database, or its number is lost: lift first";
  if (!(Number(saved.guard) > 0))
    return "the list holds no number of the restore guard, so nothing can show what it is older than";
  if (saved.copy && rows > 0)
    return "a copy loads into a new database only, and this one holds rows: after a load cut off before it was checked, start again with another new one";
  if (saved.copy && saved.schema !== schema)
    return `the copy was made after migration ${saved.schema}, this database is at ${schema}: migrate a new one up to exactly that first`;
  return takenAfter(saved, guard);
}

// The mark lives in the database, so the next restore takes it away with everything else written since.
export const APPLIED = "SELECT value FROM setting WHERE key = 'after_restore_list'";
/** @param {{takenAt: number}} saved */
export const markApplied = (saved) =>
  `INSERT OR REPLACE INTO setting (key, value, updated_at) VALUES ('after_restore_list', '${Number(saved.takenAt)}', ${Date.now()})`;
/** An applied list is old: following it again would undo what people chose since, a deletion request included.
 * @param {{takenAt: number}} saved @param {unknown} applied @returns {string | null} */
export const usedUp = (saved, applied) =>
  applied !== undefined && saved.takenAt <= Number(applied)
    ? "this list, or a newer one, was already applied to this database, and people may have changed their accounts since"
    : null;

/** @param {unknown} v @returns {string} */
function literal(v) {
  if (v === null || v === undefined) return "NULL";
  if (typeof v === "number" && Number.isFinite(v)) return String(v);
  // SQL text ends at a NUL, and people can send one.
  if (typeof v === "string" && v.includes("\0")) return `CAST(X'${Buffer.from(v).toString("hex")}' AS TEXT)`;
  if (typeof v === "string") return `'${v.replaceAll("'", "''")}'`;
  const hex = typeof v === "object" && "hex" in v ? v.hex : null;
  if (typeof hex === "string" && /^([0-9A-F]{2})*$/.test(hex)) return `X'${hex}'`;
  throw new Error("the list holds a value this cannot write");
}

/** @param {string} name */
const column = (name) => {
  if (!/^\w+$/.test(name)) throw new Error("the list holds a column that is not a name");
  return name;
};

/** One DELETE for as many rows as fit: folders point to each other, and the check comes at a statement's end.
 * @param {Step} step @returns {string[]} */
function removals({ table, remove }) {
  const keys = TABLES[/** @type {keyof typeof TABLES} */ (table)];
  /** @type {string[]} */
  const out = [];
  let list = "";
  for (const row of remove) {
    const one = `(${keys.map((/** @type {string} */ k) => literal(row[k])).join(", ")})`;
    if (list && list.length + one.length > STATEMENT_BYTES) {
      out.push(list);
      list = "";
    }
    list += list ? `, ${one}` : one;
  }
  if (list) out.push(list);
  return out.map((l) => `DELETE FROM ${table} WHERE (${keys.join(", ")}) IN (VALUES ${l})`);
}

/** The writes, safe to repeat until the lift. An erased account becomes `purging`, not `deleting`: nobody can sign in to it or cancel
 * it. Its address goes too, since the same person may have joined again. An upsert and never INSERT OR REPLACE: that
 * deletes the old row first, and an account's files and passkeys with it.
 * @param {Plan} plan @param {{signOut?: boolean}} [options] @returns {string[]} */
export function statementsFor({ purge, steps }, { signOut = true } = {}) {
  const last = steps.filter((s) => REMOVED_LAST.includes(s.table));
  const first = steps.filter((s) => !REMOVED_LAST.includes(s.table));
  return [
    ...purge.map((id) => `UPDATE app_user SET status = 'purging', email_norm = NULL WHERE id = ${literal(id)}`),
    ...first.reverse().flatMap(removals),
    ...steps.flatMap(({ table, put }) =>
      put.map((row) => {
        const names = Object.keys(row).map(column);
        const keys = TABLES[/** @type {keyof typeof TABLES} */ (table)].join(", ");
        const sets = names.map((n) => `${n} = excluded.${n}`).join(", ");
        const value = (/** @type {string} */ n) => {
          try {
            return literal(row[n]);
          } catch (e) {
            throw new Error(`${table} ${keyOf(table, row)}, ${n}: ${/** @type {Error} */ (e).message}`);
          }
        };
        return `INSERT INTO ${table} (${names.join(", ")}) VALUES (${names.map(value).join(", ")}) ON CONFLICT (${keys}) DO UPDATE SET ${sets}`;
      }),
    ),
    ...last.reverse().flatMap(removals),
    ...(signOut ? ["DELETE FROM phone_session"] : []),
  ];
}

/** Rows the plan deletes, accounts to erase included. @param {Plan} plan */
export const deletes = (plan) => plan.purge.length + plan.steps.reduce((n, s) => n + s.remove.length, 0);
/** @param {Plan} plan */
const writes = (plan) => deletes(plan) + plan.steps.reduce((n, s) => n + s.put.length, 0);

/**
 * Every row of the tables named, read in pages: small tables together, a large one alone and in key order.
 * @param {(sql: string) => Row[][]} ask runs statements and gives each one's rows
 * @param {string[]} names @param {string[]} reads @param {number} [pageRows] @returns {Rows} */
export function readPaged(ask, names, reads, pageRows = PAGE_ROWS) {
  const counts = ask(names.map((t) => `SELECT count(*) AS n FROM ${t}`).join(";\n")).map((r) => Number(r[0]?.n));
  /** @type {Row[][]} */
  const found = names.map(() => []);
  /** @type {number[]} */
  let together = [];
  let rows = 0;
  const flush = () => {
    if (together.length === 0) return;
    const answers = ask(together.map((i) => reads[i]).join(";\n"));
    for (const [n, i] of together.entries()) found[i] = answers[n] ?? [];
    together = [];
    rows = 0;
  };
  for (const [i, table] of names.entries()) {
    const count = counts[i] ?? 0;
    if (count <= pageRows) {
      if (rows + count > pageRows) flush();
      together.push(i);
      rows += count;
      continue;
    }
    const keys = TABLES[/** @type {keyof typeof TABLES} */ (table)];
    let after = "";
    for (;;) {
      const page = ask(`SELECT * FROM (${reads[i]})${after} ORDER BY ${keys.join(", ")} LIMIT ${pageRows}`)[0] ?? [];
      for (const row of page) found[i]?.push(row);
      const last = page.at(-1);
      if (!last || page.length < pageRows) break;
      after = ` WHERE (${keys.join(", ")}) > (${keys.map((/** @type {string} */ k) => literal(last[k])).join(", ")})`;
    }
  }
  flush();
  return rowsOf(found, names);
}

/** Writes all statements or none: D1 takes them as one file, and puts the database back as it was if one fails.
 * @param {string} db @param {string[]} where @param {string[]} statements
 * @param {string} file beside the list, as private as it; a run cut off leaves it, the next one replaces it */
function d1Import(db, where, statements, file) {
  if (statements.length === 0) return;
  writeFileSync(file, `${statements.join(";\n")};\n`, { mode: 0o600 });
  try {
    execute(db, where, ["--yes", "--file", file]);
  } finally {
    rmSync(file);
  }
}

/** @param {string} db @param {string[]} where @param {string} sql @returns {Row[][]} each statement's rows */
export const d1 = (db, where, sql) => execute(db, where, ["--command", sql]);

/** @param {string} db @param {string[]} where @param {string[]} what @returns {Row[][]} */
function execute(db, where, what) {
  const args = [wranglerEntry(), ...configArgs(where), "d1", "execute", db, ...where, "--json", ...what];
  const run = spawnSync(process.execPath, args, { cwd: ROOT, encoding: "utf8", maxBuffer: 1 << 29 });
  if (run.status !== 0)
    fail(`wrangler stopped with ${run.status ?? run.signal ?? run.error?.message}\n${run.stdout}\n${run.stderr}`);
  const results = JSON.parse(run.stdout.slice(run.stdout.search(/^\[/m)));
  if (!results.every((/** @type {{success: boolean}} */ r) => r.success)) fail("a statement did not succeed");
  return results.map((/** @type {{results: Row[]}} */ r) => r.results);
}

const COPIES = "bloop-db-copy";
/** The copy taken at `time`, its objects read one by one and joined. @param {string} time @param {string[]} where
 * @param {string} file for one part at a time, beside the list and as private as it */
function fetchCopy(time, where, file) {
  const get = (/** @type {string} */ key) => {
    const args = [wranglerEntry(), ...configArgs(where), "r2", "object", "get", `${COPIES}/${key}`, "--file", file];
    const run = spawnSync(process.execPath, [...args, "--jurisdiction", "eu", ...where], {
      cwd: ROOT,
      encoding: "utf8",
    });
    if (run.status !== 0) throw new Error(`no ${key}: a copy without its manifest is not whole\n${run.stderr}`);
    try {
      return JSON.parse(readFileSync(file, "utf8"));
    } catch {
      throw new Error(`${key} is cut short: take the copy before`);
    }
  };
  // Made first, so that no part is ever readable by others.
  writeFileSync(file, "", { mode: 0o600 });
  try {
    const manifest = get(`db/${time}/manifest.json`);
    return joinCopy(
      manifest,
      manifest.parts.map((/** @type {{key: string}} */ p) => get(p.key)),
    );
  } finally {
    rmSync(file, { force: true });
  }
}

/** @param {Plan} plan */
function print(plan) {
  for (const { table, put, remove } of plan.steps)
    if (put.length || remove.length) console.log(`  ${table}: ${put.length} to write, ${remove.length} to delete`);
  console.log(`  accounts to erase again: ${plan.purge.length}`);
  console.log(`  accounts newer than the list: ${plan.newer}`);
  console.log(`  rows to delete in all (--expect): ${deletes(plan)}`);
}

/** @param {string} file @returns {Saved} */
function listOf(file) {
  const saved = JSON.parse(readFileSync(file, "utf8"));
  if (!Number.isSafeInteger(saved.takenAt) || typeof saved.tables !== "object") fail("this is not a saved list");
  return saved;
}

function main() {
  const { values: v, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      db: { type: "string" },
      copy: { type: "string" },
      list: { type: "string" },
      local: { type: "string" },
      remote: { type: "boolean", default: false },
      live: { type: "boolean", default: false },
      expect: { type: "string" },
      only: { type: "string" },
      skip: { type: "string" },
      missing: { type: "boolean", default: false },
      known: { type: "string" },
      many: { type: "boolean", default: false },
      unchecked: { type: "string" },
    },
  });
  const [mode = ""] = positionals;
  const usage = () =>
    fail(
      "usage: save|plan|apply|lift --db <name>, or fetch --copy <time>, --list <file> (--local <dir> | --remote); see the file's head",
    );
  if (Boolean(v.local) === v.remote) return usage();
  const where = v.local ? ["--local", "--persist-to", resolve(v.local)] : ["--remote"];
  if (mode === "fetch") {
    if (!v.copy || !v.list) return usage();
    const list = heldBack(fetchCopy(v.copy, where, resolve(`${v.list}.part`)), Date.now());
    writeFileSync(v.list, JSON.stringify(list), { flag: "wx", mode: 0o600 });
    console.log(`fetched ${NAMES.map((t) => `${t} ${list.tables[t]?.length}`).join(", ")}`);
    console.log(`made after migration ${list.schema}: migrate the new database up to exactly that`);
    return;
  }
  if (!["save", "plan", "apply", "lift"].includes(mode) || !v.db) return usage();
  const db = v.db;
  // The config's own name and its binding both reach the live database.
  const named = readFileSync(`${ROOT}wrangler.jsonc`, "utf8").includes(`"${db}"`);
  const guardLive = () => {
    if (v.remote && named && !v.live) fail("this is the live database: add --live; nothing was written");
  };
  if (v.list && !["save", "fetch"].includes(mode) && (v.only || v.skip || v.missing || v.many) && listOf(v.list).copy)
    fail("a copy is loaded whole: no --only, --skip, --missing or --many");
  const options = { only: v.only?.split(","), skip: v.skip?.split(",") ?? [], missing: v.missing };
  const { names, sql: reads } = readsOf(options.skip);
  const read = () => readPaged((sql) => d1(db, where, sql), names, reads);

  const noFreshList = () =>
    console.warn(
      "WARNING: this is not a list from just before the restore. If a public item was made since the restore point, new links of EVERY account wait for a look for 12 months. Look for such a list first.",
    );
  const LIFTED =
    "lift written; within 5 minutes, or a few more with very many public pages, /api/health is ok again and due files are deleted";
  if (mode === "lift" && v.unchecked !== undefined) {
    const sql = liftBecause(v.unchecked);
    guardLive();
    noFreshList();
    d1(db, where, sql);
    console.log(`${LIFTED}; not checked against a list, because: ${v.unchecked.trim()}`);
    return;
  }
  if (!v.list) return fail("--list is missing");

  if (mode === "save") {
    const count = names.includes("app_user");
    if (count && !v.many && !/^\d+$/.test(v.known ?? ""))
      fail(
        "save needs --known <n>, the number of accounts last noted; of an old state nobody knows it: --many instead",
      );
    const saved = { takenAt: Date.now(), guard: d1(db, where, GUARD)[0]?.[0]?.value ?? null, tables: read() };
    const off = count && !v.many && countOff(saved.tables.app_user?.length ?? 0, Number(v.known));
    if (off) fail(`${off} Nothing was saved; --many saves it all the same`);
    // `wx`: a list saved before a restore is never replaced by one saved after it.
    writeFileSync(v.list, JSON.stringify(saved), { flag: "wx", mode: 0o600 });
    console.log(`saved ${names.map((t) => `${t} ${saved.tables[t]?.length}`).join(", ")}`);
    return;
  }

  const saved = listOf(v.list);
  if (saved.copy) noFreshList();
  if (mode === "lift") {
    const [guard, applied] = d1(db, where, `${GUARD};\n${APPLIED}`);
    // A copy was compared as it was loaded; what was done again by hand since then is meant to differ.
    const loaded = saved.copy && applied?.[0]?.value === String(saved.takenAt);
    const differs = takenAfter(saved, guard?.[0]?.value) ?? (loaded ? null : notAsListed(saved, read(), options));
    if (differs) fail(`${differs}; nothing was written`);
    if (!saved.copy) guardLive();
    d1(db, where, `${LIFT};\n${markApplied(saved)}`);
    console.log(LIFTED);
    return;
  }
  const again = usedUp(saved, d1(db, where, APPLIED)[0]?.[0]?.value);
  if (again) fail(`${again}; nothing was written`);
  const rows = read();
  const plan = planAfterRestore(saved, rows, options);
  console.log(`list of ${new Date(saved.takenAt).toISOString()}`);
  print(plan);
  const [guard, schema] = d1(db, where, saved.copy ? `${GUARD};\n${SCHEMA}` : GUARD);
  const held = Object.entries(rows).reduce((n, [t, list]) => n + (t === "setting" ? 0 : list.length), 0);
  const wrong = wrongTarget(saved, { guard: guard?.[0]?.value, schema: schema?.[0]?.name, rows: held }, options);
  if (wrong) fail(`${wrong}; nothing was written`);
  // A new database is empty, and that is all `farOff` would say of it.
  const off = saved.copy ? null : farOff(saved, rows, options);
  if (off && !v.many) fail(`${off} Nothing was written; --many follows it all the same`);
  if (mode === "plan") return;

  if (plan.newer) fail("accounts were made after the list: the site was open; nothing was written");
  if (v.expect !== String(deletes(plan))) fail(`--expect must be ${deletes(plan)}; nothing was written`);
  if (!saved.copy) guardLive();
  d1Import(db, where, statementsFor(plan, { signOut: !v.missing }), resolve(`${v.list}.sql`));
  if (writes(planAfterRestore(saved, read(), options))) fail("the database still differs: run plan again");
  if (saved.copy) d1(db, where, markApplied(saved));
  console.log(`applied and read back${v.missing ? "" : "; check the counts, then run lift"}`);
}

if (process.argv[1]?.endsWith("after-restore.mjs")) {
  try {
    main();
  } catch (e) {
    fail(e instanceof Error ? e.message : String(e));
  }
}
