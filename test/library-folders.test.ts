// Library folders and the whole library through the public routes: ownership, the move refusals, the many-id calls, the
// copies and name clashes, the trash round trip, the purge, the account deletion, the whole-library read, the account
// preferences and the duplicate check at create. Rows are written through env.DB; each case makes its own users.
// Project `worker`.
import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { describe, expect, it, vi } from "vitest";
import { dbOf } from "../src/worker/auth/db.ts";
import { purgeUser } from "../src/worker/library/account-purge.ts";
import { replaceIn } from "../src/worker/library/place.ts";
import { LATE_WRITE_WINDOW_MS, purgeDueFiles } from "../src/worker/library/purge.ts";
import { trashFolder } from "../src/worker/library/trash.ts";
import { CAPS } from "../src/worker/spend/caps.ts";
import { spendStub } from "../src/worker/spend/guard.ts";
import { settleLibrary } from "../src/worker/uploads/quota.ts";
import { api, cookie, d1, hex, member, ORIGIN, call as raw } from "./harness.ts";
import { asMember as call, folder, libraryFile, ready, type Who } from "./library-live.ts";
import { validVideo } from "./zip-builder.ts";

const status = async (m: Who, path: string, body: unknown) => (await call(m, path, body)).status;
/** A folder chain: each name inside the one before it. */
const chain = async (m: Who, ...names: string[]) => {
  const out: string[] = [];
  for (const name of names) out.push(await folder(m, name, out.at(-1) ?? null));
  return out;
};
const ids = (rows: { id: string }[]) => rows.map((r) => r.id);
const shown = async (m: Who) => (await call(m, "/api/library/tree")).body;
const inFolder = (rows: { id: string; folderId?: string }[], folderId?: string) =>
  ids(rows.filter((r) => r.folderId === folderId));
const row = async (sql: string, ...binds: unknown[]) => (await d1(sql, ...binds))[0];
const fileRow = (id: string, columns: string) => row(`SELECT ${columns} FROM library_file WHERE id = ?`, id);
const folderRow = (id: string, columns: string) => row(`SELECT ${columns} FROM library_folder WHERE id = ?`, id);
const parentOf = async (id: string) => (await folderRow(id, "parent_id"))?.parent_id;
const NOW = Date.parse("2026-06-01T03:30:00Z");
const purgeDeps = (now: number) => ({
  cancelConversion: async () => {},
  exporting: async () => false,
  now: () => now,
  endScreens: async () => {},
  abortUploads: async () => false,
  eraseObject: async () => {},
  farewell: async () => {},
});
const DAY = 86_400_000;
const inTrash = { trashed_at: Date.now(), purge_after: Date.now() + 30 * DAY };
/** Both purge passes: the second runs past the late-write window. */
const purge = async (m: Who) => {
  const run = (at: number) => purgeDueFiles(env, { userId: m.id, budget: { rounds: 50 } }, purgeDeps(at));
  await run(Date.now() + 1000);
  await run(Date.now() + LATE_WRITE_WINDOW_MS + 60_000);
};

/** The day's count of one account, as the guard holds it. */
const rowsOf = (m: Who) =>
  runInDurableObject(
    env.SPEND_GUARD.get(env.SPEND_GUARD.idFromName("global")) as never,
    async (_object, state: DurableObjectState) =>
      Number(
        state.storage.sql
          .exec("SELECT n FROM counter WHERE meter = 'library_rows' AND scope = ? AND period LIKE 'd%'", m.id)
          .toArray()[0]?.n ?? 0,
      ),
  );

describe("library folders", () => {
  // Break: one account's changes write database rows all day with no number that ends it.
  it("COST-10 an account past its day's database rows changes nothing more, and still reads and ends its screens", async () => {
    const [busy, other] = [await member(), await member()];
    const big = await folder(busy, "Big");
    const files = 200;
    await d1(
      `WITH RECURSIVE n (i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < ${files})
       INSERT INTO library_file (id, user_id, folder_id, name, ext, bytes, version, r2_key, status, created_at, updated_at)
       SELECT printf('%022d', i) || substr(?1, 1, 8), ?1, ?2, i || '.pptx', 'pptx', 1, 1, ?1 || i, 'ready', 1, 1 FROM n`,
      busy.id,
      big,
    );
    const start = await rowsOf(busy);
    expect(await status(busy, "/api/library/trash", { folders: [big] })).toBe(200);
    const once = await vi.waitFor(async () => {
      const rows = (await rowsOf(busy)) - start;
      expect(rows).toBeGreaterThan(files);
      return rows;
    });
    // The reason given for the number holds: 2,000 files trashed, or brought back, 6 times over in a day.
    expect((once / files) * 2000 * 6).toBeLessThanOrEqual(CAPS.library_rows_user_day.default);
    const guard = spendStub(env as never);
    await guard.setOverrides({ library_rows_user_day: 1 });
    try {
      const held = await call(busy, "/api/library/restore", { folders: [big] });
      expect([held.status, held.body.code]).toEqual([429, "rate_limited"]);
      expect((await folderRow(big, "trashed_at"))?.trashed_at).not.toBeNull();
      expect((await call(busy, "/api/library/tree")).status).toBe(200);
      expect((await call(busy, "/api/me/screens/none", {}, { method: "DELETE" })).status).toBe(200);
      expect(await status(other, "/api/library/folders", { name: "Mine", parentId: null })).toBe(201);
    } finally {
      await guard.setOverrides({});
    }
  });

  it("LIB-01 another user's folder id is refused by every route that takes one, and nothing of theirs changes", async () => {
    const [mine, theirs] = [await member(), await member()];
    const foreign = await folder(theirs, "Private");
    const inside = await libraryFile(theirs.id, { folder_id: foreign });
    const [own, own2] = [await libraryFile(mine.id), await libraryFile(mine.id)];
    const attempts: [string, string, unknown?][] = [
      ["POST", "/api/library/folders", { name: "x", parentId: foreign }],
      ["PATCH", `/api/library/folders/${foreign}`, { name: "Mine" }],
      ["POST", "/api/library/move", { folders: [foreign], to: null }],
      ["POST", "/api/library/copy", { folders: [foreign], to: null }],
      ["POST", "/api/library/copy", { files: [own.id], to: foreign }],
      ["POST", "/api/library/trash", { folders: [foreign] }],
      ["POST", "/api/uploads", { name: "a.pptx", bytes: 5, fingerprint: await hex("a"), folderId: foreign }],
    ];
    for (const [method, path, body] of attempts)
      expect([method, path, (await call(mine, path, body, { method })).status]).toEqual([method, path, 404]);
    const many = await call(mine, "/api/library/move", { files: [own.id, own2.id], to: foreign });
    expect([many.status, many.body.done, many.body.refused]).toEqual([
      404,
      [],
      [own.id, own2.id].map((id) => ({ id, code: "not_found" })),
    ]);
    const untouched = { name: "Private", trashed_at: null, parent_id: null };
    expect(await folderRow(foreign, "name, trashed_at, parent_id")).toEqual(untouched);
    expect(await fileRow(inside.id, "folder_id")).toEqual({ folder_id: foreign });
    expect(await fileRow(own.id, "folder_id")).toEqual({ folder_id: null });
    // A trashed foreign folder is no more restorable, and Delete Now leaves it and what it holds be.
    await call(theirs, "/api/library/trash", { folders: [foreign] });
    expect(await status(mine, "/api/library/restore", { folders: [foreign] })).toBe(404);
    expect(await status(mine, "/api/library/trash/delete", { folders: [foreign] })).toBe(404);
    await call(mine, "/api/library/trash/delete", { all: true });
    for (const held of [await folderRow(foreign, "purge_after"), await fileRow(inside.id, "purge_after")])
      expect(held?.purge_after as number).toBeGreaterThan(Date.now());
  });

  it.each([["into its grandchild", 2]])(
    "LIB-01 a folder moved %s is refused and the tree stays as it was",
    async (_name, into) => {
      const m = await member();
      const [a, b, c] = (await chain(m, "A", "B", "C")) as [string, string, string];
      expect(await status(m, "/api/library/move", { folders: [a], to: [a, b, c][into] })).toBe(400);
      expect([await parentOf(a), await parentOf(c)]).toEqual([null, b]);
      // The same move the other way is fine: a folder may leave for the root or for a sibling.
      expect(await status(m, "/api/library/move", { folders: [c], to: null })).toBe(200);
    },
  );

  it("LIB-12 trashing a folder takes its subtree; Restore brings every level back in one step", async () => {
    const m = await member();
    const [a, b] = (await chain(m, "A", "B")) as [string, string];
    const top = await libraryFile(m.id, { folder_id: a });
    const deep = await libraryFile(m.id, { folder_id: b });
    const alone = await libraryFile(m.id, { folder_id: a, trashed_at: 1, purge_after: NOW * 2 });
    expect(await status(m, "/api/library/trash", { folders: [a] })).toBe(200);

    const root = await shown(m);
    expect([root.folders, root.files]).toEqual([[], []]);
    const { trash } = root;
    expect([ids(trash.folders), trash.folders[0].items, ids(trash.files)]).toEqual([[a], 3, [alone.id]]);
    expect(await fileRow(deep.id, "trashed_via")).toEqual({ trashed_via: a });
    expect(await folderRow(b, "trashed_via")).toEqual({ trashed_via: a });

    expect(await status(m, "/api/library/restore", { folders: [a] })).toBe(200);
    const after = await shown(m);
    expect(ids(after.folders).sort()).toEqual([a, b].sort());
    expect(after.folders.find((f: { id: string }) => f.id === b).parentId).toBe(a);
    expect([inFolder(after.files, a), inFolder(after.files, b)]).toEqual([[top.id], [deep.id]]);
    // The file trashed on its own stays in the trash.
    expect([ids(after.trash.files), after.trash.folders]).toEqual([[alone.id], []]);
  });

  it("LIB-12 a folder restores to the root when its parent was trashed meanwhile, and a file restores out of a trashed folder", async () => {
    const m = await member();
    const [a, b] = (await chain(m, "A", "B")) as [string, string];
    const f = await libraryFile(m.id, { folder_id: a });
    await call(m, "/api/library/trash", { files: [f.id] });
    await call(m, "/api/library/trash", { folders: [b] });
    await call(m, "/api/library/trash", { folders: [a] });
    expect(await status(m, "/api/library/restore", { files: [f.id] })).toBe(200);
    expect(await fileRow(f.id, "folder_id")).toEqual({ folder_id: null });
    expect(await status(m, "/api/library/restore", { folders: [b] })).toBe(200);
    expect(await parentOf(b)).toBeNull();
  });

  // The purge claims a row some minutes before it is due: a restore inside that margin would race the delete.
  it.each([
    ["a file", "files", "library_file"],
    ["a folder", "folders", "library_folder"],
  ] as const)("LIB-12 %s due in under 5 minutes cannot be restored, one due in 6 can", async (_name, key, table) => {
    const m = await member();
    const make = async (name: string) => {
      const id = key === "files" ? (await libraryFile(m.id)).id : await folder(m, name);
      await call(m, "/api/library/trash", { [key]: [id] });
      return id;
    };
    const [near, far] = [await make("Near"), await make("Far")];
    await d1(`UPDATE ${table} SET purge_after = ? WHERE id = ?`, Date.now() + 240_000, near);
    await d1(`UPDATE ${table} SET purge_after = ? WHERE id = ?`, Date.now() + 360_000, far);
    expect(await status(m, "/api/library/restore", { [key]: [near] })).toBe(404);
    expect((await row(`SELECT trashed_at FROM ${table} WHERE id = ?`, near))?.trashed_at).not.toBeNull();
    expect((await call(m, "/api/library/restore", { [key]: [far] })).body.done).toEqual([far]);
    expect((await row(`SELECT trashed_at FROM ${table} WHERE id = ?`, far))?.trashed_at).toBeNull();
  });

  it("LIB-08 Delete Now on a trashed folder purges its files, then the folders; nothing live is touched", async () => {
    const m = await member();
    const [a, b] = (await chain(m, "A", "B")) as [string, string];
    const live = await folder(m, "Live");
    const deep = await libraryFile(m.id, { folder_id: b });
    const kept = await libraryFile(m.id, { folder_id: live });
    await call(m, "/api/library/trash", { folders: [a] });
    expect(await status(m, "/api/library/trash/delete", { folders: [a] })).toBe(202);
    await purge(m);
    expect(await d1("SELECT id FROM library_file WHERE id IN (?, ?)", deep.id, kept.id)).toEqual([{ id: kept.id }]);
    expect(await d1("SELECT id FROM library_folder WHERE id IN (?, ?, ?)", a, b, live)).toEqual([{ id: live }]);
  });

  it("LIB-08 account deletion removes the folders with the files that sit in them", async () => {
    const [u, other] = [await member(), await member()];
    const [, b] = await chain(u, "A", "B");
    await libraryFile(u.id, { folder_id: b as string });
    const theirs = await folder(other, "Theirs");
    await d1("UPDATE app_user SET status = 'deleting', delete_after = ? WHERE id = ?", NOW - 1, u.id);
    expect(await purgeUser(env, u.id, { rounds: 50 }, purgeDeps(NOW))).toBe("purged");
    const left =
      "SELECT id FROM library_folder WHERE user_id = ?1 UNION ALL SELECT id FROM library_file WHERE user_id = ?1";
    expect(await d1(left, u.id)).toEqual([]);
    expect(await d1("SELECT id FROM library_folder WHERE id = ?", theirs)).toHaveLength(1);
  });

  it("LIB-02 a file uploaded in a folder settles into it, and into the root once that folder is in the trash", async () => {
    const m = await member();
    const target = await folder(m, "Inbox");
    const settle = async (n: number, between: () => Promise<unknown> = async () => {}) => {
      const body = { name: "Deck.pptx", bytes: 5, fingerprint: await hex(`seed${n}${m.id}`), folderId: target };
      const made = await call<{ uploadId: string; fileId: string }>(m, "/api/uploads", body);
      expect(made.status).toBe(201);
      const { uploadId: id, fileId } = made.body;
      await between();
      await d1("UPDATE upload SET completing_at = 7 WHERE id = ?", id);
      expect(await settleLibrary(dbOf(env.DB), { id, userId: m.id, fileId, bytes: 5 }, 7, Date.now())).toBe(true);
      return fileRow(fileId, "folder_id, name");
    };
    expect(await settle(1)).toEqual({ folder_id: target, name: "Deck.pptx" });
    expect(await settle(2)).toEqual({ folder_id: target, name: "Deck 2.pptx" });
    const trashedMeanwhile = await settle(3, () => call(m, "/api/library/trash", { folders: [target] }));
    expect(trashedMeanwhile).toEqual({ folder_id: null, name: "Deck.pptx" });
  });
});

describe("many ids in one call", () => {
  it.each([
    ["trash", "/api/library/trash", 200],
    ["move", "/api/library/move", 200],
    ["delete now", "/api/library/trash/delete", 202],
    ["copy", "/api/library/copy", 201],
  ])("LIB-01 %s answers B's id refused and A's id done, and touches nothing of B's", async (name, path, code) => {
    const [mine, theirs] = [await member(), await member()];
    const gone = name === "delete now" ? inTrash : {};
    const [own, foreign] = [await ready(mine, gone), await ready(theirs, gone)];
    const before = await fileRow(foreign.id, "trashed_at, purge_after, folder_id, name");
    const target = await folder(mine, "Target");
    const body =
      name === "delete now"
        ? { ids: [own.id, foreign.id] }
        : { files: [own.id, foreign.id], ...(name === "move" ? { to: target } : name === "copy" ? { to: null } : {}) };
    const answer = await call(mine, path, body);
    expect([answer.status, answer.body.done, answer.body.refused]).toEqual([
      code,
      [own.id],
      [{ id: foreign.id, code: "not_found" }],
    ]);
    expect(await fileRow(foreign.id, "trashed_at, purge_after, folder_id, name")).toEqual(before);
    expect((await d1("SELECT id FROM library_file WHERE user_id = ?", theirs.id)).length).toBe(1);
    if (name === "copy") expect((await d1("SELECT id FROM library_file WHERE user_id = ?", mine.id)).length).toBe(2);
  });
});

describe("Idempotency-Key on a batch", () => {
  it("LIB-02 a trash replayed after a restore does not trash again", async () => {
    const m = await member();
    const f = await ready(m);
    const key = crypto.randomUUID();
    const body = { files: [f.id] };
    expect((await call(m, "/api/library/trash", body, { key })).body.done).toEqual([f.id]);
    expect((await call(m, "/api/library/restore", body)).body.done).toEqual([f.id]);
    const replay = await call(m, "/api/library/trash", body, { key });
    expect([replay.status, replay.body.done]).toEqual([200, [f.id]]);
    expect((await fileRow(f.id, "trashed_at"))?.trashed_at).toBeNull();
    // The key with another body is refused, and writes nothing.
    const next = await ready(m);
    const other = await call(m, "/api/library/trash", { files: [next.id] }, { key });
    expect([other.status, other.body.code]).toEqual([422, "idempotency_key_reused"]);
    expect((await fileRow(next.id, "trashed_at"))?.trashed_at).toBeNull();
  });

  it("LIB-02 the same key from B is B's own", async () => {
    const [mine, theirs] = [await member(), await member()];
    const [a, b] = [await ready(mine), await ready(theirs)];
    const key = crypto.randomUUID();
    await call(mine, "/api/library/copy", { files: [a.id], to: null }, { key });
    const answer = await call(theirs, "/api/library/copy", { files: [b.id], to: null }, { key });
    expect([answer.status, answer.body.done]).toEqual([201, [b.id]]);
  });
});

describe("copies", () => {
  it("LIB-02 at the quota edge one copy lands and the next is refused, leaving no row and no bytes", async () => {
    const m = await member();
    const [a, b] = [await ready(m), await ready(m)];
    await d1("UPDATE app_user SET used_bytes = 10, quota_bytes = 15 WHERE id = ?", m.id);
    const answer = await call(m, "/api/library/copy", { files: [a.id, b.id], to: null });
    expect([answer.status, answer.body.done, answer.body.refused]).toEqual([
      201,
      [a.id],
      [{ id: b.id, code: "quota_exceeded" }],
    ]);
    expect((await row("SELECT used_bytes FROM app_user WHERE id = ?", m.id))?.used_bytes).toBe(15);
    expect((await d1("SELECT id FROM library_file WHERE user_id = ?", m.id)).length).toBe(3);
    expect((await env.LIBRARY.list({ prefix: `u/${m.id}/` })).objects.length).toBe(3);
  });

  // Break: the slots a link takes are left out of the reason, and a full library reads as one short of space.
  it.each([
    ["one file", "1", 0],
    ["a file and a link", "2", 1],
  ])(
    "LIB-02 a copy past the file count, reached by %s, is refused whole as library_full and leaves one file",
    async (_n, most, links) => {
      const m = await member();
      const f = await ready(m);
      if (links)
        await d1(
          "INSERT INTO library_link (id, user_id, url, name, created_at, updated_at) VALUES (?1, ?1, 'https://a.example/', 'a', 1, 1)",
          m.id,
        );
      await d1("UPDATE app_user SET used_bytes = 5, quota_bytes = 1e9 WHERE id = ?", m.id);
      const answer = await api<{ code: string; done: string[] }>("/api/library/copy", {
        ...cookie(m.sid),
        method: "POST",
        body: { files: [f.id], to: null },
        vars: { LIBRARY_MAX_FILES: most },
      });
      expect([answer.body.code, answer.body.done]).toEqual(["library_full", []]);
      expect((await d1("SELECT id FROM library_file WHERE user_id = ?", m.id)).length).toBe(1);
    },
  );

  it.each([
    ["still being checked", { status: "checking" }],
    ["disabled", { disabled_at: 1 }],
  ])("a file that is %s is not copied", async (_n, over) => {
    const m = await member();
    const f = await ready(m, over);
    const answer = await call(m, "/api/library/copy", { files: [f.id], to: null });
    expect(answer.body.refused[0]?.code).toBe("bad_request");
    expect((await d1("SELECT id FROM library_file WHERE user_id = ?", m.id)).length).toBe(1);
  });

  it("a folder is copied with its files and folders, and not into itself", async () => {
    const m = await member();
    const top = await folder(m, "Week");
    const sub = await folder(m, "Slides", top);
    await ready(m, { folder_id: top, name: "a.pptx" });
    await ready(m, { folder_id: sub, name: "b.pptx" });
    await ready(m, { folder_id: top, name: "gone.pptx", ...inTrash });
    const into = await call(m, "/api/library/copy", { folders: [top], to: sub });
    expect([into.status, into.body.refused]).toEqual([400, [{ id: top, code: "bad_request" }]]);
    const answer = await call(m, "/api/library/copy", { folders: [top], to: null });
    const copy = answer.body.copies[0].copy;
    expect((await row("SELECT name FROM library_folder WHERE id = ?", copy))?.name).toBe("Week copy");
    const inside = await d1("SELECT name FROM library_file WHERE folder_id = ?", copy);
    expect(inside).toEqual([{ name: "a.pptx" }]);
    const [child] = await d1("SELECT id, name FROM library_folder WHERE parent_id = ?", copy);
    expect(child?.name).toBe("Slides");
    expect(await d1("SELECT name FROM library_file WHERE folder_id = ?", child?.id)).toEqual([{ name: "b.pptx" }]);
  });

  it("a call that would copy more than it can finish is refused whole", async () => {
    const m = await member();
    const top = await folder(m, "Big");
    for (let n = 0; n < 50; n++) await ready(m, { folder_id: top, name: `f${n}.pptx` });
    const answer = await call(m, "/api/library/copy", { folders: [top], to: null });
    expect([answer.status, answer.body.refused]).toEqual([400, [{ id: top, code: "bad_request" }]]);
  });

  it.each([["the source", "source"]])("LIB-08 purging %s leaves the other one's bytes", async (_n, which) => {
    const m = await member();
    const source = await ready(m, {}, "shared?");
    const made = await call(m, "/api/library/copy", { files: [source.id], to: null });
    const copy = made.body.copies[0].copy as string;
    const [gone, kept] = which === "source" ? [source.id, copy] : [copy, source.id];
    await call(m, "/api/library/trash", { files: [gone] });
    await call(m, "/api/library/trash/delete", { ids: [gone] });
    await purge(m);
    expect(await d1("SELECT id FROM library_file WHERE id = ?", gone)).toEqual([]);
    const key = (await row("SELECT r2_key FROM library_file WHERE id = ?", kept))?.r2_key as string;
    expect(await (await env.LIBRARY.get(key))?.text()).toBe("shared?");
    expect((await env.LIBRARY.list({ prefix: `u/${m.id}/${gone}/` })).objects).toEqual([]);
  });
});

describe("a name the destination holds", () => {
  it("Replace moves the holder to the trash, where Restore brings it back, and purges nothing", async () => {
    const m = await member();
    const target = await folder(m, "Target");
    const holder = await ready(m, { name: "Deck.pptx", folder_id: target }, "old");
    const f = await ready(m, { name: "Deck.pptx" }, "new");
    const answer = await call(m, "/api/library/move", { files: [f.id], to: target, onClash: "replace" });
    expect(answer.body.done).toEqual([f.id]);
    expect(answer.body.replaced).toEqual([holder.id]);
    expect(await fileRow(f.id, "name, folder_id")).toEqual({ name: "Deck.pptx", folder_id: target });
    const trashed = await fileRow(holder.id, "trashed_at, purge_after");
    expect([trashed?.trashed_at !== null, (trashed?.purge_after as number) > Date.now() + 29 * DAY]).toEqual([
      true,
      true,
    ]);
    expect(await (await env.LIBRARY.get(holder.key))?.text()).toBe("old");
    expect((await call(m, "/api/library/restore", { files: [holder.id] })).body.done).toEqual([holder.id]);
    expect((await fileRow(holder.id, "trashed_at"))?.trashed_at).toBeNull();
    // A folder is replaced with everything inside, and Restore brings it all back.
    const same = await folder(m, "Same", target);
    const inside = await ready(m, { folder_id: same });
    const nested = await ready(m, { folder_id: await folder(m, "Deep", same) });
    const mover = await folder(m, "Same");
    const whole = await call(m, "/api/library/move", { folders: [mover], to: target, onClash: "replace" });
    expect([whole.body.done, whole.body.replaced]).toEqual([[mover], [same]]);
    expect((await fileRow(inside.id, "trashed_at IS NOT NULL AS gone"))?.gone).toBe(1);
    expect((await fileRow(nested.id, "trashed_at IS NOT NULL AS gone"))?.gone).toBe(1);
    expect((await call(m, "/api/library/restore", { folders: [same] })).body.done).toEqual([same]);
    expect((await fileRow(inside.id, "trashed_at"))?.trashed_at).toBeNull();
    expect((await fileRow(nested.id, "trashed_at"))?.trashed_at).toBeNull();
    // Two newcomers of one name: the first replaces, the second is numbered.
    const old = await ready(m, { name: "Talk.pptx", folder_id: target });
    const [a, b] = [await ready(m, { name: "Talk.pptx" }), await ready(m, { name: "talk.pptx" })];
    await call(m, "/api/library/move", { files: [a.id, b.id], to: target, onClash: "replace" });
    expect([(await fileRow(a.id, "name"))?.name, (await fileRow(b.id, "name"))?.name]).toEqual([
      "Talk.pptx",
      "talk 2.pptx",
    ]);
    expect((await fileRow(old.id, "trashed_at IS NOT NULL AS gone"))?.gone).toBe(1);
  });

  it("Replace does nothing when the move itself is refused", async () => {
    const m = await member();
    const levels = [await folder(m, "L1")];
    for (let n = 2; n <= 7; n++) levels.push(await folder(m, `L${n}`, levels.at(-1)));
    const holder = await folder(m, "Same", levels[6]);
    const mover = await folder(m, "Same");
    await folder(m, "Child", mover);
    // The mover's two levels under the seventh make nine: past the cap of eight.
    const answer = await call(m, "/api/library/move", { folders: [mover], to: levels[6], onClash: "replace" });
    expect(answer.body.refused).toEqual([{ id: mover, code: "bad_request" }]);
    expect(answer.body.replaced).toEqual([]);
    expect((await row("SELECT trashed_at FROM library_folder WHERE id = ?", holder))?.trashed_at).toBeNull();
  });

  it("Merge joins a folder into the folder of its name, files numbered and folders merged in turn", async () => {
    const m = await member();
    const [home, other] = [await folder(m, "Home"), await folder(m, "Other")];
    const held = await folder(m, "Photos", home);
    const heldSub = await folder(m, "Raw", held);
    const mover = await folder(m, "Photos", other);
    const moverSub = await folder(m, "Raw", mover);
    const moverOnly = await folder(m, "Only", mover);
    await ready(m, { folder_id: held, name: "a.pdf" });
    const [a, b, off] = [
      await ready(m, { folder_id: mover, name: "a.pdf" }),
      await ready(m, { folder_id: moverSub, name: "b.pdf" }),
      await ready(m, { folder_id: mover, name: "off.pdf", ...inTrash }),
    ];
    const answer = await call(m, "/api/library/move", { folders: [mover], to: home, onClash: "merge" });
    expect([answer.status, answer.body.done, answer.body.refused]).toEqual([200, [mover], []]);
    expect(await d1("SELECT id FROM library_folder WHERE id IN (?, ?)", mover, moverSub)).toEqual([]);
    expect(await fileRow(a.id, "folder_id, name")).toEqual({ folder_id: held, name: "a 2.pdf" });
    expect((await fileRow(b.id, "folder_id"))?.folder_id).toBe(heldSub);
    expect((await row("SELECT parent_id FROM library_folder WHERE id = ?", moverOnly))?.parent_id).toBe(held);
    // What the trash held of the merged folder comes back into the folder it joined.
    expect((await fileRow(off.id, "folder_id"))?.folder_id).toBe(held);
  });

  it("Merge into a folder that lies inside the mover is refused and changes nothing", async () => {
    const m = await member();
    const top = await folder(m, "Top");
    const inner = await folder(m, "Inner", top);
    await folder(m, "Top", inner);
    const answer = await call(m, "/api/library/move", { folders: [top], to: inner, onClash: "merge" });
    expect(answer.body.refused).toEqual([{ id: top, code: "bad_request" }]);
    expect((await row("SELECT parent_id FROM library_folder WHERE id = ?", top))?.parent_id).toBeNull();
  });

  it("a holder that left the folder between the read and the batch is not trashed by the Replace", async () => {
    const m = await member();
    const [home, elsewhere] = [await folder(m, "Home"), await folder(m, "Elsewhere")];
    const [heldFile, newFile] = [
      await ready(m, { name: "Deck.pptx", folder_id: home }),
      await ready(m, { name: "Deck.pptx", folder_id: home }),
    ];
    const [heldDir, newDir] = [await folder(m, "Notes", home), await folder(m, "Notes 2", home)];
    for (const id of ["held-link", "new-link"])
      await d1(
        "INSERT INTO library_link (id, user_id, folder_id, url, name, created_at, updated_at) VALUES (?, ?, ?, 'https://a.example/', ?, 1, 1)",
        id,
        m.id,
        home,
        id,
      );
    // The holders move away after they were read.
    await d1("UPDATE library_link SET folder_id = ? WHERE id = 'held-link'", elsewhere);
    await d1("UPDATE library_file SET folder_id = ? WHERE id = ?", elsewhere, heldFile.id);
    await d1("UPDATE library_folder SET parent_id = ? WHERE id = ?", elsewhere, heldDir);
    const db = dbOf(env.DB);
    const at = { folder: home, now: Date.now(), due: Date.now() + DAY };
    await db.batch([
      ...replaceIn("library_file", db, m.id, { ...at, id: heldFile.id, by: newFile.id }),
      ...replaceIn("library_link", db, m.id, { ...at, id: "held-link", by: "new-link" }),
      ...trashFolder(db, m.id, heldDir, Date.now(), Date.now() + DAY, { id: newDir, parent: home }),
    ]);
    expect((await fileRow(heldFile.id, "trashed_at"))?.trashed_at).toBeNull();
    expect((await row("SELECT trashed_at FROM library_link WHERE id = 'held-link'"))?.trashed_at).toBeNull();
    expect((await row("SELECT trashed_at FROM library_folder WHERE id = ?", heldDir))?.trashed_at).toBeNull();
  });

  it("an upload settled under Replace takes the name and sends the holder to the trash", async () => {
    const m = await member();
    const target = await folder(m, "Inbox");
    const holder = await ready(m, { name: "Deck.pptx", folder_id: target });
    const body = { name: "Deck.pptx", bytes: 5, fingerprint: await hex(`seed${m.id}`), folderId: target };
    const made = await call<{ uploadId: string; fileId: string }>(m, "/api/uploads", body);
    const { uploadId: id, fileId } = made.body;
    await d1("UPDATE upload SET completing_at = 7 WHERE id = ?", id);
    expect(await settleLibrary(dbOf(env.DB), { id, userId: m.id, fileId, bytes: 5 }, 7, Date.now(), 30)).toBe(true);
    expect(await fileRow(fileId, "name, folder_id")).toEqual({ name: "Deck.pptx", folder_id: target });
    expect((await fileRow(holder.id, "trashed_at IS NOT NULL AS gone"))?.gone).toBe(1);
  });
});

describe("an Undo that trashes a folder", () => {
  it("LIB-12 an Undo's trash refuses a folder holding more than its write put there, and trashes nothing of it", async () => {
    const m = await member();
    const f = await folder(m, "Talks");
    const a = await ready(m, { folder_id: f });
    expect((await call(m, "/api/library/trash", { folders: [f] })).status).toBe(200);
    const restored = await call(m, "/api/library/restore", { folders: [f] });
    expect(restored.body.within).toEqual([a.id]);
    const b = await ready(m, { folder_id: f });
    const undo = await call(m, "/api/library/trash", { folders: [f], within: restored.body.within });
    expect([undo.status, undo.body]).toEqual([
      409,
      { code: "folder_changed", done: [], refused: [{ id: f, code: "folder_changed" }] },
    ]);
    const rows = [
      await row("SELECT trashed_at FROM library_folder WHERE id = ?", f),
      await fileRow(a.id, "trashed_at"),
      await fileRow(b.id, "trashed_at"),
    ];
    expect(rows.map((r) => r?.trashed_at)).toEqual([null, null, null]);
  });
});

// The whole-library read and the account preferences.
const tree = (m: Who, headers: Record<string, string> = {}) =>
  api<{ prefs: Record<string, unknown> }>("/api/library/tree", { headers: { ...cookie(m.sid).headers, ...headers } });
const putPrefs = (m: Who, body: unknown) =>
  api<{ prefs: Record<string, unknown> }>("/api/me/prefs", { ...cookie(m.sid), method: "PUT", body });

describe("the whole-library read", () => {
  it("LIB-01 another user's prefs are never in mine, and my save changes none of theirs", async () => {
    const [mine, theirs] = [await member(), await member()];
    expect((await putPrefs(theirs, { pins: ["b1"] })).status).toBe(200);
    expect((await tree(mine)).body.prefs).toEqual({});
    expect((await putPrefs(mine, { cols: ["size"] })).body.prefs).toEqual({ cols: ["size"] });
    expect((await tree(theirs)).body.prefs).toEqual({ pins: ["b1"] });
  });

  it("answers 304 to its own ETag and a new one after a change", async () => {
    const m = await member();
    const first = await tree(m);
    const etag = first.headers.get("ETag") ?? "";
    expect(etag).toMatch(/^"[0-9a-f]{32}"$/);
    expect((await tree(m, { "If-None-Match": etag })).status).toBe(304);
    await libraryFile(m.id);
    expect((await tree(m, { "If-None-Match": etag })).status).toBe(200);
  });
});

describe("account preferences", () => {
  it.each([
    ["an unknown key", { theme: "dark" }],
    ["an unknown sort key", { sort: { key: "color", dir: 1 } }],
    ["a sort direction of 2", { sort: { key: "name", dir: 2 } }],
    ["a duplicate column", { cols: ["size", "size"] }],
    ["an unknown type", { types: ["presentations", "music"] }],
    ["101 pins", { pins: Array.from({ length: 101 }, (_, i) => `f${i}`) }],
    ["a 65-character pin", { pins: ["x".repeat(65)] }],
    ["an empty pin", { pins: [""] }],
    ["an array body", ["pins"]],
    ["a string body", "pins"],
  ])("LIB-17 %s is refused and nothing is stored", async (_name, body) => {
    const m = await member();
    expect((await putPrefs(m, body)).status).toBe(400);
    expect(await d1("SELECT count(*) AS n FROM account_pref WHERE user_id = ?", m.id)).toEqual([{ n: 0 }]);
  });
});

const BYTES = validVideo("isom", 64);
const create = (sid: string, fingerprint: string, extra: Record<string, unknown> = {}) =>
  api<{ uploadId: string; fileId: string }>("/api/uploads", {
    body: { name: "clip.mp4", bytes: BYTES.length, fingerprint, ...extra },
    ...cookie(sid),
  });

/** Creates, sends the one part and completes: the file is saved and ready. */
async function save(sid: string, fingerprint: string, extra: Record<string, unknown> = {}) {
  const { uploadId, fileId } = (await create(sid, fingerprint, extra)).body;
  const part = await raw(
    new Request(`${ORIGIN}/api/uploads/${uploadId}/parts/1`, {
      method: "PUT",
      headers: { Origin: ORIGIN, ...cookie(sid).headers, "Content-Type": "application/octet-stream" },
      body: BYTES,
    }),
  );
  expect(part.status).toBe(200);
  const done = await api<{ state: string }>(`/api/uploads/${uploadId}/complete`, { body: {}, ...cookie(sid) });
  expect(done.body.state).toBe("ready");
  return fileId;
}

describe("UP-17 a file the owner already has saved", () => {
  it.each([
    ["another owner's file", ""],
    ["a file in the trash", "UPDATE library_file SET trashed_at = 1 WHERE user_id = ?"],
  ])("never matches %s", async (_name, change) => {
    const m = await member();
    const fp = await hex(`miss-${m.id}`);
    await save(m.sid, fp);
    if (change) await d1(change, m.id);
    expect((await create(change ? m.sid : (await member()).sid, fp)).status).toBe(201);
  });
});
