// The two tops of one library, the library's own and Your Page's: a name, a Replace, an upload and a folder's move at one
// never touch the other, what visitors have stays theirs until Confirm, and every write to the page raises draft_rev.
import { env } from "cloudflare:workers";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { dbOf } from "../../src/worker/auth/db.ts";
import { moveItems } from "../../src/worker/library/move.ts";
import { settleLibrary } from "../../src/worker/uploads/quota.ts";
import { d1, hex, member } from "../harness.ts";
import { asMember, libraryFile, ready, type Who } from "../library-live.ts";
import { openPublic, setSetting } from "../public-live.ts";

beforeAll(openPublic);
let m: Who;
beforeEach(async () => {
  m = await member();
  // Past any clock of the test, so that a write is seen to raise it by itself; rev is not behind, so nothing is projected.
  await d1("INSERT INTO public_page (user_id, id, created_at, draft_rev) VALUES (?1, ?1, 1, ?2)", m.id, FAR);
});
const FAR = 9e12;

const ok = async (path: string, body: unknown, method = "POST") => {
  const res = await asMember(m, path, body, { method });
  expect(res.status, JSON.stringify(res.body)).toBeLessThan(300);
  return res.body;
};
type Table = "library_file" | "library_link" | "library_folder";
const row = async (table: Table, id: string) => (await d1(`SELECT * FROM ${table} WHERE id = ?1`, id))[0] ?? {};
const deck = async (over: Record<string, string | null> = {}) => (await ready(m, { name: "Deck.pptx", ...over })).id;
const link = async (over: Record<string, string | null> = {}) => {
  const all = { id: crypto.randomUUID(), user_id: m.id, url: "https://example.org/a", name: "Deck", ...over };
  const keys = Object.keys(all);
  await d1(
    `INSERT INTO library_link (${keys}, created_at, updated_at) VALUES (${keys.map(() => "?")}, 1, 1)`,
    ...Object.values(all),
  );
  return all.id;
};
const PAGE = { space: "page" as const };
const dir = async (name: string, over: object = {}) =>
  (await ok("/api/library/folders", { name, parentId: null, ...over })).id as string;
/** `id` is what visitors have. */
const shown = (id: string, col: "file_id" | "link_id" = "file_id") =>
  d1(
    `INSERT INTO public_item (id, user_id, slug, ${col}, title, visibility, created_at) VALUES (?1, ?2, ?1, ?1, 't', 'page', 1)`,
    id,
    m.id,
  );
const itemOf = async (id: string) =>
  (await d1("SELECT visibility, visibility_was, file_id, link_id FROM public_item WHERE id = ?1", id))[0];
const upload = async (over: object = {}) =>
  asMember(m, "/api/uploads", { name: "Deck.pptx", bytes: 5, fingerprint: await hex(`same${m.id}`), ...over });
const settle = async (body: Record<string, unknown>, trashDays?: number) => {
  const { uploadId: id, fileId } = body as { uploadId: string; fileId: string };
  await d1("UPDATE upload SET completing_at = 7 WHERE id = ?1", id);
  const u = { id, userId: m.id, fileId, bytes: 5 };
  expect(await settleLibrary(dbOf(env.DB), u, 7, Date.now(), trashDays)).toBe(true);
  return row("library_file", fileId);
};

describe("two tops", () => {
  it.each([
    ["library", null, "page"],
    ["page", "page", null],
  ] as const)("Replace at the top of the %s leaves the other top's file of that name be", async (_n, at, off) => {
    const [held, other] = [await deck({ space: at }), await deck({ space: off })];
    const next = await deck({ folder_id: await dir("Box") });
    const body = await ok("/api/library/move", {
      files: [next],
      to: null,
      onClash: "replace",
      ...(at ? { space: at } : {}),
    });
    expect(body.replaced).toEqual([held]);
    expect((await row("library_file", held)).trashed_at).not.toBeNull();
    expect(await row("library_file", other)).toMatchObject({ trashed_at: null, space: off });
    expect(await row("library_file", next)).toMatchObject({ space: at, folder_id: null });

    // Nor does an upload to the page, a file of its own, take anything from the library.
    const saved = await settle((await upload({ name: "Talk.pptx" })).body);
    const mine = await upload({ name: "Talk.pptx", ...PAGE });
    expect([mine.status, mine.body.duplicate]).toEqual([201, undefined]);
    expect(await settle(mine.body, 30)).toMatchObject({ name: "Talk.pptx", space: "page", trashed_at: null });
    expect((await row("library_file", saved.id as string)).trashed_at).toBeNull();
  });

  it("a folder takes all below it along, the trash's too, onto the page and off it", async () => {
    const top = await dir("Top");
    const inner = await dir("Inner", { parentId: top });
    const [file, gone, ln] = [
      await deck({ folder_id: inner }),
      await deck({ folder_id: top, name: "Gone.pptx" }),
      await link({ folder_id: inner }),
    ];
    await ok("/api/library/trash", { files: [gone] });
    const spaces = async () =>
      Promise.all([
        row("library_folder", top),
        row("library_folder", inner),
        row("library_file", file),
        row("library_file", gone),
        row("library_link", ln),
      ]).then((rows) => [...new Set(rows.map((r) => r.space))]);
    await ok("/api/library/move", { folders: [top], to: null, ...PAGE });
    expect(await spaces()).toEqual(["page"]);
    await shown(file);
    await ok("/api/library/move", { folders: [top], to: null });
    expect(await spaces()).toEqual([null]);
    expect(await itemOf(file)).toMatchObject({ visibility: "me", visibility_was: "page" });

    // Of two moves of one folder at once the later one takes all below it along, whatever it read before.
    const db = dbOf(env.DB);
    const [above, box] = [await dir("Above"), await dir("Box")];
    await ok("/api/library/move", { folders: [box], to: above });
    const below = await dir("Below", { parentId: box });
    const [deep, near] = [await deck({ folder_id: below }), await link({ folder_id: box })];
    /** The other move lands between what this one reads and what it writes. */
    const overtaken = (other: object): typeof db => ({
      prepare: (sql) => db.prepare(sql),
      batch: async (statements) => {
        await ok("/api/library/move", { folders: [box], ...other });
        return db.batch(statements);
      },
    });
    const move = async (first: object, then: { to: string | null; space?: "page" }) => {
      const asked = { files: [], links: [], folders: [box], ...then };
      const caps = { depth: 9, trashDays: 30 };
      expect((await moveItems(overtaken(first), m.id, asked, Date.now(), caps, "keep_both")).done).toEqual([box]);
      const all = [await row("library_folder", box), await row("library_folder", below)];
      all.push(await row("library_file", deep), await row("library_link", near));
      return [...new Set(all.map((r) => r.space))];
    };
    expect(await move({ to: null, ...PAGE }, { to: null })).toEqual([null]);
    await ok("/api/library/move", { folders: [box], to: null, ...PAGE });
    const onPage = await dir("On", PAGE);
    expect(await move({ to: null }, { to: onPage })).toEqual(["page"]);
  });
});

describe("Replace on the page", () => {
  /** `next` in the place of `old`, which visitors have. */
  const replaced = async (kind: "file" | "link") => {
    const make = kind === "file" ? deck : link;
    const [old, next] = [await make(PAGE), await make()];
    await shown(old, `${kind}_id`);
    const body = await ok("/api/library/move", { [`${kind}s`]: [next], to: null, onClash: "replace", ...PAGE });
    expect(body.replaced).toEqual([old]);
    return { old, next, table: `library_${kind}` as const, key: `${kind}s`, item: await itemOf(old) };
  };

  it.each([
    ["trashed", (id: string) => ok("/api/library/trash", { files: [id] })],
    ["moved off the page", (id: string) => ok("/api/library/move", { files: [id], to: null })],
  ])("once what took its place is %s, visitors lose the old file as well", async (_n, act) => {
    const p = await replaced("file");
    await act(p.next);
    expect(await itemOf(p.old)).toMatchObject({ visibility: "me", visibility_was: "page" });
    expect(await row("library_file", p.old)).toMatchObject({ space: "page", trashed_at: expect.any(Number) });

    // And so when the folder both lie in leaves the page.
    const box = await dir("Both", PAGE);
    const [old, next] = [await deck({ ...PAGE, folder_id: box }), await deck()];
    await shown(old);
    await ok("/api/library/move", { files: [next], to: box, onClash: "replace" });
    await ok("/api/library/move", { folders: [box], to: null });
    expect((await itemOf(old))?.visibility).toBe("me");
  });
});

it("every write to the page raises draft_rev, and none to the library", async () => {
  const rev = async () => (await d1("SELECT draft_rev AS n FROM public_page WHERE user_id = ?1", m.id))[0]?.n as number;
  /** The same writes at one top; what each raised. */
  const writes = async (space: "page" | null) => {
    const at = space ? { space } : {};
    const raised: Record<string, boolean> = {};
    const step = async <T>(name: string, act: () => Promise<T>): Promise<T> => {
      const before = await rev();
      const out = await act();
      raised[name] = (await rev()) > before;
      return out;
    };
    const folder = await step("new folder", () => dir("One", at));
    await step("rename folder", () => ok(`/api/library/folders/${folder}`, { name: "Two" }, "PATCH"));
    const [file, ln] = [await deck({ space }), await link({ space })];
    await step("rename file", () => ok(`/api/library/${file}`, { name: "New" }, "PATCH"));
    await step("rename link", () => ok(`/api/library/links/${ln}`, { name: "New" }, "PATCH"));
    await step("move", () => ok("/api/library/move", { files: [file], links: [ln], to: folder }));
    await step("copy", () => ok("/api/library/copy", { files: [file], to: null, ...at }));
    await step("trash", () => ok("/api/library/trash", { folders: [folder] }));
    await step("restore", () => ok("/api/library/restore", { folders: [folder] }));
    const made = await upload({ ...at, allowDuplicate: true });
    await step("upload", () => settle(made.body));
    return raised;
  };
  const page = await writes("page");
  expect(Object.keys(page).filter((name) => !page[name])).toEqual([]);
  const library = await writes(null);
  expect(Object.keys(library).filter((name) => library[name])).toEqual([]);
  // Off the page and onto it count as well.
  const file = await deck();
  for (const at of [PAGE, {}]) {
    const before = await rev();
    await ok("/api/library/move", { files: [file], to: null, ...at });
    expect(await rev()).toBeGreaterThan(before);
  }
});

it("while there is no page to fill, whatever would go onto it is not found", async () => {
  const [inPage, file] = [await dir("Page", PAGE), (await libraryFile(m.id)).id];
  await setSetting("public", null);
  try {
    const calls: [string, object][] = [
      ["/api/library/folders", { name: "x", parentId: null, ...PAGE }],
      ["/api/library/folders", { name: "x", parentId: inPage }],
      ["/api/library/move", { files: [file], to: null, ...PAGE }],
      ["/api/library/move", { files: [file], to: inPage }],
      ["/api/library/copy", { files: [file], to: null, ...PAGE }],
      ["/api/library/links", { url: "https://example.org/", folderId: null, ...PAGE }],
      ["/api/uploads", { name: "a.pptx", bytes: 5, fingerprint: await hex("off"), ...PAGE }],
      ["/api/uploads", { name: "a.pptx", bytes: 5, fingerprint: await hex("off"), space: "picture" }],
    ];
    for (const [path, body] of calls) {
      const res = await asMember(m, path, body);
      expect([path, res.status, res.body.code]).toEqual([path, 404, "not_found"]);
    }
  } finally {
    await openPublic();
  }
});
