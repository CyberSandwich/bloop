// Reports about public pages and what an admin does about them, at the admin's routes. The projector and the owner's
// view are stood in for: what the bucket holds is project.test.ts's to prove. Made-up titles and bytes only.
import { createExecutionContext, waitOnExecutionContext } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { beforeEach, expect, it } from "vitest";
import { HIDE_REASONS, type ItemView } from "../../src/shared/contract/public.ts";
import {
  copyKey,
  type ItemManifest,
  type PageManifest,
  PUBLIC_KINDS,
  type PublicKind,
} from "../../src/shared/public/manifest.ts";
import { skeleton } from "../../src/shared/public/names.ts";
import { dbOf } from "../../src/worker/auth/db.ts";
import { clearDevMailbox, readDevMailbox } from "../../src/worker/auth/email.ts";
import { configFor } from "../../src/worker/config.ts";
import { outputKey, prefixOf } from "../../src/worker/convert/keys.ts";
import type { Env } from "../../src/worker/env.ts";
import { policyOf } from "../../src/worker/headers.ts";
import { sha256Hex } from "../../src/worker/ids.ts";
import { settleHolds } from "../../src/worker/library/hold.ts";
import { holdPending, purgeDueFiles } from "../../src/worker/library/purge.ts";
import { purgeDepsFor } from "../../src/worker/library/wiring.ts";
import { isEmailBlocked } from "../../src/worker/moderation/blocks.ts";
import { acknowledge, filedAs, hideReported, namedBy, type Publisher } from "../../src/worker/public/review.ts";
import { ITEM_FROM, isPublic } from "../../src/worker/public/rule.ts";
import { claimName, itemIn, newAddress, readRows, removeItem, showItems } from "../../src/worker/public/store.ts";
import { adminPublicRoutes } from "../../src/worker/routes/admin-public.ts";
import { admin, api, cookie, d1, member, request } from "../harness.ts";
import { libraryFile } from "../library-live.ts";
import { CLEAR } from "../public-live.ts";

// biome-ignore lint/suspicious/noExplicitAny: bodies are read by key across shapes
type J = Record<string, any>;
const bucket = (env as unknown as { PUBLIC_PAGES: R2Bucket }).PUBLIC_PAGES;
const app = env as unknown as Env;
const id = () => crypto.randomUUID().replaceAll("-", "").slice(0, 22);
const DAY = 86_400_000;

/** What the stand-in was asked, and whether its bucket takes writes. */
let kinds: readonly PublicKind[] = PUBLIC_KINDS;
let asked: { projected: string[]; closed: string[]; works: boolean };
beforeEach(async () => {
  asked = { projected: [], closed: [], works: true };
  clearDevMailbox();
  for (const table of ["report", "admin_action", "hold", "public_item", "public_name", "public_page"])
    await d1(`DELETE FROM ${table}`);
});

const rowsOf = (userId: string) =>
  d1("SELECT i.*, l.url FROM public_item i LEFT JOIN library_link l ON l.id = i.link_id WHERE i.user_id = ?", userId);
const publisher: Publisher = {
  project: async (_env, userId) => {
    asked.projected.push(userId);
    return asked.works;
  },
  closeName: async (_env, name) => {
    asked.closed.push(name);
    return asked.works;
  },
  views: async (_env, userId) =>
    (await rowsOf(userId)).map((r) => ({
      ...({ id: r.id, title: r.title, visibility: r.visibility, kind: r.link_id ? "link" : "deck" } as ItemView),
      state: r.hidden_at ? "hidden" : "live",
      address: `https://pages.example/i/${r.slug}`,
    })),
  drawn: async (_env, userId) => {
    const rows = await rowsOf(userId);
    const lines = rows.map((r) =>
      r.link_id
        ? { kind: "link", slug: r.slug, title: r.title, url: r.url }
        : { kind: "deck", slug: r.slug, title: r.title, copy: r.copy_key },
    );
    const items = rows.map((r) => ({
      ...{ is: "file", slug: r.slug, copy: r.copy_key, image: [] },
      packs: {
        "480": [[0, 5]],
        "1920": [
          [0, 5],
          [5, 6],
        ],
      }, // prettier-ignore
    }));
    return {
      page: { picture: null, sections: [{ title: null, lines }] } as unknown as PageManifest,
      items: items as unknown as ItemManifest[],
    };
  },
  render: (page, place) =>
    page.sections[0]?.lines.map((l) => `${l.title} ${place.picture(l.slug, "", "thumb.webp")}`).join("\n") ?? "",
  place: async () => ({ origin: "https://pages.example", style: "" }),
  kinds: async () => kinds,
  bucket: async () => bucket,
};

async function call(sid: string, path: string, body?: unknown, on: Env = app) {
  const url = `/api/admin/public${path}`;
  const req = request(url, { ...cookie(sid), ...(body ? { body } : {}) });
  for (const route of adminPublicRoutes(publisher)) {
    const match = route.pattern.exec(req.url);
    if (!match || !route.methods.includes(req.method)) continue;
    const ctx = createExecutionContext();
    const res = await route.handler(req, on, match, ctx);
    await waitOnExecutionContext(ctx);
    const text = await res.text();
    return {
      status: res.status,
      policy: policyOf(res, "api"),
      text,
      body: (text.startsWith("{") ? JSON.parse(text) : {}) as J,
    };
  }
  throw new Error(`no route for ${url}`);
}

/** A member's page `name` with one public file and one public link, looked at unless `fresh`. */
async function published(o: { fresh?: boolean } = {}) {
  const m = await member();
  const file = (await libraryFile(m.id)).id;
  const [page, link, fileItem, linkItem, copy] = [id(), id(), id(), id(), id()];
  const name = `ada-${id().slice(0, 8)}`.toLowerCase();
  await d1(
    "INSERT INTO public_page (user_id, id, title, on_at, reviewed_at, created_at) VALUES (?, ?, 'Ada', 1, ?, 1)",
    ...[m.id, page, o.fresh ? null : 1],
  );
  await d1("INSERT INTO public_name (skeleton, name, user_id, created_at) VALUES (?1, ?1, ?2, 1)", name, m.id);
  await d1(
    "INSERT INTO library_link (id, user_id, url, name, created_at, updated_at) VALUES (?, ?, 'https://a.example/x', 'L', 1, 1)",
    ...[link, m.id],
  );
  const item = `INSERT INTO public_item (id, user_id, slug, file_id, link_id, visibility, title, check_state, copy_key, passed_id, checked_at, live_at, created_at)
    VALUES (?1, ?2, ?3, ?4, ?5, 'page', ?6, 'clear', ?7, ${o.fresh ? "NULL, 1, NULL" : "?4, 1, 1"}, 1)`;
  const slugs = { file: id(), link: id() };
  await d1(item, fileItem, m.id, slugs.file, file, null, "Slides", copy);
  await d1(item, linkItem, m.id, slugs.link, null, link, "Site", null);
  await d1(`UPDATE public_item SET ${CLEAR} WHERE user_id = ?`, m.id);
  await bucket.put(copyKey(slugs.file, copy, "s/1920.pack"), "page1second");
  const open = async () =>
    (await d1(`SELECT i.title FROM ${ITEM_FROM} WHERE i.user_id = ? AND ${isPublic(PUBLIC_KINDS)}`, m.id))
      .map((r) => r.title)
      .sort();
  return { m, file, page, name, fileItem, linkItem, slugs, open };
}
type Published = Awaited<ReturnType<typeof published>>;
/** As the admin's list gives it now. */
const revOf = async (p: Published) => (await d1("SELECT rev FROM public_page WHERE id = ?", p.page))[0]?.rev as number;

/** A report as the form's route stores it, then what it does by itself. */
async function reported(what: { item?: string; page?: string }, category: string, email: string | null = null) {
  const named = await namedBy(app, what);
  if (!named) throw new Error("names nothing");
  const report = id();
  await d1(
    `INSERT INTO report (id, created_at, channel, category, detail, reporter_email, file_id, public_item_id, public_user_id)
     VALUES (?, ?, 'page', ?, ?, ?, ?, ?, ?)`,
    ...[report, Date.now(), category, `${named.about}\nwords`, email, named.fileId, named.itemId, named.userId],
  );
  return { report, ...(await hideReported(app, publisher, report, Date.now(), named.dead)) };
}
const logged = async () => (await d1("SELECT action FROM admin_action ORDER BY id")).map((r) => r.action);
const copies = async () => (await env.LIBRARY.list({ prefix: "h/" })).objects.length;

// Break: a link has no file, so no hold, and stays up; or a report by anyone fills the room for copies.
it("a child abuse report hides a link and a file at once, keeps the file from deletion and copies it only when an admin decides", async () => {
  const [p, { sid }, before] = [await published(), await admin(), await copies()];
  expect(await reported({ item: p.slugs.link }, "child_safety")).toMatchObject({ hidden: 1, projected: true });
  expect(await p.open()).toEqual(["Slides"]);
  const { report } = await reported({ item: p.slugs.file }, "child_safety");
  expect(await p.open()).toEqual([]);
  expect(asked.projected).toEqual([p.m.id, p.m.id]);
  const later = Date.now() + 100 * DAY;
  await settleHolds(env, later);
  expect(await holdPending(env, "file", p.file, later)).toBe(true);
  expect(await copies()).toBe(before);
  expect(await d1("SELECT sum(bytes) AS n FROM hold")).toEqual([{ n: 0 }]);
  const done = await call(sid, `/items/${p.fileItem}`, { action: "hide", reason: "looks unlawful", report });
  expect(done.body).toEqual({ projected: true });
  expect(await copies()).toBe(before + 1);
  expect(await d1("SELECT copied_at IS NOT NULL AS copied, bytes FROM hold")).toEqual([{ copied: 1, bytes: 5 }]);
  const [row] = await d1(
    "SELECT detail FROM report WHERE category = 'child_safety' AND public_item_id = ?",
    p.linkItem,
  );
  expect(row?.detail).toContain(`"Site" to https://a.example/x on the page ${p.name}`);
});

// Break: the report is closed and what it kept is neither copied nor let go.
it("ending the page on a child abuse report of it copies the files the report kept", async () => {
  const [p, { sid }, before] = [await published(), await admin(), await copies()];
  const { report } = await reported({ page: p.page }, "child_safety");
  expect([await p.open(), await copies()]).toEqual([[], before]);
  expect((await call(sid, `/pages/${p.page}`, { action: "off", reason: "x", report })).status).toBe(200);
  expect(await copies()).toBe(before + 1);
});

// Break: closing waits for the copy, or the owner can delete the file before there is one.
it("what an admin hides is closed at once when its copy fails; the file is held until the next run has made it", async () => {
  const [p, { sid }, before] = [await published(), await admin(), await copies()];
  const { report } = await reported({ item: p.slugs.file }, "scam");
  const no = () => Promise.reject(new Error("r2 down"));
  const down = { ...app, LIBRARY: { head: no, get: no, put: no } };
  const hide = { action: "hide", reason: "x", report };
  const done = await call(sid, `/items/${p.fileItem}`, hide, down as unknown as Env);
  expect([done.body, await p.open(), await copies()]).toEqual([{ projected: true, copying: true }, ["Site"], before]);
  await d1("UPDATE library_file SET status = 'trashed', purge_after = 1 WHERE id = ?", p.file);
  const deleted = async (at: number) => {
    await purgeDueFiles(env, { userId: p.m.id, budget: { rounds: 5 } }, { ...purgeDepsFor(env), now: () => at });
    return (await d1("SELECT status FROM library_file WHERE id = ?", p.file))[0]?.status === "purged";
  };
  const next = Date.now() + DAY / 24;
  expect(await deleted(next)).toBe(false);
  const missing = async () => ((await api<J>("/api/admin/reports", cookie(sid))).body.reports as J[])[0]?.copyMissing;
  expect(await missing()).toBe(true);
  expect((await call(sid, `/items/${p.fileItem}`, hide, down as unknown as Env)).body.copying).toBe(true);
  await settleHolds(env, next);
  expect([await copies(), await missing(), await deleted(next)]).toEqual([before + 1, false, true]);
});

it("an intimate image report hides at once; another reason waits for a person", async () => {
  const p = await published();
  await reported({ item: p.slugs.link }, "impersonation");
  expect(await p.open()).toEqual(["Site", "Slides"]);
  await reported({ item: p.slugs.link }, "intimate_image");
  expect(await p.open()).toEqual(["Slides"]);
});

// Break: ask for a look at a new link only after a takedown, or let what is up already wait too.
it("while a report that hides at once is open, a link the account shows anew waits for a look and the others stay", async () => {
  const p = await published();
  const now = Date.now();
  await d1(
    "INSERT INTO library_link (id, user_id, url, name, created_at, updated_at) VALUES ('other', ?, 'https://b.example/', 'Other', 1, 1)",
    p.m.id,
  );
  await d1(
    "INSERT INTO public_item (id, user_id, slug, link_id, visibility, title, created_at) VALUES ('other-item', ?, 'other-slug', 'other', 'page', 'Other', 1)",
    p.m.id,
  );
  await d1(
    `UPDATE public_item SET ${CLEAR}, checked_at = 1, live_at = 1 WHERE link_id IS NOT NULL AND user_id = ?`,
    p.m.id,
  );
  const [link] = await d1("SELECT link_id AS id FROM public_item WHERE id = ?", p.linkItem);
  const { report } = await reported({ item: p.slugs.link }, "child_safety");
  expect(await p.open()).toEqual(["Other", "Slides"]);

  const db = dbOf(env.DB);
  await removeItem(db, p.m.id, p.linkItem, now);
  const rows = await readRows(db, p.m.id, PUBLIC_KINDS);
  if (!rows) throw new Error("no page");
  const ask = { links: [link?.id as string], visibility: "page" as const, section: null };
  expect((await showItems(db, p.m.id, rows, ask, PUBLIC_KINDS, now)).ok).toBe(true);
  await d1(`UPDATE public_item SET ${CLEAR}, checked_at = ? WHERE link_id = ?`, now, link?.id);
  expect(await p.open()).toEqual(["Other", "Slides"]);
  // The report sent once more, as after an answer that was lost, lets nothing through either.
  await d1("UPDATE public_item SET live_at = ?1, checked_at = ?1 WHERE link_id = ?2", Date.now() + 1, link?.id);
  await hideReported(app, publisher, report, Date.now());
  expect(await p.open()).toEqual(["Other", "Slides"]);
  await d1("UPDATE report SET status = 'resolved' WHERE id = ?", report);
  expect(await p.open()).toEqual(["L", "Other", "Slides"]);
});

// Break: anyone can take an item down again and again with the same false report.
it("an item a person looked at and left up is not hidden by a further report alone, and its file is the owner's again", async () => {
  const [p, { sid }] = [await published(), await admin()];
  const { report } = await reported({ item: p.slugs.file }, "child_safety");
  const back = { action: "put_back", reason: "a chart", report, rev: await revOf(p) };
  expect((await call(sid, `/items/${p.fileItem}`, back)).status).toBe(200);
  expect(await p.open()).toEqual(["Site", "Slides"]);
  expect(await holdPending(env, "file", p.file, Date.now() + 1)).toBe(false);
  expect((await reported({ item: p.slugs.file }, "child_safety")).hidden).toBe(0);
  expect(await p.open()).toEqual(["Site", "Slides"]);
});

it("a report of a page hides what is on it and nothing a person left up; approving the page brings back only that", async () => {
  const [p, { sid }] = [await published(), await admin()];
  await d1("UPDATE public_item SET kept_at = 1 WHERE id = ?", p.fileItem);
  const { report } = await reported({ page: p.page }, "intimate_image");
  expect(await p.open()).toEqual(["Slides"]);
  const one = await call(sid, `/items/${p.linkItem}`, {
    action: "put_back",
    reason: "fine",
    report,
    rev: await revOf(p),
  });
  expect(one.status).toBe(404);
  expect(
    (await call(sid, `/pages/${p.page}`, { action: "approve", reason: "fine", report, rev: await revOf(p) })).status,
  ).toBe(200);
  expect(await p.open()).toEqual(["Site", "Slides"]);
  expect(await d1("SELECT status, resolution FROM report")).toEqual([{ status: "resolved", resolution: "kept" }]);
});

// Break: look for the item by its present address alone, or hide more than it.
it("a report of an address an item had before hides that item, by its link alone too, and nothing else", async () => {
  const [p, { sid }, db] = [await published(), await admin(), dbOf(env.DB)];
  const rows = async () => {
    const found = await readRows(db, p.m.id, PUBLIC_KINDS);
    if (!found) throw new Error("no page");
    return found;
  };
  await d1("UPDATE public_item SET visibility = 'link' WHERE id = ?1", p.linkItem);
  const item = itemIn(await rows(), p.linkItem);
  if (!item) throw new Error("no item");
  await newAddress(db, p.m.id, item, Date.now());
  await d1("UPDATE public_item SET live_at = 1 WHERE id = ?1", p.linkItem);
  expect(await p.open()).toEqual(["Site", "Slides"]);
  expect((await reported({ item: p.slugs.link }, "intimate_image")).hidden).toBe(1);
  expect(await p.open()).toEqual(["Slides"]);
  expect((await queue(sid)).reports[0].item).toMatchObject({ id: p.linkItem });

  // Removed and shown again it is another item, of the same file.
  await removeItem(db, p.m.id, p.fileItem, Date.now());
  expect((await reported({ item: p.slugs.file }, "intimate_image")).hidden).toBe(0);
  const ask = { files: [p.file], visibility: "page" as const, section: null, pdf: false };
  const done = await showItems(db, p.m.id, await rows(), ask, PUBLIC_KINDS, Date.now());
  if (!done.ok) throw new Error(done.error);
  expect((await namedBy(app, { item: p.slugs.file }))?.itemId).toBe(done.ids[0]);
});

it("a takedown tells the owner why and the reporter that it is done; an answer before that names no reason", async () => {
  const [p, { sid }] = [await published(), await admin()];
  const { report } = await reported({ item: p.slugs.link }, "scam", "r@example.test");
  const config = configFor(env);
  if (!config.ok) throw new Error("config");
  const sent: J[] = [];
  acknowledge(async (m) => sent.push(m) > 0, config.config, "r@example.test", "scam");
  expect(sent).toMatchObject([{ to: "r@example.test", subject: "Your Report Has Arrived" }]);
  const reason = "it asks for bank details";
  await call(sid, `/items/${p.linkItem}`, { action: "hide", reason, report });
  const [toOwner] = readDevMailbox(p.m.email);
  expect(toOwner?.text).toContain(`Why: ${reason}`);
  expect(toOwner?.text).toContain('"Site"');
  const [toReporter] = readDevMailbox("r@example.test");
  expect(toReporter?.text).toContain("What you reported was taken down.");
  expect(toReporter?.text).not.toMatch(/bank|Site|ada/);
});

// Break: the owner learns of a child abuse case, or the account goes on.
it("a confirmed child abuse finding ends publishing, suspends the account and blocks its address, and mails nobody", async () => {
  const [p, { sid }] = [await published(), await admin()];
  const { report } = await reported({ item: p.slugs.file }, "child_safety", "r@example.test");
  const act = () => call(sid, `/items/${p.fileItem}`, { action: "child_abuse", reason: "confirmed", report });
  expect((await act()).body).toEqual({ projected: true });
  expect(await d1("SELECT publishing FROM public_page")).toEqual([{ publishing: "off" }]);
  const [user] = await d1("SELECT suspended_at IS NOT NULL AS suspended FROM app_user WHERE id = ?", p.m.id);
  expect(user).toEqual({ suspended: 1 });
  expect(await d1("SELECT disabled_at IS NOT NULL AS off FROM library_file WHERE id = ?", p.file)).toEqual([
    { off: 1 },
  ]);
  const pepper = (env as unknown as { CODE_PEPPER: string }).CODE_PEPPER;
  expect(await isEmailBlocked(env.DB as never, pepper, p.m.email)).toBe(true);
  expect(await logged()).toEqual(["public.child_abuse", "member.suspend", "email.block"]);
  // A call that was cut off is made again, and does and logs nothing twice.
  expect((await act()).status).toBe(200);
  expect(await logged()).toHaveLength(3);
  expect([...readDevMailbox(p.m.email), ...readDevMailbox("r@example.test")]).toEqual([]);
});

it("the owner gets no mail about an item while a child abuse report on it is open", async () => {
  const [p, { sid }] = [await published(), await admin()];
  await reported({ item: p.slugs.link }, "child_safety");
  expect((await call(sid, `/items/${p.linkItem}`, { action: "hide", reason: "x" })).status).toBe(200);
  expect(readDevMailbox(p.m.email)).toEqual([]);
});

it("an admin's own account is never ended from a page", async () => {
  const [p, { id: adminId, sid }] = [await published(), await admin()];
  for (const table of ["public_item", "library_file", "library_link", "public_name"])
    await d1(`DELETE FROM ${table} WHERE user_id = ?`, p.m.id);
  await d1("UPDATE public_page SET user_id = ?", adminId);
  const ended = await call(sid, `/pages/${p.page}`, { action: "child_abuse", reason: "x" });
  expect([ended.status, await logged()]).toEqual([403, []]);
});

// Break: an admin's look opens a file no check has cleared, or goes unrecorded.
it("a look shows only what is checked, never what is reported as child abuse; it is one log row, and no picture opens without it", async () => {
  const [p, { sid }] = [await published({ fresh: true }), await admin()];
  const view = () => call(sid, `/pages/${p.page}/view`);
  const picture = (n: number) => call(sid, `/items/${p.fileItem}/p/${n}`);
  await d1("UPDATE public_item SET check_state = 'review'");
  expect((await view()).status).toBe(404);
  expect((await picture(1)).status).toBe(404);
  await d1(`UPDATE public_item SET ${CLEAR}`);
  expect([(await picture(1)).status, await logged()]).toEqual([404, []]);
  expect((await view()).text).toContain(`Slides http://localhost:8787/api/admin/public/items/${p.fileItem}/p/1`);
  expect([(await picture(1)).text, (await picture(2)).text, (await picture(3)).status]).toEqual([
    "page1",
    "second",
    404,
  ]);
  expect(await logged()).toEqual(["public.view"]);
  // Another admin's look opens nothing for this one.
  await d1("UPDATE admin_action SET admin_user_id = ?", p.m.id);
  expect((await picture(1)).status).toBe(404);
  await view();
  expect((await picture(1)).status).toBe(200);
  await d1("UPDATE admin_action SET at = at - 11 * 60000");
  expect((await picture(1)).status).toBe(404);
  await reported({ item: p.slugs.file }, "child_safety");
  await d1("UPDATE public_item SET hidden_at = NULL, kept_at = 1");
  expect((await view()).text).not.toContain("Slides");
  expect((await picture(1)).status).toBe(404);
  await reported({ page: p.page }, "child_safety");
  expect((await view()).status).toBe(404);
});

it("the first approval makes the page public and tells the owner its address, once; an unknown check of a file stays closed", async () => {
  const [p, { sid }] = [await published({ fresh: true }), await admin()];
  await d1("UPDATE public_item SET check_state = 'review'");
  expect((await call(sid, `/items/${p.fileItem}`, { action: "approve", reason: "ok", rev: 0 })).body.code).toBe(
    "wrong_state",
  );
  const approve = () => call(sid, `/pages/${p.page}`, { action: "approve", reason: "ok", rev: 0 });
  expect([(await approve()).status, (await approve()).status]).toEqual([200, 200]);
  expect(await p.open()).toEqual(["Site"]);
  expect(readDevMailbox(p.m.email).map((m) => m.subject)).toEqual(["Your Page Is Public"]);
  const reason = `ok (the link check had not answered: ${p.linkItem})`;
  expect(await d1("SELECT action, reason FROM admin_action")).toEqual([{ action: "public.approve", reason }]);
});

// Break: the log reads as if a check had stood behind the approval.
it("a link whose check has not answered is marked in the list, and approving it says so in the log", async () => {
  const [p, { sid }] = [await published(), await admin()];
  await d1("UPDATE public_item SET check_state = 'review' WHERE id = ?", p.linkItem);
  const marked = (await queue(sid)).waiting[0].items.map((i: J) => [i.title, i.url, i.unanswered]).sort();
  expect(marked).toEqual([
    ["Site", "https://a.example/x", true],
    ["Slides", null, false],
  ]);
  expect((await call(sid, `/items/${p.linkItem}`, { action: "approve", reason: "known site", rev: 0 })).status).toBe(
    200,
  );
  expect(await p.open()).toEqual(["Site", "Slides"]);
  const [row] = await d1("SELECT reason FROM admin_action");
  expect(row?.reason).toBe("known site (the link check had not answered)");
});

it("a decision that is refused lets go of nothing a report keeps", async () => {
  const [p, { sid }] = [await published(), await admin()];
  const { report } = await reported({ item: p.slugs.file }, "child_safety");
  await d1("UPDATE public_item SET check_state = 'refused' WHERE id = ?", p.fileItem);
  const back = await call(sid, `/items/${p.fileItem}`, {
    action: "put_back",
    reason: "x",
    report,
    rev: await revOf(p),
  });
  expect(back.body.code).toBe("wrong_state");
  expect(await holdPending(env, "file", p.file, Date.now() + 1)).toBe(true);
});

// Break: a report filed after the case was closed is forgotten, and the next decision writes to the owner.
it("a filed report keeps its item closed to a look and its owner without mail, also once it is answered", async () => {
  const [p, { sid }] = [await published(), await admin()];
  const { report } = await reported({ item: p.slugs.file }, "child_safety");
  await call(sid, `/items/${p.fileItem}`, { action: "hide", reason: "x", report });
  await d1("UPDATE report SET nca_ref = 'R-1' WHERE id = ?", report);
  const [filed] = (await api<J>("/api/admin/reports", cookie(sid))).body.reports as J[];
  expect(filed).toMatchObject({ id: report, finding: true });
  await call(sid, `/pages/${p.page}/view`);
  expect((await call(sid, `/items/${p.fileItem}/p/1`)).status).toBe(404);
  await call(sid, `/items/${p.fileItem}`, { action: "put_back", reason: "x", rev: await revOf(p) });
  await call(sid, `/items/${p.fileItem}`, { action: "hide", reason: "x" });
  expect(readDevMailbox(p.m.email)).toEqual([]);
});

it.each(["item", "page"])(
  "a finding on the %s made without a report closes it to a look, and its owner gets no mail",
  async (on) => {
    const [p, { sid }] = [await published(), await admin()];
    await call(sid, `/pages/${p.page}/view`);
    const path = on === "item" ? `/items/${p.fileItem}` : `/pages/${p.page}`;
    expect((await call(sid, path, { action: "child_abuse", reason: "x" })).status).toBe(200);
    expect((await call(sid, `/items/${p.fileItem}/p/1`)).status).toBe(404);
    for (const action of ["put_back", "hide"])
      await call(sid, `/items/${p.fileItem}`, { action, reason: "x", rev: await revOf(p) });
    expect(readDevMailbox(p.m.email)).toEqual([]);
  },
);

// Break: an account that was taken down for a breach puts up the next thing unseen, or loses what was up.
it("after a takedown what was up stays, anything new waits for a look and its owner hears of it, and a mistake undoes that", async () => {
  const [p, { sid }] = [await published(), await admin()];
  const act = async (path: string, action: string) => call(sid, path, { action, reason: "x", rev: await revOf(p) });
  await act(`/items/${p.linkItem}`, "hide");
  expect(await p.open()).toEqual(["Slides"]);
  expect((await queue(sid)).waiting).toEqual([]);
  const replaced = (await libraryFile(p.m.id)).id;
  await d1("UPDATE public_item SET file_id = ?, title = 'New' WHERE id = ?", replaced, p.fileItem);
  await d1(`UPDATE public_item SET ${CLEAR} WHERE id = ?`, p.fileItem);
  expect(await p.open()).toEqual([]);
  // A second takedown does not count what still waits as up.
  await act(`/pages/${p.page}`, "take_name");
  expect(await p.open()).toEqual([]);
  expect((await queue(sid)).waiting).toMatchObject([{ page: p.page }]);
  clearDevMailbox();
  await act(`/pages/${p.page}`, "approve");
  expect(await p.open()).toEqual(["New"]);
  expect(readDevMailbox(p.m.email).map((m) => m.text.includes(`/i/${p.slugs.file}`))).toEqual([true]);
  await d1("UPDATE public_item SET passed_id = NULL");
  expect(await p.open()).toEqual([]);
  expect((await act(`/items/${p.fileItem}`, "approve")).status).toBe(200);
  expect(await p.open()).toEqual(["New"]);
  expect(readDevMailbox(p.m.email)).toHaveLength(2);
});

it("a takedown that was a mistake asks for no look any more", async () => {
  const [p, { sid }] = [await published(), await admin()];
  const act = async (action: string, item = p.fileItem) =>
    call(sid, `/items/${item}`, { action, reason: "x", rev: await revOf(p) });
  await act("hide");
  // The link that was up needs no look for it.
  expect(await p.open()).toEqual(["Site"]);
  await act("put_back");
  for (const action of ["hide", "put_back"]) await act(action, p.linkItem);
  await d1("UPDATE public_item SET passed_id = NULL WHERE link_id IS NOT NULL");
  expect(await p.open()).toEqual(["Site", "Slides"]);
});

it("the list names a page that has been paused for more than 30 days, and no other", async () => {
  const [p, { sid }] = [await published(), await admin()];
  await call(sid, `/pages/${p.page}`, { action: "pause", reason: "x" });
  expect((await queue(sid)).paused).toEqual([]);
  await d1("UPDATE admin_action SET at = at - 31 * 86400000");
  expect((await queue(sid)).paused).toMatchObject([{ page: p.page, name: p.name }]);
  await call(sid, `/pages/${p.page}`, { action: "on", reason: "x", rev: await revOf(p) });
  expect((await queue(sid)).paused).toEqual([]);
});

// Break: an admin tells someone it is gone while visitors still have it.
it("a decision the bucket has not taken says so, and asked again it is neither logged nor mailed twice", async () => {
  const [p, { sid }] = [await published(), await admin()];
  const hide = () => call(sid, `/items/${p.linkItem}`, { action: "hide", reason: "x" });
  asked.works = false;
  expect((await hide()).body).toEqual({ projected: false });
  asked.works = true;
  expect((await hide()).body).toEqual({ projected: true });
  expect([await logged(), readDevMailbox(p.m.email).length]).toEqual([["public.hide"], 1]);
});

it("the page is paused, ended and allowed again, each logged; a report about someone else's page is not closed by it", async () => {
  const [p, other, { sid }] = [await published(), await published(), await admin()];
  const { report } = await reported({ page: other.page }, "impersonation");
  const act = async (action: string, more = {}) =>
    call(sid, `/pages/${p.page}`, { action, reason: "x", rev: await revOf(p), ...more });
  expect((await act("pause", { report })).status).toBe(404);
  for (const [action, shown] of [
    ["pause", 0],
    ["off", 0],
    ["on", 2],
  ] as const) {
    // prettier-ignore
    expect((await act(action)).status).toBe(200);
    expect(await p.open()).toHaveLength(shown);
  }
  expect(await logged()).toEqual(["public.pause", "public.off", "public.on"]);
  expect(await d1("SELECT status FROM report")).toEqual([{ status: "open" }]);
});

it("a taken name is closed, never given out again, and the page lives on at a neutral one", async () => {
  const [p, { sid }] = [await published(), await admin()];
  const take = () => call(sid, `/pages/${p.page}`, { action: "take_name", reason: "someone else's" });
  asked.works = false;
  expect((await take()).body).toEqual({ projected: false });
  asked.works = true;
  expect((await take()).body).toEqual({ projected: true });
  expect(asked.closed).toEqual([p.name, p.name]);
  const names = await d1("SELECT name, user_id, current FROM public_name ORDER BY current");
  expect(names).toEqual([
    { name: p.name, user_id: null, current: 0 },
    { name: expect.stringMatching(/^page-[a-z0-9]{8}$/), user_id: p.m.id, current: 1 },
  ]);
  expect([await logged(), await p.open()]).toEqual([["public.take_name"], ["Site", "Slides"]]);
  // It is a takedown: what comes after it waits for a look.
  await d1("UPDATE public_item SET passed_id = NULL");
  expect(await p.open()).toEqual([]);
});

const queue = async (sid: string) => (await call(sid, "")).body;
// Break: list only pages with an item that waits, or let the name in with no look.
it("a new name waits alone in the list; approved it is the page's, refused it is nobody's", async () => {
  const [p, { sid }, db] = [await published(), await admin(), dbOf(env.DB)];
  const names = async () =>
    Object.fromEntries(
      (await d1("SELECT name, user_id, current FROM public_name")).map((n) => [n.name, n.user_id && n.current]),
    );
  const claim = (name: string) => claimName(db, p.m.id, name, Date.now(), "pepper");
  const act = async (action: string, rev: number) =>
    (await call(sid, `/pages/${p.page}`, { action, reason: "x", rev })).status;
  const later = () => d1("UPDATE public_name SET created_at = 1 WHERE current = 1");

  expect(await claim("other-ada")).toBe("looking");
  const [row] = (await queue(sid)).waiting;
  expect(row).toMatchObject({ page: p.page, name: p.name, newName: "other-ada" });
  expect(await claim("third-ada")).toBe("looking");
  expect([await act("approve", row.rev), await act("refuse_name", row.rev)]).toEqual([409, 409]);
  expect(await act("approve", await revOf(p))).toBe(200);
  expect(await names()).toEqual({ [p.name]: 0, "third-ada": 1 });
  expect(readDevMailbox(p.m.email)[0]?.text).toContain("https://pages.example/third-ada");
  expect((await queue(sid)).waiting).toEqual([]);

  await later();
  expect(await claim("fourth-ada")).toBe("looking");
  expect(await act("refuse_name", await revOf(p))).toBe(200);
  expect(await names()).toEqual({ [p.name]: 0, "third-ada": 1, "fourth-ada": null });
  expect([await claim("fourth-ada"), asked.closed]).toEqual(["taken", ["fourth-ada"]]);
});

it("an address somebody wrote finds its page or its one item, whole and also as it was before, and nothing else", async () => {
  const [p, { sid }, db] = [await published(), await admin(), dbOf(env.DB)];
  const find = async (address: string) => {
    const { status, body } = await call(sid, `/find?address=${encodeURIComponent(address)}`);
    return status === 200 ? [body.page === p.page, body.items.length] : status;
  };
  await d1("UPDATE public_name SET skeleton = ?1 WHERE name = ?2", skeleton(p.name), p.name);
  const own = "https://pages.example";
  for (const whole of [p.name, ` ${p.name.toUpperCase()} `, `${own}/${p.name}`, `localhost:8787/${p.name}?x=1#y`])
    expect(await find(whole), whole).toEqual([true, 2]);
  expect(await find(`${own}/i/${p.slugs.file}`)).toEqual([true, 1]);
  // Part of a name, a name nobody has, another site's page of the same name, and no address at all.
  for (const not of [
    p.name.slice(0, -1),
    "nobody-here",
    `https://other.example/${p.name}`,
    own,
    `${own}/i/${id()}`,
    "%",
  ])
    expect(await find(not), not).toBe(404);
  expect(await find(" ")).toBe(400);

  const row = itemIn(await readRows(db, p.m.id, PUBLIC_KINDS), p.fileItem);
  await newAddress(db, p.m.id, row as NonNullable<typeof row>, Date.now());
  expect(await find(`${own}/i/${p.slugs.file}`)).toEqual([true, 1]);
  await d1("UPDATE public_item SET visibility = 'me' WHERE id = ?1", p.fileItem);
  expect([await find(`${own}/i/${p.slugs.file}`), await find(p.name)]).toEqual([404, [true, 1]]);

  // The name was taken: it leads to the page that lives on without it.
  expect((await call(sid, `/pages/${p.page}`, { action: "take_name", reason: "x" })).status).toBe(200);
  expect(await find(p.name)).toEqual([true, 1]);
});

it("the list gives what is due first, with the address as text and what was taken down before, also of a deleted item", async () => {
  const [p, fresh, { sid }] = [await published(), await published({ fresh: true }), await admin()];
  const act = async (one: Published, item: string, action: string) =>
    call(sid, `/items/${item}`, { action, reason: "x", rev: await revOf(one) }).then((r) =>
      expect(r.status, one.name).toBe(200),
    );
  await act(p, p.fileItem, "hide");
  await act(p, p.fileItem, "put_back");
  expect((await reported({ item: p.slugs.link }, "intimate_image")).hidden).toBe(1);
  await reported({ item: p.slugs.file }, "copyright");
  await reported({ page: p.page }, "child_safety");
  const before = await queue(sid);
  expect(before.reports.map((r: J) => [r.category, r.dueAt - r.at, r.earlier])).toEqual([
    ["child_safety", 0, 0],
    ["copyright", DAY, 0],
    ["intimate_image", 2 * DAY, 0],
  ]);
  expect(before.reports[2].item).toMatchObject({ title: "Site", url: "https://a.example/x" });
  expect(before.waiting).toMatchObject([{ page: fresh.page, name: fresh.name }]);
  expect(before.waiting[0].items).toHaveLength(2);
  // Links open first: the same list with no file format to ask for.
  kinds = ["link"];
  expect((await queue(sid)).waiting).toHaveLength(1);
  kinds = PUBLIC_KINDS;
  await act(p, p.fileItem, "hide");
  await d1("DELETE FROM public_item WHERE id = ?", p.fileItem);
  expect((await queue(sid)).reports[0].earlier).toBe(1);
});

// Break: only an account's first file is seen, and what it adds later goes out unseen.
it("on an approved page a second new file waits for a look of its own, and a new link does not", async () => {
  const [p, { sid }] = [await published(), await admin()];
  const second = (await libraryFile(p.m.id)).id;
  const [item, link] = [id(), id()];
  await d1(
    "INSERT INTO library_link (id, user_id, url, name, created_at, updated_at) VALUES (?, ?, 'https://b.example/', 'L', 1, 1)",
    ...[link, p.m.id],
  );
  const add = `INSERT INTO public_item (id, user_id, slug, file_id, link_id, visibility, title, check_state, copy_key, created_at)
    VALUES (?, ?, ?, ?, ?, 'page', ?, 'clear', ?, 1)`;
  await d1(add, item, p.m.id, id(), second, null, "Second", id());
  await d1(add, id(), p.m.id, id(), null, link, "Other site", null);
  await d1(`UPDATE public_item SET ${CLEAR} WHERE user_id = ?`, p.m.id);
  expect(await p.open()).toEqual(["Other site", "Site", "Slides"]);
  expect((await queue(sid)).waiting).toMatchObject([{ page: p.page }]);
  expect((await call(sid, `/items/${item}`, { action: "approve", reason: "ok", rev: 0 })).status).toBe(200);
  expect(await p.open()).toEqual(["Other site", "Second", "Site", "Slides"]);
});

// Break: what the owner adds or replaces between an admin's look and the Approve goes out unseen.
it("an approval holds for the page as the list had it: once that has changed nothing is let out, logged or mailed", async () => {
  const [p, { sid }] = [await published({ fresh: true }), await admin()];
  const [listed] = (await queue(sid)).waiting;
  const swap = async () => {
    await d1("UPDATE public_item SET file_id = ? WHERE id = ?", (await libraryFile(p.m.id)).id, p.fileItem);
    await d1(`UPDATE public_item SET ${CLEAR} WHERE id = ?`, p.fileItem);
    await d1("UPDATE public_page SET rev = rev + 1 WHERE id = ?", p.page);
  };
  await swap();
  const paths = [`/pages/${p.page}`, `/items/${p.fileItem}`];
  for (const path of paths)
    for (const rev of [listed.rev, undefined])
      expect((await call(sid, path, { action: "approve", reason: "ok", rev })).body.code, path).toBe("wrong_state");
  expect([await p.open(), await logged(), readDevMailbox(p.m.email)]).toEqual([[], [], []]);
  const [again] = (await queue(sid)).waiting;
  const approve = () => call(sid, `/pages/${p.page}`, { action: "approve", reason: "ok", rev: again.rev });
  expect([(await approve()).status, await p.open()]).toEqual([200, ["Site", "Slides"]]);
  // Sent twice it is one decision.
  expect((await approve()).status).toBe(200);
  expect((await call(sid, `/pages/${p.page}`, { action: "approve", reason: "ok" })).status).toBe(409);
  // The same on a page that is approved, also while nothing on it waits for a look yet.
  await swap();
  expect([(await approve()).status, await p.open()]).toEqual([409, ["Site"]]);
  await d1("UPDATE public_item SET check_state = 'waiting' WHERE id = ?", p.fileItem);
  expect((await approve()).status).toBe(409);
});

// Break: what opens holds for a page the admin did not see, or what closes waits for one they did.
it("what opens is about the page as the list had it, for an item and for a whole page, and what closes works on any", async () => {
  const [p, { sid }] = [await published(), await admin()];
  const swap = async () => {
    await d1("UPDATE public_item SET file_id = ? WHERE id = ?", (await libraryFile(p.m.id)).id, p.fileItem);
    await d1(`UPDATE public_item SET ${CLEAR} WHERE id = ?`, p.fileItem);
    await d1("UPDATE public_page SET rev = rev + 1 WHERE id = ?", p.page);
  };
  // Words that are out, with a PDF that waits or is out too: what is named goes, and the pictures stay.
  for (const [rev, pdf] of [
    [(await revOf(p)) - 1, null],
    [undefined, 1],
  ] as const) {
    const hash = await lets(p, { words: "a", pdf: true });
    await d1("UPDATE public_item SET passed_text = ?, passed_pdf = ? WHERE id = ?", hash, pdf, p.fileItem);
    expect(
      (await call(sid, `/items/${p.fileItem}`, { action: "refuse_words", reason: "x", rev, leave: "both" })).status,
    ).toBe(200);
    expect([await marks(p), await p.open()]).toEqual([
      [`no:${hash}`, 0],
      ["Site", "Slides"],
    ]);
  }
  const { report } = await reported({ page: p.page }, "intimate_image");
  const before = await revOf(p);
  await swap();
  const on = async (rev?: number) =>
    (await call(sid, `/pages/${p.page}`, { action: "on", reason: "x", report, rev })).status;
  expect([await on(before), await on(), await p.open()]).toEqual([409, 409, []]);
  expect(await d1("SELECT status FROM report")).toEqual([{ status: "open" }]);
  expect([await on(await revOf(p)), await p.open()]).toEqual([200, ["Site"]]);
  await d1("UPDATE public_item SET passed_id = file_id WHERE id = ?", p.fileItem);
  // Also by a report that has been answered since.
  const hide = { action: "hide", reason: "x", rev: before };
  const { report: other } = await reported({ item: p.slugs.file }, "scam");
  await d1("UPDATE report SET status = 'resolved', resolution = 'kept' WHERE id = ?", other);
  expect((await call(sid, `/items/${p.fileItem}`, { ...hide, report: other })).status).toBe(200);
  const listed = await revOf(p);
  await swap();
  const back = async (rev?: number) =>
    (await call(sid, `/items/${p.fileItem}`, { action: "put_back", reason: "x", rev })).status;
  // Put back is what the admin's list had, as an approval is.
  expect([await back(listed), await back()]).toEqual([409, 409]);
  const [row] = await d1("SELECT hidden_at IS NOT NULL AS hidden, kept_at FROM public_item WHERE id = ?", p.fileItem);
  expect(row).toEqual({ hidden: 1, kept_at: null });
  expect(await back(await revOf(p))).toBe(200);
  expect(await p.open()).toEqual(["Site"]);
  expect((await call(sid, `/pages/${p.page}`, { ...hide, action: "off", report: other })).status).toBe(200);
  expect(await p.open()).toEqual([]);
});

/** A conversion of the file with two pages, as the library holds it: made-up bytes. */
async function prepared(p: Published) {
  const prefix = `u/${p.m.id}/${p.file}/v1/`;
  const slides = JSON.stringify({
    pages: [],
    offsets: {
      "1920": [
        [0, 5],
        [5, 6],
      ],
    },
  }); // prettier-ignore
  const files = { "slides.json": slides, "s/1920.pack": "page1second", "doc.pdf": "a pdf" };
  const [row] = await d1("SELECT r2_key FROM library_file WHERE id = ?", p.file);
  expect(row?.r2_key).toBe(`${prefix}orig`);
  const outputs = {
    ...{ v: 1, total: 2, rendered: 2, packs: {} },
    groups: { slides: true, pdf: true, notes: false, media: false, image: false },
    files: Object.entries(files).map(([path, body]) => ({ path, size: body.length, sha256: "a".repeat(64) })),
  };
  await d1(
    `INSERT INTO derived (file_id, version, owner_kind, status, pages, has_notes, has_motion, fonts_missing, outputs, bytes, attempts, run_id, created_at, updated_at)
     VALUES (?, 1, 'library', 'done', 2, 0, 0, '[]', ?, 1, 0, 'seeded', 1, 1)`,
    ...[p.file, JSON.stringify(outputs)],
  );
  for (const [path, body] of Object.entries(files))
    await env.LIBRARY.put(outputKey(prefixOf(`${prefix}orig`), path), body);
  await d1("UPDATE public_item SET check_key = ? WHERE id = ?", `${p.file}.1`, p.fileItem);
}

// Break: a harmless file is stuck for good, or a real match opens by the same way.
it("a file stopped by a doubtful match can be looked at and put back, both logged; one stopped by a full match cannot", async () => {
  const [p, { sid }] = [await published(), await admin()];
  await prepared(p);
  const stop = (why: string) =>
    d1(
      "UPDATE public_item SET check_state = 'refused', check_key = NULL, copy_key = NULL, hidden_why = ? WHERE id = ?",
      why,
      p.fileItem,
    );
  const picture = (n: number) => call(sid, `/items/${p.fileItem}/p/${n}`);
  const back = async (rev?: number) =>
    call(sid, `/items/${p.fileItem}`, { action: "put_back", reason: "a blank slide", rev: rev ?? (await revOf(p)) });
  for (const why of ["hash_abuse", "hash_intimate"]) {
    await stop(why);
    expect([(await picture(1)).status, (await back()).status, (await queue(sid)).stopped], why).toEqual([404, 409, []]);
  }
  await stop("hash_low");
  expect((await queue(sid)).stopped).toMatchObject([{ page: p.page, by: "match", item: { id: p.fileItem } }]);
  expect([(await picture(1)).text, (await picture(2)).text, (await picture(3)).status]).toEqual([
    "page1",
    "second",
    404,
  ]);
  expect(await logged()).toEqual(["public.view"]);
  // The page changed since the list was read.
  expect((await back((await revOf(p)) - 1)).status).toBe(409);
  expect((await back()).status).toBe(200);
  expect(await logged()).toEqual(["public.view", "public.put_back"]);
  const [row] = await d1(
    "SELECT check_state, check_key, passed_id, kept_at > 0 AS kept, hidden_why FROM public_item WHERE id = ?",
    p.fileItem,
  );
  expect(await d1("SELECT value FROM setting WHERE key = ?", `public_put_back:${p.fileItem}`)).toEqual([
    { value: p.file },
  ]);
  // The person's word is about the weak match: the file still waits for the providers.
  expect(row).toEqual({ check_state: "waiting", check_key: null, passed_id: p.file, kept: 1, hidden_why: null });
  expect(await p.open()).not.toContain("Slides");
  // Until they have answered the list says what it waits for; a file that took its place was not put back.
  const why = async () => (await queue(sid)).stopped.map((w: { by: string }) => w.by);
  expect(await why()).toEqual(["waits"]);
  await d1("UPDATE setting SET value = 'another' WHERE key = ?", `public_put_back:${p.fileItem}`);
  expect(await why()).toEqual([]);
  await d1("UPDATE public_item SET hidden_why = 'hash_slow' WHERE id = ?", p.fileItem);
  expect(await why()).toEqual(["slow"]);
  // Clear, with the mail to its owner still to go.
  await d1("UPDATE setting SET value = ? WHERE key = ?", p.file, `public_put_back:${p.fileItem}`);
  await d1(`UPDATE public_item SET ${CLEAR}, hidden_why = NULL WHERE id = ?`, p.fileItem);
  expect(await why()).toEqual([]);
  // Reported as child abuse it is nobody's to look at.
  await stop("hash_low");
  await reported({ item: p.slugs.file }, "child_safety");
  expect([(await picture(1)).status, (await queue(sid)).stopped]).toEqual([404, []]);
});

// Break: an admin puts a listed link back over the list's word.
it("a listed link is only checked again: it stays closed, and nothing puts it back meanwhile", async () => {
  const [p, { sid }] = [await published(), await admin()];
  const act = async (action: string, more = {}) =>
    call(sid, `/items/${p.linkItem}`, { action, reason: "x", rev: await revOf(p), ...more });
  expect((await act("check_again")).status).toBe(409);
  await d1(
    "UPDATE public_item SET check_state = 'refused', check_key = link_id, hidden_at = 1, hidden_why = 'link_listed' WHERE id = ?",
    p.linkItem,
  );
  expect((await queue(sid)).stopped).toMatchObject([{ by: "link", item: { url: "https://a.example/x" } }]);
  expect((await act("put_back")).status).toBe(409);
  const { report } = await reported({ item: p.slugs.link }, "scam");
  expect((await act("check_again", { report })).status).toBe(409);
  expect([(await act("check_again")).status, (await act("check_again")).status]).toEqual([200, 200]);
  expect([(await act("put_back")).status, await p.open()]).toEqual([409, ["Slides"]]);
  const [row] = await d1("SELECT check_state, check_key, hidden_why FROM public_item WHERE id = ?", p.linkItem);
  expect(row).toEqual({ check_state: "waiting", check_key: null, hidden_why: "link_listed" });
  expect([await logged(), readDevMailbox(p.m.email)]).toEqual([["public.check_again"], []]);
});

it("a report of something not safe for children waits a day for a person, and the owner reads the offered reason", async () => {
  const [p, { sid }] = [await published(), await admin()];
  const { report, hidden } = await reported({ item: p.slugs.link }, "harmful_to_children");
  const [listed] = (await queue(sid)).reports;
  expect([hidden, listed.dueAt - listed.at]).toEqual([0, DAY]);
  await call(sid, `/items/${p.linkItem}`, { action: "hide", reason: HIDE_REASONS.harmful_to_children, report });
  expect(readDevMailbox(p.m.email)[0]?.text).toContain(`Why: ${HIDE_REASONS.harmful_to_children}`);
});

it("an intimate image of someone under 18 is filed as child abuse, and no other report is", () => {
  const filed = [filedAs("intimate_image", true), filedAs("intimate_image", false), filedAs("scam", true)];
  expect(filed).toEqual(["child_safety", "intimate_image", "scam"]);
});

// Break: an appeal is right, and no list leads the admin to what was hidden.
it("what a person took down is listed newest first with day and reason, until it is put back or a report hides it", async () => {
  const [p, { sid }] = [await published(), await admin()];
  const act = async (path: string, action: string, reason: string) =>
    call(sid, path, { action, reason, rev: await revOf(p) });
  const taken = async (after = "") => (await call(sid, `/taken${after}`)).body;
  await act(`/items/${p.fileItem}`, "hide", "first");
  await act(`/items/${p.linkItem}`, "hide", "second");
  await act(`/pages/${p.page}`, "off", "third");
  const rows = (await taken()).taken;
  expect(rows.map((r: J) => [r.what, r.reason, r.item?.id ?? null, r.closed])).toEqual([
    ["page", "third", null, false],
    ["item", "second", p.linkItem, false],
    ["item", "first", p.fileItem, false],
  ]);
  expect(rows[1]).toMatchObject({ page: p.page, name: p.name, item: { url: "https://a.example/x" } });
  expect(Date.now() - rows[1].at).toBeLessThan(DAY);
  await act(`/pages/${p.page}`, "on", "x");
  await act(`/items/${p.fileItem}`, "put_back", "x");
  await d1("UPDATE public_item SET kept_at = NULL");
  await reported({ item: p.slugs.file }, "intimate_image");
  expect((await taken()).taken.map((r: J) => r.reason)).toEqual(["second"]);
  // A child abuse case is there, and marked as closed.
  await act(`/items/${p.linkItem}`, "child_abuse", "found");
  const found = (await taken()).taken.map((r: J) => [r.what, r.reason, r.closed]).sort();
  expect(found).toEqual([
    ["item", "found", true],
    ["page", "found", true],
  ]);
  expect((await taken("?after=x")).code).toBe("bad_request");
});

it("a page the check turned off is listed without a reason once its report is closed, and can be turned on from there", async () => {
  const [p, { sid }] = [await published(), await admin()];
  const taken = async () => (await call(sid, "/taken")).body.taken;
  const { report } = await reported({ item: p.slugs.file }, "intimate_image");
  await d1("UPDATE report SET channel = 'hash'");
  await d1("UPDATE public_page SET publishing = 'off'");
  await d1(
    "UPDATE public_item SET check_state = 'refused', hidden_why = 'hash_intimate', checked_at = 5 WHERE id = ?",
    p.fileItem,
  );
  expect(await taken()).toEqual([]);
  await call(sid, `/items/${p.fileItem}`, { action: "hide", reason: "a match", report });
  expect((await taken()).map((r: J) => [r.what, r.reason, r.at === 5, r.closed])).toEqual([
    ["item", "a match", false, false],
    ["page", null, true, false],
  ]);
  expect((await call(sid, `/pages/${p.page}`, { action: "on", reason: "x", rev: await revOf(p) })).status).toBe(200);
  expect((await taken()).map((r: J) => r.what)).toEqual(["item"]);
});

const LETS_OUT = { item: "put_back", page: "on" } as const;
// Break: one slip lets out what was found to be child abuse, or a mistaken finding can be undone only in the database.
it.each(["item", "page"] as const)(
  "a confirmed finding on the %s stands until a call names its report as a mistake, which is logged as that",
  async (on) => {
    const [p, other, { sid }] = [await published(), await published(), await admin()];
    await prepared(p);
    await lets(p, { words: "a", pdf: true });
    const path = on === "item" ? `/items/${p.fileItem}` : `/pages/${p.page}`;
    const act = async (action: string, more = {}, at = path) =>
      call(sid, at, { action, reason: "x", rev: await revOf(p), ...more });
    const none = await reported({ item: other.slugs.file }, "child_safety");
    // Found at a look: the finding makes the report it stands on, once.
    await act("child_abuse");
    await act("child_abuse");
    const reports = await d1("SELECT id, status, resolution FROM report WHERE channel = 'admin'");
    expect(reports).toMatchObject([{ status: "resolved", resolution: "child_abuse" }]);
    const reverses = reports[0]?.id as string;
    // Break: the list of reports names nothing to undo, or takes a finding on one item for one on the page.
    const listed = async (one: string) =>
      ((await api<J>("/api/admin/reports", cookie(sid))).body.reports as J[]).find((r) => r.id === one);
    const item = on === "item" ? p.fileItem : null;
    expect(await listed(reverses)).toMatchObject({ page: p.page, item, rev: await revOf(p), finding: true });
    // Only a report of it: nothing is found yet.
    expect(await listed(none.report)).toMatchObject({ finding: false });
    const back = LETS_OUT[on];
    for (const more of [{}, { reverses: none.report }, { reverses, report: none.report }])
      expect((await act(back, more)).status, JSON.stringify(more)).toBeGreaterThanOrEqual(404);
    expect((await act(on === "item" ? "hide" : "pause", { reverses })).status).toBe(409);
    // Nor by the other way round.
    expect((await act("on", {}, `/pages/${p.page}`)).status).toBe(409);
    expect((await act(back, { reverses })).status).toBe(200);
    const [row] = await d1("SELECT action, report_id FROM admin_action ORDER BY id DESC LIMIT 1");
    expect(row).toEqual({ action: "public.reverse_finding", report_id: reverses });
    expect(await listed(reverses)).toMatchObject({ finding: false });
    // Undone, it is as if never found: the next decision is an ordinary one. The account is still suspended.
    await act("on", {}, `/pages/${p.page}`);
    const [state] = await d1("SELECT publishing, taken_at FROM public_page WHERE id = ?", p.page);
    expect(state).toEqual({ publishing: "on", taken_at: null });
    const [user] = await d1("SELECT suspended_at IS NOT NULL AS suspended FROM app_user WHERE id = ?", p.m.id);
    expect(user).toEqual({ suspended: 1 });
    // Found again from an old list, by the same report, it stands on one of its own.
    await act("child_abuse", { report: reverses });
    await act("child_abuse", { report: reverses });
    expect((await act(back)).status).toBe(409);
    const [own, ...more] = (await d1("SELECT id FROM report WHERE channel = 'admin'")).filter((r) => r.id !== reverses);
    expect([await listed(own?.id as string), more]).toMatchObject([{ finding: true }, []]);
    // Break: the pages of what was once found are shown again. The record and its hashes are enough.
    await call(sid, `/pages/${p.page}/view`);
    for (const what of ["p/1", "words", "pdf"])
      expect((await call(sid, `/items/${p.fileItem}/${what}`)).status, what).toBe(404);
  },
);

it("an undoing names a finding that stands on that very thing, beside no other report, and no item goes back past its page's finding", async () => {
  const [p, { sid }] = [await published(), await admin()];
  const back = async (more = {}) =>
    call(sid, `/items/${p.fileItem}`, { action: "put_back", reason: "x", rev: await revOf(p), ...more });
  await call(sid, `/items/${p.fileItem}`, { action: "hide", reason: "x" });
  const { report } = await reported({ item: p.slugs.file }, "scam");
  // Nothing was found: this is an ordinary put back, and must not be logged as an undoing.
  expect((await back({ reverses: report })).status).toBe(409);
  await call(sid, `/items/${p.fileItem}`, { action: "child_abuse", reason: "x" });
  const [found] = await d1("SELECT id FROM report WHERE channel = 'admin'");
  expect((await back({ reverses: found?.id, report })).status).toBe(409);
  await call(sid, `/pages/${p.page}`, { action: "child_abuse", reason: "x" });
  expect((await back({ reverses: found?.id })).status).toBe(409);
  const [ofPage] = await d1("SELECT id FROM report WHERE channel = 'admin' AND public_item_id IS NULL");
  expect((await back({ reverses: ofPage?.id })).status).toBe(409);
  expect(await logged()).not.toContain("public.reverse_finding");
});

it("the list of what was taken down comes 50 at a time and leaves none out", async () => {
  const [p, { id: adminId, sid }] = [await published(), await admin()];
  const statements = Array.from({ length: 51 }, (_, n) => {
    const item = id();
    return [
      env.DB.prepare(
        "INSERT INTO public_item (id, user_id, slug, link_id, title, hidden_at, hidden_why, created_at) VALUES (?1, ?2, ?1, ?1, 'T', 1, 'admin', 1)",
      ).bind(item, p.m.id),
      env.DB.prepare(
        "INSERT INTO admin_action (at, admin_user_id, action, target_kind, target_id, reason) VALUES (1, ?, 'public.hide', 'public_item', ?, ?)",
      ).bind(adminId, `${p.m.id}/${item}`, `r${n}`),
    ];
  });
  await env.DB.batch(statements.flat());
  const first = (await call(sid, "/taken")).body;
  const rest = (await call(sid, `/taken?after=${first.next}`)).body;
  expect([first.taken.length, rest.next]).toEqual([50, null]);
  const all = [...first.taken, ...rest.taken].map((r: J) => r.reason);
  expect(all.sort()).toEqual(statements.map((_, n) => `r${n}`).sort());
});

// ---- The words and the PDF ----------------------------------------------------------------------------------------------
/** The file has made-up words, or none, and the owner lets out what `o` says; `agreed` false: they have not read them yet. */
async function lets(p: Published, o: { words?: string; pdf?: boolean; agreed?: boolean }) {
  const body = o.words === undefined ? null : JSON.stringify({ v: 1, pages: [{ n: 1, text: o.words, cut: false }] });
  const hash = body && (await sha256Hex(body));
  if (body) await env.LIBRARY.put(`u/${p.m.id}/${p.file}/v1/c/text.json`, body);
  await d1(
    "UPDATE public_item SET text = 1, text_state = ?, text_hash = ?, text_agreed = ?, pdf = ? WHERE id = ?",
    ...[hash ? "made" : "none", hash, o.agreed === false ? null : hash, o.pdf ? 1 : 0, p.fileItem],
  );
  return hash;
}
const marks = async (p: Published) => {
  const [row] = await d1("SELECT passed_text AS text, passed_pdf AS pdf FROM public_item WHERE id = ?", p.fileItem);
  return [row?.text, row?.pdf];
};
const extrasOf = (rows: J[], p: Published) => {
  const item = rows.flatMap((r) => r.items ?? [r.item]).find((i) => i?.id === p.fileItem);
  return item && [item.words, item.pdf];
};

// Break: words or a PDF go out unseen, are nowhere to look at, or their pictures close meanwhile.
it("words and a PDF the owner lets out later wait alone: they are opened in a look, logged, and a page's Approve lets them out", async () => {
  const [p, { sid }] = [await published(), await admin()];
  await prepared(p);
  const open = async (what: string) => call(sid, `/items/${p.fileItem}/${what}`);
  expect([(await open("words")).status, (await open("pdf")).status, (await queue(sid)).waiting]).toEqual([
    404,
    404,
    [],
  ]);
  const hash = await lets(p, { words: "Under a box", pdf: true });
  expect(extrasOf((await queue(sid)).waiting, p)).toEqual(["waiting", "waiting"]);
  expect(await p.open()).toEqual(["Site", "Slides"]);
  expect((await open("words")).body).toEqual({ hash, pages: [{ n: 1, text: "Under a box", cut: false }] });
  expect(await open("pdf")).toMatchObject({ text: "a pdf", policy: "file-pdf" });
  expect(await d1("SELECT action, reason FROM admin_action ORDER BY id")).toEqual([
    { action: "public.view", reason: "the words" },
    { action: "public.view", reason: "the pdf" },
  ]);
  const approve = async (rev: number) => call(sid, `/pages/${p.page}`, { action: "approve", reason: "fine", rev });
  const rev = await revOf(p);
  expect((await approve(rev - 1)).status).toBe(409);
  expect((await approve(rev)).status).toBe(200);
  expect([await marks(p), (await queue(sid)).waiting]).toEqual([[hash, 1], []]);
  // Its page was public all along, so there is nothing to tell.
  expect(readDevMailbox(p.m.email)).toEqual([]);
  // Other words are not these.
  await lets(p, { words: "Newer", pdf: true });
  expect(extrasOf((await queue(sid)).waiting, p)).toEqual(["waiting", "waiting"]);
});

it.each([
  ["words that wait", { words: "a" }, null, null, "the text", (h: string) => [`no:${h}`, null], ["refused", null]],
  ["both", { words: "a", pdf: true }, null, null, "the text", (h: string) => [`no:${h}`, null], ["refused", "refused"]],
  ["a PDF with no words", { pdf: true }, null, null, "the PDF", () => [null, 0], [null, "refused"]],
  ["a PDF after its words", { words: "a", pdf: true }, "h", null, "the PDF", (h: string) => [h, 0], ["out", "refused"]],
  ["words that are out", { words: "a" }, "h", null, "the text", (h: string) => [`no:${h}`, null], ["refused", null]],
  ["a PDF that is out", { pdf: true }, null, 1, "the PDF", () => [null, 0], [null, "refused"]],
  ["both, out", { words: "a", pdf: true }, "h", 1, "the text", (h: string) => [`no:${h}`, 1], ["refused", "refused"]],
] as const)(
  "leaving out %s keeps the pictures, tells the owner why, is listed, and only the item's Approve takes it back",
  async (_, of, text, pdf, said, left, listed) => {
    const [p, { sid }] = [await published(), await admin()];
    const hash = await lets(p, of);
    await d1(
      "UPDATE public_item SET kept_at = 1, passed_text = ?, passed_pdf = ? WHERE id = ?",
      text && hash,
      pdf,
      p.fileItem,
    );
    const leave = said === "the PDF" ? "pdf" : "words";
    const act = async (action: string, rev: number, path = `/items/${p.fileItem}`) =>
      (
        await call(sid, path, {
          action,
          reason: "slide 4 names a student",
          rev,
          ...(action === "refuse_words" && { leave }),
        })
      ).status;
    const rev = await revOf(p);
    expect(await act("refuse_words", rev)).toBe(200);
    // Asked twice it is done, takes nothing more, and is not mailed again.
    expect(await act("refuse_words", rev)).toBe(200);
    expect(await marks(p)).toEqual(left(hash ?? ""));
    expect(await p.open()).toEqual(["Site", "Slides"]);
    expect(asked.projected).toContain(p.m.id);
    const mails = readDevMailbox(p.m.email);
    expect(mails.length).toBe(1);
    expect(mails[0]?.text).toContain(`Visitors don't get ${said} of "Slides"`);
    expect(mails[0]?.text).toContain("Why: slide 4 names a student");
    const taken = async () => (await call(sid, "/taken")).body.taken as J[];
    expect([(await queue(sid)).waiting, extrasOf(await taken(), p)]).toEqual([[], listed]);
    expect(await taken()).toMatchObject([{ what: "words", reason: "slide 4 names a student", closed: false }]);
    // The page's own Approve is about what waits.
    await act("approve", await revOf(p), `/pages/${p.page}`);
    expect(await marks(p)).toEqual(left(hash ?? ""));
    expect(await act("approve", await revOf(p))).toBe(200);
    expect(await marks(p)).toEqual([hash, "pdf" in of ? 1 : null]);
    expect(await taken()).toEqual([]);
  },
);

// Break: the first look lets out words nobody was shown, or lets out again what it has just left out.
it("the first look at a file is about its words too, but never about words its owner has not let out", async () => {
  const [p, { sid }] = [await published({ fresh: true }), await admin()];
  const approve = async (path: string) => call(sid, path, { action: "approve", reason: "x", rev: await revOf(p) });
  await lets(p, { words: "a", agreed: false });
  expect(extrasOf((await queue(sid)).waiting, p)).toEqual([null, null]);
  expect((await call(sid, `/items/${p.fileItem}/words`)).status).toBe(404);
  await approve(`/pages/${p.page}`);
  expect([await marks(p), await p.open()]).toEqual([
    [null, null],
    ["Site", "Slides"],
  ]);
  const again = await published({ fresh: true });
  const hash = await lets(again, { words: "a" });
  await call(sid, `/items/${again.fileItem}`, { action: "refuse_words", reason: "x", leave: "words" });
  await call(sid, `/items/${again.fileItem}`, { action: "approve", reason: "x", rev: await revOf(again) });
  expect(await marks(again)).toEqual([`no:${hash}`, null]);
  const whole = await published({ fresh: true });
  const other = await lets(whole, { words: "a", pdf: true });
  await call(sid, `/pages/${whole.page}`, { action: "approve", reason: "x", rev: await revOf(whole) });
  expect(await marks(whole)).toEqual([other, 1]);
});

// Break: a retry's answer stands in for a decision, a PDF left out goes along with new words, or one item is listed twice.
it("an item's Approve lets out what waits and not what was left out before, and hidden it is listed as that alone", async () => {
  const [p, { sid }] = [await published(), await admin()];
  const hash = await lets(p, { words: "Newer", pdf: true });
  await d1("UPDATE public_item SET kept_at = 1, passed_text = 'no:older', passed_pdf = 0 WHERE id = ?", p.fileItem);
  const act = async (action: string) =>
    (await call(sid, `/items/${p.fileItem}`, { action, reason: "x", rev: await revOf(p), leave: "both" })).status;
  await d1("UPDATE public_item SET check_state = 'waiting' WHERE id = ?", p.fileItem);
  expect(await act("refuse_words")).toBe(409);
  await d1(`UPDATE public_item SET ${CLEAR} WHERE id = ?`, p.fileItem);
  expect([await act("approve"), await marks(p)]).toEqual([200, [hash, 0]]);
  expect([await act("refuse_words"), await act("hide")]).toEqual([200, 200]);
  expect((await call(sid, "/taken")).body.taken.map((r: J) => r.what)).toEqual(["item"]);
});

// Break: a file whose new version is still being checked counts as looked at, because its words waited.
it("words wait for no look of their own while the file has no clear check or no copy", async () => {
  const [p, { sid }] = [await published(), await admin()];
  await lets(p, { words: "a" });
  for (const lacks of ["check_state = 'waiting'", "copy_key = NULL"]) {
    await d1(`UPDATE public_item SET ${CLEAR}, copy_key = 'c', passed_id = NULL, ${lacks} WHERE id = ?`, p.fileItem);
    expect((await queue(sid)).waiting, lacks).toEqual([]);
    await call(sid, `/pages/${p.page}`, { action: "approve", reason: "x", rev: await revOf(p) });
    const [row] = await d1("SELECT passed_id, passed_text FROM public_item WHERE id = ?", p.fileItem);
    expect(row, lacks).toEqual({ passed_id: null, passed_text: null });
  }
});

it("a report is answered by leaving the words out; in a child abuse case nothing is opened and no one is mailed", async () => {
  const [p, { sid }] = [await published(), await admin()];
  await prepared(p);
  const hash = await lets(p, { words: "a", pdf: true });
  const refuseWords = async (more = {}) =>
    call(sid, `/items/${p.fileItem}`, { action: "refuse_words", reason: "x", leave: "words", ...more });
  const ofLink = await reported({ item: p.slugs.link }, "scam");
  expect((await refuseWords({ report: ofLink.report })).status).toBe(404);
  expect((await refuseWords({ reverses: ofLink.report })).status).toBe(409);
  const { report } = await reported({ item: p.slugs.file }, "private_information", "r@example.test");
  expect((await refuseWords({ report })).status).toBe(200);
  const [row] = await d1("SELECT status, resolution FROM report WHERE id = ?", report);
  expect(row).toEqual({ status: "resolved", resolution: "hidden" });
  expect([await marks(p), readDevMailbox("r@example.test").length]).toEqual([[`no:${hash}`, null], 1]);
  clearDevMailbox();
  // Hidden by a report, it is that report that is answered first.
  await d1("UPDATE public_item SET passed_text = NULL");
  await reported({ item: p.slugs.file }, "child_safety");
  expect((await refuseWords()).status).toBe(409);
  for (const what of ["words", "pdf"]) expect((await call(sid, `/items/${p.fileItem}/${what}`)).status).toBe(404);
  // Of the whole page, a link and all: the item itself is not hidden then once a person had left it up.
  await d1("UPDATE public_item SET hidden_at = NULL, hidden_why = NULL");
  expect((await refuseWords()).status).toBe(200);
  expect(readDevMailbox(p.m.email)).toEqual([]);
  expect((await call(sid, "/taken")).body.taken).toMatchObject([{ what: "words", closed: true }]);
});

// Break: an appeal has to be answered blind; or what is closed opens unlogged, unchecked, or to a visitor.
it.each([
  [
    "what an admin took down",
    (p: Published, sid: string) => call(sid, `/items/${p.fileItem}`, { action: "hide", reason: "x" }),
  ],
  ["what a report hid", (p: Published) => reported({ item: p.slugs.file }, "intimate_image")],
  [
    "what a suspended account showed",
    (p: Published) => d1("UPDATE app_user SET suspended_at = 1 WHERE id = ?", p.m.id),
  ],
])("%s is looked at from the library's own pages, logged, as this version was checked", async (_, close) => {
  const [p, { sid }] = [await published(), await admin()];
  await prepared(p);
  await lets(p, { words: "a", pdf: true });
  const open = async (what: string) => (await call(sid, `/items/${p.fileItem}/${what}`)).text;
  await close(p, sid);
  await d1("DELETE FROM admin_action WHERE action != 'public.hide'");
  // As the projector leaves it.
  await d1("UPDATE public_item SET copy_key = NULL");
  expect(await open("words")).toContain('"text":"a"');
  expect([await open("p/1"), await open("p/2"), await open("pdf")]).toEqual(["page1", "second", "a pdf"]);
  const views = await d1("SELECT reason FROM admin_action WHERE action = 'public.view' ORDER BY id");
  expect(views.map((r) => r.reason)).toEqual(["the words", "its pages, closed to visitors", "the pdf"]);
  expect(await p.open()).not.toContain("Slides");
  const shut = async (sql: string) => {
    await d1(sql, p.file);
    for (const what of ["p/1", "words", "pdf"]) expect(await open(what), `${sql} ${what}`).toContain("not_found");
  };
  await shut("UPDATE public_item SET check_state = 'waiting' WHERE file_id = ?");
  // Another version than the one that was checked.
  await shut("UPDATE public_item SET check_state = 'clear', check_key = 'older' WHERE file_id = ?");
});

// Break: a look asks for pages that are not there, or leaves out the last ones.
it("an item says how many pictures a look has: a file's pages, one for an image, none while nothing is made", async () => {
  const [p, { sid }] = [await published({ fresh: true }), await admin()];
  const pages = async () => Object.fromEntries((await queue(sid)).waiting[0].items.map((i: J) => [i.title, i.pages]));
  expect(await pages()).toEqual({ Slides: null, Site: null });
  await prepared(p);
  // The first pages of a file that is too long: those that are not there are not counted.
  await d1("UPDATE derived SET pages = 9, outputs = json_set(outputs, '$.total', 9) WHERE file_id = ?", p.file);
  expect(await pages()).toEqual({ Slides: 2, Site: null });
  const image = "json_set(outputs, '$.rendered', 0, '$.groups.slides', json('false'), '$.groups.image', json('true'))";
  await d1(`UPDATE derived SET outputs = ${image} WHERE file_id = ?`, p.file);
  expect(await pages()).toEqual({ Slides: 1, Site: null });
  await d1("UPDATE derived SET status = 'running' WHERE file_id = ?", p.file);
  expect(await pages()).toEqual({ Slides: null, Site: null });
  // The conversion of a version that was replaced.
  await d1("UPDATE derived SET status = 'done', version = 2 WHERE file_id = ?", p.file);
  expect(await pages()).toEqual({ Slides: null, Site: null });
});
