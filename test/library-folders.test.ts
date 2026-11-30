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
const as = (m: Who) => ({ headers: cookie(m.sid).headers });
const call = <T = Record<string, any>>(m: Who, path: string, body?: unknown, method?: string) =>
  api<T>(path, { ...as(m), ...(body === undefined ? {} : { body, method: method ?? "POST" }) });
const folder = async (m: Who, name: string, parentId: string | null = null) => {
  const made = await call<{ id: string }>(m, "/api/library/folders", { name, parentId });
  expect(made.status).toBe(201);
  return made.body.id;
};
const ids = (rows: unknown) => (rows as { id: string }[]).map((r) => r.id);
const shown = async (m: Who, query = "") => (await call(m, `/api/library?${query}`)).body;
const row = async (sql: string, ...binds: unknown[]) => (await d1(sql, ...binds))[0];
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
    for (const [method, path, body] of attempts) {
      const res = await call(mine, path, body, method);
      expect([method, path, res.status]).toEqual([method, path, 404]);
    }
    expect(await row("SELECT name, trashed_at, parent_id FROM library_folder WHERE id = ?", foreign)).toEqual({
      name: "Private",
      trashed_at: null,
      parent_id: null,
    });
    expect(await row("SELECT folder_id FROM library_file WHERE id = ?", inside.id)).toEqual({ folder_id: foreign });
    expect(await row("SELECT folder_id FROM library_file WHERE id = ?", own.id)).toEqual({ folder_id: null });
    // A trashed foreign folder is no more restorable, and Delete Now leaves it be.
    await call(theirs, "/api/library/trash", { folders: [foreign] });
    expect((await call(mine, "/api/library/restore", { folders: [foreign] })).status).toBe(404);
    await call(mine, "/api/library/trash/delete", { all: true });
    const kept = await row("SELECT trashed_at, purge_after FROM library_folder WHERE id = ?", foreign);
    expect(kept?.purge_after as number).toBeGreaterThan(Date.now());
  });

  it.each([
    ["trash", "/api/library/trash", false],
    ["move", "/api/library/move", true],
  ])("LIB-01 a bulk %s that names one foreign id is refused whole and applies nothing", async (_name, path, moves) => {
    const [mine, theirs] = [await member(), await member()];
    const target = await folder(mine, "Target");
    const keep = await folder(mine, "Keep");
    const [a, b] = [await libraryFile(mine.id), await libraryFile(mine.id)];
    const foreign = await libraryFile(theirs.id);
    const res = await call(mine, path, {
      files: [a.id, b.id, foreign.id],
      folders: [keep],
      ...(moves ? { to: target } : {}),
    });
    expect(res.status).toBe(404);
    const left = await d1(
      "SELECT id FROM library_file WHERE id IN (?, ?) AND trashed_at IS NULL AND folder_id IS NULL",
      a.id,
      b.id,
    );
    expect(left).toHaveLength(2);
    expect(await row("SELECT trashed_at, parent_id FROM library_folder WHERE id = ?", keep)).toEqual({
      trashed_at: null,
      parent_id: null,
    });
  });

  it.each([
    ["into itself", (a: string, _b: string, _c: string) => [a, a]],
    ["into its child", (a: string, b: string, _c: string) => [a, b]],
    ["into its grandchild", (a: string, _b: string, c: string) => [a, c]],
  ])("LIB-01 a folder moved %s is refused and the tree stays as it was", async (_name, pick) => {
    const m = await member();
    const a = await folder(m, "A");
    const b = await folder(m, "B", a);
    const c = await folder(m, "C", b);
    const [moved, to] = pick(a, b, c) as [string, string];
    expect((await call(m, "/api/library/move", { folders: [moved], to })).status).toBe(400);
    expect(await row("SELECT parent_id FROM library_folder WHERE id = ?", a)).toEqual({ parent_id: null });
    expect(await row("SELECT parent_id FROM library_folder WHERE id = ?", c)).toEqual({ parent_id: b });
    // The same move the other way is fine: a folder may leave for the root or for a sibling.
    expect((await call(m, "/api/library/move", { folders: [c], to: null })).status).toBe(200);
  });

  it("LIB-01 the depth cap refuses a new folder and a move that would pass it; the cap is the config's", async () => {
    const m = await member();
    let parent: string | null = null;
    for (let depth = 1; depth <= 8; depth++) parent = await folder(m, `L${depth}`, parent);
    const deep = await call(m, "/api/library/folders", { name: "L9", parentId: parent });
    expect(deep.status).toBe(400);
    const side = await folder(m, "Side");
    await folder(m, "Side Child", side);
    // Side holds two levels: under the 8th level that is ten.
    expect((await call(m, "/api/library/move", { folders: [side], to: parent })).status).toBe(400);
    const level7 = (await row("SELECT parent_id FROM library_folder WHERE id = ?", parent))?.parent_id;
    expect((await call(m, "/api/library/move", { folders: [side], to: level7 })).status).toBe(400);
    expect((await shown(m)).limits.folderDepth).toBe(8);
  });

  it.each([
    ["Photos", "Photos", "Photos 2"],
    ["Photos", "photos", "photos 2"],
    ["Été", "été", "été 2"],
  ])("LIB-15 a folder named %s then %s is numbered, as a move into it is", async (first, second, numbered) => {
    const m = await member();
    await folder(m, first);
    const again = await folder(m, second);
    expect((await row("SELECT name FROM library_folder WHERE id = ?", again))?.name).toBe(numbered);
    const inRoot = await libraryFile(m.id, { name: "Deck.pptx" });
    const target = await folder(m, "Target");
    const same = await libraryFile(m.id, { name: "Deck.pptx", folder_id: target });
    expect((await call(m, "/api/library/move", { files: [inRoot.id], to: target })).status).toBe(200);
    expect((await row("SELECT name FROM library_file WHERE id = ?", inRoot.id))?.name).toBe("Deck (2).pptx");
    expect((await row("SELECT name FROM library_file WHERE id = ?", same.id))?.name).toBe("Deck.pptx");
  });

  it("LIB-12 trashing a folder takes its subtree and clears the ticks; Restore brings every level back in one step", async () => {
    const m = await member();
    const a = await folder(m, "A");
    const b = await folder(m, "B", a);
    const top = await libraryFile(m.id, { folder_id: a });
    const deep = await libraryFile(m.id, { folder_id: b, selected_at: 5 });
    const alone = await libraryFile(m.id, { folder_id: a, trashed_at: 1, purge_after: NOW * 2 });
    expect((await call(m, "/api/library/trash", { folders: [a] })).status).toBe(200);

    expect(ids((await shown(m)).folders)).toEqual([]);
    expect((await shown(m)).upNext).toEqual([]);
    const trash = await shown(m, "view=trash");
    expect(ids(trash.folders)).toEqual([a]);
    // The tick went with the trash: it must not come back with the restore.
    expect((await row("SELECT selected_at FROM library_file WHERE id = ?", deep.id))?.selected_at).toBeNull();
    expect(trash.folders[0].items).toBe(3);
    expect(ids(trash.files)).toEqual([alone.id]);
    expect((await row("SELECT trashed_via FROM library_file WHERE id = ?", deep.id))?.trashed_via).toBe(a);
    expect((await row("SELECT trashed_via FROM library_folder WHERE id = ?", b))?.trashed_via).toBe(a);

    expect((await call(m, "/api/library/restore", { folders: [a] })).status).toBe(200);
    expect(ids((await shown(m)).folders)).toEqual([a]);
    expect(ids((await shown(m, `folder=${b}`)).files)).toEqual([deep.id]);
    expect(ids((await shown(m, `folder=${a}`)).files)).toEqual([top.id]);
    expect((await shown(m, `folder=${a}`)).folders[0]).toMatchObject({ id: b, items: 1 });
    // The file trashed on its own stays in the trash.
    expect(ids((await shown(m, "view=trash")).files)).toEqual([alone.id]);
    expect((await shown(m, "view=trash")).folders).toEqual([]);
  });

  it("LIB-12 a folder restores to the root when its parent was trashed meanwhile, and a file restores out of a trashed folder", async () => {
    const m = await member();
    const a = await folder(m, "A");
    const b = await folder(m, "B", a);
    const f = await libraryFile(m.id, { folder_id: a });
    await call(m, `/api/library/${f.id}/trash`, {});
    await call(m, "/api/library/trash", { folders: [b] });
    await call(m, "/api/library/trash", { folders: [a] });
    expect((await call(m, `/api/library/${f.id}/restore`, {})).status).toBe(200);
    expect((await row("SELECT folder_id FROM library_file WHERE id = ?", f.id))?.folder_id).toBeNull();
    expect((await call(m, "/api/library/restore", { folders: [b] })).status).toBe(200);
    expect((await row("SELECT parent_id FROM library_folder WHERE id = ?", b))?.parent_id).toBeNull();
  });

  it("LIB-08 Delete Now on a trashed folder purges its files, then the folders; nothing live is touched", async () => {
    const m = await member();
    const a = await folder(m, "A");
    const b = await folder(m, "B", a);
    const live = await folder(m, "Live");
    const deep = await libraryFile(m.id, { folder_id: b });
    const kept = await libraryFile(m.id, { folder_id: live });
    await call(m, "/api/library/trash", { folders: [a] });
    expect((await call(m, "/api/library/trash/delete", { folders: [a] })).status).toBe(202);
    const run = (at: number) => purgeDueFiles(env, { userId: m.id, budget: { rounds: 50 } }, purgeDeps(at));
    await run(Date.now() + 1000);
    await run(Date.now() + LATE_WRITE_WINDOW_MS + 60_000);
    expect(await d1("SELECT id FROM library_file WHERE id = ?", deep.id)).toEqual([]);
    expect(await d1("SELECT id FROM library_folder WHERE id IN (?, ?)", a, b)).toEqual([]);
    expect(await d1("SELECT id FROM library_folder WHERE id = ?", live)).toHaveLength(1);
    expect(await d1("SELECT id FROM library_file WHERE id = ?", kept.id)).toHaveLength(1);
  });

  it("LIB-08 account deletion removes the folders with the files that sit in them", async () => {
    const [u, other] = [await member(), await member()];
    const a = await folder(u, "A");
    const b = await folder(u, "B", a);
    await libraryFile(u.id, { folder_id: b });
    const theirs = await folder(other, "Theirs");
    await d1("UPDATE app_user SET status = 'deleting', delete_after = ? WHERE id = ?", NOW - 1, u.id);
    expect(await purgeUser(env, u.id, { rounds: 50 }, { ...purgeDeps(NOW) })).toBe("purged");
    expect(await d1("SELECT id FROM library_folder WHERE user_id = ?", u.id)).toEqual([]);
    expect(await d1("SELECT id FROM library_file WHERE user_id = ?", u.id)).toEqual([]);
    expect(await d1("SELECT id FROM library_folder WHERE id = ?", theirs)).toHaveLength(1);
  });

  it.each([
    ["sort=name", ["a2", "a10", "B"], ["x2.pdf", "x10.pdf", "Y.pdf", "z.pptx"]],
    ["sort=name&reverse=1", ["B", "a10", "a2"], ["z.pptx", "Y.pdf", "x10.pdf", "x2.pdf"]],
    ["sort=kind", ["a2", "a10", "B"], ["x2.pdf", "x10.pdf", "Y.pdf", "z.pptx"]],
  ])("FX-1 %s lists folders first, naturally and case-blind, then the files", async (query, folderNames, fileNames) => {
    const m = await member();
    for (const name of ["B", "a10", "a2"]) await folder(m, name);
    for (const [name, ext] of [
      ["Y.pdf", "pdf"],
      ["x10.pdf", "pdf"],
      ["x2.pdf", "pdf"],
      ["z.pptx", "pptx"],
    ] as const)
      await libraryFile(m.id, { name, ext });
    const page = await shown(m, query);
    expect(page.folders.map((f: { name: string }) => f.name)).toEqual(folderNames);
    expect(page.files.map((f: { name: string }) => f.name)).toEqual(fileNames);
  });

  it("LIB-02 a file uploaded in a folder settles into it, and into the root once that folder is in the trash", async () => {
    const m = await member();
    const target = await folder(m, "Inbox");
    const settle = async (n: number, between: () => Promise<unknown> = async () => {}) => {
      const made = await call<{ uploadId: string; fileId: string }>(m, "/api/uploads", {
        name: "Deck.pptx",
        bytes: 5,
        fingerprint: await hex(`seed${n}${m.id}`),
        folderId: target,
      });
      expect(made.status).toBe(201);
      const { uploadId: id, fileId } = made.body;
      await between();
      await d1("UPDATE upload SET completing_at = 7 WHERE id = ?", id);
      expect(await settleLibrary(dbOf(env.DB), { id, userId: m.id, fileId, bytes: 5 }, 7, Date.now())).toBe(true);
      return (await row("SELECT folder_id, name FROM library_file WHERE id = ?", fileId)) as Record<string, unknown>;
    };
    expect(await settle(1)).toEqual({ folder_id: target, name: "Deck.pptx" });
    expect(await settle(2)).toEqual({ folder_id: target, name: "Deck (2).pptx" });
    const trashedMeanwhile = await settle(3, () => call(m, "/api/library/trash", { folders: [target] }));
    expect(trashedMeanwhile).toEqual({ folder_id: null, name: "Deck.pptx" });
  });
});
