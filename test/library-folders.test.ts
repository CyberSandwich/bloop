// Library folders and the whole library through the public routes: ownership, the move refusals, the many-id calls, the
// copies and name clashes, the trash round trip, the purge, the account deletion, the whole-library read, the account
// preferences and the duplicate check at create. Rows are written through env.DB; each case makes its own users.
// Project `worker`.
import { env, exports } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { dbOf } from "../src/worker/auth/db.ts";
import { purgeUser } from "../src/worker/library/account-purge.ts";
import { replaceFile, trashFolder } from "../src/worker/library/folders.ts";
import { replaceLinkStatement } from "../src/worker/library/link-store.ts";
import { LATE_WRITE_WINDOW_MS, purgeDueFiles } from "../src/worker/library/purge.ts";
import { settleLibrary } from "../src/worker/uploads/quota.ts";
import { api, cookie, d1, hex, member, ORIGIN } from "./harness.ts";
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
const shown = async (m: Who, query = "") => (await call(m, `/api/library?${query}`)).body;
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
  closeSessions: async () => {},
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

describe("library folders", () => {
  it("LIB-01 another user's folder id is refused by every route that takes one, and nothing of theirs changes", async () => {
    const [mine, theirs] = [await member(), await member()];
    const foreign = await folder(theirs, "Private");
    const inside = await libraryFile(theirs.id, { folder_id: foreign });
    const [own, own2] = [await libraryFile(mine.id), await libraryFile(mine.id)];
    const attempts: [string, string, unknown?][] = [
      ["GET", `/api/library?folder=${foreign}`],
      ["POST", "/api/library/folders", { name: "x", parentId: foreign }],
      ["PATCH", `/api/library/folders/${foreign}`, { name: "Mine" }],
      ["POST", "/api/library/move", { folders: [foreign], to: null }],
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
    // A trashed foreign folder is no more restorable, and Delete Now leaves it be.
    await call(theirs, "/api/library/trash", { folders: [foreign] });
    expect(await status(mine, "/api/library/restore", { folders: [foreign] })).toBe(404);
    await call(mine, "/api/library/trash/delete", { all: true });
    expect((await folderRow(foreign, "purge_after"))?.purge_after as number).toBeGreaterThan(Date.now());
  });

  it.each([
    ["trash", "/api/library/trash", false],
    ["move", "/api/library/move", true],
  ])("LIB-01 a bulk %s that names one foreign id refuses that id alone", async (_name, path, moves) => {
    const [mine, theirs] = [await member(), await member()];
    const [target, keep] = [await folder(mine, "Target"), await folder(mine, "Keep")];
    const [a, b, foreign] = [await libraryFile(mine.id), await libraryFile(mine.id), await libraryFile(theirs.id)];
    const body = { files: [a.id, b.id, foreign.id], folders: [keep], ...(moves ? { to: target } : {}) };
    const answer = await call(mine, path, body);
    expect([answer.status, answer.body.done.sort(), answer.body.refused]).toEqual([
      200,
      [a.id, b.id, keep].sort(),
      [{ id: foreign.id, code: "not_found" }],
    ]);
    expect(await fileRow(foreign.id, "trashed_at, folder_id")).toEqual({ trashed_at: null, folder_id: null });
    // What was named and mine has left the root, by trash or by move; the foreign file never did.
    const where = "user_id = ? AND trashed_at IS NULL AND folder_id IS NULL";
    expect(await d1(`SELECT id FROM library_file WHERE ${where}`, mine.id)).toEqual([]);
    expect(await folderRow(keep, "trashed_at IS NOT NULL AS trashed, parent_id")).toEqual(
      moves ? { trashed: 0, parent_id: target } : { trashed: 1, parent_id: null },
    );
  });

  it.each([
    ["into itself", 0],
    ["into its child", 1],
    ["into its grandchild", 2],
  ])("LIB-01 a folder moved %s is refused and the tree stays as it was", async (_name, into) => {
    const m = await member();
    const [a, b, c] = (await chain(m, "A", "B", "C")) as [string, string, string];
    expect(await status(m, "/api/library/move", { folders: [a], to: [a, b, c][into] })).toBe(400);
    expect([await parentOf(a), await parentOf(c)]).toEqual([null, b]);
    // The same move the other way is fine: a folder may leave for the root or for a sibling.
    expect(await status(m, "/api/library/move", { folders: [c], to: null })).toBe(200);
  });

  it("LIB-01 the depth cap of 8 refuses a new folder and a move that would pass it", async () => {
    const m = await member();
    const levels = await chain(m, "L1", "L2", "L3", "L4", "L5", "L6", "L7", "L8");
    expect(await status(m, "/api/library/folders", { name: "L9", parentId: levels[7] })).toBe(400);
    const [side] = await chain(m, "Side", "Side Child");
    // Side holds two levels: under the 7th level that is nine.
    expect(await status(m, "/api/library/move", { folders: [side], to: levels[6] })).toBe(400);
    expect((await shown(m)).limits.folderDepth).toBe(8);
  });

  it("LIB-01 Up Next's rows from other folders name their folder, a root file names none, and a trashed ticked file is not listed", async () => {
    const m = await member();
    const [a, b] = [await folder(m, "Teaching"), await folder(m, "Board")];
    const inA = await libraryFile(m.id, { folder_id: a, selected_at: 1 });
    const inB = await libraryFile(m.id, { folder_id: b, selected_at: 2 });
    const atRoot = await libraryFile(m.id, { selected_at: 3 });
    const gone = await libraryFile(m.id, { folder_id: a, selected_at: 4, trashed_at: 1, purge_after: NOW * 2 });
    const { others } = await shown(m, `folder=${b}`);
    const named = Object.fromEntries(others.map((r: { id: string; folder?: string }) => [r.id, r.folder]));
    expect(named).toEqual({ [inA.id]: "Teaching", [atRoot.id]: undefined });
    expect([inB.id, gone.id].some((id) => id in named)).toBe(false);
  });

  it.each([
    ["Photos", "Photos", "Photos 2"],
    ["Été", "été", "été 2"],
  ])("LIB-15 a folder named %s then %s is numbered, as a move into it is", async (first, second, numbered) => {
    const m = await member();
    await folder(m, first);
    const again = await folder(m, second);
    expect(await folderRow(again, "name")).toEqual({ name: numbered });
    const inRoot = await libraryFile(m.id, { name: "Deck.pptx" });
    const target = await folder(m, "Target");
    const same = await libraryFile(m.id, { name: "Deck.pptx", folder_id: target });
    expect(await status(m, "/api/library/move", { files: [inRoot.id], to: target })).toBe(200);
    expect([await fileRow(inRoot.id, "name"), await fileRow(same.id, "name")]).toEqual([
      { name: "Deck 2.pptx" },
      { name: "Deck.pptx" },
    ]);
  });

  it("LIB-12 trashing a folder takes its subtree and clears the ticks; Restore brings every level back in one step", async () => {
    const m = await member();
    const [a, b] = (await chain(m, "A", "B")) as [string, string];
    const top = await libraryFile(m.id, { folder_id: a });
    const deep = await libraryFile(m.id, { folder_id: b, selected_at: 5 });
    const alone = await libraryFile(m.id, { folder_id: a, trashed_at: 1, purge_after: NOW * 2 });
    expect(await status(m, "/api/library/trash", { folders: [a] })).toBe(200);

    const root = await shown(m);
    expect([root.folders, root.upNext]).toEqual([[], []]);
    const trash = await shown(m, "view=trash");
    expect([ids(trash.folders), trash.folders[0].items, ids(trash.files)]).toEqual([[a], 3, [alone.id]]);
    // The tick went with the trash: it must not come back with the restore.
    expect(await fileRow(deep.id, "selected_at, trashed_via")).toEqual({ selected_at: null, trashed_via: a });
    expect(await folderRow(b, "trashed_via")).toEqual({ trashed_via: a });

    expect(await status(m, "/api/library/restore", { folders: [a] })).toBe(200);
    const [root2, inA, inB] = [await shown(m), await shown(m, `folder=${a}`), await shown(m, `folder=${b}`)];
    expect([ids(root2.folders), ids(inA.files), ids(inB.files)]).toEqual([[a], [top.id], [deep.id]]);
    expect(inA.folders[0]).toMatchObject({ id: b, items: 1 });
    // The file trashed on its own stays in the trash.
    const after = await shown(m, "view=trash");
    expect([ids(after.files), after.folders]).toEqual([[alone.id], []]);
  });

  it("LIB-12 a folder restores to the root when its parent was trashed meanwhile, and a file restores out of a trashed folder", async () => {
    const m = await member();
    const [a, b] = (await chain(m, "A", "B")) as [string, string];
    const f = await libraryFile(m.id, { folder_id: a });
    await call(m, `/api/library/${f.id}/trash`, {});
    await call(m, "/api/library/trash", { folders: [b] });
    await call(m, "/api/library/trash", { folders: [a] });
    expect(await status(m, `/api/library/${f.id}/restore`, {})).toBe(200);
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

  it.each([
    ["sort=name", ["a2", "a10", "B"], ["x2.pdf", "x10.pdf", "Y.pdf", "z.pptx"]],
    ["sort=name&reverse=1", ["B", "a10", "a2"], ["z.pptx", "Y.pdf", "x10.pdf", "x2.pdf"]],
    ["sort=kind", ["a2", "a10", "B"], ["x2.pdf", "x10.pdf", "Y.pdf", "z.pptx"]],
  ])("FX-1 %s lists folders first, naturally and case-blind, then the files", async (query, folderNames, fileNames) => {
    const m = await member();
    for (const name of ["B", "a10", "a2"]) await folder(m, name);
    for (const name of ["Y.pdf", "x10.pdf", "x2.pdf", "z.pptx"])
      await libraryFile(m.id, { name, ext: name.split(".")[1] as string });
    const page = await shown(m, query);
    const names = (rows: { name: string }[]) => rows.map((r) => r.name);
    expect([names(page.folders), names(page.files)]).toEqual([folderNames, fileNames]);
  });

  it("LIB-02 the list of open uploads narrows to a folder, and the owner's others never show", async () => {
    const [m, other] = [await member(), await member()];
    const target = await folder(m, "Inbox");
    const open = async (who: Who, name: string, folderId?: string) => {
      const body = { name, bytes: 5, fingerprint: await hex(name + who.id), ...(folderId ? { folderId } : {}) };
      expect((await call(who, "/api/uploads", body)).status).toBe(201);
    };
    await open(m, "In.pptx", target);
    await open(m, "Top.pptx");
    await open(other, "Theirs.pptx");
    const names = async (query: string) =>
      (await call<{ uploads: { name: string }[] }>(m, `/api/uploads${query}`, undefined)).body.uploads
        .map((u) => u.name)
        .sort();
    expect([await names(""), await names(`?folderId=${target}`), await names("?folderId=nope")]).toEqual([
      ["In.pptx", "Top.pptx"],
      ["In.pptx"],
      [],
    ]);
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
    ["restore", "/api/library/restore", 200],
    ["move", "/api/library/move", 200],
    ["delete now", "/api/library/trash/delete", 202],
    ["copy", "/api/library/copy", 201],
  ])("LIB-01 %s answers B's id refused and A's id done, and touches nothing of B's", async (name, path, code) => {
    const [mine, theirs] = [await member(), await member()];
    const gone = name === "restore" || name === "delete now" ? inTrash : {};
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

  it.each([
    ["trash", "/api/library/trash", 404],
    ["move", "/api/library/move", 404],
    ["copy", "/api/library/copy", 404],
  ])("LIB-01 a %s of B's ids alone answers the refusal's status and code with nothing done", async (_n, path, code) => {
    const [mine, theirs] = [await member(), await member()];
    const foreign = await ready(theirs);
    const answer = await call(mine, path, { files: [foreign.id], ...(_n === "trash" ? {} : { to: null }) });
    expect([answer.status, answer.body.code, answer.body.done]).toEqual([code, "not_found", []]);
  });

  it("a folder into itself and one past the depth are refused alone; the file beside them moves", async () => {
    const m = await member();
    const [a, side] = [await folder(m, "A"), await folder(m, "Side")];
    const deep = [await folder(m, "L1")];
    for (let n = 2; n <= 8; n++) deep.push(await folder(m, `L${n}`, deep.at(-1)));
    const f = await ready(m);
    const answer = await call(m, "/api/library/move", { files: [f.id], folders: [a, side], to: a });
    expect(answer.body.refused).toEqual([{ id: a, code: "bad_request" }]);
    expect(answer.body.done.sort()).toEqual([f.id, side].sort());
    const tooDeep = await call(m, "/api/library/move", { folders: [side], to: deep[7] });
    expect([tooDeep.status, tooDeep.body.refused]).toEqual([400, [{ id: side, code: "bad_request" }]]);
  });

  it("Delete Now names what became due, and a retry finds it done again", async () => {
    const m = await member();
    const f = await ready(m, inTrash);
    const first = await call(m, "/api/library/trash/delete", { ids: [f.id] });
    const again = await call(m, "/api/library/trash/delete", { ids: [f.id] });
    expect([first.body.due, first.body.done, again.body.due, again.body.done]).toEqual([1, [f.id], 0, [f.id]]);
    expect(((await fileRow(f.id, "purge_after"))?.purge_after as number) < Date.now()).toBe(true);
  });

  it("Delete Now takes a full 400-id selection in one request, as Trash does", async () => {
    const m = await member();
    const ids = Array.from({ length: 400 }, (_, i) => String(i).padStart(25, "0"));
    const answer = await call(m, "/api/library/trash/delete", { ids });
    expect([answer.status, answer.body.refused.length]).toEqual([404, 400]);
  });
});

describe("Idempotency-Key on a batch", () => {
  it("LIB-02 a copy sent twice with one key copies once and answers the same", async () => {
    const m = await member();
    const f = await ready(m);
    const key = crypto.randomUUID();
    const [first, second] = [
      await call(m, "/api/library/copy", { files: [f.id], to: null }, { key }),
      await call(m, "/api/library/copy", { files: [f.id], to: null }, { key }),
    ];
    expect([first.status, second.status, second.body]).toEqual([201, 201, first.body]);
    expect((await d1("SELECT id FROM library_file WHERE user_id = ?", m.id)).length).toBe(2);
  });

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
  });

  it("LIB-02 a key reused for another body is refused and copies nothing", async () => {
    const m = await member();
    const f = await ready(m);
    const key = crypto.randomUUID();
    await call(m, "/api/library/copy", { files: [f.id], to: null }, { key });
    const other = await call(m, "/api/library/copy", { files: [f.id], to: await folder(m, "F") }, { key });
    expect([other.status, other.body.code]).toEqual([422, "idempotency_key_reused"]);
    expect((await d1("SELECT id FROM library_file WHERE user_id = ?", m.id)).length).toBe(2);
  });

  it("LIB-02 a key that is no UUID is refused and copies nothing", async () => {
    const m = await member();
    const f = await ready(m);
    const answer = await call(m, "/api/library/copy", { files: [f.id], to: null }, { key: "not-a-key" });
    expect(answer.status).toBe(400);
    expect((await d1("SELECT id FROM library_file WHERE user_id = ?", m.id)).length).toBe(1);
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

  it.each([
    ["the quota", {}, "quota_exceeded"],
    ["the file count", { LIBRARY_MAX_FILES: "1" }, "library_full"],
  ])("LIB-02 a copy past %s is refused whole and leaves one file", async (_n, vars, code) => {
    const m = await member();
    const f = await ready(m);
    await d1("UPDATE app_user SET used_bytes = 5, quota_bytes = ? WHERE id = ?", _n === "the quota" ? 5 : 1e9, m.id);
    const answer = await api<{ code: string; done: string[] }>("/api/library/copy", {
      ...cookie(m.sid),
      method: "POST",
      body: { files: [f.id], to: null },
      vars,
    });
    expect([answer.body.code, answer.body.done]).toEqual([code, []]);
    expect((await d1("SELECT id FROM library_file WHERE user_id = ?", m.id)).length).toBe(1);
  });

  it("a copy is a new ready file with its own bytes, named copy beside its source and unchanged in another folder", async () => {
    const m = await member();
    const f = await ready(m, { name: "Deck.pptx" }, "slides");
    const target = await folder(m, "Elsewhere");
    const [same, other] = [
      await call(m, "/api/library/copy", { files: [f.id], to: null }),
      await call(m, "/api/library/copy", { files: [f.id], to: target }),
    ];
    const rows = await d1(
      "SELECT id, name, folder_id, status, bytes, sha256, r2_key FROM library_file WHERE user_id = ? ORDER BY created_at, name",
      m.id,
    );
    const byId = (id: string) => rows.find((r) => r.id === id);
    expect(byId(same.body.copies[0].copy)).toMatchObject({ name: "Deck copy.pptx", folder_id: null, status: "ready" });
    const copy = byId(other.body.copies[0].copy);
    expect(copy).toMatchObject({ name: "Deck.pptx", folder_id: target, bytes: 6, sha256: "a".repeat(64) });
    expect(copy?.r2_key).not.toBe(f.key);
    expect(await (await env.LIBRARY.get(copy?.r2_key as string))?.text()).toBe("slides");
  });

  it.each([
    ["trashed", { ...inTrash }],
    ["still being checked", { status: "checking" }],
    ["disabled", { disabled_at: 1 }],
  ])("a file that is %s is not copied", async (_n, over) => {
    const m = await member();
    const f = await ready(m, over);
    const answer = await call(m, "/api/library/copy", { files: [f.id], to: null });
    expect(answer.body.refused[0]?.code).toBe(_n === "trashed" ? "not_found" : "bad_request");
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

  it.each([
    ["the source", "source"],
    ["the copy", "copy"],
  ])("LIB-08 purging %s leaves the other one's bytes", async (_n, which) => {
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

  it("Replace on a folder trashes it with everything inside, and Restore brings it all back", async () => {
    const m = await member();
    const target = await folder(m, "Target");
    const holder = await folder(m, "Same", target);
    const inside = await ready(m, { folder_id: holder });
    const nested = await ready(m, { folder_id: await folder(m, "Deep", holder) });
    const mover = await folder(m, "Same");
    const answer = await call(m, "/api/library/move", { folders: [mover], to: target, onClash: "replace" });
    expect(answer.body.done).toEqual([mover]);
    expect(answer.body.replaced).toEqual([holder]);
    expect((await fileRow(inside.id, "trashed_at IS NOT NULL AS gone"))?.gone).toBe(1);
    expect((await fileRow(nested.id, "trashed_at IS NOT NULL AS gone"))?.gone).toBe(1);
    expect((await call(m, "/api/library/restore", { folders: [holder] })).body.done).toEqual([holder]);
    expect((await fileRow(inside.id, "trashed_at"))?.trashed_at).toBeNull();
    expect((await fileRow(nested.id, "trashed_at"))?.trashed_at).toBeNull();
  });

  it("two newcomers of one name under Replace: the first replaces, the second is numbered", async () => {
    const m = await member();
    const target = await folder(m, "Target");
    const holder = await ready(m, { name: "Deck.pptx", folder_id: target });
    const [a, b] = [await ready(m, { name: "Deck.pptx" }), await ready(m, { name: "deck.pptx" })];
    await call(m, "/api/library/move", { files: [a.id, b.id], to: target, onClash: "replace" });
    expect([(await fileRow(a.id, "name"))?.name, (await fileRow(b.id, "name"))?.name]).toEqual([
      "Deck.pptx",
      "deck 2.pptx",
    ]);
    expect((await fileRow(holder.id, "trashed_at IS NOT NULL AS gone"))?.gone).toBe(1);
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
    await db.batch([
      replaceFile(db, m.id, heldFile.id, newFile.id, home, Date.now(), Date.now() + DAY),
      replaceLinkStatement(db, m.id, "held-link", "new-link", home, Date.now(), Date.now() + DAY),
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
interface Tree {
  folders: { id: string; parentId: string | null; name: string }[];
  files: { id: string; folderId?: string; openedAt?: number }[];
  links: { id: string }[];
  trash: {
    count: number;
    bytes: number;
    files: { id: string }[];
    links: { id: string }[];
    folders: { id: string; purgeAfter?: number }[];
  };
  quota: { used: number; limit: number };
  prefs: Record<string, unknown>;
}
const tree = (m: Who, headers: Record<string, string> = {}) =>
  api<Tree>("/api/library/tree", { headers: { ...cookie(m.sid).headers, ...headers } });
const putPrefs = (m: Who, body: unknown) =>
  api<{ prefs: Record<string, unknown> }>("/api/me/prefs", { ...cookie(m.sid), method: "PUT", body });
const sortedIds = (rows: { id: string }[]) => rows.map((r) => r.id).sort();

describe("the whole-library read", () => {
  it("LIB-01 another user's tree and prefs are never in mine, and my save changes none of theirs", async () => {
    const [mine, theirs] = [await member(), await member()];
    const secretFolder = await folder(theirs, "Private");
    const secret = await libraryFile(theirs.id, { folder_id: secretFolder });
    expect((await putPrefs(theirs, { pins: [secret.id] })).status).toBe(200);

    const seen = await tree(mine);
    expect(seen.status).toBe(200);
    expect(seen.body.folders).toEqual([]);
    expect(seen.body.files).toEqual([]);
    expect(seen.body.prefs).toEqual({});
    expect(JSON.stringify(seen.body)).not.toContain(secret.id);

    expect((await putPrefs(mine, { cols: ["size"] })).body.prefs).toEqual({ cols: ["size"] });
    expect((await tree(theirs)).body.prefs).toEqual({ pins: [secret.id] });
  });

  it("a nested library lists every folder and every file in every folder, and the trash's own rows", async () => {
    const m = await member();
    const top = await folder(m, "Talks");
    const deep = await folder(m, "2026", top);
    const trashedFolder = await folder(m, "Old");
    const [rootFile, topFile, deepFile] = [
      await libraryFile(m.id, { bytes: 5 }),
      await libraryFile(m.id, { folder_id: top }),
      await libraryFile(m.id, { folder_id: deep }),
    ];
    const gone = await libraryFile(m.id, { trashed_at: 10, purge_after: Date.now() + 86_400_000, bytes: 7 });
    expect((await api("/api/library/trash", { ...cookie(m.sid), body: { folders: [trashedFolder] } })).status).toBe(
      200,
    );

    const { body } = await tree(m);
    expect(body.folders).toEqual([
      { id: deep, parentId: top, name: "2026", createdAt: expect.any(Number), updatedAt: expect.any(Number) },
      { id: top, parentId: null, name: "Talks", createdAt: expect.any(Number), updatedAt: expect.any(Number) },
    ]);
    expect(sortedIds(body.files)).toEqual(sortedIds([rootFile, topFile, deepFile]));
    expect(body.files.find((f) => f.id === deepFile.id)?.folderId).toBe(deep);
    expect(body.files.find((f) => f.id === rootFile.id)?.folderId).toBeUndefined();
    expect(sortedIds(body.trash.files)).toEqual([gone.id]);
    expect(body.trash.folders.map((f) => f.id)).toEqual([trashedFolder]);
    expect(body.trash.bytes).toBe(7);
    expect(body.quota.used).toBe(0);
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

  it("a signed-out request is refused", async () => {
    expect((await api("/api/library/tree")).status).toBe(401);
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

  it("LIB-17 a save merges the keys it carries into what is stored, and a signed-out save is refused", async () => {
    const m = await member();
    expect((await putPrefs(m, { sort: { key: "size", dir: -1 }, pins: ["a", "b"] })).status).toBe(200);
    const merged = await putPrefs(m, { pins: ["b"], cols: ["mod", "size"] });
    expect(merged.body.prefs).toEqual({ sort: { key: "size", dir: -1 }, pins: ["b"], cols: ["mod", "size"] });
    expect((await tree(m)).body.prefs).toEqual(merged.body.prefs);
    expect((await putPrefs(m, { pins: [] })).body.prefs).toMatchObject({ pins: [] });
    expect((await api("/api/me/prefs", { method: "PUT", body: { pins: [] } })).status).toBe(401);
  });
});

describe("Last Used", () => {
  it("minting a preview stamps the file's opened_at; another user's file is not found and stays unstamped", async () => {
    const [mine, theirs] = [await member(), await member()];
    const file = await libraryFile(mine.id);
    const attempt = (m: Who) =>
      api(`/api/library/${file.id}/preview`, { ...cookie(m.sid), body: { asset: "original" } });
    expect((await attempt(theirs)).status).toBe(404);
    expect(await d1("SELECT opened_at FROM library_file WHERE id = ?", file.id)).toEqual([{ opened_at: null }]);
    const minted = await attempt(mine);
    expect(minted.status, JSON.stringify(minted.body)).toBe(200);
    const [{ opened_at }] = (await d1("SELECT opened_at FROM library_file WHERE id = ?", file.id)) as [
      { opened_at: number },
    ];
    expect(opened_at).toBeGreaterThan(0);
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
  const part = await exports.default.fetch(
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
  it("is answered with the saved file and opens nothing; Keep Both stores a second file named 2", async () => {
    const m = await member();
    const fp = await hex(`dup-${m.id}`);
    const folderId = await folder(m, "Trips");
    const fileId = await save(m.sid, fp, { folderId });

    const again = await create(m.sid, fp);
    expect([again.status, again.body]).toEqual([200, { duplicate: { fileId, name: "clip.mp4", folder: "Trips" } }]);
    expect(await d1("SELECT count(*) AS n FROM upload WHERE user_id = ?", m.id)).toEqual([{ n: 1 }]);

    // Break: Keep Both drops the open folder.
    await save(m.sid, fp, { allowDuplicate: true, folderId });
    expect(await d1("SELECT name, folder_id FROM library_file WHERE user_id = ? ORDER BY created_at", m.id)).toEqual([
      { name: "clip.mp4", folder_id: folderId },
      { name: "clip 2.mp4", folder_id: folderId },
    ]);
  });

  it.each([
    ["another owner's file", ""],
    ["a file in the trash", "UPDATE library_file SET trashed_at = 1 WHERE user_id = ?"],
    ["a file saved before fingerprints were kept", "UPDATE library_file SET fingerprint = NULL WHERE user_id = ?"],
  ])("never matches %s", async (_name, change) => {
    const m = await member();
    const fp = await hex(`miss-${m.id}`);
    await save(m.sid, fp);
    if (change) await d1(change, m.id);
    expect((await create(change ? m.sid : (await member()).sid, fp)).status).toBe(201);
  });
});
