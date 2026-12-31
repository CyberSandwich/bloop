// The switch `public` at `owner`: pages for the admins' accounts alone, and nothing of anybody else open to visitors. The
// rows and what the bucket holds are written here by hand, so that this holds whatever fills a page.
import { env } from "cloudflare:workers";
import { beforeEach, expect, it } from "vitest";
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
import { configFor } from "../../src/worker/config.ts";
import { JOBS } from "../../src/worker/cron-jobs.ts";
import { newRef } from "../../src/worker/ids.ts";
import { missingFor, pagesMode, refusesOn, refusesOwner } from "../../src/worker/public/gate.ts";
import { type PublicSetup, project } from "../../src/worker/public/project.ts";
import { openSetup, pagesFor } from "../../src/worker/public/site.ts";
import { admin, api, cookie, d1, member } from "../harness.ts";
import { converted, ready } from "../library-live.ts";
import { newName, openPublic, setSetting } from "../public-live.ts";

const bucket = env.PUBLIC_PAGES as R2Bucket;
const vars = { CF_ANALYTICS_TOKEN: "t" };

beforeEach(async () => {
  for (const table of ["public_item", "public_name", "public_page"]) await d1(`DELETE FROM ${table}`);
  // `admin()` takes the account at the admin's address: the last test's gives it up, so each test has its own.
  await d1("UPDATE app_user SET email_norm = id WHERE email_norm = 'admin@example.test'");
  await d1("DELETE FROM setting WHERE key LIKE 'gate.%' OR key LIKE 'public%'");
  await setSetting("public", null);
  await bucket.delete(CONTROL_KEY);
});

const told = async () => {
  const control = decode(atControl, await (await bucket.get(CONTROL_KEY))?.text());
  return control && { state: control.state, files: control.files };
};
const open = async (slug: string) => decode(atItem, await (await bucket.get(itemKey(slug)))?.text())?.is === "link";
const press = async (sid: string, value: string, more: Record<string, string> = {}, key = "public") => {
  const ask = { method: "PUT", body: { value, reason: "a reason" }, ...cookie(sid), vars: { ...vars, ...more } };
  return (await api(`/api/admin/settings/${key}`, ask)).status;
};
const sweep = async () => {
  const config = configFor(env);
  if (!config.ok) throw new Error("config");
  const job = Object.values(JOBS)
    .flat()
    .find((j) => j.name === "public_sweep");
  await job?.run(env as never, config.config, 1);
};

/** A link of the account that visitors have now. */
async function shown(userId: string): Promise<string> {
  const [link, slug] = [crypto.randomUUID(), newRef()];
  const url = "https://example.org/a";
  await d1(
    "INSERT INTO library_link (id, user_id, url, name, created_at, updated_at, space) VALUES (?1, ?2, ?3, 'A site', 1, 1, 'page')",
    link,
    userId,
    url,
  );
  await d1(
    "INSERT INTO public_page (user_id, id, on_at, reviewed_at, rev, created_at) VALUES (?1, ?2, 1, 1, 1, 1)",
    userId,
    newRef(),
  );
  const name = newName();
  await d1("INSERT INTO public_name (skeleton, name, user_id, created_at) VALUES (?1, ?1, ?2, 1)", name, userId);
  await d1(
    `INSERT INTO public_item (id, user_id, slug, link_id, visibility, title, check_state, check_key, passed_id, live_at, created_at)
     VALUES (?1, ?2, ?3, ?4, 'link', 'A site', 'clear', ?4, ?4, 1, 1)`,
    newRef(),
    userId,
    slug,
    link,
  );
  const manifest = { is: "link" as const, slug, title: "A site", page: null, search: false, url };
  await bucket.put(itemKey(slug), encode(atItem, manifest));
  return slug;
}

it("at `owner` only an admin's account has a page to fill, with every kind, and one press ends it", async () => {
  const [m, a] = [await member(), await admin()];
  expect(await press(a.sid, "owner", { CF_ANALYTICS_TOKEN: "" })).toBe(409);
  expect([await press(a.sid, "owner"), await told()]).toEqual([200, { state: "on", files: true }]);
  expect((await pagesFor(env, a.id))?.kinds).toEqual(PUBLIC_KINDS);
  expect([await pagesFor(env, m.id), await pagesFor(env)]).toEqual([null, null]);
  // To the member, and to nobody, the page's own routes and space are not there.
  for (const who of [cookie(m.sid), {}]) expect((await api("/api/page", who)).status).toBe(404);
  const folder = { body: { name: "A folder", parentId: null, space: "page" } };
  expect((await api("/api/library/folders", { ...folder, ...cookie(m.sid) })).status).toBe(404);
  // A suspended account has none, its address in ADMIN_EMAILS or not.
  await d1("UPDATE app_user SET suspended_at = 1 WHERE id = ?1", a.id);
  expect(await pagesFor(env, a.id)).toBeNull();
  await d1("UPDATE app_user SET suspended_at = NULL WHERE id = ?1", a.id);

  expect([await press(a.sid, "off"), (await told())?.state]).toEqual([200, "off"]);
  expect([await openSetup(env), await pagesFor(env, a.id)]).toEqual([null, null]);
});

it("no other member's item is open to visitors once `owner` was pressed, nor after a run of the sweep", async () => {
  const [m, a] = [await member(), await admin()];
  const slug = await shown(m.id);
  await press(a.sid, "owner");
  expect((await told())?.state === "on" && (await open(slug))).toBe(false);
  // A page that comes back by another way, as from a restored copy.
  await setSetting("public", "owner");
  await bucket.put(CONTROL_KEY, encode(atControl, { state: "on", files: true }));
  await sweep();
  expect((await told())?.state === "on" && (await open(slug))).toBe(false);

  // A write that began while every member had a page opens nobody's either.
  const [first, other] = [await member(), await member()];
  const [seen, unseen] = [await shown(first.id), await shown(other.id)];
  // Nothing of this one was open yet, so nothing of it had to be closed.
  await d1("UPDATE public_item SET live_at = NULL WHERE user_id = ?1", other.id);
  await bucket.delete(itemKey(unseen));
  await openPublic();
  const late = (await openSetup(env)) as PublicSetup;
  let go = () => {};
  const pressed = new Promise<void>((done) => (go = done));
  let reach = () => {};
  const reached = new Promise<void>((done) => (reach = done));
  /** It has read its rows, and is held before its first write. */
  const held = {
    ...late,
    pages: {
      get: (key: string) => late.pages.get(key),
      put: async (...put: Parameters<PublicSetup["pages"]["put"]>) => {
        reach();
        await pressed;
        return late.pages.put(...put);
      },
    } as PublicSetup["pages"],
  };
  const run = project(held, other.id);
  await reached;
  expect([await press(a.sid, "owner"), await told()]).toEqual([200, { state: "on", files: true }]);
  go();
  await run;
  // An isolate that has not heard of the switch yet writes for a change of the member's own.
  await d1("UPDATE public_page SET rev = rev + 1 WHERE user_id = ?1", first.id);
  await project(late, first.id);
  expect([await open(seen), await open(unseen)]).toEqual([false, false]);
  for (const { name } of await d1("SELECT name FROM public_name WHERE user_id IN (?1, ?2)", first.id, other.id))
    expect(decode(atPage, await (await bucket.get(pageKey(name as string)))?.text())?.is).toBe("gone");
});

/** At `owner`: a file the admin put on a page of the admin's own, confirmed and looked at, so that visitors have it. */
async function fileLookedAt(a: Awaited<ReturnType<typeof admin>>) {
  const file = await ready({ ...a, email: "admin@example.test" }, { space: "page" });
  await converted(a.id, file);
  const page = async (method: string, path: string, body?: object) => {
    const answer = await api(`/api/page${path}`, { method, ...cookie(a.sid), ...(body && { body }) });
    expect(answer.status, `${method} ${path}`).toBe(200);
    return answer.body;
  };
  await page("PUT", "/name", { name: newName() });
  await page("PATCH", "", { title: "A title", on: true });
  await page("POST", "/confirm", { seen: (await page("GET", "")).seen });
  const [item] = await d1("SELECT slug FROM public_item WHERE file_id = ?1", file.id);
  const slug = item?.slug as string;
  /** What visitors have of it, and what its check has said. */
  const now = async () => {
    const [row] = await d1("SELECT check_state FROM public_item WHERE slug = ?1", slug);
    const at = decode(atItem, await (await bucket.get(itemKey(slug)))?.text());
    return [at?.is ?? "gone", row?.check_state];
  };
  // Nobody has looked yet, and the admin's list asks for it.
  await sweep();
  expect(await now()).toEqual(["gone", "waiting"]);
  const queue = await api("/api/admin/public", cookie(a.sid));
  expect(queue.body).toMatchObject({ waiting: [{ items: [{ state: "looking" }] }] });
  const [{ page: id, rev }] = queue.body.waiting as [{ page: string; rev: number }];
  const looked = await api(`/api/admin/public/pages/${id}/view`, cookie(a.sid));
  expect(looked.status).toBe(200);
  const approve = { ...cookie(a.sid), body: { action: "approve", rev, reason: "a reason" } };
  expect((await api(`/api/admin/public/pages/${id}`, approve)).status).toBe(200);
  await sweep();
  expect(await now()).toEqual(["file", "waiting"]);
  return { page, now };
}

it("at `owner` an admin's file is open after Confirm and a look alone, stored as waiting; at `on` it waits for its check", async () => {
  const a = await admin();
  await press(a.sid, "owner");
  const other = await shown((await member()).id);
  const { page, now } = await fileLookedAt(a);
  expect([await open(other), (await told())?.state]).toEqual([false, "on"]);

  await setSetting("public", "on");
  await sweep();
  expect(await now()).toEqual(["gone", "waiting"]);
  await openPublic();
  await sweep();
  expect(await now()).toEqual(["gone", "waiting"]);
  expect(await page("GET", "")).toMatchObject({ items: [{ state: "checking" }] });

  // Visitors are told that files are on only once every page is as `on` says: a page left behind keeps them shut.
  await bucket.delete(CONTROL_KEY);
  await d1("DELETE FROM setting WHERE key LIKE 'gate.%' OR key LIKE 'public%'");
  expect(await press(a.sid, "owner")).toBe(200);
  await sweep();
  expect(await now()).toEqual(["file", "waiting"]);
  for (const step of [...missingFor("links", {}, 0), ...missingFor("files", {}, 0)])
    await setSetting(step, "2020-01-01");
  expect([await press(a.sid, "on"), await told()]).toEqual([200, { state: "on" }]);
  const files = () => press(a.sid, "on", {}, "public_files");
  // No run gets to say that it is done with the page.
  await d1("CREATE TRIGGER held BEFORE UPDATE OF projected_rev ON public_page BEGIN SELECT RAISE(IGNORE); END");
  try {
    expect([(await files()) === 200, await told()]).toEqual([false, { state: "on" }]);
  } finally {
    await d1("DROP TRIGGER held");
  }
  expect([await files(), await told()]).toEqual([200, { state: "on", files: true }]);
  // Its address and title stay, and nothing of the file, while its check has not said.
  expect(await now()).toEqual(["updating", "waiting"]);
});

it("`owner` never counts as `on`:it asks for no step of a gate and gives none, and `on` stays off the app's own address", () => {
  const app = { PUBLIC_ORIGIN: "https://app.example", PUBLIC_PAGES_ORIGIN: "https://app.example" };
  const bound = { ...app, PUBLIC_PAGES: {}, CF_ANALYTICS_TOKEN: "t", PUBLIC_SITE: {} };
  expect([refusesOwner(bound), refusesOwner({ ...bound, PUBLIC_SITE: undefined })]).toEqual([[], ["PUBLIC_SITE"]]);
  expect(refusesOwner({ ...bound, SWITCH_PUBLIC: "off" })).toEqual(["SWITCH_PUBLIC"]);
  expect(refusesOwner({ ...bound, SWITCH_PUBLIC: "owner" })).toEqual([]);
  expect(refusesOn(bound, "public", {}, 0)).toContain("PUBLIC_PAGES_ORIGIN");
  expect(refusesOn(bound, "public_files", { public: "owner" }, 0)).toContain("public");
  expect(["on", "owner", "Owner"].map((value) => pagesMode(bound, { public: value }))).toEqual(["off", "owner", "off"]);
});
