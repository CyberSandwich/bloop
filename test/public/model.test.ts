// What may leave for the public bucket, and when an item is public. Run by vitest.public.config.ts.
import { env } from "cloudflare:workers";
import { expect, it } from "vitest";
import { z } from "zod";
import { itemActionBody, pageActionBody, publicQueue } from "../../src/shared/contract/public.ts";
import {
  type AtItem,
  atControl,
  atItem,
  atPage,
  copyKey,
  decode,
  encode,
  itemKey,
  PUBLIC_KINDS,
  pageKey,
  signOf,
} from "../../src/shared/public/manifest.ts";
import { ITEM_FROM, isPublic, mayShow } from "../../src/worker/public/rule.ts";
import { d1, member } from "../harness.ts";
import { libraryFile } from "../library-live.ts";
import { CLEAR } from "../public-live.ts";

const id = () => crypto.randomUUID().replaceAll("-", "").slice(0, 22);

/** Every field name a schema takes, at any depth. */
function fields(schema: unknown, out = new Set<string>()): Set<string> {
  if (Array.isArray(schema)) for (const s of schema) fields(s, out);
  else if (schema && typeof schema === "object")
    for (const [key, value] of Object.entries(schema)) {
      if (key === "properties") for (const name of Object.keys(value as object)) out.add(name);
      fields(key === "properties" ? Object.values(value as object) : value, out);
    }
  return out;
}
const listed = (schema: z.ZodType) => [...fields(z.toJSONSchema(schema))].sort().join(" ");

const FILE = {
  is: "file",
  slug: id(),
  title: "Cells",
  page: "ada",
  search: false,
  kind: "deck",
  copy: id(),
  pages: [{ w: 1920, h: 1080 }],
  packs: { "480": [[0, 9]] },
  image: [],
  pdf: false,
  pdfBytes: null,
  text: false,
  about: null,
} satisfies Omit<Extract<AtItem, { is: "file" }>, "v" | "w">;

it("a manifest holds the listed fields and no other", () => {
  // A field added here is a field every visitor can read: never a file name, a folder, notes, an account or library id.
  expect(listed(atPage)).toBe(
    "about color copy id initials is kind lines name picture search sections slug title to url v w",
  );
  expect(listed(atItem)).toBe(
    "about copy h image is kind packs page pages pdf pdfBytes search slug text title url v w",
  );
  expect(listed(atControl)).toBe("files state v w");

  const stored = encode(atItem, FILE);
  const w = decode(atItem, stored)?.w;
  expect(decode(atItem, stored)).toEqual({ v: 1, w, ...FILE });
  const more = { ...FILE, fileName: "draft for J.pptx" };
  expect(() => encode(atItem, more)).toThrow(/fileName/);
  expect(decode(atItem, JSON.stringify({ v: 1, w, ...more }))).toBeNull();
  expect(decode(atItem, stored.replace('"v":1', '"v":2'))).toBeNull();
  expect(encode(atItem, { ...FILE, pdf: true, pdfBytes: 9 })).toContain('"pdfBytes":9');
  expect(encode(atItem, { ...FILE, about: "Four cells" })).toContain("Four cells");
  for (const half of [{ pdf: true }, { pdfBytes: 9 }, { pdf: true, pdfBytes: 9, about: "x" }])
    expect(() => encode(atItem, { ...FILE, ...half })).toThrow();
  const link = { is: "link", slug: id(), title: "Site", page: null, search: false } as const;
  expect(encode(atItem, { ...link, url: "http://a.example/" })).toContain("a.example");
  for (const url of ["javascript:alert(1)", "https://"]) expect(() => encode(atItem, { ...link, url })).toThrow();
  for (const text of [null, "", "{"]) expect(decode(atItem, text)).toBeNull();
});

it("two writes of one manifest are never the same bytes, whatever the writer passes", () => {
  const gone = () => encode(atItem, { is: "gone" });
  expect(gone()).not.toBe(gone());
  const fixed = { is: "gone", w: "0".repeat(32) } as const;
  expect(encode(atItem, fixed)).not.toBe(encode(atItem, fixed));
  expect(decode(atItem, '{"v":1,"is":"gone"}')).toBeNull();
});

it("a key is made only of a name, a slug, a copy and a file the bucket may hold", () => {
  const [slug, copy] = [id(), id()];
  expect(copyKey(slug, copy, "s/480.pack")).toBe(`copy/${slug}/${copy}/s/480.pack`);
  for (const file of ["notes.json", "slides.json", "deck.pptx", "m/0.mp4", "../x"])
    expect(() => copyKey(slug, copy, file)).toThrow(RangeError);
  for (const bad of ["", "../control", `${slug}/`]) {
    expect(() => itemKey(bad)).toThrow(RangeError);
    expect(() => pageKey(bad)).toThrow(RangeError);
  }
});

it.each([
  ["https://www.youtube.com/watch?v=1", "youtube"],
  ["https://youtu.be/1", "youtube"],
  ["https://scholar.google.com/citations", "scholar"],
  ["https://notyoutube.com/", null],
  ["https://youtube.com.example/", null],
  ["https://example.org/youtube.com", null],
  ["https://sites.google.com/view/a", null],
])("the link %s has the sign %s", (link, sign) => {
  expect(signOf(link)).toBe(sign);
});

// Break: an admin approves a link without being told that nothing has checked it, or cannot see where it leads.
it("the admin's list says where a link leads and that its check has not answered, and a report what was said", () => {
  const link = { kind: "link", url: "https://a.example/", unanswered: true, words: null, pdf: null, pages: null };
  const item = { id: id(), title: "Site", state: "looking", ...link };
  const onPage = { page: id(), name: "ada", rev: 1 };
  const report = { ...onPage, report: id(), category: "scam", detail: "d", at: 1, dueAt: 2, item, earlier: 0 };
  const reads = (waits: object, said: object) =>
    publicQueue.safeParse({
      ...{ waiting: [{ ...onPage, newName: null, since: 1, items: [waits] }] },
      ...{ reports: [said], paused: [], stopped: [] },
    }).success;
  expect(reads(item, report)).toBe(true);
  for (const key of ["url", "unanswered", "words", "pdf", "pages"])
    expect(reads({ ...item, [key]: undefined }, report), key).toBe(false);
  expect(reads(item, { ...report, detail: undefined })).toBe(false);
});

it("a confirmed child abuse finding is an action of its own, for an item and a page, and gives its reason", () => {
  for (const body of [itemActionBody, pageActionBody]) {
    expect(body.safeParse({ action: "child_abuse", reason: "confirmed" }).success).toBe(true);
    expect(body.safeParse({ action: "child_abuse" }).success).toBe(false);
  }
});

/** A member's page with one public file and one public link. */
async function published() {
  const { id: user } = await member();
  const file = (await libraryFile(user)).id;
  const [page, link, fileItem, linkItem] = [id(), id(), id(), id()];
  await d1("INSERT INTO public_page (user_id, id, on_at, reviewed_at, created_at) VALUES (?, ?, 1, 1, 1)", user, page);
  await d1(
    "INSERT INTO library_link (id, user_id, url, name, created_at, updated_at) VALUES (?, ?, 'https://a.example/', 'L', 1, 1)",
    link,
    user,
  );
  // A person has seen the file; a link needs no one.
  const item = `INSERT INTO public_item (id, user_id, slug, file_id, link_id, visibility, title, check_state, copy_key, passed_id, created_at)
    VALUES (?1, ?2, ?3, ?4, ?5, 'page', 'T', 'clear', ?6, ?4, 1)`;
  await d1(item, fileItem, user, id(), file, null, id());
  await d1(item, linkItem, user, id(), null, link, null);
  await d1(`UPDATE public_item SET ${CLEAR} WHERE user_id = ?`, user);
  const which = async (where: string) => {
    const rows = await d1(`SELECT i.id FROM ${ITEM_FROM} WHERE i.user_id = ? AND ${where}`, user);
    return [fileItem, linkItem].map((one) => rows.some((r) => r.id === one));
  };
  return { user, file, link, page, fileItem, linkItem, which };
}
type Published = Awaited<ReturnType<typeof published>>;
const item = (set: string) => (p: Published) => d1(`UPDATE public_item SET ${set} WHERE user_id = ?`, p.user);
const page = (set: string) => (p: Published) => d1(`UPDATE public_page SET ${set} WHERE user_id = ?`, p.user);
const owner = (set: string) => (p: Published) => d1(`UPDATE app_user SET ${set} WHERE id = ?`, p.user);
const file = (set: string) => (p: Published) => d1(`UPDATE library_file SET ${set} WHERE id = ?`, p.file);
const taken = (at: number) => page(`taken_at = ${at}`);
const passed = item("passed_id = coalesce(file_id, link_id)");
/** A report in a room or on the page, with its hold on the file. */
const report =
  (category: string, then = "status = 'open'") =>
  async (p: Published) => {
    const one = id();
    await d1(
      "INSERT INTO report (id, created_at, channel, category, detail) VALUES (?, 1, 'x', ?, 'd')",
      one,
      category,
    );
    await d1(
      "INSERT INTO hold (id, file_id, bucket, r2_key, report_id, created_at, release_after) VALUES (?, ?, 'library', ?, ?, 1, 9e15)",
      ...[id(), p.file, `h/${one}`, one],
    );
    await d1(`UPDATE report SET ${then} WHERE id = ?`, one);
  };

const BOTH = [true, true];
const NONE = [false, false];
const LINK_ONLY = [false, true];
const FILE_ONLY = [true, false];
it.each<[string, (p: Published) => Promise<unknown>, boolean[], boolean[]]>([
  // What happened, then whether the file and the link are public, and whether they may still be prepared.
  ["nothing", async () => {}, BOTH, BOTH],
  ["the owner sets Only me", item("visibility = 'me'"), NONE, NONE],
  ["taken down", item("hidden_at = 1"), NONE, NONE],
  ["refused by a check", item("check_state = 'refused'"), NONE, NONE],
  ["not checked", item("check_state = 'waiting'"), NONE, BOTH],
  ["checked, and the answer was about something else", item("check_key = 'another'"), NONE, BOTH],
  ["not copied", item("copy_key = NULL"), LINK_ONLY, BOTH],
  ["not looked at", page("reviewed_at = NULL"), NONE, BOTH],
  ["the page turned off", page("on_at = NULL"), NONE, NONE],
  // Break: a file nobody has looked at is public while the children's assessment says that a person looks at each.
  ["a new file on an approved page, which nobody has looked at", item("passed_id = NULL"), LINK_ONLY, BOTH],
  ["another file under a title that was looked at", item("passed_id = 'another'"), LINK_ONLY, BOTH],
  [
    "a takedown, after which nothing here has been looked at",
    (p) => taken(Date.now())(p).then(() => item("passed_id = NULL")(p)),
    NONE,
    BOTH,
  ],
  ["a takedown more than a year ago", taken(Date.now() - 366 * 86_400_000), BOTH, BOTH],
  ["a takedown while these were up", (p) => taken(Date.now())(p).then(() => passed(p)), BOTH, BOTH],
  [
    "a file replaced after that takedown",
    async (p) => {
      await taken(Date.now())(p);
      await passed(p);
      await d1(
        "UPDATE public_item SET kept_at = 1, file_id = ? WHERE id = ?",
        (await libraryFile(p.user)).id,
        p.fileItem,
      );
    },
    LINK_ONLY,
    BOTH,
  ],
  ["publishing paused", page("publishing = 'paused'"), NONE, NONE],
  ["the account suspended", owner("suspended_at = 1"), NONE, NONE],
  ["the account closing", owner("status = 'deleting'"), NONE, NONE],
  ["the file in the trash", file("trashed_at = 1"), LINK_ONLY, LINK_ONLY],
  ["the file disabled", file("disabled_at = 1"), LINK_ONLY, LINK_ONLY],
  ["the file purged", (p) => d1("DELETE FROM library_file WHERE id = ?", p.file), LINK_ONLY, LINK_ONLY],
  [
    "the link in the trash",
    (p) => d1("UPDATE library_link SET trashed_at = 1 WHERE id = ?", p.link),
    FILE_ONLY,
    FILE_ONLY,
  ],
  ["a child abuse report on the file", report("child_safety"), LINK_ONLY, LINK_ONLY],
  // Break: a dismissed report keeps the file off the page for a year, or a filed one lets it back.
  ["one that was dismissed", report("child_safety", "resolution = 'dismissed'"), BOTH, BOTH],
  ["one dismissed and filed", report("child_safety", "resolution = 'dismissed', nca_ref = 'N'"), LINK_ONLY, LINK_ONLY],
  ["another report on the file", report("copyright"), BOTH, BOTH],
  [
    "a child abuse report on a file a person left up",
    async (p) => {
      await item("kept_at = 1")(p);
      await report("child_safety")(p);
    },
    BOTH,
    BOTH,
  ],
])("%s", async (_, happen, visitors, prepared) => {
  const p = await published();
  await happen(p);
  expect(await p.which(isPublic(PUBLIC_KINDS))).toEqual(visitors);
  expect(await p.which(mayShow(PUBLIC_KINDS))).toEqual(prepared);
});

it("an item shared by its link stays when the page is off, and a kind that is closed is never public", async () => {
  const p = await published();
  expect(await p.which(isPublic(["link"]))).toEqual(LINK_ONLY);
  expect(await p.which(isPublic(["deck"]))).toEqual(FILE_ONLY);
  expect(await p.which(isPublic(["image", "pdf"]))).toEqual(NONE);
  await item("visibility = 'link'")(p);
  await page("on_at = NULL")(p);
  expect(await p.which(isPublic(PUBLIC_KINDS))).toEqual(BOTH);
});

it("an account with a page or a name left cannot be deleted, and the public bucket is there for tests", async () => {
  const p = await published();
  await expect(d1("DELETE FROM app_user WHERE id = ?", p.user)).rejects.toThrow(/FOREIGN KEY/);
  expect(await (env as unknown as { PUBLIC_PAGES: R2Bucket }).PUBLIC_PAGES.head("control.json")).toBeNull();
});

it("opens are kept as what was opened, the day and a number, and nothing else", async () => {
  const columns = await d1("SELECT name FROM pragma_table_info('public_open')");
  expect(columns.map((c) => c.name)).toEqual(["of_id", "day", "opens"]);
});
