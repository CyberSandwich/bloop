// Many ids in one call (G6), copies (G8) and name clashes (G9) through the public routes: each id is answered alone, a
// key makes a retry safe, a copy owns its bytes and a Replace is undoable. Each case makes its own users. Project `worker`.
import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { dbOf } from "../src/worker/auth/db.ts";
import { COPY_MAX } from "../src/worker/library/copy.ts";
import { replaceFile, trashFolder } from "../src/worker/library/folders.ts";
import { replaceLinkStatement } from "../src/worker/library/link-store.ts";
import { LATE_WRITE_WINDOW_MS, purgeDueFiles } from "../src/worker/library/purge.ts";
import { settleLibrary } from "../src/worker/uploads/quota.ts";
import { api, cookie, d1, hex, member } from "./harness.ts";
import { libraryFile } from "./library-live.ts";

type Who = Awaited<ReturnType<typeof member>>;
// biome-ignore lint/suspicious/noExplicitAny: library answers are read by field
const call = <T = Record<string, any>>(m: Who, path: string, body?: unknown, key?: string) =>
  api<T>(path, {
    ...cookie(m.sid),
    headers: { ...cookie(m.sid).headers, ...(key ? { "Idempotency-Key": key } : {}) },
    method: "POST",
    body: body ?? {},
  });
const folder = async (m: Who, name: string, parentId: string | null = null) => {
  const made = await call<{ id: string }>(m, "/api/library/folders", { name, parentId });
  expect(made.status).toBe(201);
  return made.body.id;
};
const one = async (sql: string, ...binds: unknown[]) => (await d1(sql, ...binds))[0];
const file = (id: string, columns: string) => one(`SELECT ${columns} FROM library_file WHERE id = ?`, id);
const DAY = 86_400_000;
/** A ready file with the digests a copy needs. */
const ready = (m: Who, over: Record<string, string | number | null> = {}, content = "hello") =>
  libraryFile(m.id, { sha256: "a".repeat(64), crc32: 1, ...over }, content);
const inTrash = { trashed_at: Date.now(), purge_after: Date.now() + 30 * DAY };
const purgeDeps = (now: number) => ({
  cancelConversion: async () => {},
  exporting: async () => false,
  now: () => now,
});
const purge = (m: Who) => async () => {
  const run = (at: number) => purgeDueFiles(env, { userId: m.id, budget: { rounds: 50 } }, purgeDeps(at));
  await run(Date.now() + 1000);
  await run(Date.now() + LATE_WRITE_WINDOW_MS + 60_000);
};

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
    const before = await file(foreign.id, "trashed_at, purge_after, folder_id, name");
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
    expect(await file(foreign.id, "trashed_at, purge_after, folder_id, name")).toEqual(before);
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

  it("LIB-01 a move to a folder that is B's refuses every id", async () => {
    const [mine, theirs] = [await member(), await member()];
    const [own, foreign] = [await ready(mine), await folder(theirs, "Private")];
    const answer = await call(mine, "/api/library/move", { files: [own.id], to: foreign });
    expect([answer.status, answer.body.refused]).toEqual([404, [{ id: own.id, code: "not_found" }]]);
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
    expect(((await file(f.id, "purge_after"))?.purge_after as number) < Date.now()).toBe(true);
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
      await call(m, "/api/library/copy", { files: [f.id], to: null }, key),
      await call(m, "/api/library/copy", { files: [f.id], to: null }, key),
    ];
    expect([first.status, second.status, second.body]).toEqual([201, 201, first.body]);
    expect((await d1("SELECT id FROM library_file WHERE user_id = ?", m.id)).length).toBe(2);
  });

  it("LIB-02 a trash replayed after a restore does not trash again", async () => {
    const m = await member();
    const f = await ready(m);
    const key = crypto.randomUUID();
    const body = { files: [f.id] };
    expect((await call(m, "/api/library/trash", body, key)).body.done).toEqual([f.id]);
    expect((await call(m, "/api/library/restore", body)).body.done).toEqual([f.id]);
    const replay = await call(m, "/api/library/trash", body, key);
    expect([replay.status, replay.body.done]).toEqual([200, [f.id]]);
    expect((await file(f.id, "trashed_at"))?.trashed_at).toBeNull();
  });

  it("LIB-02 a key reused for another body is refused and copies nothing", async () => {
    const m = await member();
    const f = await ready(m);
    const key = crypto.randomUUID();
    await call(m, "/api/library/copy", { files: [f.id], to: null }, key);
    const other = await call(m, "/api/library/copy", { files: [f.id], to: await folder(m, "F") }, key);
    expect([other.status, other.body.code]).toEqual([422, "idempotency_key_reused"]);
    expect((await d1("SELECT id FROM library_file WHERE user_id = ?", m.id)).length).toBe(2);
  });

  it("LIB-02 a key that is no UUID is refused and copies nothing", async () => {
    const m = await member();
    const f = await ready(m);
    const answer = await call(m, "/api/library/copy", { files: [f.id], to: null }, "not-a-key");
    expect(answer.status).toBe(400);
    expect((await d1("SELECT id FROM library_file WHERE user_id = ?", m.id)).length).toBe(1);
  });

  it("LIB-02 the same key from B is B's own", async () => {
    const [mine, theirs] = [await member(), await member()];
    const [a, b] = [await ready(mine), await ready(theirs)];
    const key = crypto.randomUUID();
    await call(mine, "/api/library/copy", { files: [a.id], to: null }, key);
    const answer = await call(theirs, "/api/library/copy", { files: [b.id], to: null }, key);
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
    expect((await one("SELECT used_bytes FROM app_user WHERE id = ?", m.id))?.used_bytes).toBe(15);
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
    expect((await one("SELECT name FROM library_folder WHERE id = ?", copy))?.name).toBe("Week copy");
    const inside = await d1("SELECT name FROM library_file WHERE folder_id = ?", copy);
    expect(inside).toEqual([{ name: "a.pptx" }]);
    const [child] = await d1("SELECT id, name FROM library_folder WHERE parent_id = ?", copy);
    expect(child?.name).toBe("Slides");
    expect(await d1("SELECT name FROM library_file WHERE folder_id = ?", child?.id)).toEqual([{ name: "b.pptx" }]);
  });

  it("a call that would copy more than it can finish is refused whole", async () => {
    const m = await member();
    const top = await folder(m, "Big");
    for (let n = 0; n < COPY_MAX; n++) await ready(m, { folder_id: top, name: `f${n}.pptx` });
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
    await purge(m)();
    expect(await d1("SELECT id FROM library_file WHERE id = ?", gone)).toEqual([]);
    const key = (await one("SELECT r2_key FROM library_file WHERE id = ?", kept))?.r2_key as string;
    expect(await (await env.LIBRARY.get(key))?.text()).toBe("shared?");
    expect((await env.LIBRARY.list({ prefix: `u/${m.id}/${gone}/` })).objects).toEqual([]);
  });
});

describe("a name the destination holds", () => {
  it("keeps both by default and numbers the newcomer", async () => {
    const m = await member();
    const target = await folder(m, "Target");
    await ready(m, { name: "Deck.pptx", folder_id: target });
    const f = await ready(m, { name: "Deck.pptx" });
    await call(m, "/api/library/move", { files: [f.id], to: target });
    expect((await file(f.id, "name, folder_id"))?.name).toBe("Deck 2.pptx");
  });

  it("Replace moves the holder to the trash, where Restore brings it back, and purges nothing", async () => {
    const m = await member();
    const target = await folder(m, "Target");
    const holder = await ready(m, { name: "Deck.pptx", folder_id: target }, "old");
    const f = await ready(m, { name: "Deck.pptx" }, "new");
    const answer = await call(m, "/api/library/move", { files: [f.id], to: target, onClash: "replace" });
    expect(answer.body.done).toEqual([f.id]);
    expect(answer.body.replaced).toEqual([holder.id]);
    expect(await file(f.id, "name, folder_id")).toEqual({ name: "Deck.pptx", folder_id: target });
    const trashed = await file(holder.id, "trashed_at, purge_after");
    expect([trashed?.trashed_at !== null, (trashed?.purge_after as number) > Date.now() + 29 * DAY]).toEqual([
      true,
      true,
    ]);
    expect(await (await env.LIBRARY.get(holder.key))?.text()).toBe("old");
    expect((await call(m, "/api/library/restore", { files: [holder.id] })).body.done).toEqual([holder.id]);
    expect((await file(holder.id, "trashed_at"))?.trashed_at).toBeNull();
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
    expect((await one("SELECT trashed_at FROM library_folder WHERE id = ?", holder))?.trashed_at).toBeNull();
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
    expect((await file(inside.id, "trashed_at IS NOT NULL AS gone"))?.gone).toBe(1);
    expect((await file(nested.id, "trashed_at IS NOT NULL AS gone"))?.gone).toBe(1);
    expect((await call(m, "/api/library/restore", { folders: [holder] })).body.done).toEqual([holder]);
    expect((await file(inside.id, "trashed_at"))?.trashed_at).toBeNull();
    expect((await file(nested.id, "trashed_at"))?.trashed_at).toBeNull();
  });

  it("two newcomers of one name under Replace: the first replaces, the second is numbered", async () => {
    const m = await member();
    const target = await folder(m, "Target");
    const holder = await ready(m, { name: "Deck.pptx", folder_id: target });
    const [a, b] = [await ready(m, { name: "Deck.pptx" }), await ready(m, { name: "deck.pptx" })];
    await call(m, "/api/library/move", { files: [a.id, b.id], to: target, onClash: "replace" });
    expect([(await file(a.id, "name"))?.name, (await file(b.id, "name"))?.name]).toEqual(["Deck.pptx", "deck 2.pptx"]);
    expect((await file(holder.id, "trashed_at IS NOT NULL AS gone"))?.gone).toBe(1);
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
    expect(await file(a.id, "folder_id, name")).toEqual({ folder_id: held, name: "a 2.pdf" });
    expect((await file(b.id, "folder_id"))?.folder_id).toBe(heldSub);
    expect((await one("SELECT parent_id FROM library_folder WHERE id = ?", moverOnly))?.parent_id).toBe(held);
    // What the trash held of the merged folder comes back into the folder it joined.
    expect((await file(off.id, "folder_id"))?.folder_id).toBe(held);
  });

  it("Merge into a folder that lies inside the mover is refused and changes nothing", async () => {
    const m = await member();
    const top = await folder(m, "Top");
    const inner = await folder(m, "Inner", top);
    await folder(m, "Top", inner);
    const answer = await call(m, "/api/library/move", { folders: [top], to: inner, onClash: "merge" });
    expect(answer.body.refused).toEqual([{ id: top, code: "bad_request" }]);
    expect((await one("SELECT parent_id FROM library_folder WHERE id = ?", top))?.parent_id).toBeNull();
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
    expect((await file(heldFile.id, "trashed_at"))?.trashed_at).toBeNull();
    expect((await one("SELECT trashed_at FROM library_link WHERE id = 'held-link'"))?.trashed_at).toBeNull();
    expect((await one("SELECT trashed_at FROM library_folder WHERE id = ?", heldDir))?.trashed_at).toBeNull();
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
    expect(await file(fileId, "name, folder_id")).toEqual({ name: "Deck.pptx", folder_id: target });
    expect((await file(holder.id, "trashed_at IS NOT NULL AS gone"))?.gone).toBe(1);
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
      await one("SELECT trashed_at FROM library_folder WHERE id = ?", f),
      await file(a.id, "trashed_at"),
      await file(b.id, "trashed_at"),
    ];
    expect(rows.map((r) => r?.trashed_at)).toEqual([null, null, null]);
  });
});
