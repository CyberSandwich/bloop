// The owner's routes of a public page, called as the router would. Every answer is held to the contract: its shape, or a
// refusal its entry declares. What Confirm and Undo All do with a draft is draft.test.ts's.
import { createExecutionContext, waitOnExecutionContext } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { beforeAll, expect, it } from "vitest";
import type { z } from "zod";
import { DAY_MS } from "../../public/js/shared/units.js";
import { ownerEntries, type PageView } from "../../src/shared/contract/page.ts";
import {
  atControl,
  atItem,
  atPage,
  CONTROL_KEY,
  decode,
  encode,
  itemKey,
  PUBLIC_KINDS,
  pageKey,
} from "../../src/shared/public/manifest.ts";
import { nameRefusal, skeleton } from "../../src/shared/public/names.ts";
import type { Env } from "../../src/worker/env.ts";
import { type PublicBucket, settle, setupOf } from "../../src/worker/public/project.ts";
import { sweepPublic } from "../../src/worker/public/sweep.ts";
import { publicRoutes } from "../../src/worker/routes/public.ts";
import { CAPS } from "../../src/worker/spend/caps.ts";
import { spendStub } from "../../src/worker/spend/guard.ts";
import { cookie, d1, member, request } from "../harness.ts";
import { libraryFile, type Who } from "../library-live.ts";
import { byHand, PAGES, putOnPage, setup } from "../public-live.ts";

const bucket = (env as unknown as { PUBLIC_PAGES: PublicBucket }).PUBLIC_PAGES;
// What the owner reads is what visitors get, and they get nothing before the public Worker is told that pages are on.
beforeAll(() => bucket.put(CONTROL_KEY, encode(atControl, { state: "on", files: true })));
const site = { kinds: PUBLIC_KINDS, origin: PAGES };
const down: PublicBucket = {
  ...bucket,
  get: (key) => bucket.get(key),
  put: () => Promise.reject(new Error("R2 is away")),
};
const away: PublicBucket = { ...down, get: () => Promise.reject(new Error("R2 is away")) };

/** One call as the member's browser makes it, with everything it left to run after the answer. */
async function ask(
  m: Who,
  method: string,
  path: string,
  body?: unknown,
  pages: PublicBucket = bucket,
  db = setup.db,
): Promise<{ status: number; body: Record<string, unknown> }> {
  const vars = { ...env, PUBLIC_PAGES: pages } as unknown as Env;
  const url = `http://localhost:8787${path}`;
  const routes = publicRoutes(async (e) => ({ ...(setupOf(e, site) as typeof setup), db }));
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
const confirm = async (m: Who, pages?: PublicBucket) =>
  ask(m, "POST", "/api/page/confirm", { seen: (await pageOf(m)).seen, violence: false }, pages);
const answerTo = async (m: Who, name: string) => (await ask(m, "PUT", "/api/page/name", { name })).body.answer;
const manifestAt = async (slug: string) => decode(atItem, await (await bucket.get(itemKey(slug)))?.text());
const at = async (slug: string) => (await manifestAt(slug))?.is ?? null;
const pageAt = async (name: string) => decode(atPage, await (await bucket.get(pageKey(name)))?.text());

async function link(m: Who, name = "A site"): Promise<string> {
  const id = `l-${crypto.randomUUID()}`;
  const row = "INSERT INTO library_link (id, user_id, url, name, created_at, updated_at) VALUES (?1, ?2, ?3, ?4, 1, 1)";
  await d1(row, id, m.id, "https://example.org/a", name);
  return id;
}

/** A page that is on and looked at, with one link that visitors can open. */
async function live(name: string) {
  const m = await member();
  expect(await answerTo(m, name)).toBe("yours");
  await ask(m, "PATCH", "/api/page", { title: "Ada Berg", on: true });
  // Break: the owner is told that their page is on, and a visitor finds none until a person has looked.
  expect(await pageOf(m)).toMatchObject({ on: true, reviewed: false });
  const source = await link(m);
  const made = await putOnPage(m.id, "link", source);
  expect(await pageOf(m)).toMatchObject({ on: true, reviewed: true, items: [{ source, state: "live" }] });
  return { ...made, m, source };
}

it("a new name under 5 is refused, and one held from before is still its member's and published", async () => {
  const [m, other] = [await member(), await member()];
  expect([await answerTo(other, "abcd"), await answerTo(other, "events")]).toEqual(["form", "reserved"]);
  // No call gives a short name any more: a claimed one is shortened in the table, as an earlier release left it.
  expect(await answerTo(m, "short-before")).toBe("yours");
  await d1("UPDATE public_name SET name = 'qzv', skeleton = 'qzv' WHERE user_id = ?1", m.id);
  expect([await answerTo(m, "qzv"), await answerTo(m, "qzvw")]).toEqual(["yours", "form"]);
  await ask(m, "PATCH", "/api/page", { title: "Ada Berg", on: true });
  await putOnPage(m.id, "link", await link(m));
  expect((await pageAt("qzv"))?.is).toBe("page");
  expect(nameRefusal("qzv")).toBe(null);
});

it("two claims of one name, spelled alike, at once or one after the other, give it one owner and for good", async () => {
  const [a, b] = [await member(), await member()];
  const claims = await Promise.all([answerTo(a, "ada-morn"), answerTo(b, "adamom")]);
  expect(claims.toSorted()).toEqual(["taken", "yours"]);
  const rows = await d1("SELECT user_id, name FROM public_name WHERE name IN ('ada-morn', 'adamom')");
  expect(rows).toHaveLength(1);
  const [winner, loser] = rows[0]?.user_id === a.id ? [a, b] : [b, a];
  const names = async () => [(await pageOf(winner)).name, (await pageOf(loser)).name];
  expect(await names()).toEqual([rows[0]?.name, null]);
  expect((await ask(loser, "GET", "/api/page/name?try=ad-amom")).body.answer).toBe("taken");
  expect([await answerTo(loser, "ad-amom"), await answerTo(winner, "another-one")]).toEqual(["taken", "taken"]);
  expect(await names()).toEqual([rows[0]?.name, null]);
});

it("Downloads turned off while a Confirm lands is what visitors have of the new file", async () => {
  const { m, name } = await live("downloads-out");
  await ask(m, "PATCH", "/api/page", { downloads: true });
  const file = (await libraryFile(m.id)).id;
  const db = setup.db;
  let read = false;
  /** The switch's request has read the page, and the file is confirmed before that request writes. */
  const overtaken: typeof db = {
    prepare: (sql) => {
      read ||= sql.includes("downloads = COALESCE");
      return db.prepare(sql);
    },
    batch: async (statements) => {
      if (read) {
        read = false;
        await putOnPage(m.id, "file", file);
      }
      return db.batch(statements);
    },
  };
  expect((await ask(m, "PATCH", "/api/page", { downloads: false }, bucket, overtaken)).body.downloads).toBe(false);
  await d1("UPDATE public_item SET text_state = 'none', passed_pdf = 1 WHERE file_id = ?1", file);
  await byHand(m.id);
  expect(await settle(setup, m.id)).toBe(true);
  const [item] = await d1("SELECT slug FROM public_item WHERE file_id = ?1", file);
  expect(await manifestAt(item?.slug as string)).toMatchObject({ is: "file", pdf: false });
  expect(await pageAt(name)).toMatchObject({ is: "page" });
});

it("a name that was put right forwards from the old one while the page is on, and tells nothing while it is off", async () => {
  const { m } = await live("first-one");
  const { db } = setup;
  await byHand(
    m.id,
    db.prepare("UPDATE public_name SET current = 0, until = ?2 WHERE user_id = ?1").bind(m.id, Date.now() + DAY_MS),
    db
      .prepare("INSERT INTO public_name (skeleton, name, user_id, current, created_at) VALUES (?1, ?2, ?3, 1, ?4)")
      .bind(skeleton("second-one"), "second-one", m.id, Date.now()),
  );
  expect(await settle(setup, m.id)).toBe(true);
  expect(await pageAt("first-one")).toMatchObject({ is: "moved", to: "second-one" });
  expect(await pageAt("second-one")).toMatchObject({ is: "page", items: [{ title: "A site" }] });
  await ask(m, "PATCH", "/api/page", { on: false });
  expect([(await pageAt("first-one"))?.is, (await pageAt("second-one"))?.is]).toEqual(["gone", "gone"]);
});

it("another member's page, picture, items and opens are never read or changed", async () => {
  const owner = await live("owner-one");
  const other = await live("other-one");
  const photo = await libraryFile(owner.m.id, { ext: "png", space: "picture" });
  const tables = ["public_page", "public_name", "public_section", "public_item", "public_gone"];
  tables.push("library_file", "library_link");
  const rows = () => Promise.all(tables.map((t) => d1(`SELECT * FROM ${t} WHERE user_id = ?1`, owner.m.id)));
  const before = await rows();

  expect((await ask(other.m, "PUT", "/api/page/picture", { file: photo.id })).body.code).toBe("file_not_found");
  expect((await ask(other.m, "PATCH", "/api/page", { title: "Mine", on: false })).status).toBe(200);
  expect((await confirm(other.m)).status).toBe(200);
  const undone = await ask(other.m, "POST", "/api/page/undo", { seen: (await pageOf(other.m)).seen });
  expect(undone.status).toBe(200);

  expect(await rows()).toEqual(before);
  expect((await pageOf(other.m)).items.map((i) => i.source)).toEqual([other.source]);
  const opens = (await ask(other.m, "GET", "/api/page/opens")).body.items as { source: string }[];
  expect(opens.map((i) => i.source)).toEqual([other.source]);
  expect(await at(owner.slug)).toBe("link");
});

it("what the bucket did not take reads as trying, never as private or as out, until it is done", async () => {
  const { m, source, slug } = await live("stuck-one");
  const stateNow = async () => (await pageOf(m)).items[0]?.state;
  // A read that failed says nothing of an open page: not that it is closed, nor that it is open.
  expect((await ask(m, "GET", "/api/page", undefined, away)).body).toMatchObject({
    ...{ on: true, visitors: "trying", items: [{ source, state: "trying" }] },
  });
  for (const pages of [away, down]) {
    const off = await ask(m, "PATCH", "/api/page", { on: false }, pages);
    const body = { on: false, visitors: "trying", items: [{ source, state: "trying" }] };
    expect(off).toMatchObject({ status: 200, body });
  }
  expect([await at(slug), await stateNow()]).toEqual(["link", "trying"]);
  expect([(await pageAt("stuck-one"))?.is, (await pageOf(m)).visitors]).toEqual(["page", "trying"]);
  await sweepPublic(setup);
  expect([await at(slug), await stateNow()]).toEqual(["gone", "private"]);
  expect([(await pageAt("stuck-one"))?.is, (await pageOf(m)).visitors]).toEqual(["gone", "private"]);
});

// Break: refuse nothing, or refuse what takes something off as well.
it("past the account's writes of the day a page changes only by what is taken off it", async () => {
  const { m } = await live("daily-one");
  const patch = async (body: object) => (await ask(m, "PATCH", "/api/page", body)).body;
  await patch({ about: "Words" });
  expect((await confirm(m)).status).toBe(200);
  await patch({ about: "" });
  const added = await link(m, "Two");
  await d1("UPDATE library_link SET space = 'page' WHERE id = ?1", added);
  await d1("UPDATE public_page SET draft_rev = draft_rev + 1 WHERE user_id = ?1", m.id);
  await spendStub(env as never).record("page_write_user", CAPS.page_write_user_day.default, m.id);
  // Confirm adds nothing, and what it takes away is taken all the same.
  expect((await confirm(m)).body.code).toBe("rate_limited");
  expect(await d1("SELECT id FROM public_item WHERE link_id = ?1", added)).toEqual([]);
  expect((await d1("SELECT about, draft_about FROM public_page WHERE user_id = ?1", m.id))[0]).toEqual({
    about: "",
    draft_about: null,
  });
  await d1("UPDATE library_link SET space = NULL WHERE id = ?1", added);
  expect((await confirm(m)).status).toBe(200);
  expect((await patch({ searchable: true })).code).toBe("rate_limited");
  expect((await patch({ downloads: true })).code).toBe("rate_limited");
  // Words wait for Confirm, so they write nothing yet.
  expect((await patch({ title: "New" })).title).toBe("New");
  expect((await patch({ on: false })).on).toBe(false);
  expect((await patch({ on: true })).code).toBe("rate_limited");
  expect((await patch({ on: false })).code).toBe("rate_limited");
});
