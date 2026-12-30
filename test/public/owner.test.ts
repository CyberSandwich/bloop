// The owner's routes of a public page, called as the router would. Every answer is held to the contract: its shape, or a
// refusal its entry declares.
import { createExecutionContext, waitOnExecutionContext } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { expect, it } from "vitest";
import type { z } from "zod";
import { DAY_MS } from "../../public/js/shared/units.js";
import { type ItemView, ownerEntries, type PageView } from "../../src/shared/contract/public.ts";
import { atItem, atPage, decode, itemKey, PUBLIC_KINDS, pageKey } from "../../src/shared/public/manifest.ts";
import { dbOf } from "../../src/worker/auth/db.ts";
import type { Env } from "../../src/worker/env.ts";
import { sha256Hex } from "../../src/worker/ids.ts";
import { type PublicBucket, type PublicSetup, setupOf } from "../../src/worker/public/project.ts";
import { changeSource, claimName, kindOf, letName } from "../../src/worker/public/store.ts";
import { comparePublic, sweepPublic } from "../../src/worker/public/sweep.ts";
import { publicRoutes } from "../../src/worker/routes/public.ts";
import { CAPS } from "../../src/worker/spend/caps.ts";
import { spendStub } from "../../src/worker/spend/guard.ts";
import { cookie, d1, member, request } from "../harness.ts";
import { libraryFile, type Who } from "../library-live.ts";

const bucket = (env as unknown as { PUBLIC_PAGES: PublicBucket }).PUBLIC_PAGES;
const site = { kinds: PUBLIC_KINDS, origin: "https://pages.test" };
const down: PublicBucket = {
  ...bucket,
  get: (key) => bucket.get(key),
  put: () => Promise.reject(new Error("R2 is away")),
};

/** One call as the member's browser makes it, with everything it left to run after the answer. */
async function ask(
  m: Who,
  method: string,
  path: string,
  body?: unknown,
  pages: PublicBucket | undefined = bucket,
): Promise<{ status: number; body: Record<string, unknown> }> {
  const vars = { ...env, PUBLIC_PAGES: pages } as unknown as Env;
  const url = `http://localhost:8787${path}`;
  const routes = publicRoutes(async (e) => setupOf(e, site));
  const found = routes.find((r) => r.methods.includes(method) && r.pattern.test(url));
  if (!found) throw new Error(`no route ${method} ${path}`);
  const ctx = createExecutionContext();
  const req = request(path, { method, body, ...cookie(m.sid) });
  const res = await found.handler(req, vars, found.pattern.exec(url) as URLPatternResult, ctx);
  await waitOnExecutionContext(ctx);
  const entry = ownerEntries.find(
    (e) => (e.methods as readonly string[]).includes(method) && e.path === found.pattern.pathname,
  );
  if (!entry) throw new Error(`not in the contract: ${method} ${path}`);
  const read = (await res.json()) as Record<string, unknown>;
  if (res.ok) (entry.answers[res.status as 200] as z.ZodType).parse(read);
  else expect(entry.errors, `${method} ${path}`).toContain(read.code);
  return { status: res.status, body: read };
}
const pageOf = async (m: Who) => (await ask(m, "GET", "/api/page")).body as unknown as PageView;
const itemsOf = async (m: Who) => (await pageOf(m)).sections.flatMap((s) => s.items);
const at = async (address: string | null) =>
  decode(atItem, await (await bucket.get(itemKey(address?.split("/i/")[1] ?? "")))?.text())?.is ?? null;
const pageAt = async (name: string) => decode(atPage, await (await bucket.get(pageKey(name)))?.text());

async function link(m: Who, name = "A site"): Promise<string> {
  const id = `l-${crypto.randomUUID()}`;
  const row = "INSERT INTO library_link (id, user_id, url, name, created_at, updated_at) VALUES (?1, ?2, ?3, ?4, 1, 1)";
  await d1(row, id, m.id, "https://example.org/a", name);
  return id;
}

/** A page that is on and looked at, with one link that visitors can open. */
async function live(name: string): Promise<{ m: Who; item: ItemView; source: string }> {
  const m = await member();
  expect((await ask(m, "PUT", "/api/page/name", { name })).body.answer).toBe("yours");
  await ask(m, "PATCH", "/api/page", { title: "Ada Berg", on: true });
  await d1("UPDATE public_page SET reviewed_at = 1 WHERE user_id = ?1", m.id);
  const source = await link(m);
  const made = await ask(m, "POST", "/api/page/items", { links: [source], visibility: "page", section: null });
  expect((made.body.items as ItemView[])[0]?.state).toBe("checking");
  await d1(
    "UPDATE public_item SET check_state = 'clear', check_key = link_id, checked_at = ?2 WHERE user_id = ?1",
    m.id,
    Date.now(),
  );
  await sweepPublic(setupOf({ ...env, PUBLIC_PAGES: bucket }, site));
  const [item] = await itemsOf(m);
  expect(item?.state).toBe("live");
  return { m, item: item as ItemView, source };
}

it("two claims of one name, spelled alike, give one owner, and the other keeps the name they had", async () => {
  const [a, b] = [await member(), await member()];
  await ask(b, "PUT", "/api/page/name", { name: "brook" });
  const claims = await Promise.all([
    ask(a, "PUT", "/api/page/name", { name: "ada-morn" }),
    ask(b, "PUT", "/api/page/name", { name: "adamom" }),
  ]);
  expect(claims.map((c) => c.body.answer).toSorted()).toEqual(["taken", "yours"]);
  const rows = await d1("SELECT user_id FROM public_name WHERE name IN ('ada-morn', 'adamom')");
  expect(rows).toHaveLength(1);
  const winner = rows[0]?.user_id === a.id ? a : b;
  expect((await pageOf(winner)).name).toMatch(/^ada/);
  expect((await pageOf(b)).name).toBe(winner === b ? "adamom" : "brook");
  expect((await ask(a, "GET", "/api/page/name?try=ad-amom")).body.answer).toBe("taken");
});

it("of two claims in flight at once the later batch leaves both owners' names alone", async () => {
  const [a, b] = [await member(), await member()];
  await ask(b, "PUT", "/api/page/name", { name: "heath" });
  // The answer was `free` for both before either wrote.
  const db = setupOf({ ...env, PUBLIC_PAGES: bucket }, site)?.db as Parameters<typeof claimName>[0];
  const late: typeof db = {
    prepare: (sql) => db.prepare(sql),
    batch: async (statements) => {
      // Left again at once: a name that only forwards is still theirs.
      for (const name of ["vale", "dale"]) await ask(a, "PUT", "/api/page/name", { name });
      return db.batch(statements);
    },
  };
  expect(await claimName(late, b.id, "vale", Date.now(), "pepper")).toBe("taken");
  expect([(await pageOf(a)).name, (await pageOf(b)).name]).toEqual(["dale", "heath"]);
});

it("an account has five names at most, and those stay its own", async () => {
  const m = await member();
  const claim = async (name: string) => (await ask(m, "PUT", "/api/page/name", { name })).body.answer;
  for (const n of ["one", "two", "three", "four", "five"]) expect(await claim(`cap-${n}`)).toBe("yours");
  expect([await claim("cap-six"), await claim("cap-two"), (await pageOf(m)).name]).toEqual([
    "full",
    "yours",
    "cap-two",
  ]);
});

it("another member's item, section, file or link is never read or changed", async () => {
  const { m: owner, item, source } = await live("owner-one");
  const section = await ask(owner, "POST", "/api/page/sections", { title: "Talks" });
  const theirs = (section.body as unknown as PageView).sections[1]?.id as string;
  const { m: other, item: mine } = await live("other-one");
  const file = await libraryFile(owner.id);
  const tables = ["public_page", "public_name", "public_section", "public_item", "public_gone"];
  const rows = () => Promise.all(tables.map((t) => d1(`SELECT * FROM ${t} WHERE user_id = ?1`, owner.id)));
  const before = await rows();

  const path = `/api/page/items/${item.id}`;
  expect((await ask(other, "PATCH", path, { title: "Mine", visibility: "me" })).body.code).toBe("not_found");
  expect((await ask(other, "POST", `${path}/link`, {})).body.code).toBe("not_found");
  expect((await ask(other, "PUT", `${path}/text`, { hash: "0".repeat(64) })).body.code).toBe("not_found");
  expect((await ask(other, "DELETE", path)).body.code).toBe("not_found");
  expect((await ask(other, "PATCH", `/api/page/sections/${theirs}`, { title: "Mine" })).body.code).toBe("not_found");
  expect((await ask(other, "DELETE", `/api/page/sections/${theirs}`)).body.code).toBe("not_found");
  const show = { visibility: "page", pdf: false, violence: false };
  const take = (body: object) => ask(other, "POST", "/api/page/items", { ...show, section: null, ...body });
  expect((await take({ links: [source] })).body.code).toBe("file_not_found");
  expect((await take({ files: [file.id] })).body.code).toBe("file_not_found");
  expect((await take({ links: [await link(other)], section: theirs })).body.code).toBe("not_found");
  expect((await ask(other, "PUT", "/api/page/picture", { file: file.id, violence: false })).body.code).toBe(
    "file_not_found",
  );
  const order = [{ id: theirs, items: [mine.id, item.id] }];
  expect((await ask(other, "PUT", "/api/page/order", { sections: order })).status).toBe(200);

  expect(await rows()).toEqual(before);
  expect((await itemsOf(other)).map((i) => i.id)).toEqual([mine.id]);
  expect(await at(item.address)).toBe("link");
});

it("a removal the bucket did not take reads as trying, never as private, until it is done", async () => {
  const { m, item } = await live("stuck-one");
  const path = `/api/page/items/${item.id}`;
  const hide = await ask(m, "PATCH", path, { visibility: "me" }, down);
  expect(hide).toMatchObject({ status: 200, body: { visibility: "me", state: "trying", meanwhile: "open" } });
  expect(await at(item.address)).toBe("link");
  expect((await itemsOf(m))[0]?.state).toBe("trying");
  await sweepPublic(setupOf({ ...env, PUBLIC_PAGES: bucket }, site));
  expect(await at(item.address)).toBe("gone");
  expect((await itemsOf(m))[0]?.state).toBe("private");
});

// Break: refuse nothing, or refuse what takes something off as well.
it("past the account's writes of the day a page changes only by what is taken off it", async () => {
  const { m, item } = await live("daily-one");
  await spendStub(env as never).record("page_write_user", CAPS.page_write_user_day.default, m.id);
  expect((await ask(m, "PATCH", "/api/page", { searchable: true })).body.code).toBe("rate_limited");
  const path = `/api/page/items/${item.id}`;
  expect((await ask(m, "PATCH", path, { title: "New" })).body.code).toBe("rate_limited");
  expect((await ask(m, "PATCH", path, { visibility: "me" })).body.state).toBe("private");
  expect((await ask(m, "PATCH", "/api/page", { on: false })).body.on).toBe(false);
  expect((await ask(m, "PATCH", "/api/page", { on: false })).body.code).toBe("rate_limited");
});

it("a title the bucket did not take reads as trying", async () => {
  const { m, item } = await live("stuck-two");
  const named = await ask(m, "PATCH", `/api/page/items/${item.id}`, { title: "New" }, down);
  expect(named.body).toMatchObject({ title: "New", state: "trying", meanwhile: "before" });
});

it("Only me ends an address for good; the trash alone keeps it", async () => {
  const { m, item } = await live("address-one");
  const path = `/api/page/items/${item.id}`;
  expect((await ask(m, "PATCH", path, { visibility: "me" })).body).toMatchObject({ state: "private", address: null });
  const again = (await ask(m, "PATCH", path, { visibility: "link" })).body as unknown as ItemView;
  expect(again).toMatchObject({ state: "live", visibility: "link" });
  expect(again.address).not.toBe(item.address);
  expect([await at(item.address), await at(again.address)]).toEqual(["gone", "link"]);
  // An item shared by its link names no page, and stays open while the page is off.
  const off = (await ask(m, "PATCH", "/api/page", { on: false })).body as unknown as PageView;
  expect(off).toMatchObject({ on: false, openByLink: 1 });
  expect((await pageAt("address-one"))?.is).toBe("gone");
  expect(await at(again.address)).toBe("link");

  await d1("UPDATE public_item SET visibility = 'me', visibility_was = 'link' WHERE id = ?1", item.id);
  await sweepPublic(setupOf({ ...env, PUBLIC_PAGES: bucket }, site));
  expect((await itemsOf(m))[0]).toMatchObject({ state: "private", again: "link" });
  expect(await at(again.address)).toBe("gone");
  const back = await ask(m, "PATCH", path, { visibility: "link" });
  expect(back.body).toMatchObject({ state: "live", address: again.address, again: null });

  const fresh = (await ask(m, "POST", `${path}/link`, {})).body as unknown as ItemView;
  expect(fresh.address).not.toBe(again.address);
  expect([await at(again.address), await at(fresh.address)]).toEqual(["gone", "link"]);
  expect((await ask(m, "DELETE", path)).status).toBe(200);
  expect(await at(fresh.address)).toBe("gone");
});

it("a changed name forwards from the old one, and can change again only later", async () => {
  const { m } = await live("first-one");
  // The page was looked at, so another name is too. Asked for the one it has, the page wants no other.
  const asked = await ask(m, "PUT", "/api/page/name", { name: "wanted-one" });
  expect(asked.body).toMatchObject({ answer: "looking", page: { name: "first-one", newName: "wanted-one" } });
  expect([(await pageAt("first-one"))?.is, (await pageAt("wanted-one"))?.is]).toEqual(["page", "gone"]);
  const back = await ask(m, "PUT", "/api/page/name", { name: "first-one" });
  expect(back.body).toMatchObject({ answer: "yours", page: { name: "first-one", newName: null } });
  await ask(m, "PUT", "/api/page/name", { name: "second-one" });
  await env.DB.batch(letName(dbOf(env.DB), m.id, Date.now()) as unknown as D1PreparedStatement[]);
  expect((await ask(m, "PUT", "/api/page/name", { name: "second-one" })).body.answer).toBe("yours");
  expect(await pageAt("first-one")).toMatchObject({ is: "moved", to: "second-one" });
  expect(await pageAt("second-one")).toMatchObject({ is: "page", sections: [{ lines: [{ kind: "link" }] }] });
  // Off, the old name must not tell the new one.
  await ask(m, "PATCH", "/api/page", { on: false });
  expect((await pageAt("first-one"))?.is).toBe("gone");
  await d1("UPDATE public_page SET created_at = created_at - ?2 WHERE user_id = ?1", m.id, 8 * DAY_MS);
  expect((await ask(m, "PUT", "/api/page/name", { name: "third-one" })).body.answer).toBe("wait");
  expect((await pageOf(m)).renameAt).toBeGreaterThan(Date.now());
});

it("an order, a heading and its removal keep every item on the page", async () => {
  const { m, item } = await live("order-one");
  const links = [await link(m, "Two"), await link(m, "Three")];
  await ask(m, "POST", "/api/page/items", { links, visibility: "page", section: null });
  const [, two, three] = await itemsOf(m);
  const made = (await ask(m, "POST", "/api/page/sections", { title: "Talks" })).body as unknown as PageView;
  const id = made.sections[1]?.id as string;
  const sections = [{ id, items: [three?.id, item.id] }];
  const after = (await ask(m, "PUT", "/api/page/order", { sections })).body as unknown as PageView;
  const titles = (p: PageView) => p.sections.map((s) => s.items.map((i) => i.title));
  expect(titles(after)).toEqual([["Two"], ["Three", "A site"]]);
  // A drag is no news for an item that is open.
  expect(after.sections[1]?.items[1]?.state).toBe("live");
  expect(await pageAt("order-one")).toMatchObject({ sections: [{ title: "Talks", lines: [{ title: "A site" }] }] });
  const less = (await ask(m, "DELETE", `/api/page/sections/${id}`)).body as unknown as PageView;
  expect(less.sections).toHaveLength(1);
  expect(titles(less)[0]?.toSorted()).toEqual(["A site", "Three", "Two"]);
  expect(two?.title).toBe("Two");
});

it("a csv reads as a spreadsheet, though it is converted as text", () => {
  expect(["csv", "xlsx", "txt", "pptx"].map((ext) => kindOf({ link_id: null, ext }))).toEqual([
    ...["sheet", "sheet", "text", "deck"],
  ]);
});

it("a file goes on the page only with an answer about its PDF, and the picture names no file", async () => {
  const { m } = await live("files-one");
  const deck = await libraryFile(m.id, { name: "draft v3.pptx" });
  const video = await libraryFile(m.id, { name: "clip.mp4", ext: "mp4" });
  const show = (files: string[], more = {}) =>
    ask(m, "POST", "/api/page/items", { files, visibility: "link", section: null, violence: false, ...more });
  expect((await show([deck.id])).body.code).toBe("bad_request");
  expect((await show([video.id], { pdf: false })).body.code).toBe("file_type_refused");
  const [item] = (await show([deck.id], { pdf: false })).body.items as ItemView[];
  expect(item).toMatchObject({ title: "draft v3", kind: "deck", pdf: false, state: "checking" });
  for (const why of ["hash_incomplete", "hash_slow"]) {
    await d1("UPDATE public_item SET hidden_why = ?2 WHERE id = ?1", item?.id, why);
    expect((await itemsOf(m)).find((i) => i.id === item?.id)).toMatchObject({
      state: "checking",
      reason: "uncheckable",
    });
  }
  const photo = await libraryFile(m.id, { name: "me at home.png", ext: "png" });
  expect((await ask(m, "PUT", "/api/page/picture", { file: deck.id, violence: false })).body.code).toBe(
    "file_type_refused",
  );
  const page = (await ask(m, "PUT", "/api/page/picture", { file: photo.id, violence: false }))
    .body as unknown as PageView;
  expect(page.picture).toMatchObject({ source: photo.id, title: "", state: "checking" });
  expect((await ask(m, "PUT", "/api/page/picture", { file: null })).body.picture).toBeNull();
});

it("no file becomes public without the owner's No about serious violence, which stays with it until another file takes its place", async () => {
  const { m } = await live("calm-one");
  const [photo, next] = [await libraryFile(m.id, { ext: "png" }), await libraryFile(m.id, { ext: "png" })];
  const show = { files: [photo.id], visibility: "page", section: null };
  const code = async (method: string, path: string, body: object) => (await ask(m, method, path, body)).body.code;
  const said = async () =>
    (
      await d1("SELECT role, calm_at FROM public_item WHERE user_id = ?1 AND file_id IS NOT NULL ORDER BY role", m.id)
    ).map((row) => `${row.role} ${row.calm_at === null ? "nothing" : "no"}`); // prettier-ignore
  for (const answer of [{}, { violence: true }]) {
    expect(await code("POST", "/api/page/items", { ...show, ...answer })).toBe("bad_request");
    expect(await code("PUT", "/api/page/picture", { file: photo.id, ...answer })).toBe("bad_request");
  }
  expect(await said()).toEqual([]);

  const [item] = (await ask(m, "POST", "/api/page/items", { ...show, violence: false })).body.items as ItemView[];
  await ask(m, "PUT", "/api/page/picture", { file: photo.id, violence: false });
  expect(await said()).toEqual(["item no", "picture no"]);

  const path = `/api/page/items/${item?.id}`;
  await ask(m, "PATCH", path, { visibility: "me" });
  for (const answer of [{}, { violence: true }])
    expect(await code("PATCH", path, { visibility: "link", ...answer })).toBe("bad_request");
  expect((await ask(m, "PATCH", path, { visibility: "link", violence: false })).body.visibility).toBe("link");

  const { db } = setupOf({ ...env, PUBLIC_PAGES: bucket }, site) as PublicSetup;
  await db.batch(changeSource(db, m.id, photo.id, next.id, Date.now()));
  expect(await said()).toEqual(["item nothing", "picture nothing"]);
  await ask(m, "PUT", "/api/page/picture", { file: next.id, violence: false });
  expect(await said()).toEqual(["item nothing", "picture no"]);
});

it("the answers about a file's words are three, and what is in it is said of files alone", async () => {
  const { m, item: site } = await live("words-one");
  const deck = await libraryFile(m.id);
  const photo = await libraryFile(m.id, { ext: "png" });
  const show = (files: string[], more: object) =>
    ask(m, "POST", "/api/page/items", { files, visibility: "link", section: null, violence: false, ...more });
  expect((await show([deck.id], { pdf: true, text: false })).body.code).toBe("bad_request");
  const shown = await show([deck.id], { pdf: false, text: true, about: " Four cells " });
  const [item] = shown.body.items as ItemView[];
  expect(item).toMatchObject({ pdf: false, text: true, textState: "making", about: "Four cells" });
  const path = `/api/page/items/${item?.id}`;
  const set = async (body: object) => (await ask(m, "PATCH", path, body)).body;
  const made = (hash: string) =>
    d1("UPDATE public_item SET text_state = 'made', text_hash = ?2 WHERE id = ?1", item?.id, hash);

  await made("one");
  expect(await set({ title: "T" })).toMatchObject({ textState: "read", about: "Four cells" });
  await d1("UPDATE public_item SET text_agreed = 'one' WHERE id = ?1", item?.id);
  expect(await set({ title: "T" })).toMatchObject({ textState: "waiting" });
  await d1("UPDATE public_item SET passed_text = 'one' WHERE id = ?1", item?.id);
  expect(await set({ title: "T" })).toMatchObject({ textState: "on" });
  // Other words than those that were read.
  await made("two");
  expect(await set({ about: null })).toMatchObject({ textState: "read", about: null });
  expect(await set({ pdf: true })).toMatchObject({ pdf: true, pdfState: "waiting", text: true, textState: "waiting" });
  expect(await set({ text: false })).toMatchObject({ code: "bad_request" });
  expect(await set({ pdf: false })).toMatchObject({ pdf: false, text: false, textState: null });
  // What was agreed to before a No does not count after it.
  await d1("UPDATE public_item SET text_agreed = 'two', text = 1 WHERE id = ?1", item?.id);
  await set({ pdf: false });
  expect(await set({ text: true })).toMatchObject({ pdf: false, text: true, textState: "read" });

  const image = (await show([photo.id], { about: "The lab" })).body.items as ItemView[];
  expect(image[0]).toMatchObject({ about: "The lab", pdf: null, text: null, textState: null });
  const link = (await ask(m, "PATCH", `/api/page/items/${site.id}`, { about: "x", text: true })).body;
  expect(link).toMatchObject({ about: null, text: null, textState: null });
});

it("the owner reads the words with their hash, and nobody else does", async () => {
  const { m } = await live("words-two");
  const { m: other } = await live("words-three");
  const deck = await libraryFile(m.id);
  const show = { files: [deck.id], visibility: "link", section: null, violence: false, pdf: false, text: true };
  const [item] = (await ask(m, "POST", "/api/page/items", show)).body.items as ItemView[];
  const path = `/api/page/items/${item?.id}/text`;
  expect((await ask(m, "GET", path)).body.code).toBe("wrong_state");
  const pages = [{ n: 2, text: "<b>Words</b>\nmore", cut: true }];
  const body = JSON.stringify({ v: 1, pages });
  await env.LIBRARY.put(`u/${m.id}/${deck.id}/v1/c/text.json`, body);
  const hash = await sha256Hex(body);
  await d1("UPDATE public_item SET text_state = 'made', text_hash = ?2 WHERE id = ?1", item?.id, hash);
  expect((await ask(m, "GET", path)).body).toEqual({ hash, pages });
  expect((await ask(other, "GET", path)).body.code).toBe("not_found");
  expect((await ask(other, "PUT", path, { hash })).body.code).toBe("not_found");
  expect((await ask(m, "PUT", path, { hash: "0".repeat(64) })).body.code).toBe("wrong_state");
  expect((await ask(m, "PUT", path, { hash })).body).toMatchObject({ text: true, textState: "waiting" });
  expect((await ask(m, "GET", path)).body).toEqual({ hash, pages });
  // An object that is not the one its hash is of is not shown as if it were.
  await env.LIBRARY.put(`u/${m.id}/${deck.id}/v1/c/text.json`, JSON.stringify({ v: 1, pages: [] }));
  expect((await ask(m, "GET", path)).body.code).toBe("wrong_state");
  await ask(m, "PATCH", `/api/page/items/${item?.id}`, { pdf: false });
  expect((await ask(m, "GET", path)).body.code).toBe("wrong_state");
  expect((await ask(m, "PUT", path, { hash })).body.code).toBe("wrong_state");
});

it("opens a day show a gap where a day was not counted, nothing before the page was, and go with their item", async () => {
  const { m, item } = await live("opens-one");
  await d1("UPDATE public_page SET created_at = ?2 WHERE user_id = ?1", m.id, Date.now() - 3 * DAY_MS);
  const day = (ago: number) => new Date(Date.now() - ago * DAY_MS).toISOString().slice(0, 10);
  const [{ id: page } = {}] = await d1("SELECT id FROM public_page WHERE user_id = ?1", m.id);
  const add = (of: unknown, ago: number, n: number) =>
    d1("INSERT INTO public_open VALUES (?1, ?2, ?3)", of, day(ago), n);
  for (const ago of [5, 3, 1]) await add("counted", ago, 0);
  await add(page, 3, 5);
  await add(item.id, 3, 2);
  expect((await ask(m, "GET", "/api/page/opens")).body).toEqual({
    days: [day(3), day(2), day(1)],
    page: [5, null, 0],
    items: [{ id: item.id, opens: [2, null, 0] }],
  });
  await ask(m, "DELETE", `/api/page/items/${item.id}`);
  expect(await d1("SELECT of_id FROM public_open WHERE of_id = ?1", item.id)).toEqual([]);
  expect(await d1("SELECT of_id FROM public_open WHERE of_id = ?1", page)).toHaveLength(1);
});

it("without the bucket every route is not found and no job does anything", async () => {
  const m = await member();
  const routes = publicRoutes(async (e) => setupOf(e, site));
  const paths = routes.flatMap((r) => r.methods.map((method) => [method, r.pattern.pathname.replace(":id", "x")]));
  expect(paths.length).toBeGreaterThan(12);
  for (const [method = "", path = ""] of paths) {
    const answer = await ask(m, method, path, method === "GET" ? undefined : {}, null as unknown as PublicBucket);
    expect(answer.body.code, `${method} ${path}`).toBe("not_found");
  }
  expect(await sweepPublic(null)).toEqual({ swept: 0, more: false });
  expect(await comparePublic(null)).toEqual({ behind: 0, closed: 0, copies: 0 });
});
