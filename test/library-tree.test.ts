// The whole-library read and the account preferences through the public routes: ownership, the shared check's refusals,
// the merge, and the revalidation. Rows are written through env.DB; each case makes its own users. Project `worker`.
import { describe, expect, it } from "vitest";
import { api, cookie, d1, member } from "./harness.ts";
import { libraryFile } from "./library-live.ts";

type Who = Awaited<ReturnType<typeof member>>;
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
const folder = async (m: Who, name: string, parentId: string | null = null) => {
  const made = await api<{ id: string }>("/api/library/folders", { ...cookie(m.sid), body: { name, parentId } });
  expect(made.status).toBe(201);
  return made.body.id;
};
const ids = (rows: { id: string }[]) => rows.map((r) => r.id).sort();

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

  it("an empty library answers empty lists, the quota and no prefs", async () => {
    const { body } = await tree(await member());
    expect(body.folders).toEqual([]);
    expect(body.files).toEqual([]);
    expect(body.links).toEqual([]);
    expect(body.trash).toEqual({ count: 0, bytes: 0, files: [], links: [], folders: [] });
    expect(body.prefs).toEqual({});
    expect(body.quota.used).toBe(0);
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
    expect(ids(body.files)).toEqual(ids([rootFile, topFile, deepFile]));
    expect(body.files.find((f) => f.id === deepFile.id)?.folderId).toBe(deep);
    expect(body.files.find((f) => f.id === rootFile.id)?.folderId).toBeUndefined();
    expect(ids(body.trash.files)).toEqual([gone.id]);
    expect(body.trash.folders.map((f) => f.id)).toEqual([trashedFolder]);
    expect(body.trash.bytes).toBe(7);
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
