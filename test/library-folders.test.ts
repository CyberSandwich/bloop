// Library folders through the public routes: ownership, the move refusals, the trash round trip, the purge and the
// account deletion. Rows are written through env.DB; each case makes its own users. Project `worker`.
import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { dbOf } from "../src/worker/auth/db.ts";
import { purgeUser } from "../src/worker/library/account-purge.ts";
import { LATE_WRITE_WINDOW_MS, purgeDueFiles } from "../src/worker/library/purge.ts";
import { settleLibrary } from "../src/worker/uploads/quota.ts";
import { api, cookie, d1, hex, member } from "./harness.ts";
import { libraryFile } from "./library-live.ts";

type Who = Awaited<ReturnType<typeof member>>;
// biome-ignore lint/suspicious/noExplicitAny: library pages are read by field
const call = <T = Record<string, any>>(m: Who, path: string, body?: unknown, method = "POST") =>
  api<T>(path, { ...cookie(m.sid), ...(body === undefined ? {} : { body, method }) });
const status = async (m: Who, path: string, body: unknown) => (await call(m, path, body)).status;
const folder = async (m: Who, name: string, parentId: string | null = null) => {
  const made = await call<{ id: string }>(m, "/api/library/folders", { name, parentId });
  expect(made.status).toBe(201);
  return made.body.id;
};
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

describe("library folders", () => {
  it("LIB-01 another user's folder id is refused by every route that takes one, and nothing of theirs changes", async () => {
    const [mine, theirs] = [await member(), await member()];
    const foreign = await folder(theirs, "Private");
    const inside = await libraryFile(theirs.id, { folder_id: foreign });
    const own = await libraryFile(mine.id);
    const attempts: [string, string, unknown?][] = [
      ["GET", `/api/library?folder=${foreign}`],
      ["POST", "/api/library/folders", { name: "x", parentId: foreign }],
      ["PATCH", `/api/library/folders/${foreign}`, { name: "Mine" }],
      ["POST", "/api/library/move", { files: [own.id], to: foreign }],
      ["POST", "/api/library/move", { folders: [foreign], to: null }],
      ["POST", "/api/library/trash", { folders: [foreign] }],
      ["POST", "/api/uploads", { name: "a.pptx", bytes: 5, fingerprint: await hex("a"), folderId: foreign }],
    ];
    for (const [method, path, body] of attempts)
      expect([method, path, (await call(mine, path, body, method)).status]).toEqual([method, path, 404]);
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
    const run = (at: number) => purgeDueFiles(env, { userId: m.id, budget: { rounds: 50 } }, purgeDeps(at));
    await run(Date.now() + 1000);
    await run(Date.now() + LATE_WRITE_WINDOW_MS + 60_000);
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
