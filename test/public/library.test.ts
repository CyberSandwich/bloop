// Every writer of the library and the account, and what visitors can open right after it: read from the public bucket,
// with no sweep in between.
import { env } from "cloudflare:workers";
import { beforeAll, describe, expect, it } from "vitest";
import { atItem, atPage, decode, itemKey, pageKey } from "../../src/shared/public/manifest.ts";
import { skeleton } from "../../src/shared/public/names.ts";
import { configFor } from "../../src/worker/config.ts";
import { type AccountPurgeDeps, purgeUser } from "../../src/worker/library/account-purge.ts";
import { LATE_WRITE_WINDOW_MS, purgeDueFiles } from "../../src/worker/library/purge.ts";
import { claimName } from "../../src/worker/public/claim.ts";
import type { PublicBucket } from "../../src/worker/public/project.ts";
import { admin, api, cookie, d1, member } from "../harness.ts";
import { asMember, folder, libraryFile } from "../library-live.ts";
import { openFiles, putOnPage, setup } from "../public-live.ts";

const DAY = 86_400_000;
const app = configFor(env);
if (!app.ok) throw new Error("config");
const PEPPER = app.config.secrets.codePepper;
const bucket = (env as unknown as { PUBLIC_PAGES: PublicBucket }).PUBLIC_PAGES;
beforeAll(openFiles);

/** The same bindings with a public bucket that takes no write. */
const broken = {
  ...env,
  PUBLIC_PAGES: {
    get: (key: string) => bucket.get(key),
    head: (key: string) => bucket.head(key),
    list: (o: { prefix: string }) => bucket.list(o),
    put: async () => Promise.reject(new Error("down")),
    delete: async () => Promise.reject(new Error("down")),
  },
};

/** A member whose page shows one file, open to visitors. */
async function shown() {
  const m = await member();
  // By its row: while public pages are off no route makes a folder of the page.
  const at = await folder(m, "Shown");
  await d1("UPDATE library_folder SET space = 'page' WHERE id = ?1", at);
  const source = (await libraryFile(m.id, { folder_id: at })).id;
  const p = { m, at, source, ...(await putOnPage(m.id, "file", source)) };
  expect(await visitor(p)).toEqual({ item: "file", line: "deck" });
  return p;
}
type Shown = Awaited<ReturnType<typeof shown>>;

const text = async (key: string) => (await bucket.get(key))?.text();
/** What a visitor gets at the item's address, and as its line on the page ("none": the page without it). */
async function visitor(p: { slug: string; name: string }) {
  const item = decode(atItem, await text(itemKey(p.slug)));
  const page = decode(atPage, await text(pageKey(p.name)));
  const line = page?.is === "page" ? page.items.find((i) => i.slug === p.slug) : undefined;
  return { item: item?.is ?? "nothing", line: page?.is === "page" ? (line?.kind ?? "none") : (page?.is ?? "nothing") };
}
const copies = async (p: Shown) => (await bucket.list({ prefix: `copy/${p.slug}/` })).objects.length;
const itemOf = async (p: Shown) =>
  (await d1("SELECT visibility, visibility_was, file_id, link_id FROM public_item WHERE id = ?1", p.id))[0];

const OFF = { item: "gone", line: "none" };
const SHUT = { item: "gone", line: "gone" };

const post = async (p: Shown, path: string, body: unknown) => {
  const res = await asMember(p.m, path, body);
  expect(res.status, JSON.stringify(res.body)).toBeLessThan(300);
};
const trash = (p: Shown) => post(p, "/api/library/trash", { files: [p.source] });
const asAdmin = async (path: string) => {
  const res = await api(path, { ...cookie((await admin()).sid), body: { reason: "a reason" } });
  expect(res.status, JSON.stringify(res.body)).toBe(200);
};
const report = async (p: Shown, action: "disable" | "dismiss") => {
  const id = `${crypto.randomUUID().replaceAll("-", "").slice(0, 22)}`;
  await d1(
    "INSERT INTO report (id, created_at, channel, category, detail, file_id) VALUES (?1, 1, 'site', 'other', 'x', ?2)",
    ...[id, p.source],
  );
  const body = { action, reason: "a reason" };
  const res = await api(`/api/admin/reports/${id}/resolve`, { ...cookie((await admin()).sid), body });
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  return id;
};

const noop = async () => {};
const deps = (now: number): AccountPurgeDeps => ({
  ...{ cancelConversion: noop, endScreens: noop, closeSessions: noop, eraseObject: noop, farewell: noop },
  exporting: async () => false,
  abortUploads: async () => false,
  now: () => now,
});
const budget = () => ({ rounds: 50 });
const purge = async (p: Shown, bindings: typeof env = env) => {
  for (const at of [Date.now() + 31 * DAY, Date.now() + 31 * DAY + LATE_WRITE_WINDOW_MS + 60_000])
    await purgeDueFiles(bindings, { userId: p.m.id, budget: budget() }, deps(at));
};
const leave = async (p: Shown) => {
  const res = await api("/api/me", { ...cookie(p.m.sid), body: {}, method: "DELETE" });
  expect(res.status, JSON.stringify(res.body)).toBe(200);
};
const erase = (p: Shown, bindings: typeof env = env) =>
  purgeUser(bindings, p.m.id, budget(), deps(Date.now() + 90 * DAY));

/** What each writer leaves. */
const WRITERS: [name: string, act: (p: Shown) => Promise<unknown>, want: object][] = [
  ["Trash of many", trash, OFF],
  ["suspend", (p) => asAdmin(`/api/admin/members/${p.m.id}/suspend`), SHUT],
  ["disable", (p) => report(p, "disable"), OFF],
  ["deletion asked", leave, SHUT],
];

describe("what visitors can open right after each writer", () => {
  it.each(WRITERS)("%s: a file", async (_name, act, want) => {
    const p = await shown();
    await act(p);
    expect(await visitor(p)).toEqual(want);
    expect(await copies(p)).toBe(0);
  });

  it("the purge ends the address for good, with its counts", async () => {
    const p = await shown();
    await d1("INSERT INTO public_open (of_id, day, opens) VALUES (?1, '2026-12-01', 3)", p.id);
    await trash(p);
    await purge(p);
    expect(await itemOf(p)).toBeUndefined();
    expect(await d1("SELECT removed_at IS NOT NULL AS done FROM public_gone WHERE slug = ?1", p.slug)).toEqual([
      { done: 1 },
    ]);
    expect(await d1("SELECT 1 FROM public_open WHERE of_id = ?1", p.id)).toEqual([]);
    expect(await visitor(p)).toEqual(OFF);
  });

  it("an erased account leaves no row, and its name to nobody", async () => {
    const p = await shown();
    await d1(
      "INSERT INTO public_open (of_id, day, opens) SELECT id, '2026-12-01', 3 FROM public_page WHERE user_id = ?1",
      p.m.id,
    );
    await leave(p);
    expect(await erase(p)).toBe("purged");
    expect(await visitor(p)).toEqual(SHUT);
    expect(await copies(p)).toBe(0);
    for (const table of ["public_page", "public_item", "public_section", "public_name"])
      expect(await d1(`SELECT 1 FROM ${table} WHERE user_id = ?1`, p.m.id), table).toEqual([]);
    expect(await d1("SELECT 1 FROM public_open WHERE of_id = ?1", p.id)).toEqual([]);
    expect(await d1("SELECT 1 FROM public_name WHERE name = ?1 OR skeleton = ?2", p.name, skeleton(p.name))).toEqual(
      [],
    );
    const other = await member();
    expect(await claimName(setup.db, other.id, p.name, Date.now(), PEPPER)).toBe("taken");
  });
});

describe("a step that fails half way", () => {
  it("neither purge takes the first private byte, and each goes on once the public side is closed", async () => {
    const due = await shown();
    // The writer's rows are in, and the bucket did not take the change.
    await d1("UPDATE library_file SET trashed_at = 1, purge_after = 2 WHERE id = ?1", due.source);
    await d1("UPDATE public_item SET visibility_was = visibility, visibility = 'me' WHERE id = ?1", due.id);
    await d1("UPDATE public_page SET rev = rev + 1 WHERE user_id = ?1", due.m.id);
    await purge(due, broken as unknown as typeof env);
    expect(await d1("SELECT id FROM library_file WHERE id = ?1", due.source)).toHaveLength(1);
    expect(await itemOf(due)).toBeDefined();
    await purge(due);
    expect(await visitor(due)).toEqual(OFF);
    expect(await d1("SELECT id FROM library_file WHERE id = ?1", due.source)).toEqual([]);

    const p = await shown();
    await d1("UPDATE app_user SET status = 'deleting', delete_after = 1 WHERE id = ?1", p.m.id);
    const kept = async () => (await env.LIBRARY.list({ prefix: `u/${p.m.id}/` })).objects.length;
    const before = await kept();
    expect(await erase(p, broken as unknown as typeof env)).toBe("more");
    expect(await kept()).toBe(before);
    // No bucket at all closes nothing either.
    const { PUBLIC_PAGES: _, ...none } = env as unknown as Record<string, unknown>;
    expect(await erase(p, none as unknown as typeof env)).toBe("more");
    expect(await kept()).toBe(before);
    expect(await erase(p)).toBe("purged");
    expect([await visitor(p), await copies(p)]).toEqual([SHUT, 0]);
  });
});

type Glob = { glob: (path: string, options: object) => Record<string, string> };

it("nobody but an admin's look may pass the serving rule", () => {
  const sources = (import.meta as unknown as Glob).glob("../../src/worker/**/*.ts", {
    query: "?raw",
    import: "default",
    eager: true,
  });
  // Who may see what is closed to everybody: an admin's look, and nobody else.
  const looks = Object.entries(sources).map(([path, s]) => [path.slice(17), s.match(/\bADMIN_LOOK\b/g)?.length ?? 0]);
  expect(looks.filter(([, n]) => n)).toEqual([
    ["library/bundle.ts", 2],
    ["library/store.ts", 4],
    ["public/review.ts", 3],
  ]);
});
