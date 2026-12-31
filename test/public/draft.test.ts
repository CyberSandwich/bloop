// The draft against what was confirmed, over the app's own routes: what Confirm changes and what it keeps, what works at
// once, what Undo All brings back, and what each of them refuses.
import { env } from "cloudflare:workers";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { PageView } from "../../src/shared/contract/page.ts";
import { atItem, atPage, decode, itemKey, type PageManifest, pageKey } from "../../src/shared/public/manifest.ts";
import type { PublicBucket } from "../../src/worker/public/project.ts";
import { settle } from "../../src/worker/public/project.ts";
import { d1, member } from "../harness.ts";
import { asMember, converted, ready, type Who } from "../library-live.ts";
import { CLEAR, newName, openPublic, setSetting, setup } from "../public-live.ts";

beforeAll(openPublic);
const bucket = (env as unknown as { PUBLIC_PAGES: PublicBucket }).PUBLIC_PAGES;
let m: Who;
let name: string;

const call = (path: string, body?: unknown, method = body ? "POST" : "GET") =>
  asMember(m, path, body as object, { method });
const ok = async (path: string, body?: unknown, method?: string) => {
  const res = await call(path, body, method);
  expect(res.status, JSON.stringify(res.body)).toBeLessThan(300);
  return res.body;
};
const page = async () => (await ok("/api/page")) as PageView;
const confirm = async (over: object = {}) =>
  call("/api/page/confirm", { seen: (await page()).seen, violence: false, ...over });
const undo = async () => ok("/api/page/undo", { seen: (await page()).seen });

const deck = async (title: string, over: Record<string, string | null> = {}) => {
  const { space = "page", folder = null } = over;
  const file = await ready(m, { name: `${title}.pptx`, space, folder_id: folder });
  await converted(m.id, file);
  await d1("UPDATE public_page SET draft_rev = draft_rev + 1 WHERE user_id = ?1", m.id);
  return file.id;
};
const dir = async (title: string, parentId: string | null = null) =>
  (await ok("/api/library/folders", { name: title, parentId, space: "page" })).id as string;
const row = async (id: string, table = "library_file") => (await d1(`SELECT * FROM ${table} WHERE id = ?1`, id))[0];
const itemOf = async (file: string) => (await d1("SELECT * FROM public_item WHERE file_id = ?1", file))[0];
/** Every check answers and a person looks: what is confirmed goes out. */
const look = async () => {
  await d1(`UPDATE public_item SET ${CLEAR}, passed_id = file_id WHERE user_id = ?1`, m.id);
  await d1("UPDATE public_page SET rev = rev + 1 WHERE user_id = ?1", m.id);
  expect(await settle(setup, m.id)).toBe(true);
};
/** What visitors get at the page's address. */
const visitors = async () => {
  const is = decode(atPage, await (await bucket.get(pageKey(name)))?.text()) as PageManifest;
  return {
    title: is.title,
    items: is.items.map((i) => i.title).sort(),
    folders: is.folders.map((f) => f.title).sort(),
  };
};
const at = async (slug: unknown) => decode(atItem, await (await bucket.get(itemKey(slug as string)))?.text())?.is;

beforeEach(async () => {
  m = await member();
  name = newName();
  expect((await ok("/api/page/name", { name }, "PUT")).answer).toBe("yours");
  await ok("/api/page", { on: true, title: "Ada" }, "PATCH");
  await d1("UPDATE public_page SET reviewed_at = 1 WHERE user_id = ?1", m.id);
});

describe("Confirm", () => {
  it("lets out words, folders and files only once confirmed and looked at, and keeps the address through a rename and a move", async () => {
    const box = await dir("Box");
    const file = await deck("One", { folder: box });
    expect(await page()).toMatchObject({ waits: true, title: "Ada", items: [] });
    await look();
    expect(await visitors()).toEqual({ title: "", items: [], folders: [] });
    expect((await confirm()).body).toMatchObject({ waits: false, items: [{ source: file, state: "checking" }] });
    expect((await visitors()).items).toEqual([]);
    await look();
    expect(await visitors()).toEqual({ title: "Ada", items: ["One"], folders: ["Box"] });
    const before = await itemOf(file);

    await ok(`/api/library/${file}`, { name: "Uno" }, "PATCH");
    await ok("/api/library/move", { files: [file], to: null, space: "page" });
    await ok("/api/page", { title: "Eve" }, "PATCH");
    expect((await page()).waits).toBe(true);
    await look();
    expect(await visitors()).toEqual({ title: "Ada", items: ["One"], folders: ["Box"] });
    expect((await confirm()).status).toBe(200);
    expect(await visitors()).toEqual({ title: "Eve", items: ["Uno"], folders: [] });
    const { id, slug, copy_key, passed_id } = before as Record<string, unknown>;
    expect(await itemOf(file)).toMatchObject({ id, slug, copy_key, passed_id });
  });

  it("takes away at once, gives back by Undo alone, and shows a file from the trash again only by Confirm", async () => {
    const file = await deck("One");
    await confirm();
    await look();
    const { slug } = (await itemOf(file)) as Record<string, unknown>;
    await ok("/api/library/trash", { files: [file] });
    expect(await at(slug)).toBe("gone");
    expect((await page()).waits).toBe(false);
    await ok("/api/library/restore", { files: [file] });
    expect(await at(slug)).toBe("gone");
    expect(await page()).toMatchObject({ waits: true, items: [{ state: "private" }] });
    await confirm();
    await settle(setup, m.id);
    expect(await at(slug)).toBe("file");
  });

  it("hands a replaced file's address to its successor, which waits for a look of its own", async () => {
    const [old, next] = [await deck("One"), await deck("Two")];
    await confirm();
    await look();
    await ok("/api/library/trash", { files: [next] });
    const fresh = await deck("One", { space: null });
    await ok("/api/library/move", { files: [fresh], to: null, space: "page", onClash: "replace" });
    const before = (await itemOf(old)) as Record<string, unknown>;
    expect(await row(old)).toMatchObject({ space: "replaced" });
    expect(await at(before.slug)).toBe("file");
    expect((await page()).items.map((i) => i.source)).not.toContain(old);
    await confirm();
    expect(await itemOf(fresh)).toMatchObject({ id: before.id, slug: before.slug, copy_key: null });
    expect(await at(before.slug)).toBe("updating");
    expect((await row(old))?.trashed_at).not.toBeNull();
  });

  it("refuses a draft that moved on since it was seen, and writes nothing", async () => {
    const { seen } = await page();
    const file = await deck("One");
    for (const path of ["/api/page/confirm", "/api/page/undo"])
      expect((await call(path, { seen })).body).toMatchObject({ code: "wrong_state" });
    expect(await itemOf(file)).toBeUndefined();
    expect((await row(file))?.trashed_at).toBeNull();
  });

  it("refuses a new file whose owner has not said what it shows", async () => {
    const file = await deck("One");
    expect((await confirm({ violence: undefined })).body.code).toBe("violence_unanswered");
    expect(await itemOf(file)).toBeUndefined();
  });
});

describe("Undo All", () => {
  it("brings back name, folder and file from the trash and from the library, and trashes what was added", async () => {
    const [box, inner] = [await dir("Box"), await dir("Second")];
    const [one, two, three] = [
      await deck("One", { folder: box }),
      await deck("Two", { folder: inner }),
      await deck("Three"),
    ];
    await confirm();
    await look();
    const was = await visitors();

    await ok(`/api/library/${three}`, { name: "Drei" }, "PATCH");
    await ok("/api/library/trash", { folders: [box] });
    await ok("/api/library/move", { folders: [inner], files: [], to: null });
    const own = await deck("Private", { space: null, folder: inner });
    const added = await deck("Added", { folder: await dir("New") });
    await ok("/api/page", { title: "Eve" }, "PATCH");
    await undo();

    expect(await page()).toMatchObject({ waits: false, title: "Ada" });
    await settle(setup, m.id);
    expect(await visitors()).toEqual(was);
    expect(await row(three)).toMatchObject({ name: "Three.pptx", space: "page", trashed_at: null });
    for (const [file, title] of [
      [one, "Box"],
      [two, "Second"],
    ] as const) {
      const { folder_id, trashed_at } = (await row(file)) as Record<string, unknown>;
      expect(trashed_at).toBeNull();
      expect(await row(folder_id as string, "library_folder")).toMatchObject({
        name: title,
        space: "page",
        trashed_at: null,
      });
    }
    expect((await row(added))?.trashed_at).not.toBeNull();
    // What lies in the library is not the page's to take, also where its folder was the page's before.
    expect(await row(own)).toMatchObject({ space: null, trashed_at: null, folder_id: inner });
    expect(await row(inner, "library_folder")).toMatchObject({ space: null, trashed_at: null });
  });
});

it("a file of a kind that is closed stays on the page untouched by Confirm and Undo All, and is new once the kind opens", async () => {
  await confirm();
  const file = await deck("One");
  await setSetting("public_files", "off");
  try {
    expect(await page()).toMatchObject({ waits: false, items: [] });
    await ok("/api/page", { title: "Eve" }, "PATCH");
    expect((await confirm()).body).toMatchObject({ waits: false, items: [] });
    await undo();
    expect(await row(file)).toMatchObject({ space: "page", trashed_at: null });
  } finally {
    await openPublic();
  }
  expect(await page()).toMatchObject({ waits: true });
});
