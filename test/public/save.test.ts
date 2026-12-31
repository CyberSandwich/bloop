// Save to Library: a member gets copies of what somebody's page shows at that moment, and of nothing else. Run by
// vitest.public.config.ts.
import { env } from "cloudflare:workers";
import { beforeEach, expect, it } from "vitest";
import {
  atItem,
  atPage,
  CONTROL_KEY,
  decode,
  encode,
  itemKey,
  type PageManifest,
  pageKey,
} from "../../src/shared/public/manifest.ts";
import { controlOf } from "../../src/worker/public/control.ts";
import { settle } from "../../src/worker/public/project.ts";
import { api, cookie, d1, hex, member } from "../harness.ts";
import { HOSTILE, libraryFile } from "../library-live.ts";
import { openPublic, putOnPage, setSetting, setup } from "../public-live.ts";

const bucket = env.PUBLIC_PAGES as R2Bucket;
const SITE = "https://site.example/a";

beforeEach(async () => {
  await openPublic();
  await controlOf(bucket)?.write({ state: "on", files: true });
});

/** A page with a deck whose PDF is let out at its top, and a link in the folder Talks. */
async function shownPage() {
  const owner = await member();
  const [folder, link] = [crypto.randomUUID(), crypto.randomUUID()];
  await d1(
    "INSERT INTO library_folder (id, user_id, name, created_at, updated_at, space) VALUES (?1, ?2, 'Talks', 1, 1, 'page')",
    folder,
    owner.id,
  );
  await d1(
    `INSERT INTO library_link (id, user_id, folder_id, url, name, created_at, updated_at, space)
     VALUES (?1, ?2, ?3, ?4, 'A site', 1, 1, 'page')`,
    ...[link, owner.id, folder, SITE],
  );
  const file = await libraryFile(owner.id, { name: "Cells.pptx" });
  const { name } = await putOnPage(owner.id, "file", file.id);
  await d1("UPDATE public_item SET passed_pdf = 1, text_state = 'none' WHERE file_id = ?1", file.id);
  await d1("UPDATE public_page SET downloads = 1, rev = rev + 1 WHERE user_id = ?1", owner.id);
  expect(await settle(setup, owner.id)).toBe(true);
  const page = decode(atPage, await (await bucket.get(pageKey(name)))?.text()) as PageManifest;
  const slug = (kind: string) => page.items.find((i) => i.kind === kind)?.slug as string;
  return { owner, file, name, folder: page.folders[0]?.id as string, deck: slug("deck"), link: slug("link") };
}
const save = async (sid: string, body: object) => {
  const answer = await api("/api/library/save", { method: "POST", ...cookie(sid), body });
  return { status: answer.status, body: answer.body };
};
const held = async (userId: string) => ({
  files: await d1("SELECT name, ext, bytes, space, folder_id FROM library_file WHERE user_id = ?1", userId),
  links: await d1("SELECT name, url, space, folder_id FROM library_link WHERE user_id = ?1", userId),
  folders: await d1("SELECT id, name, space FROM library_folder WHERE user_id = ?1", userId),
});

// Each closes one side alone: the rows before the bucket is told, or the bucket while the rows still say yes.
it("what the rows or the bucket have closed at that moment is not saved, nor what has no download", async () => {
  const [{ owner, file, name, deck, link }, m] = [await shownPage(), await member()];
  const ask = async (...items: string[]) => {
    const { status, body } = await save(m.sid, { page: name, items });
    return [status, (body.refused as { code: string }[] | undefined)?.map((r) => r.code) ?? body.code];
  };
  const [both, page] = [
    [404, ["not_found", "not_found"]],
    [404, "not_found"],
  ];
  const rows: [string, unknown, string, string, ...string[]][] = [
    [
      "page off",
      page,
      "UPDATE public_page SET on_at = NULL WHERE user_id = ?1",
      "UPDATE public_page SET on_at = 1 WHERE user_id = ?1",
    ],
    [
      "page paused",
      page,
      "UPDATE public_page SET publishing = 'paused' WHERE user_id = ?1",
      "UPDATE public_page SET publishing = 'on' WHERE user_id = ?1",
    ],
    [
      "owner suspended",
      page,
      "UPDATE app_user SET suspended_at = 1 WHERE id = ?1",
      "UPDATE app_user SET suspended_at = NULL WHERE id = ?1",
    ],
    [
      "name taken back",
      page,
      "UPDATE public_name SET current = 0 WHERE user_id = ?1",
      "UPDATE public_name SET current = 1 WHERE user_id = ?1",
    ],
    [
      "items taken down",
      both,
      "UPDATE public_item SET hidden_at = 1 WHERE user_id = ?1",
      "UPDATE public_item SET hidden_at = NULL WHERE user_id = ?1",
    ],
    [
      "items made private",
      both,
      "UPDATE public_item SET visibility = 'me' WHERE user_id = ?1",
      "UPDATE public_item SET visibility = 'page' WHERE user_id = ?1",
    ],
  ];
  for (const [what, answer, close, open] of rows) {
    await d1(close, owner.id);
    expect(await ask(deck, link), what).toEqual(answer);
    await d1(open, owner.id);
  }
  await d1("UPDATE library_file SET trashed_at = 1 WHERE id = ?1", file.id);
  expect(await ask(deck)).toEqual([404, ["not_found"]]);
  await d1("UPDATE library_file SET trashed_at = NULL WHERE id = ?1", file.id);
  await d1("UPDATE public_item SET passed_pdf = 0 WHERE file_id = ?1", file.id);
  expect(await ask(deck)).toEqual([409, ["wrong_state"]]);
  await d1("UPDATE public_item SET passed_pdf = 1 WHERE file_id = ?1", file.id);

  const stored = (await (await bucket.get(itemKey(link)))?.text()) as string;
  await bucket.put(itemKey(link), encode(atItem, { is: "gone" }));
  expect(await ask(link)).toEqual([404, ["not_found"]]);
  await bucket.put(itemKey(link), stored);
  await controlOf(bucket)?.write({ state: "on" });
  expect(await ask(deck)).toEqual([404, ["not_found"]]);
  await controlOf(bucket)?.write({ state: "busy", files: true });
  expect((await ask(deck))[0]).toBe(503);
  await bucket.delete(CONTROL_KEY);
  expect(await ask(deck)).toEqual(page);
  await controlOf(bucket)?.write({ state: "on", files: true });
  await setSetting("public", "off");
  expect(await ask(deck)).toEqual(page);
  await setSetting("public", "on");

  await d1("UPDATE app_user SET used_bytes = 1000000000000 WHERE id = ?1", m.id);
  expect(await ask(deck)).toEqual([507, ["quota_exceeded"]]);
  expect(await held(m.id)).toEqual({ files: [], links: [], folders: [] });
  // Nothing above was refused for another reason than its own.
  await d1("UPDATE app_user SET used_bytes = 0 WHERE id = ?1", m.id);
  expect((await ask(deck, link))[0]).toBe(201);

  // The copy holds the download's own bytes, and the page's owner is refused a copy of their own.
  const [row] = await d1("SELECT r2_key, sha256, status FROM library_file WHERE user_id = ?1", m.id);
  const bytes = await (await env.LIBRARY.get(row?.r2_key as string))?.text();
  expect([bytes, row?.status, row?.sha256]).toEqual([HOSTILE, "ready", await hex(HOSTILE)]);
  expect((await save(owner.sid, { page: name, items: [deck, link] })).status).toBe(409);
});
