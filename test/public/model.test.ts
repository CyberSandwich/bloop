import { expect, it } from "vitest";
import { z } from "zod";
import {
  type AtItem,
  atControl,
  atItem,
  atPage,
  decode,
  encode,
  PUBLIC_KINDS,
  type PublicKind,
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
    "about at bytes color copy ext folder folders id initials is items kind name pages parent picture search slug title to url v w",
  );
  expect(listed(atItem)).toBe(
    "about copy h image is kind packs page pages pdf pdfBytes search slug text title url v w",
  );
  expect(listed(atControl)).toBe("files state v w");

  const stored = encode(atItem, FILE);
  const w = decode(atItem, stored)?.w;
  expect(decode(atItem, stored)).toEqual({ v: 2, w, ...FILE });
  const more = { ...FILE, fileName: "draft for J.pptx" };
  expect(() => encode(atItem, more)).toThrow(/fileName/);
  for (const v of [1, 2]) expect(decode(atItem, JSON.stringify({ v, w, ...more }))).toBeNull();
  expect(decode(atItem, stored.replace('"v":2', '"v":3'))).toBeNull();
  expect(encode(atItem, { ...FILE, pdf: true, pdfBytes: 9 })).toContain('"pdfBytes":9');
  expect(encode(atItem, { ...FILE, about: "Four cells" })).toContain("Four cells");
  for (const half of [{ pdf: true }, { pdfBytes: 9 }, { pdf: true, pdfBytes: 9, about: "x" }])
    expect(() => encode(atItem, { ...FILE, ...half })).toThrow();
  const link = { is: "link", slug: id(), title: "Site", page: null, search: false } as const;
  expect(encode(atItem, { ...link, url: "http://a.example/" })).toContain("a.example");
  for (const url of ["javascript:alert(1)", "https://"]) expect(() => encode(atItem, { ...link, url })).toThrow();
  for (const text of [null, "", "{"]) expect(decode(atItem, text)).toBeNull();
});

/** A member's page with one public file and one public link. */
async function published() {
  const { id: user } = await member();
  const file = (await libraryFile(user, { space: "page" })).id;
  const [page, link, fileItem, linkItem] = [id(), id(), id(), id()];
  await d1("INSERT INTO public_page (user_id, id, on_at, reviewed_at, created_at) VALUES (?, ?, 1, 1, 1)", user, page);
  await d1(
    `INSERT INTO library_link (id, user_id, url, name, space, created_at, updated_at)
     VALUES (?, ?, 'https://a.example/', 'L', 'page', 1, 1)`,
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
it.each<[string, (p: Published) => Promise<unknown>, boolean[], boolean[], (readonly PublicKind[])?]>([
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
        (await libraryFile(p.user, { space: "page" })).id,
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
  // Break: a file taken off the page stays open to visitors until the next Confirm.
  ["the file moved off the page", file("space = NULL"), LINK_ONLY, LINK_ONLY],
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
  // Break: a file disabled on a child abuse report is public again once it is enabled, with nobody having looked at it.
  [
    "one whose file was disabled, and enabled again",
    report("child_safety", "status = 'resolved', resolution = 'disabled'"),
    LINK_ONLY,
    LINK_ONLY,
  ],
  ["another report on the file", report("copyright"), BOTH, BOTH],
  [
    "shared by its link, and the page off",
    (p) => item("visibility = 'link'")(p).then(() => page("on_at = NULL")(p)),
    BOTH,
    BOTH,
  ],
  // A kind that is closed is never public.
  ["only links are open", async () => {}, LINK_ONLY, LINK_ONLY, ["link"]],
  ["only decks are open", async () => {}, FILE_ONLY, FILE_ONLY, ["deck"]],
  ["only images and PDFs are open", async () => {}, NONE, NONE, ["image", "pdf"]],
  [
    "a child abuse report on a file a person left up",
    async (p) => {
      await item("kept_at = 1")(p);
      await report("child_safety")(p);
    },
    BOTH,
    BOTH,
  ],
])("%s", async (_, happen, visitors, prepared, kinds = PUBLIC_KINDS) => {
  const p = await published();
  await happen(p);
  expect(await p.which(isPublic(kinds))).toEqual(visitors);
  expect(await p.which(mayShow(kinds))).toEqual(prepared);
});
