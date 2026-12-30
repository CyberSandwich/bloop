// Every D1 migration and every Durable Object schema step applies to an empty store and to previous-shape data without
// loss, and a rollback that wrote old-shape data under a newer version is repaired. The scratch stores are the SQLite
// and key-value storage of fresh Durable Objects, so the dialect and the structured clone are the platform's own.
import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { migrateDirectory } from "../src/worker/do/directory-schema.ts";
import { applySteps, migrate, STEPS } from "../src/worker/do/schema.ts";
import { initUserLibraryStorage } from "../src/worker/do/user-library-schema.ts";
import { type ItemRef, itemView } from "../src/worker/items.ts";
import { screenObject } from "./harness.ts";

type Sql = DurableObjectStorage["sql"];
type Kv = DurableObjectStorage["kv"];
const scratch = () => `scratch-${crypto.randomUUID()}`;
/** Runs `fn` against the SQLite and key-value storage of a Durable Object no one else has touched. */
const inObject = <T>(stub: DurableObjectStub, fn: (sql: Sql, kv: Kv) => T): Promise<T> =>
  runInDurableObject(stub, (_, state: DurableObjectState) => fn(state.storage.sql, state.storage.kv));
const inScreen = <T>(fn: (sql: Sql, kv: Kv) => T) => inObject(screenObject(scratch()), fn);

const migrations = env.TEST_MIGRATIONS;
const named = (prefix: string) => migrations.filter((m) => m.name.startsWith(prefix));
const apply = (sql: Sql, ms: typeof migrations) => {
  for (const m of ms) for (const q of m.queries) sql.exec(q);
};
const upTo = (prefix: string) => migrations.filter((m) => m.name < prefix);
const column = (sql: Sql, query: string, key: string) =>
  sql
    .exec(query)
    .toArray()
    .map((r) => r[key]);
const tableNames = (sql: Sql) =>
  column(sql, "SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name", "name");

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
      apply(sql, named("0003"));
      expect(sql.exec("SELECT session_id, type, deleted_at FROM guest_file ORDER BY session_id").toArray()).toEqual([
        { session_id: "s1", type: "pptx", deleted_at: null },
        { session_id: "s2", type: "pdf", deleted_at: 99 },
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
      apply(sql, named("0006"));
      expect(sql.exec("SELECT device_epoch FROM app_user").toArray()).toEqual([{ device_epoch: 0 }]);
      expect(() => sql.exec("UPDATE app_user SET device_epoch = NULL")).toThrow(/NOT NULL/);
    });
  });

  it("0020 turns each user's ticked files into one pins pref, in tick order, and a second run adds nothing", async () => {
    await inScreen((sql) => {
      apply(sql, upTo("0020"));
      for (const u of ["u1", "u2", "u3"])
        sql.exec(
          `INSERT INTO app_user (id, tid, oid, created_at, last_seen_at) VALUES ('${u}', 'email', '${u}', 0, 0)`,
        );
      const file = (
        id: string,
        user: string,
        selected: number | null,
        over: { trashed?: number; status?: string } = {},
      ) =>
        sql.exec(
          `INSERT INTO library_file (id, user_id, name, ext, bytes, r2_key, status, created_at, updated_at, selected_at, trashed_at)
           VALUES (?, ?, ?, 'pptx', 1, ?, ?, 0, 0, ?, ?)`,
          id,
          user,
          `${id}.pptx`,
          `k/${id}`,
          over.status ?? "ready",
          selected,
          over.trashed ?? null,
        );
      file("b", "u1", 20);
      file("a", "u1", 10);
      file("c", "u1", null);
      file("t", "u1", 5, { trashed: 9 });
      file("p", "u1", 6, { status: "purged" });
      file("x", "u2", 7);
      file("n", "u3", null);
      const queries = named("0020").flatMap((m) => m.queries);
      for (const q of queries) sql.exec(q);
      const prefs = () => sql.exec("SELECT user_id, prefs FROM account_pref ORDER BY user_id").toArray();
      expect(prefs()).toEqual([
        { user_id: "u1", prefs: '{"pins":["a","b"]}' },
        { user_id: "u2", prefs: '{"pins":["x"]}' },
      ]);
      sql.exec("UPDATE account_pref SET prefs = '{\"pins\":[\"b\"]}' WHERE user_id = 'u1'");
      sql.exec(queries.at(-1) ?? "");
      expect(prefs()).toEqual([
        { user_id: "u1", prefs: '{"pins":["b"]}' },
        { user_id: "u2", prefs: '{"pins":["x"]}' },
      ]);
      expect(sql.exec("SELECT selected_at FROM library_file WHERE id = 'a'").toArray()).toEqual([{ selected_at: 10 }]);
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

describe("Screen schema 12", () => {
  const LINK = {
    tokenHash: "h",
    purpose: "protocol",
    itemId: "i1",
    item: -1,
    mintedAt: 0,
    firstFetchAt: null,
    fetches: 0,
    revoked: false,
    ips: [],
    refused: false,
  };
  type Rec = Record<string, unknown>;
  const T0 = 1_000_000;
  const ROW = { id: "g1", ref: "g/abc", name: "Photo.jpg", type: "jpg", size: 12, ready: true };
  // What a version 7 build wrote: no pick, no kinds or flags, no upload, no start clock, no origin.
  const PAIRING_7 = { kind: "owner", match: "42", userId: "u1", listed: [], passHash: null };
  const ITEM_7 = { kind: "file", id: "i1", source: "mock", ref: "deck-1", name: "Deck.pptx", type: "pptx" };
  const SESSION_7 = { approvedAt: T0, endsAt: T0 + 60_000, minted: [1], shown: null, seq: { phone: 0, screen: 0 } };
  const v7 = (version: number): Rec => ({
    meta: { mode: "live" },
    schemaVersion: version,
    links: [{ ...LINK, itemId: undefined, item: 0 }],
    machine: {
      state: "approved",
      mode: "live",
      v: 2,
      sockets: 0,
      pairing: PAIRING_7,
      session: { ...SESSION_7, items: [ITEM_7], openMode: null, firstOpenAt: null },
    },
  });

  /** A live open session in the version 11 shape: nothing for steps 8 to 11 to do. */
  const ITEM_10 = { ...ITEM_7, source: "library", ref: "Fq7Zr2Kd9Lm4Np6Tx8Vb1W:3", name: "Talk.pptx", show: "deck" };
  const current = (): Rec => ({
    meta: { mode: "live", linkOrigin: "file" },
    schemaVersion: 12,
    links: [LINK],
    machine: {
      state: "open",
      mode: "live",
      v: 4,
      sockets: 1,
      upload: null,
      pairing: { ...PAIRING_7, phoneSession: "ps1", staged: [], confirmed: true, choices: null },
      session: {
        ...SESSION_7,
        items: [{ ...ITEM_10, derived: { slides: true, pdf: false, pages: 9, motion: false } }],
        openMode: "protocol",
        firstOpenAt: T0,
        extra: { i1: { notes: true, fontsMissing: [] } },
        firstShownAt: T0 + 5,
        startedAt: T0 + 5,
        startBy: null,
      },
    },
  });

  /** Runs `run` (all of `migrate`, or one step) over `kv` and returns the keys it wrote. */
  const migrateCounting = (kv: Kv, at: number, run: (kv: Kv, now: number) => void = migrate) => {
    const writes: string[] = [];
    const counting = {
      get: (k: string) => kv.get(k),
      put: (k: string, v: unknown) => {
        writes.push(k);
        kv.put(k, v);
      },
    };
    run(counting as never, at);
    return writes;
  };
  /** The store after one wake of the object on `entries`, the keys that wake wrote, and the keys a second wake writes. */
  const wake = (entries: Rec, now = T0 + 1000) =>
    inScreen((_sql, kv) => {
      for (const [k, v] of Object.entries(entries)) kv.put(k, v);
      const writes = migrateCounting(kv, now);
      const after = Object.fromEntries(kv.list());
      return { after, writes, again: migrateCounting(kv, now + 1), machine: after.machine as Rec };
    });
  /** The record at `path`; "items" stands for the session's first item. */
  const at = (s: Rec, ...path: string[]) =>
    path.reduce<Rec>((o, k) => (k === "items" ? (o.items as Rec[])[0] : (o[k] as Rec)) as Rec, s);

  const P = ["machine", "pairing"];
  const S = ["machine", "session"];
  const I = ["machine", "session", "items"];
  // [path, key, the malformed value (undefined: the key deleted), what step 8 leaves there]
  it.each<[string[], string, unknown, unknown]>([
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
  ])("%j.%s = %j is repaired to %j, and a second run writes nothing", async (path, key, bad, want) => {
    const entries = current();
    if (bad === undefined) delete at(entries, ...path)[key];
    else at(entries, ...path)[key] = bad;
    const r = await wake(entries);
    expect(at(r.after, ...path)[key]).toEqual(want);
    expect(r.writes.length).toBeGreaterThan(0);
    expect(r.again).toEqual([]);
  });

  const SHOWN = { item: "i1", page: 2, present: false };
  // [the stored `shown`, what step 11 leaves there]
  it.each<[unknown, unknown]>([
    [null, null],
    [SHOWN, SHOWN],
    [
      { ...SHOWN, step: -1, steps: 0 },
      { ...SHOWN, step: -1, steps: 0 },
    ],
    [
      { ...SHOWN, step: 99, steps: 99 },
      { ...SHOWN, step: 99, steps: 99 },
    ],
    [{ ...SHOWN, step: 100 }, null],
    [{ ...SHOWN, step: -2 }, null],
    [{ ...SHOWN, steps: 100 }, null],
    [{ ...SHOWN, steps: -1 }, null],
    [{ ...SHOWN, step: 1.5 }, null],
    [{ ...SHOWN, step: "1" }, null],
    // A later version's field: the place on the stage stays, whole for its return.
    [
      { ...SHOWN, extra: 1 },
      { ...SHOWN, extra: 1 },
    ],
    [{ ...SHOWN, page: 10 }, null],
  ])("step 11 alone leaves a stored `shown` %j as %j, and a second run writes nothing", async (shown, want) => {
    const entries = current();
    at(entries, ...S).shown = shown;
    const step11 = STEPS[11] as NonNullable<(typeof STEPS)[number]>;
    const r = await inScreen((_sql, kv) => {
      for (const [k, v] of Object.entries(entries)) kv.put(k, v);
      const run = () => migrateCounting(kv, T0, step11);
      return { first: run(), again: run(), after: Object.fromEntries(kv.list()) };
    });
    expect(at(r.after, ...S).shown).toEqual(want);
    expect(r.first.length).toBe(want === null && shown !== null ? 1 : 0);
    expect(r.again).toEqual([]);
  });

  it.each([8, 9])("a stored code at version %i loses `consumed`, and a second run writes nothing", async (version) => {
    const code = { value: "123456", issuedAt: T0, expiresAt: T0 + 90_000 };
    const entries: Rec = { ...current(), schemaVersion: version };
    Object.assign(entries.machine as Rec, {
      state: "waiting",
      codes: { current: { ...code, consumed: false }, previous: { ...code, value: "654321", consumed: true } },
    });
    const r = await wake(entries);
    expect(r.machine.codes).toEqual({ current: code, previous: { ...code, value: "654321" } });
    expect(r.after.schemaVersion).toBe(12);
    expect(r.again).toEqual([]);
  });

  it("a rollback to the version 11 build leaves a link record alone: its step 2 and fileAt see no item", async () => {
    const legacyStep2: (kv: Kv) => void = (kv) => {
      const links = kv.get<{ item?: number }[]>("links");
      if (links?.some((r) => r.item === undefined))
        kv.put(
          "links",
          links.map((r) => ({ item: 0, ...r })),
        );
    };
    const entries = current();
    const r = await inScreen((_sql, kv) => {
      for (const [k, v] of Object.entries(entries)) kv.put(k, v);
      legacyStep2(kv as never);
      return Object.fromEntries(kv.list());
    });
    expect(r.links).toEqual(entries.links);
    expect((r.links as { item: number }[])[0]?.item).toBe(-1);
  });

  it("a rollback to the version 9 build leaves the staged rows whole, and the next deploy finds nothing to write", async () => {
    const { 10: _step10, ...previous } = STEPS;
    const entries = current();
    (entries.machine as { pairing: { staged: unknown[] } }).pairing.staged = [ROW, { ...ROW, id: "g2", ready: false }];
    const r = await inScreen((_sql, kv) => {
      for (const [k, v] of Object.entries(entries)) kv.put(k, v);
      applySteps(kv as never, previous, 9, T0);
      const rolledBack = Object.fromEntries(kv.list());
      return { rolledBack, writes: migrateCounting(kv, T0) };
    });
    expect(r.rolledBack).toEqual(entries);
    expect(r.writes).toEqual([]);
  });

  it.each([7, 8])("a version 7 shape stored at %i is upgraded and repaired", async (version) => {
    const r = await wake(v7(version), T0);
    expect(r.after.schemaVersion).toBe(12);
    expect(r.machine.pairing).toMatchObject({ confirmed: true, choices: null, phoneSession: null, staged: [] });
    expect(r.machine.upload).toBeNull();
    expect(at(r.machine, "session", "items")).toMatchObject({ show: "deck", derived: null });
    expect(r.machine.session).toMatchObject({ extra: {}, firstShownAt: null, startedAt: null, startBy: null });
    expect(r.after.meta).toMatchObject({ linkOrigin: "file" });
    expect(r.after.links).toEqual([{ ...LINK, revoked: false }]);
    expect(r.again).toEqual([]);
  });

  it.each<[string, number | undefined, string, boolean]>([
    ["names a file", 0, "i1", false],
    ["is absent (version 1)", undefined, "i1", false],
    ["is out of range", 3, "", true],
  ])("a version 11 link record whose index %s is bound by id or fails closed", async (_n, item, id, revoked) => {
    const entries = {
      ...current(),
      schemaVersion: 11,
      links: [
        Object.fromEntries(Object.entries({ ...LINK, itemId: undefined, item }).filter(([, v]) => v !== undefined)),
      ],
    };
    const r = await wake(entries);
    expect(r.after.links).toEqual([{ ...LINK, itemId: id, revoked }]);
    expect(r.again).toEqual([]);
  });

  it.each<[string, (s: Rec) => void]>([
    ["null items", (s) => Object.assign(at(s, ...S), { items: null })],
    ["a null item", (s) => Object.assign(at(s, ...S), { items: [null] })],
    ["a type that is no text", (s) => Object.assign(at(s, ...I), { type: 5 })],
    ["an unknown type with no name", (s) => Object.assign(at(s, ...I), { type: "hologram", name: undefined })],
    ["an unknown type with an empty id", (s) => Object.assign(at(s, ...I), { type: "hologram", id: "" })],
    ["an unknown type with a malformed ref", (s) => Object.assign(at(s, ...I), { type: "hologram", ref: "a:1" })],
    ["an unknown kind with no title", (s) => Object.assign(at(s, ...I), { kind: "widget" })],
    ["an unknown kind whose title is no text", (s) => Object.assign(at(s, ...I), { kind: "widget", title: 5 })],
    ["an unknown kind with an empty id", (s) => Object.assign(at(s, ...I), { kind: "widget", title: "A", id: "" })],
    ["a kind that is no text", (s) => Object.assign(at(s, ...I), { kind: 5, title: "A" })],
    ["malformed library ref", (s) => Object.assign(at(s, ...I), { ref: "short:1" })],
  ])(
    "items the build cannot serve (%s) end the session instead of throwing, and revoke every link",
    async (_name, edit) => {
      const entries = current();
      edit(entries);
      const r = await wake(entries, T0 + 2000);
      expect(r.machine).toMatchObject({ state: "ended", endReason: "error", session: null, endedAt: T0 + 2000 });
      expect(r.after.corruptEnd).toBeDefined();
      expect((r.after.links as { revoked: boolean }[]).map((l) => l.revoked)).toEqual([true]);
      expect(r.again).toEqual([]);
    },
  );

  // Break: a way back from a later version ends the session, or rewrites what that version needs whole on its return.
  const CARD = { kind: "other", id: "i1", title: "Talk.pptx" };
  const DERIVED = { slides: true, pdf: false, pages: 9, motion: false };
  it.each<[string, (s: Rec) => void, object]>([
    [
      "an item of a kind of its own",
      (s) => (at(s, ...S).items as Rec[]).unshift({ kind: "widget", id: "i2", title: "Board Game", board: [1] }),
      { kind: "other", id: "i2", title: "Board Game" },
    ],
    ["a file of a type of its own", (s) => Object.assign(at(s, ...I), { type: "hologram", show: "hologram" }), CARD],
    ["a type named as an object's own part", (s) => Object.assign(at(s, ...I), { type: "constructor" }), CARD],
    [
      "one more conversion flag",
      (s) => Object.assign(at(s, ...I), { derived: { ...DERIVED, sound: true } }),
      { kind: "file", id: "i1", derived: DERIVED },
    ],
  ])("a live session a later version left with %s goes on, and no wake writes it", async (_name, edit, view) => {
    const entries = current();
    edit(entries);
    const r = await wake(entries);
    expect([...r.writes, ...r.again].filter((key) => key !== "schemaVersion")).toEqual([]);
    expect(r.machine).toEqual(entries.machine);
    const shown = itemView(at(r.after, ...I) as unknown as ItemRef);
    expect(shown).toMatchObject(view);
    expect(shown).not.toHaveProperty("derived.sound");
  });

  it("a link record with a purpose this build does not know is revoked; known ones are kept", async () => {
    const links = [
      LINK,
      { ...LINK, tokenHash: "b", purpose: "bundle" },
      { ...LINK, tokenHash: "z", purpose: "teleport" },
    ];
    const r = await wake({ ...current(), links });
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

  it("Directory: a fresh object and an old-shape version 1 object both end with every index, rows intact", async () => {
    await inObject(env.DIRECTORY.get(env.DIRECTORY.idFromName(scratch())), (sql, kv) => {
      const indexes = () => column(sql, "PRAGMA index_list(code)", "name");
      expect([indexes(), kv.get("schemaVersion")]).toEqual([expect.arrayContaining(["code_expires"]), 2]);
      // The shipped version 1: no index, version 1 stored, a row already there.
      sql.exec("DROP INDEX code_expires");
      kv.put("schemaVersion", 1);
      sql.exec("INSERT INTO code (code, screen_ref, expires_at) VALUES ('123456', 'ref', 5)");
      migrateDirectory(sql as never, kv as never);
      expect([indexes(), kv.get("schemaVersion")]).toEqual([expect.arrayContaining(["code_expires"]), 2]);
      expect(sql.exec("SELECT code FROM code").toArray()).toEqual([{ code: "123456" }]);
    });
  });

  it("UserLibrary: a fresh object has its four tables, rows survive a wake, a wrong-shape table is rebuilt and named", async () => {
    await inObject(env.USER_LIBRARY.get(env.USER_LIBRARY.idFromName(scratch())), (sql, kv) => {
      const lease = () => column(sql, "PRAGMA table_info(lease)", "name");
      expect(tableNames(sql)).toEqual(expect.arrayContaining(["idem", "lease", "progress", "screen"]));
      expect(lease()).toEqual(["name", "holder", "expires_at"]);
      sql.exec("INSERT INTO idem (key, body_hash, answer, expires_at) VALUES ('k', 'h', 'a', 1)");
      expect(initUserLibraryStorage(sql as never, kv as never)).toEqual([]);
      expect(sql.exec("SELECT count(*) AS n FROM idem").one().n).toBe(1);

      sql.exec("DROP TABLE lease");
      sql.exec("CREATE TABLE lease (name TEXT PRIMARY KEY, holder TEXT, until INTEGER, extra TEXT)");
      sql.exec("INSERT INTO lease VALUES ('export', 'x', 5, 'y')");
      expect(initUserLibraryStorage(sql as never, kv as never)).toEqual(["lease"]);
      expect(lease()).toEqual(["name", "holder", "expires_at"]);
      expect(sql.exec("SELECT count(*) AS n FROM lease").one().n).toBe(0);
    });
  });
});
