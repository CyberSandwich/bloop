// Every writer of the library and the account, and what visitors can open right after it: read from the public bucket,
// with no sweep in between. The first case finds the writers in the source, so a new one has to be put here.
import { env } from "cloudflare:workers";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { atItem, atPage, decode, itemKey, pageKey } from "../../src/shared/public/manifest.ts";
import { skeleton } from "../../src/shared/public/names.ts";
import { dbOf } from "../../src/worker/auth/db.ts";
import { configFor } from "../../src/worker/config.ts";
import { type AccountPurgeDeps, purgeUser } from "../../src/worker/library/account-purge.ts";
import { LATE_WRITE_WINDOW_MS, purgeDueFiles } from "../../src/worker/library/purge.ts";
import { SERVABLE_WHERE } from "../../src/worker/library/store.ts";
import type { PublicBucket } from "../../src/worker/public/project.ts";
import { claimName } from "../../src/worker/public/store.ts";
import { uploadDepsFor } from "../../src/worker/uploads/deps.ts";
import { settleAndCheck } from "../../src/worker/uploads/pipeline.ts";
import * as uploads from "../../src/worker/uploads/store.ts";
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

type Kind = "file" | "link";
const row = (kind: Kind, userId: string, folderId: string | null = null) => {
  if (kind === "file") return libraryFile(userId, { folder_id: folderId }).then((f) => f.id);
  const id = crypto.randomUUID();
  const sql =
    "INSERT INTO library_link (id, user_id, url, name, folder_id, created_at, updated_at) VALUES (?1, ?2, 'https://example.org/a', ?1, ?3, 1, 1)";
  return d1(sql, id, userId, folderId).then(() => id);
};

/** A member whose page shows one file or link, open to visitors. */
async function shown(kind: Kind) {
  const m = await member();
  const at = await folder(m, "Shown");
  const source = await row(kind, m.id, at);
  const p = { m, at, kind, source, ...(await putOnPage(m.id, kind, source)) };
  expect(await visitor(p)).toEqual({ item: kind, line: kind === "file" ? "deck" : "link" });
  return p;
}
type Shown = Awaited<ReturnType<typeof shown>>;

const text = async (key: string) => (await bucket.get(key))?.text();
/** What a visitor gets at the item's address, and as its line on the page ("none": the page without it). */
async function visitor(p: { slug: string; name: string }) {
  const item = decode(atItem, await text(itemKey(p.slug)));
  const page = decode(atPage, await text(pageKey(p.name)));
  const line = page?.is === "page" ? page.sections.flatMap((s) => s.lines).find((l) => l.slug === p.slug) : undefined;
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
const ids = (p: Shown) => ({ [`${p.kind}s`]: [p.source] });
const trash = (p: Shown) => post(p, "/api/library/trash", ids(p));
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

it("a report from a public page is decided there, not by the routes for the library", async () => {
  const p = await shown("file");
  const id = crypto.randomUUID().replaceAll("-", "").slice(0, 22);
  const sql = `INSERT INTO report (id, created_at, channel, category, detail, file_id, public_item_id, public_user_id)
    VALUES (?1, 1, 'page', 'other', 'x', ?2, ?3, ?4)`;
  await d1(sql, id, p.source, p.id, p.m.id);
  const body = { action: "dismiss", reason: "a reason" };
  const res = await api(`/api/admin/reports/${id}/resolve`, { ...cookie((await admin()).sid), body });
  expect([res.status, res.body.code]).toEqual([409, "wrong_state"]);
});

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

/** An upload of the shown file's name whose bytes are in: the settle and the check are what is left of it. */
async function replaceByUpload(p: Shown) {
  const [id, fileId, now] = [crypto.randomUUID(), crypto.randomUUID(), Date.now()];
  const [old] = await d1("SELECT name FROM library_file WHERE id = ?1", p.source);
  const key = `u/${p.m.id}/${fileId}/v1/orig`;
  await env.LIBRARY.put(key, "not a deck");
  await d1(
    `INSERT INTO upload (id, owner_kind, user_id, file_id, bucket, r2_key, r2_upload_id, name, ext, bytes, part_bytes, parts,
       fingerprint, folder_id, created_at, expires_at, completing_at)
     VALUES (?1, 'library', ?2, ?3, 'LIBRARY', ?4, 'x', ?5, 'pptx', 10, 10, 1, ?1, ?6, 1, ?7, ?8)`,
    ...[id, p.m.id, fileId, key, old?.name, p.at, now + DAY, now],
  );
  if (!app.ok) throw new Error("config");
  const d = await uploadDepsFor(env, app.config);
  const upload = await uploads.get(dbOf(env.DB), id);
  if (!upload) throw new Error("no upload");
  const between: string[] = [];
  // What visitors have while the new file is still being checked: never the old one.
  const mp = {
    ...d.mp,
    get: async (...a: Parameters<typeof d.mp.get>) => {
      between.push((await visitor(p)).item);
      return d.mp.get(...a);
    },
  };
  await settleAndCheck({ ...d, mp }, upload, now, "replace");
  expect(between[0]).toBe("gone");
  return fileId;
}

/** The same name in the root, moved over the shown one. */
async function replaceByMove(p: Shown) {
  const next = await row(p.kind, p.m.id);
  const table = `library_${p.kind}`;
  await d1(`UPDATE ${table} SET name = (SELECT name FROM ${table} WHERE id = ?2) WHERE id = ?1`, next, p.source);
  await post(p, "/api/library/move", { [`${p.kind}s`]: [next], to: p.at, onClash: "replace" });
  return next;
}

/** What each writer leaves. `back`: the same address opens again by itself. */
const WRITERS: [name: string, kinds: Kind[], act: (p: Shown) => Promise<unknown>, want: object, back?: "back"][] = [
  ["Trash of many", ["file", "link"], trash, OFF],
  ["Trash of its folder", ["file", "link"], (p) => post(p, "/api/library/trash", { folders: [p.at] }), OFF],
  ["suspend", ["file", "link"], (p) => asAdmin(`/api/admin/members/${p.m.id}/suspend`), SHUT],
  [
    "unsuspend",
    ["file", "link"],
    async (p) => {
      await asAdmin(`/api/admin/members/${p.m.id}/suspend`);
      await asAdmin(`/api/admin/members/${p.m.id}/unsuspend`);
    },
    {},
    "back",
  ],
  ["disable", ["file"], (p) => report(p, "disable"), OFF],
  ["enable", ["file"], async (p) => asAdmin(`/api/admin/reports/${await report(p, "disable")}/enable`), {}, "back"],
  ["deletion asked", ["file", "link"], leave, SHUT],
  ["closed by an admin", ["file", "link"], (p) => asAdmin(`/api/admin/members/${p.m.id}/close`), SHUT],
  [
    "deletion canceled",
    ["file", "link"],
    async (p) => {
      await leave(p);
      expect((await api("/api/me/restore", { ...cookie(p.m.sid), body: {} })).status).toBe(200);
    },
    {},
    "back",
  ],
  ["Replace by a move", ["file"], replaceByMove, OFF],
];

describe("what visitors can open right after each writer", () => {
  it.each(WRITERS.flatMap(([name, kinds, act, want, back]) => kinds.map((kind) => ({ name, kind, act, want, back }))))(
    "$name: a $kind",
    async ({ kind, act, want, back }) => {
      const p = await shown(kind);
      await act(p);
      if (!back) {
        expect(await visitor(p)).toEqual(want);
        expect(await copies(p)).toBe(0);
        return;
      }
      // A file is copied anew after the answer.
      await vi.waitFor(async () => expect((await visitor(p)).item).toBe(kind), { timeout: 5000 });
      expect((await visitor(p)).line).not.toBe("none");
    },
  );

  it.each<Kind>(["file", "link"])("Restore gives nothing back to visitors, only Show Again: a %s", async (kind) => {
    const p = await shown(kind);
    await trash(p);
    await post(p, "/api/library/restore", ids(p));
    expect(await visitor(p)).toEqual(OFF);
    expect(await itemOf(p)).toMatchObject({ visibility: "me", visibility_was: "page" });
  });

  it("an uploaded Replace takes the old pages down before the new file is checked, and leaves it to its owner to show again", async () => {
    const p = await shown("file");
    const next = await replaceByUpload(p);
    expect(await itemOf(p)).toMatchObject({ visibility: "me", visibility_was: "page", file_id: next });
    expect(await visitor(p)).toEqual(OFF);
    expect(await copies(p)).toBe(0);
  });

  it.each<Kind>(["file", "link"])("a Replace moves the item to what replaced it, once: a %s", async (kind) => {
    const p = await shown(kind);
    const next = await replaceByMove(p);
    expect(await itemOf(p)).toMatchObject({ visibility: kind === "file" ? "me" : "page", [`${kind}_id`]: next });
    // What replaces it has an item of its own: that one stays, and the old one goes with its file.
    const [q, own] = [await shown(kind), await row(kind, p.m.id)];
    const table = `library_${kind}`;
    await d1(
      `UPDATE ${table} SET user_id = ?2, name = (SELECT name FROM ${table} WHERE id = ?3) WHERE id = ?1`,
      own,
      q.m.id,
      q.source,
    );
    const extra = `INSERT INTO public_item (id, user_id, slug, ${kind}_id, title, created_at) VALUES (?1, ?2, ?1, ?3, 't', 1)`;
    await d1(extra, crypto.randomUUID(), q.m.id, own);
    await post(q, "/api/library/move", { [`${kind}s`]: [own], to: q.at, onClash: "replace" });
    expect(await itemOf(q)).toMatchObject({ visibility: "me", [`${kind}_id`]: q.source });
    expect(await visitor(q)).toEqual(OFF);
  });

  it.each<Kind>(["file", "link"])("the purge ends the address for good, with its counts: a %s", async (kind) => {
    const p = await shown(kind);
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

  it.each<Kind>(["file", "link"])("an erased account leaves no row, and its name to nobody: a %s", async (kind) => {
    const p = await shown(kind);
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
  it.each<Kind>(["file", "link"])("nothing private is deleted while the public %s cannot be closed", async (kind) => {
    const p = await shown(kind);
    // The writer's rows are in, and the bucket did not take the change.
    await d1(`UPDATE library_${kind} SET trashed_at = 1, purge_after = 2 WHERE id = ?1`, p.source);
    await d1("UPDATE public_item SET visibility_was = visibility, visibility = 'me' WHERE id = ?1", p.id);
    await d1("UPDATE public_page SET rev = rev + 1 WHERE user_id = ?1", p.m.id);
    await purge(p, broken as unknown as typeof env);
    expect(await d1(`SELECT id FROM library_${kind} WHERE id = ?1`, p.source)).toHaveLength(1);
    expect(await itemOf(p)).toBeDefined();
    await purge(p);
    expect(await visitor(p)).toEqual(OFF);
    expect(await d1(`SELECT id FROM library_${kind} WHERE id = ?1`, p.source)).toEqual([]);
  });

  it("the account purge stops before the first private byte, and goes on once the public side is closed", async () => {
    const p = await shown("file");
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

/** The columns the serving rule reads, by table; a link's row has the same. */
const COLUMNS = [...SERVABLE_WHERE.matchAll(/\b([fu])\.(\w+)/g)].map(([, t, column]) => ({ t, column }));
const columns = (t: string) => COLUMNS.filter((c) => c.t === t).map((c) => c.column);

/** Every statement that writes one of them, or deletes the row, by file, and the case or the reason that covers it. */
const KNOWN: Record<string, string> = {
  "auth/sessions.ts app_user delete": "an account with no mail address has no page",
  "auth/sessions.ts app_user status": "deletion asked, deletion canceled, closed by an admin",
  "library/account-purge.ts app_user delete": "an erased account",
  "library/account-purge.ts app_user status": "an erased account",
  "library/add.ts library_file delete": "a copy that never became ready",
  "library/folders.ts library_file trashed_at": "Trash, Restore, Replace",
  "library/folders.ts library_link trashed_at": "Trash, Restore",
  "library/link-store.ts library_link trashed_at": "Trash, Restore, Replace",
  "library/purge.ts library_file delete": "the purge",
  "library/purge.ts library_file status": "the purge",
  "library/purge.ts library_link delete": "the purge",
  "library/restore-guard.ts app_user status":
    "erased before a restore, its page closed then; the purge closes it again",
  "library/store.ts library_file trashed_at": "Trash, Restore",
  "moderation/suspend.ts app_user suspended_at": "suspend",
  "public/decide.ts library_file disabled_at": "review.test.ts: decided there, and projected",
  "retention.ts app_user delete": "an account with no mail address has no page",
  "routes/admin-ops.ts app_user suspended_at": "unsuspend",
  "routes/admin-ops.ts library_file disabled_at": "disable, enable",
  "uploads/quota.ts library_file status": "an uploaded Replace",
};

type Glob = { glob: (path: string, options: object) => Record<string, string> };

it("no writer of what the serving rule reads is missing here", () => {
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
  const found = new Set<string>();
  for (const [path, source] of Object.entries(sources)) {
    const file = path.replace("../../src/worker/", "");
    for (const [, verb, table, rest] of source.matchAll(
      /\b(UPDATE|DELETE FROM)\s+(library_file|library_link|app_user)\b([^`"]*)/g,
    )) {
      if (verb === "DELETE FROM") found.add(`${file} ${table} delete`);
      const set = (rest ?? "").split(/\bWHERE\b/)[0] ?? "";
      for (const column of columns(table === "app_user" ? "u" : "f"))
        if (new RegExp(`\\b${column}\\s*=`).test(set)) found.add(`${file} ${table} ${column}`);
    }
  }
  expect([...found].sort()).toEqual(Object.keys(KNOWN).sort());
});
