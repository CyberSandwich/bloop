// The account export and a member's public page: what the rows hold is in data.json, read from the archive as built.
import { env } from "cloudflare:workers";
import { beforeAll, expect, it } from "vitest";
import { buildExport, takeSnapshot } from "../../src/worker/library/export.ts";
import { libDbOf } from "../../src/worker/library/store.ts";
import { d1, member } from "../harness.ts";
import { libraryFile } from "../library-live.ts";
import { newName, openFiles, putOnPage } from "../public-live.ts";

beforeAll(openFiles);

async function exported(userId: string) {
  const { archive } = await buildExport(await takeSnapshot(libDbOf(env.DB), userId, [], 1, Date.now()), "k".repeat(40));
  const text = archive.segments.map(({ source }) => ("bytes" in source ? new TextDecoder().decode(source.bytes) : ""));
  return JSON.parse(text.find((t) => t.startsWith("{")) as string);
}

// Break: leave the page out, one of its tables, or the user from a WHERE, and this fails.
it("LIB-07 the export holds the member's public page, names, sections, items and closed addresses, and nobody else's", async () => {
  const [m, other, none] = [await member(), await member(), await member()];
  const [file, foreign] = [await libraryFile(m.id), await libraryFile(other.id)];
  const at = await putOnPage(m.id, "file", file.id);
  const theirs = await putOnPage(other.id, "file", foreign.id);
  await d1("UPDATE library_file SET crc32 = 1 WHERE id = ?1", file.id);
  const earlier = newName();
  await d1("INSERT INTO public_name VALUES (?1, ?1, ?2, 0, 9, 1)", earlier, m.id);
  await d1(
    "INSERT INTO public_section (id, user_id, title, position, parent_id) VALUES (?1, ?2, 'Teaching', 0, 'top')",
    `s-${m.id}`,
    m.id,
  );
  await d1("UPDATE public_item SET section_id = ?1, about = 'Two charts' WHERE id = ?2", `s-${m.id}`, at.id);
  await d1(
    "UPDATE public_page SET title = 'Dr M', about = 'Cells', draft_about = 'Cell walls', downloads = 1 WHERE user_id = ?1",
    m.id,
  );
  await d1("INSERT INTO public_gone (slug, user_id, at, removed_at) VALUES (?1, ?2, 5, 6)", `gone-${m.id}`, m.id);
  // Nothing in it, so no file's path would name it.
  await d1(
    "INSERT INTO library_folder (id, user_id, name, space, created_at, updated_at) VALUES (?1, ?2, 'Next term', 'page', 1, 1)",
    `f-${m.id}`,
    m.id,
  );
  const { version, publicPage, files, pageFolders } = await exported(m.id);
  expect(version).toBe(1);
  expect(files).toMatchObject([{ id: file.id, space: "page" }]);
  expect(pageFolders).toEqual([{ id: `f-${m.id}`, parent: null, name: "Next term" }]);
  expect(publicPage).toMatchObject({
    title: "Dr M",
    about: "Cells",
    draft: { title: "Dr M", about: "Cell walls", pictureFileId: null },
    downloads: true,
    searchable: false,
    publishing: "on",
    sections: [{ id: `s-${m.id}`, title: "Teaching", parent: "top" }],
    items: [
      {
        ...{ id: at.id, address: `/i/${at.slug}`, fileId: file.id, linkId: null, section: `s-${m.id}` },
        ...{
          visibility: "page",
          about: "Two charts",
          // Confirm keeps the owner's answer about what a new file shows.
          saidNoViolenceAt: expect.any(Number),
          hidden: false,
          openedAt: expect.any(Number),
        },
      },
    ],
    closedAddresses: [{ address: `/i/gone-${m.id}`, closedAt: 5 }],
  });
  expect(publicPage.onSince).toEqual(expect.any(Number));
  expect(publicPage.names).toEqual([
    { address: `/${at.name}`, current: true, forwardsUntil: null, createdAt: expect.any(Number) },
    { address: `/${earlier}`, current: false, forwardsUntil: 9, createdAt: 1 },
  ]);
  expect(JSON.stringify(publicPage)).not.toContain(theirs.slug);
  expect((await exported(none.id)).publicPage).toBeNull();
});
