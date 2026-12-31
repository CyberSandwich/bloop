// How tools/after-restore.mjs reads a large database: in pages, against a real SQLite with this repo's tables.
// Project `node`.
import { readdirSync, readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { expect, it } from "vitest";

type Row = Record<string, unknown>;
type Rows = Record<string, Row[]>;
type Tool = {
  rowsOf(results: Row[][]): Rows;
  readsOf(skip?: string[]): { names: string[]; sql: string[] };
  readPaged(ask: (sql: string) => Row[][], names: string[], reads: string[], pageRows?: number): Rows;
};
// A glob, not an import: the test project's Worker types cannot check a tool's node code.
type Glob = { glob: (p: string, o: object) => object };
const files = (import.meta as unknown as Glob).glob("../tools/after-restore.mjs", { eager: true });
const tool = Object.values(files)[0] as Tool;

// Break: compare a page's end by its first key only, or stop after one page, and rows are missing from the list.
it("LIB-08 reading in pages gives every row once, whatever the page's size", () => {
  const db = new DatabaseSync(":memory:");
  for (const f of readdirSync("migrations").sort()) db.exec(readFileSync(`migrations/${f}`, "utf8"));
  db.exec("PRAGMA foreign_keys = OFF");
  for (let i = 0; i < 7; i++) {
    const id = `it's ${i}`;
    db.prepare("INSERT INTO app_user (id, tid, oid, created_at, last_seen_at) VALUES (?, 'email', ?, 1, 1)").run(
      id,
      id,
    );
    db.prepare(
      "INSERT INTO passkey (id, user_id, public_key, sign_count, backed_up, name, created_at) VALUES (?, ?, ?, 0, 1, 'key', 1)",
    ).run(id, id, new Uint8Array([0, 255, i]));
    for (const version of [1, 2, 3])
      db.prepare(
        "INSERT INTO derived (file_id, version, owner_kind, status, created_at, updated_at) VALUES (?, ?, 'library', 'done', 1, 1)",
      ).run(id, version);
    db.prepare("INSERT INTO audit_event (session_id, at, actor, type) VALUES ('s', 1, 'phone', 'ended')").run();
  }
  const { names, sql } = tool.readsOf();
  const ask = (text: string) => text.split(";\n").map((one) => db.prepare(one).all() as Row[]);
  const inOrder = (rows: Rows) =>
    Object.entries(rows).map(([t, list]) => [t, list.map((r) => JSON.stringify(r)).sort()]);
  const whole = inOrder(tool.rowsOf(ask(sql.join(";\n"))));
  expect(whole.flatMap(([, rows]) => rows)).toHaveLength(42);
  for (const size of [1, 2, 3, 7, 21, 100]) expect(inOrder(tool.readPaged(ask, names, sql, size))).toEqual(whole);
});
