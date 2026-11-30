// Every D1 migration and every Durable Object schema step applies to an empty store and to previous-shape data without
// loss, and a rollback that wrote old-shape data under a newer version is repaired. The scratch stores are the SQLite
// and key-value storage of fresh Durable Objects, so the dialect and the structured clone are the platform's own.
import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { migrateDirectory } from "../src/worker/do/directory-schema.ts";
import { applySteps, migrate, STEPS } from "../src/worker/do/schema.ts";
import { initUserLibraryStorage } from "../src/worker/do/user-library-schema.ts";
import { screenObject } from "./harness.ts";

type Sql = DurableObjectStorage["sql"];
type Kv = DurableObjectStorage["kv"];
const scratch = () => `scratch-${crypto.randomUUID()}`;
/** Runs `fn` against the SQLite and key-value storage of a Screen object no one else has touched. */
const inScreen = <T>(fn: (sql: Sql, kv: Kv) => T): Promise<T> =>
  runInDurableObject(screenObject(scratch()), (_, state) => fn(state.storage.sql, state.storage.kv));

const migrations = env.TEST_MIGRATIONS;
const named = (prefix: string) => {
  const found = migrations.find((m) => m.name.startsWith(prefix));
  if (!found) throw new Error(`no migration ${prefix}`);
  return found;
};
const apply = (sql: Sql, ms: typeof migrations) => {
  for (const m of ms) for (const q of m.queries) sql.exec(q);
};
const upTo = (prefix: string) => migrations.filter((m) => m.name < prefix);
const tableNames = (sql: Sql) =>
  sql
    .exec("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name")
    .toArray()
    .map((r) => r.name);
const columns = (sql: Sql, table: string) =>
  sql
    .exec(`PRAGMA table_info(${table})`)
    .toArray()
    .map((c) => c.name);

describe("D1 migrations", () => {
  it("all migrations apply in order to an empty database with foreign keys on", async () => {
    const { tables, fk } = await inScreen((sql) => {
      expect(migrations[0]?.name).toBe("0001_init.sql");
      sql.exec("PRAGMA foreign_keys = ON");
      apply(sql, migrations);
      return { tables: tableNames(sql), fk: sql.exec("PRAGMA foreign_keys").one().foreign_keys };
    });
    expect(tables).toEqual(
      expect.arrayContaining(["org", "room", "app_user", "token_grant", "phone_session", "session", "audit_event"]),
    );
    expect(fk).toBe(1);
  });

  it("0003 widens guest_file.type to images and keeps every earlier row", async () => {
    await inScreen((sql) => {
      apply(sql, upTo("0003"));
      const insert = (...v: (string | number | null)[]) =>
        sql.exec("INSERT INTO guest_file VALUES (?, ?, ?, ?, ?, ?, ?, ?)", ...v);
      insert("s1", "g/a", 10, "pptx", "aa", "Talk.pptx", 1, null);
      insert("s2", "g/b", 20, "pdf", "bb", "Notes.pdf", 2, 99);
      expect(() => insert("s3", "g/c", 1, "jpg", "cc", "Photo.jpg", 3, null)).toThrow();

      apply(sql, [named("0003")]);

      expect(
        sql
          .exec("SELECT session_id, type, deleted_at FROM guest_file ORDER BY session_id")
          .toArray()
          .map((r) => [r.session_id, r.type, r.deleted_at]),
      ).toEqual([
        ["s1", "pptx", null],
        ["s2", "pdf", 99],
      ]);
      for (const type of ["jpg", "png", "mp4", "mov"])
        insert(`i-${type}`, `g/${type}`, 1, type, "dd", `F.${type}`, 4, null);
      expect(() => insert("s4", "g/d", 1, "webp", "ee", "x.webp", 5, null)).toThrow();
      expect(() => insert("s1", "g/f", 1, "pdf", "gg", "dup.pdf", 6, null)).toThrow();
    });
  });

  it("0006 adds app_user.device_epoch, 0 for every existing row", async () => {
    await inScreen((sql) => {
      apply(sql, upTo("0006"));
      sql.exec("INSERT INTO app_user (id, tid, oid, created_at, last_seen_at) VALUES ('u1', 'email', 'u1', 0, 0)");
      apply(sql, [named("0006")]);
      expect(sql.exec("SELECT device_epoch FROM app_user").toArray()).toEqual([{ device_epoch: 0 }]);
      expect(() => sql.exec("UPDATE app_user SET device_epoch = NULL")).toThrow(/NOT NULL/);
    });
  });

  it("expand then contract: no migration drops or renames, but the two shipped table rebuilds", () => {
    // 0003 and 0005 rebuilt guest_file before any rollback rule existed; a new migration needing a DROP fails here.
    const shipped = ["0003_guest_file_images.sql", "0005_accounts_library.sql"];
    const unsafe = (list: typeof migrations) =>
      list
        .filter((m) => !shipped.includes(m.name))
        .filter((m) => /\b(DROP\s+(TABLE|COLUMN)|RENAME)\b/i.test(m.queries.join(";\n").replace(/--.*$/gm, "")))
        .map((m) => m.name);
    expect(unsafe(migrations)).toEqual([]);
    const bad = { name: "0099_x.sql", queries: ["ALTER TABLE app_user DROP COLUMN email"] };
    expect(unsafe([...migrations, bad])).toEqual(["0099_x.sql"]);
  });
});

describe("Screen schema 10", () => {
  const REF = "Fq7Zr2Kd9Lm4Np6Tx8Vb1W:3";
  const LINK = {
    tokenHash: "h",
    purpose: "protocol",
    item: 0,
    mintedAt: 0,
    firstFetchAt: null,
    fetches: 0,
    revoked: false,
    ips: [],
    refused: false,
  };
  const library = { kind: "file", id: "i1", source: "library", ref: REF, name: "Talk.pptx", type: "pptx" };
  type Rec = Record<string, unknown>;
  const T0 = 1_000_000;

  const ROW = { id: "g1", ref: "g/abc", name: "Photo.jpg", type: "jpg", size: 12, ready: true };

  /** A live open session in the version 10 shape: nothing for steps 8 to 10 to do. */
  const current = (): Rec => ({
    meta: { mode: "live", linkOrigin: "file" },
    schemaVersion: 10,
    links: [LINK],
    machine: {
      state: "open",
      mode: "live",
      v: 4,
      sockets: 1,
      upload: null,
      pairing: {
        kind: "owner",
        match: "42",
        userId: "u1",
        phoneSession: "ps1",
        listed: [],
        staged: [],
        passHash: null,
        confirmed: true,
        choices: null,
      },
      session: {
        items: [{ ...library, show: "deck", derived: { slides: true, pdf: false, pages: 9, motion: false } }],
        approvedAt: T0,
        endsAt: T0 + 60_000,
        openMode: "protocol",
        firstOpenAt: T0,
        minted: [1],
        shown: null,
        seq: { phone: 0, screen: 0 },
        extra: { i1: { notes: true, fontsMissing: [] } },
        firstShownAt: T0 + 5,
        startedAt: T0 + 5,
        startBy: null,
      },
    },
  });

  /** The store after one wake of the object on `entries`, the keys that wake wrote, and the keys a second wake writes. */
  const wake = (entries: Rec, now = T0 + 1000) =>
    inScreen((_sql, kv) => {
      for (const [k, v] of Object.entries(entries)) kv.put(k, v);
      const run = (at: number) => {
        const writes: string[] = [];
        const counting = {
          get: (k: string) => kv.get(k),
          put: (k: string, v: unknown) => {
            writes.push(k);
            kv.put(k, v);
          },
        };
        migrate(counting as never, at);
        return writes;
      };
      const writes = run(now);
      const after = Object.fromEntries(kv.list());
      return { after, writes, again: run(now + 1), machine: after.machine as Rec };
    });
  /** The record at `path`; "items" stands for the session's first item. */
  const at = (s: Rec, ...path: string[]) =>
    path.reduce<Rec>((o, k) => (k === "items" ? (o.items as Rec[])[0] : (o[k] as Rec)) as Rec, s);
  const edited = (path: string[], key: string, value: unknown, base = current()) => {
    const where = at(base, ...path);
    if (value === undefined) delete where[key];
    else where[key] = value;
    return base;
  };

  it("every malformed pairing, upload and session clock is repaired, and a second run writes nothing", async () => {
    const P = ["machine", "pairing"];
    const S = ["machine", "session"];
    const I = ["machine", "session", "items"];
    // [path, key, the malformed value (undefined: the key deleted), what step 8 leaves there]
    const cases: [string[], string, unknown, unknown][] = [
      [P, "confirmed", undefined, true],
      [P, "confirmed", "yes", true],
      [P, "choices", ["17", "42"], null],
      [P, "choices", ["42", "42", "17"], null],
      [P, "choices", ["1", "42", "ab"], null],
      [P, "phoneSession", 3, null],
      [P, "staged", undefined, []],
      [P, "staged", "g1", []],
      [P, "staged", [ROW, { id: "g2" }], [ROW]],
      [P, "staged", [{ ...ROW, type: "constructor" }], []],
      [P, "staged", [{ ...ROW, size: 1.5 }], []],
      [P, "staged", [{ ...ROW, ready: "yes" }], []],
      [["machine"], "upload", undefined, null],
      [["machine"], "upload", { bytes: 5, total: 4 }, null],
      [["machine"], "upload", { bytes: 1.5, total: 4 }, null],
      [I, "show", "hologram", "deck"],
      [I, "derived", { slides: true, pdf: false, pages: 0, motion: false }, null],
      [S, "extra", [], {}],
      [S, "extra", { i1: { notes: "y", fontsMissing: [] } }, {}],
      [S, "firstShownAt", "now", null],
      [S, "startedAt", 1.5, null],
      [["meta"], "linkOrigin", undefined, "file"],
      [["meta"], "linkOrigin", "evil.example", "file"],
    ];
    for (const [path, key, bad, want] of cases) {
      const name = `${key} = ${JSON.stringify(bad)}`;
      const r = await wake(edited(path, key, bad));
      expect(at(r.after, ...path)[key], name).toEqual(want);
      expect(r.writes.length, name).toBeGreaterThan(0);
      expect(r.again, `${name}: second run`).toEqual([]);
    }
  });

  it("a stored code loses `consumed`, whatever the stored version, and a second run writes nothing", async () => {
    const code = { value: "123456", issuedAt: T0, expiresAt: T0 + 90_000 };
    for (const version of [8, 9]) {
      const entries = current();
      Object.assign(entries.machine as Rec, {
        state: "waiting",
        codes: { current: { ...code, consumed: false }, previous: { ...code, value: "654321", consumed: true } },
      });
      entries.schemaVersion = version;
      const r = await wake(entries);
      expect(r.machine.codes, String(version)).toEqual({ current: code, previous: { ...code, value: "654321" } });
      expect(r.after.schemaVersion, String(version)).toBe(10);
      expect(r.again, `${version}: second run`).toEqual([]);
    }
  });

  it("a rollback to the version 9 build leaves the staged rows whole, and the next deploy finds nothing to write", async () => {
    const { 10: _step10, ...previous } = STEPS;
    const entries = current();
    (entries.machine as { pairing: { staged: unknown[] } }).pairing.staged = [ROW, { ...ROW, id: "g2", ready: false }];
    const r = await inScreen((_sql, kv) => {
      for (const [k, v] of Object.entries(entries)) kv.put(k, v);
      applySteps(kv as never, previous, 9, T0);
      const rolledBack = Object.fromEntries(kv.list());
      const writes: string[] = [];
      const spy = {
        get: (k: string) => kv.get(k),
        put: (k: string, v: unknown) => {
          writes.push(k);
          kv.put(k, v);
        },
      };
      migrate(spy as never, T0);
      return { rolledBack, writes };
    });
    expect(r.rolledBack).toEqual(entries);
    expect(r.writes).toEqual([]);
  });

  it("a version 7 store is upgraded, and a store at 8 holding old-shape data is repaired", async () => {
    // What a version 7 build wrote: no pick, no kinds or flags, no upload, no start clock, no origin.
    const v7 = (version: number): Rec => ({
      meta: { mode: "live" },
      schemaVersion: version,
      links: [LINK],
      machine: {
        state: "approved",
        mode: "live",
        v: 2,
        sockets: 0,
        pairing: { kind: "owner", match: "42", userId: "u1", listed: [], passHash: null },
        session: {
          items: [{ kind: "file", id: "i1", source: "mock", ref: "deck-1", name: "Deck.pptx", type: "pptx" }],
          approvedAt: T0,
          endsAt: T0 + 60_000,
          openMode: null,
          firstOpenAt: null,
          minted: [1],
          shown: null,
          seq: { phone: 0, screen: 0 },
        },
      },
    });
    for (const version of [7, 8]) {
      const r = await wake(v7(version), T0);
      expect(r.after.schemaVersion, String(version)).toBe(10);
      expect(r.machine.pairing, String(version)).toMatchObject({
        confirmed: true,
        choices: null,
        phoneSession: null,
        staged: [],
      });
      expect(r.machine.upload, String(version)).toBeNull();
      expect(at(r.machine, "session", "items"), String(version)).toMatchObject({ show: "deck", derived: null });
      expect(r.machine.session, String(version)).toMatchObject({
        extra: {},
        firstShownAt: null,
        startedAt: null,
        startBy: null,
      });
      expect(r.after.meta, String(version)).toMatchObject({ linkOrigin: "file" });
      expect(r.again, `${version}: second run`).toEqual([]);
    }
  });

  it("items the build cannot serve end the session instead of throwing, and revoke every link", async () => {
    const bad: [string, (s: Rec) => void][] = [
      ["null items", (s) => Object.assign(at(s, "machine", "session"), { items: null })],
      ["a null item", (s) => Object.assign(at(s, "machine", "session"), { items: [null] })],
      [
        "type constructor",
        (s) =>
          Object.assign(at(s, "machine", "session", "items"), { source: "mock", ref: "deck-1", type: "constructor" }),
      ],
      ["unknown kind", (s) => Object.assign(at(s, "machine", "session", "items"), { kind: "widget" })],
      ["malformed library ref", (s) => Object.assign(at(s, "machine", "session", "items"), { ref: "short:1" })],
    ];
    for (const [name, edit] of bad) {
      const entries = current();
      edit(entries);
      const r = await wake(entries, T0 + 2000);
      expect(r.machine, name).toMatchObject({ state: "ended", endReason: "error", session: null, endedAt: T0 + 2000 });
      expect(r.after.corruptEnd, name).toBeDefined();
      expect(
        (r.after.links as { revoked: boolean }[]).every((l) => l.revoked),
        name,
      ).toBe(true);
      expect(r.again, name).toEqual([]);
    }
  });

  it("a link record with a purpose this build does not know is revoked; known ones are kept", async () => {
    const entries = {
      ...current(),
      links: [LINK, { ...LINK, tokenHash: "b", purpose: "bundle" }, { ...LINK, tokenHash: "z", purpose: "teleport" }],
    };
    const r = await wake(entries);
    expect((r.after.links as { purpose: string; revoked: boolean }[]).map((l) => [l.purpose, l.revoked])).toEqual([
      ["protocol", false],
      ["bundle", false],
      ["teleport", true],
    ]);
  });
});

describe("applySteps, Directory and UserLibrary", () => {
  it("applySteps never lowers a stored version and writes a missing or malformed one", async () => {
    await inScreen((_sql, kv) => {
      kv.put("schemaVersion", 3);
      applySteps(kv as never, {}, 2);
      expect(kv.get("schemaVersion")).toBe(3);
      for (const stored of [undefined, "x", 1, Number.NaN, 2.5]) {
        if (stored === undefined) kv.delete("schemaVersion");
        else kv.put("schemaVersion", stored);
        applySteps(kv as never, {}, 2);
        expect(kv.get("schemaVersion"), String(stored)).toBe(2);
      }
    });
  });

  const inDirectory = <T>(fn: (sql: Sql, kv: Kv) => T): Promise<T> =>
    runInDurableObject(env.DIRECTORY.get(env.DIRECTORY.idFromName(scratch())), (_, state) =>
      fn(state.storage.sql, state.storage.kv),
    );
  const indexes = (sql: Sql) =>
    sql
      .exec("PRAGMA index_list(code)")
      .toArray()
      .map((r) => r.name);

  it("Directory: a fresh object and an old-shape version 1 object both end with every index, rows intact", async () => {
    await inDirectory((sql, kv) => {
      expect(indexes(sql)).toContain("code_expires");
      expect(kv.get("schemaVersion")).toBe(2);
      // The shipped version 1: no index, no stored version, a row already there.
      sql.exec("DROP INDEX code_expires");
      kv.delete("schemaVersion");
      kv.put("schemaVersion", 1);
      sql.exec("INSERT INTO code (code, screen_ref, expires_at) VALUES ('123456', 'ref', 5)");
      migrateDirectory(sql as never, kv as never);
      expect(indexes(sql)).toContain("code_expires");
      expect(kv.get("schemaVersion")).toBe(2);
      expect(sql.exec("SELECT code FROM code").toArray()).toEqual([{ code: "123456" }]);
    });
  });

  const inLibrary = <T>(fn: (sql: Sql, kv: Kv) => T): Promise<T> =>
    runInDurableObject(env.USER_LIBRARY.get(env.USER_LIBRARY.idFromName(scratch())), (_, state) =>
      fn(state.storage.sql, state.storage.kv),
    );

  it("UserLibrary: a fresh object has its four tables, rows survive a wake, a wrong-shape table is rebuilt and named", async () => {
    await inLibrary((sql, kv) => {
      expect(tableNames(sql)).toEqual(expect.arrayContaining(["idem", "lease", "progress", "screen"]));
      expect(columns(sql, "lease")).toEqual(["name", "holder", "expires_at"]);
      sql.exec("INSERT INTO idem (key, body_hash, answer, expires_at) VALUES ('k', 'h', 'a', 1)");
      expect(initUserLibraryStorage(sql as never, kv as never)).toEqual([]);
      expect(sql.exec("SELECT count(*) AS n FROM idem").one().n).toBe(1);

      sql.exec("DROP TABLE lease");
      sql.exec("CREATE TABLE lease (name TEXT PRIMARY KEY, holder TEXT, until INTEGER, extra TEXT)");
      sql.exec("INSERT INTO lease VALUES ('export', 'x', 5, 'y')");
      expect(initUserLibraryStorage(sql as never, kv as never)).toEqual(["lease"]);
      expect(columns(sql, "lease")).toEqual(["name", "holder", "expires_at"]);
      expect(sql.exec("SELECT count(*) AS n FROM lease").one().n).toBe(0);
    });
  });
});
