// Reports about public pages and what an admin does about them, at the admin's routes. The projector and the owner's
// view are stood in for: what the bucket holds is project.test.ts's to prove. Made-up titles and bytes only.
import { createExecutionContext, waitOnExecutionContext } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { beforeEach, expect, it } from "vitest";
import {
  copyKey,
  type ItemManifest,
  type PageManifest,
  PUBLIC_KINDS,
  type PublicKind,
} from "../../src/shared/public/manifest.ts";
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
import { claimName } from "../../src/worker/public/claim.ts";
import { acknowledge, hideReported, namedBy, type Publisher } from "../../src/worker/public/review.ts";
import { ITEM_FROM, isPublic } from "../../src/worker/public/rule.ts";
import type { AdminItem } from "../../src/worker/public/view.ts";
import { adminPublicRoutes } from "../../src/worker/routes/admin-public.ts";
import { admin, api, cookie, d1, member, request } from "../harness.ts";
import { libraryFile } from "../library-live.ts";
import { CLEAR, confirmAll, confirmed, showAs } from "../public-live.ts";

// biome-ignore lint/suspicious/noExplicitAny: bodies are read by key across shapes
type J = Record<string, any>;
const bucket = (env as unknown as { PUBLIC_PAGES: R2Bucket }).PUBLIC_PAGES;
const app = env as unknown as Env;
const id = () => crypto.randomUUID().replaceAll("-", "").slice(0, 22);
const DAY = 86_400_000;

/** What the stand-in was asked, and whether its bucket takes writes. */
let kinds: readonly PublicKind[] = PUBLIC_KINDS;
let asked: { projected: string[]; closed: string[]; works: boolean };
/** No report, log row, page or mail left of what came before. */
async function wipe() {
  asked = { projected: [], closed: [], works: true };
  clearDevMailbox();
  for (const table of ["report", "admin_action", "hold", "public_item", "public_name", "public_page"])
    await d1(`DELETE FROM ${table}`);
}
beforeEach(wipe);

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
    (await rowsOf(userId)).map(
      (r) =>
        ({
          ...{ id: r.id, title: r.title, visibility: r.visibility, kind: r.link_id ? "link" : "deck" },
          state: r.hidden_at ? "hidden" : "live",
          address: `https://pages.example/i/${r.slug}`,
        }) as AdminItem,
    ),
  pageAt: async () => null,
  drawn: async (_env, userId) => {
    const rows = await rowsOf(userId);
    const lines = rows.map((r) =>
      r.link_id
        ? { is: "link", slug: r.slug, title: r.title, url: r.url }
        : { is: "file", slug: r.slug, title: r.title, copy: r.copy_key },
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
    const [words] = await d1("SELECT title, about FROM public_page WHERE user_id = ?", userId);
    return {
      page: { ...words, picture: null, folders: [], items: lines } as unknown as PageManifest,
      items: items as unknown as ItemManifest[],
    };
  },
  render: (page, place) =>
    [page.title, page.about, ...page.items.map((l) => `${l.title} ${place.picture(l.slug, "", "thumb.webp")}`)].join(
      "\n",
    ),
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

/** A link of the account, in the library. */
async function libraryLink(userId: string, name: string, url: string) {
  const link = id();
  await d1(
    "INSERT INTO library_link (id, user_id, url, name, created_at, updated_at) VALUES (?, ?, ?, ?, 1, 1)",
    ...[link, userId, url, name],
  );
  return link;
}

/** A member's page `name` with one public file and one public link, looked at unless `fresh`. */
async function published(o: { fresh?: boolean } = {}) {
  const m = await member();
  const file = (await libraryFile(m.id, { name: "Slides.pptx" })).id;
  const link = await libraryLink(m.id, "Site", "https://a.example/x");
  const name = `ada-${id().slice(0, 8)}`.toLowerCase();
  const pepper = (env as unknown as { CODE_PEPPER: string }).CODE_PEPPER;
  await claimName(dbOf(env.DB), m.id, name, Date.now(), pepper);
  const ofFile = await confirmed(m.id, "file", file);
  const ofLink = await confirmed(m.id, "link", link);
  const [page, fileItem, linkItem, copy] = [ofFile.page, ofFile.id, ofLink.id, id()];
  const slugs = { file: ofFile.slug, link: ofLink.slug };
  await d1(
    "UPDATE public_page SET title = 'Ada', on_at = 1, reviewed_at = ? WHERE user_id = ?",
    o.fresh ? null : 1,
    m.id,
  );
  const looked = o.fresh ? "passed_id = NULL, live_at = NULL" : "passed_id = file_id, live_at = 1";
  await d1(`UPDATE public_item SET ${CLEAR}, checked_at = 1, ${looked} WHERE user_id = ?`, m.id);
  await d1("UPDATE public_item SET copy_key = ? WHERE id = ?", copy, fileItem);
  await bucket.put(copyKey(slugs.file, copy, "s/1920.pack"), "page1second");
  const open = async () =>
    (await d1(`SELECT i.title FROM ${ITEM_FROM} WHERE i.user_id = ? AND ${isPublic(PUBLIC_KINDS)}`, m.id))
      .map((r) => r.title)
      .sort();
  return { m, file, link, page, name, fileItem, linkItem, slugs, open };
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

  // Ending the page on a report of it copies the files the report kept.
  const q = await published();
  const had = await copies();
  const ofPage = await reported({ page: q.page }, "child_safety");
  expect([await q.open(), await copies()]).toEqual([[], had]);
  const off = { action: "off", reason: "x", report: ofPage.report };
  expect((await call(sid, `/pages/${q.page}`, off)).status).toBe(200);
  expect(await copies()).toBe(had + 1);

  // Closed at once though the copy fails; the file is held until the next run has made it.
  const r = await published();
  const scam = await reported({ item: r.slugs.file }, "scam");
  const no = () => Promise.reject(new Error("r2 down"));
  const down = { ...app, LIBRARY: { head: no, get: no, put: no } } as unknown as Env;
  const hide = { action: "hide", reason: "x", report: scam.report };
  const closed = await call(sid, `/items/${r.fileItem}`, hide, down);
  expect([closed.body, await r.open(), await copies()]).toEqual([
    { projected: true, copying: true },
    ["Site"],
    had + 1,
  ]);
  await d1("UPDATE library_file SET status = 'trashed', purge_after = 1 WHERE id = ?", r.file);
  const deleted = async (at: number) => {
    await purgeDueFiles(env, { userId: r.m.id, budget: { rounds: 5 } }, { ...purgeDepsFor(env), now: () => at });
    return (await d1("SELECT status FROM library_file WHERE id = ?", r.file))[0]?.status === "purged";
  };
  const next = Date.now() + DAY / 24;
  expect(await deleted(next)).toBe(false);
  const missing = async () =>
    ((await api<J>("/api/admin/reports", cookie(sid))).body.reports as J[]).find((x) => x.id === scam.report)
      ?.copyMissing;
  expect(await missing()).toBe(true);
  expect((await call(sid, `/items/${r.fileItem}`, hide, down)).body.copying).toBe(true);
  await settleHolds(env, next);
  expect([await copies(), await missing(), await deleted(next)]).toEqual([had + 2, false, true]);

  // A decision that is refused lets go of nothing a report keeps.
  const s = await published();
  const kept = await reported({ item: s.slugs.file }, "child_safety");
  await d1("UPDATE public_item SET check_state = 'refused' WHERE id = ?", s.fileItem);
  const back = { action: "put_back", reason: "x", report: kept.report, rev: await revOf(s) };
  expect((await call(sid, `/items/${s.fileItem}`, back)).body.code).toBe("wrong_state");
  expect(await holdPending(env, "file", s.file, Date.now() + 1)).toBe(true);

  // A report of an address an item had before hides that item.
  const t = await published();
  for (const to of ["me", "link"] as const) await showAs(t.m.id, t.linkItem, to);
  await d1("UPDATE public_item SET live_at = 1 WHERE id = ?1", t.linkItem);
  expect(await t.open()).toEqual(["Site", "Slides"]);
  expect((await reported({ item: t.slugs.link }, "intimate_image")).hidden).toBe(1);
  expect(await t.open()).toEqual(["Slides"]);
  expect((await queue(sid)).reports.map((x: J) => x.item?.id)).toContain(t.linkItem);
});

it("an intimate image report hides at once; another reason waits for a person", async () => {
  const p = await published();
  await reported({ item: p.slugs.link }, "impersonation");
  expect(await p.open()).toEqual(["Site", "Slides"]);
  await reported({ item: p.slugs.link }, "intimate_image");
  expect(await p.open()).toEqual(["Slides"]);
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

  // While such a report is open the owner gets no mail about the item.
  const q = await published();
  await reported({ item: q.slugs.link }, "child_safety");
  expect((await call(sid, `/items/${q.linkItem}`, { action: "hide", reason: "x" })).status).toBe(200);
  expect(readDevMailbox(q.m.email)).toEqual([]);

  // A filed report keeps its item closed to a look and its owner without mail, also once it is answered.
  const f = await published();
  const filed = await reported({ item: f.slugs.file }, "child_safety");
  await call(sid, `/items/${f.fileItem}`, { action: "hide", reason: "x", report: filed.report });
  await d1("UPDATE report SET nca_ref = 'R-1' WHERE id = ?", filed.report);
  const listed = (await api<J>("/api/admin/reports", cookie(sid))).body.reports as J[];
  expect(listed.find((x) => x.id === filed.report)).toMatchObject({ finding: true });
  await call(sid, `/pages/${f.page}/view`);
  expect((await call(sid, `/items/${f.fileItem}/p/1`)).status).toBe(404);
  await call(sid, `/items/${f.fileItem}`, { action: "put_back", reason: "x", rev: await revOf(f) });
  await call(sid, `/items/${f.fileItem}`, { action: "hide", reason: "x" });
  expect(readDevMailbox(f.m.email)).toEqual([]);

  // A finding made without a report does the same, on an item and on a page.
  for (const on of ["item", "page"]) {
    const n = await published();
    await call(sid, `/pages/${n.page}/view`);
    const path = on === "item" ? `/items/${n.fileItem}` : `/pages/${n.page}`;
    expect((await call(sid, path, { action: "child_abuse", reason: "x" })).status).toBe(200);
    expect((await call(sid, `/items/${n.fileItem}/p/1`)).status).toBe(404);
    for (const action of ["put_back", "hide"])
      await call(sid, `/items/${n.fileItem}`, { action, reason: "x", rev: await revOf(n) });
    expect(readDevMailbox(n.m.email), on).toEqual([]);
  }
});

// Break: an admin's look opens a file no check has cleared, or goes unrecorded.
it("a look shows only what is checked, never what is reported as child abuse; it is one log row, and no picture opens without it", async () => {
  const [p, { sid }] = [await published({ fresh: true }), await admin()];
  const view = () => call(sid, `/pages/${p.page}/view`);
  const picture = (n: number) => call(sid, `/items/${p.fileItem}/p/${n}`);
  await d1("UPDATE public_item SET check_state = 'review'");
  await d1("UPDATE public_page SET title = 'Ada', about = 'My words'");
  // The words go out with the approval whatever a check still owes, so they are always there to read.
  const words = await view();
  expect([words.status, words.text]).toEqual([200, "Ada\nMy words"]);
  expect((await picture(1)).status).toBe(404);
  await d1("DELETE FROM admin_action");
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

  // What is closed to visitors is looked at from the library's own pages, logged, as this version was checked.
  await wipe();
  const q = await published();
  await prepared(q);
  await lets(q, { words: "a" });
  const open = async (what: string) => (await call(sid, `/items/${q.fileItem}/${what}`)).text;
  await call(sid, `/items/${q.fileItem}`, { action: "hide", reason: "x" });
  await d1("DELETE FROM admin_action WHERE action != 'public.hide'");
  // As the projector leaves it.
  await d1("UPDATE public_item SET copy_key = NULL");
  expect(await open("words")).toContain('"text":"a"');
  expect([await open("p/1"), await open("p/2"), await open("pdf")]).toEqual(["page1", "second", "a pdf"]);
  const views = await d1("SELECT reason FROM admin_action WHERE action = 'public.view' ORDER BY id");
  expect(views.map((r) => r.reason)).toEqual(["the words", "its pages, closed to visitors", "the pdf"]);
  expect(await q.open()).not.toContain("Slides");
  const shut = async (sql: string) => {
    await d1(sql, q.file);
    for (const what of ["p/1", "words", "pdf"]) expect(await open(what), `${sql} ${what}`).toContain("not_found");
  };
  await shut("UPDATE public_item SET check_state = 'waiting' WHERE file_id = ?");
  // Another version than the one that was checked.
  await shut("UPDATE public_item SET check_state = 'clear', check_key = 'older' WHERE file_id = ?");
});

// Break: an account that was taken down for a breach puts up the next thing unseen, or loses what was up.
it("after a takedown what was up stays, anything new waits for a look and its owner hears of it, and a mistake undoes that", async () => {
  const [p, { sid }] = [await published(), await admin()];
  const act = async (path: string, action: string) => call(sid, path, { action, reason: "x", rev: await revOf(p) });
  await act(`/items/${p.linkItem}`, "hide");
  expect(await p.open()).toEqual(["Slides"]);
  expect((await queue(sid)).waiting).toEqual([]);
  const replaced = (await libraryFile(p.m.id, { space: "page" })).id;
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

  // An item a person looked at and left up is not hidden by a further report alone.
  const k = await published();
  const first = await reported({ item: k.slugs.file }, "child_safety");
  const chart = { action: "put_back", reason: "a chart", report: first.report, rev: await revOf(k) };
  expect((await call(sid, `/items/${k.fileItem}`, chart)).status).toBe(200);
  expect(await holdPending(env, "file", k.file, Date.now() + 1)).toBe(false);
  expect((await reported({ item: k.slugs.file }, "child_safety")).hidden).toBe(0);
  expect(await k.open()).toEqual(["Site", "Slides"]);

  // While a report that hides at once is open, a link the account shows anew waits for a look and the others stay.
  const w = await published();
  const now = Date.now();
  await confirmed(w.m.id, "link", await libraryLink(w.m.id, "Other", "https://b.example/"));
  await d1(
    `UPDATE public_item SET ${CLEAR}, checked_at = 1, live_at = 1 WHERE link_id IS NOT NULL AND user_id = ?`,
    w.m.id,
  );
  const { report } = await reported({ item: w.slugs.link }, "child_safety");
  expect(await w.open()).toEqual(["Other", "Slides"]);
  // Taken off the page and put back on it, each by a Confirm: another item, of the same link.
  for (const space of [null, "page"]) {
    await d1("UPDATE library_link SET space = ? WHERE id = ?", space, w.link);
    await confirmAll(w.m.id);
  }
  await d1(`UPDATE public_item SET ${CLEAR}, checked_at = ? WHERE link_id = ?`, now, w.link);
  expect(await w.open()).toEqual(["Other", "Slides"]);
  // The report sent once more, as after an answer that was lost, lets nothing through either.
  await d1("UPDATE public_item SET live_at = ?1, checked_at = ?1 WHERE link_id = ?2", Date.now() + 1, w.link);
  await hideReported(app, publisher, report, Date.now());
  expect(await w.open()).toEqual(["Other", "Slides"]);
  await d1("UPDATE report SET status = 'resolved' WHERE id = ?", report);
  expect(await w.open()).toEqual(["Other", "Site", "Slides"]);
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

// Break: a name put right takes another account's, changes under an old list, or its owner hears nothing.
it("an admin puts a name right for the page as the list had it: the old one forwards, or closes where they only look alike, and the owner is told", async () => {
  const [p, other, { sid }] = [await published(), await published(), await admin()];
  const set = async (name: string, more = {}) =>
    (
      await call(sid, `/pages/${p.page}`, {
        action: "set_name",
        name,
        reason: "a typo",
        rev: await revOf(p),
        ...more,
      })
    ).status;
  const names = () =>
    d1(
      "SELECT name, current, until IS NOT NULL AS forwards FROM public_name WHERE user_id = ? ORDER BY current, name",
      p.m.id,
    );
  const { report } = await reported({ item: p.slugs.link }, "scam");
  const right = `eve-${id().slice(0, 8)}`.toLowerCase();
  expect([
    await set("no/name"),
    await set("my-bloop"),
    await set(other.name),
    await set(right, { rev: (await revOf(p)) - 1 }),
    await set(right, { report }),
  ]).toEqual([400, 400, 409, 409, 409]);
  expect([await names(), await logged()]).toEqual([[{ name: p.name, current: 1, forwards: 0 }], []]);

  expect([await set(right), await set(right)]).toEqual([200, 200]);
  expect(await names()).toEqual([
    { name: p.name, current: 0, forwards: 1 },
    { name: right, current: 1, forwards: 0 },
  ]);
  const mails = readDevMailbox(p.m.email);
  expect(mails.map((m) => m.subject)).toEqual(["Your Page Has a New Name"]);
  expect(mails[0]?.text).toContain(`https://pages.example/${right}`);
  expect([await logged(), asked.closed]).toEqual([["public.set_name"], []]);

  // One that only looks like it has the old one's row: that spelling closes.
  expect(await set(right.replace("-", ""))).toBe(200);
  expect((await names()).map((n) => n.name)).toEqual([p.name, right.replace("-", "")]);
  expect(asked.closed).toEqual([right]);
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
  expect((await reported({ item: p.slugs.link }, "harmful_to_children")).hidden).toBe(0);
  await reported({ page: p.page }, "child_safety");
  const before = await queue(sid);
  expect(before.reports.map((r: J) => [r.category, r.dueAt - r.at, r.earlier])).toEqual([
    ["child_safety", 0, 0],
    ["copyright", DAY, 0],
    ["harmful_to_children", DAY, 0],
    ["intimate_image", 2 * DAY, 0],
  ]);
  expect(before.reports[3].item).toMatchObject({ title: "Site", url: "https://a.example/x" });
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

// Break: what the owner adds or replaces between an admin's look and the Approve goes out unseen.
it("an approval holds for the page as the list had it: once that has changed nothing is let out, logged or mailed", async () => {
  const [p, { sid }] = [await published({ fresh: true }), await admin()];
  const [listed] = (await queue(sid)).waiting;
  const swap = async (of = p) => {
    const other = await libraryFile(of.m.id, { space: "page" });
    await d1("UPDATE public_item SET file_id = ? WHERE id = ?", other.id, of.fileItem);
    await d1(`UPDATE public_item SET ${CLEAR} WHERE id = ?`, of.fileItem);
    await d1("UPDATE public_page SET rev = rev + 1 WHERE id = ?", of.page);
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

  // A file nobody can look at yet is no item to approve.
  const u = await published({ fresh: true });
  await d1("UPDATE public_item SET check_state = 'review' WHERE id = ?", u.fileItem);
  const yes = { action: "approve", reason: "ok", rev: await revOf(u) };
  expect((await call(sid, `/items/${u.fileItem}`, yes)).body.code).toBe("wrong_state");

  // A page approved while its only file is still prepared was looked at for its words: the next link waits.
  await wipe();
  const v = await published({ fresh: true });
  await d1("UPDATE public_item SET copy_key = NULL WHERE id = ?", v.fileItem);
  await d1("UPDATE public_item SET visibility = 'me' WHERE id = ?", v.linkItem);
  const ok = async () =>
    (await call(sid, `/pages/${v.page}`, { action: "approve", reason: "ok", rev: await revOf(v) })).status;
  expect([await ok(), await v.open()]).toEqual([200, []]);
  await d1("UPDATE public_item SET visibility = 'page' WHERE id = ?", v.linkItem);
  expect(await v.open()).toEqual([]);
  expect((await queue(sid)).waiting).toMatchObject([{ page: v.page }]);
  expect([await ok(), await v.open()]).toEqual([200, ["Site"]]);

  // Turning a page on and putting an item back hold for the page as the list had it too; closing works on any.
  await wipe();
  const c = await published();
  const { report } = await reported({ page: c.page }, "intimate_image");
  const before = await revOf(c);
  await swap(c);
  const on = async (rev?: number) =>
    (await call(sid, `/pages/${c.page}`, { action: "on", reason: "x", report, rev })).status;
  expect([await on(before), await on(), await c.open()]).toEqual([409, 409, []]);
  expect(await d1("SELECT status FROM report")).toEqual([{ status: "open" }]);
  expect([await on(await revOf(c)), await c.open()]).toEqual([200, ["Site"]]);
  await d1("UPDATE public_item SET passed_id = file_id WHERE id = ?", c.fileItem);
  const hide = { action: "hide", reason: "x", rev: before };
  const other = await reported({ item: c.slugs.file }, "scam");
  await d1("UPDATE report SET status = 'resolved', resolution = 'kept' WHERE id = ?", other.report);
  expect((await call(sid, `/items/${c.fileItem}`, { ...hide, report: other.report })).status).toBe(200);
  const old = await revOf(c);
  await swap(c);
  const back = async (rev?: number) =>
    (await call(sid, `/items/${c.fileItem}`, { action: "put_back", reason: "x", rev })).status;
  expect([await back(old), await back()]).toEqual([409, 409]);
  expect(await back(await revOf(c))).toBe(200);
  expect(await c.open()).toEqual(["Site"]);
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

  // A listed link is only checked again: it stays closed, and nothing puts it back over the list's word.
  await wipe();
  const q = await published();
  const act = async (action: string, more = {}) =>
    call(sid, `/items/${q.linkItem}`, { action, reason: "x", rev: await revOf(q), ...more });
  expect((await act("check_again")).status).toBe(409);
  await d1(
    "UPDATE public_item SET check_state = 'refused', check_key = link_id, hidden_at = 1, hidden_why = 'link_listed' WHERE id = ?",
    q.linkItem,
  );
  expect((await queue(sid)).stopped).toMatchObject([{ by: "link", item: { url: "https://a.example/x" } }]);
  expect((await act("put_back")).status).toBe(409);
  const { report } = await reported({ item: q.slugs.link }, "scam");
  expect((await act("check_again", { report })).status).toBe(409);
  expect([(await act("check_again")).status, (await act("check_again")).status]).toEqual([200, 200]);
  expect([(await act("put_back")).status, await q.open()]).toEqual([409, ["Slides"]]);
  const [left] = await d1("SELECT check_state, check_key, hidden_why FROM public_item WHERE id = ?", q.linkItem);
  expect(left).toEqual({ check_state: "waiting", check_key: null, hidden_why: "link_listed" });
  expect([await logged(), readDevMailbox(q.m.email)]).toEqual([["public.check_again"], []]);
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

  // A page a check turned off is listed without a reason once its report is closed, and can be turned on from there.
  await wipe();
  const q = await published();
  const list = async () => (await call(sid, "/taken")).body.taken;
  const { report } = await reported({ item: q.slugs.file }, "intimate_image");
  await d1("UPDATE report SET channel = 'hash'");
  await d1("UPDATE public_page SET publishing = 'off'");
  await d1(
    "UPDATE public_item SET check_state = 'refused', hidden_why = 'hash_intimate', checked_at = 5 WHERE id = ?",
    q.fileItem,
  );
  expect(await list()).toEqual([]);
  await call(sid, `/items/${q.fileItem}`, { action: "hide", reason: "a match", report });
  expect((await list()).map((r: J) => [r.what, r.reason, r.at === 5, r.closed])).toEqual([
    ["item", "a match", false, false],
    ["page", null, true, false],
  ]);
  expect((await call(sid, `/pages/${q.page}`, { action: "on", reason: "x", rev: await revOf(q) })).status).toBe(200);
  expect((await list()).map((r: J) => r.what)).toEqual(["item"]);
});

// Break: one slip lets out what was found to be child abuse, or a mistaken finding can be undone only in the database.
it("a confirmed finding on the item stands until a call names its report as a mistake, which is logged as that", async () => {
  const [p, other, { sid }] = [await published(), await published(), await admin()];
  await prepared(p);
  await lets(p, { words: "a" });
  const act = async (action: string, more = {}, at = `/items/${p.fileItem}`) =>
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
  expect(await listed(reverses)).toMatchObject({ page: p.page, item: p.fileItem, rev: await revOf(p), finding: true });
  // Only a report of it: nothing is found yet.
  expect(await listed(none.report)).toMatchObject({ finding: false });
  for (const more of [{}, { reverses: none.report }, { reverses, report: none.report }])
    expect((await act("put_back", more)).status, JSON.stringify(more)).toBeGreaterThanOrEqual(404);
  expect((await act("hide", { reverses })).status).toBe(409);
  // Nor by the other way round.
  expect((await act("on", {}, `/pages/${p.page}`)).status).toBe(409);
  expect((await act("put_back", { reverses })).status).toBe(200);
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
  expect((await act("put_back")).status).toBe(409);
  const [own, ...more] = (await d1("SELECT id FROM report WHERE channel = 'admin'")).filter((r) => r.id !== reverses);
  expect([await listed(own?.id as string), more]).toMatchObject([{ finding: true }, []]);
  // Break: the pages of what was once found are shown again. The record and its hashes are enough.
  await call(sid, `/pages/${p.page}/view`);
  for (const what of ["p/1", "words", "pdf"])
    expect((await call(sid, `/items/${p.fileItem}/${what}`)).status, what).toBe(404);

  // An undoing names a finding that stands on that very thing, beside no other report, and no item goes back past
  // its page's finding.
  await wipe();
  const q = await published();
  const back = async (with_ = {}) =>
    call(sid, `/items/${q.fileItem}`, { action: "put_back", reason: "x", rev: await revOf(q), ...with_ });
  await call(sid, `/items/${q.fileItem}`, { action: "hide", reason: "x" });
  const { report } = await reported({ item: q.slugs.file }, "scam");
  // Nothing was found: this is an ordinary put back, and must not be logged as an undoing.
  expect((await back({ reverses: report })).status).toBe(409);
  await call(sid, `/items/${q.fileItem}`, { action: "child_abuse", reason: "x" });
  const [found] = await d1("SELECT id FROM report WHERE channel = 'admin'");
  expect((await back({ reverses: found?.id, report })).status).toBe(409);
  await call(sid, `/pages/${q.page}`, { action: "child_abuse", reason: "x" });
  expect((await back({ reverses: found?.id })).status).toBe(409);
  const [ofPage] = await d1("SELECT id FROM report WHERE channel = 'admin' AND public_item_id IS NULL");
  expect((await back({ reverses: ofPage?.id })).status).toBe(409);
  expect(await logged()).not.toContain("public.reverse_finding");
});

// ---- The words and the PDF ----------------------------------------------------------------------------------------------
/** The file has made-up words, or none, and its owner lets them and the PDF out, by Downloads; `out` false: neither. */
async function lets(p: Published, o: { words?: string; out?: boolean }) {
  const body = o.words === undefined ? null : JSON.stringify({ v: 1, pages: [{ n: 1, text: o.words, cut: false }] });
  const hash = body && (await sha256Hex(body));
  if (body) await env.LIBRARY.put(`u/${p.m.id}/${p.file}/v1/c/text.json`, body);
  await d1("UPDATE public_page SET downloads = ? WHERE id = ?", Number(o.out !== false), p.page);
  await d1(
    "UPDATE public_item SET text_state = ?, text_hash = ? WHERE id = ?",
    hash ? "made" : "none",
    hash,
    p.fileItem,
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
  const hash = await lets(p, { words: "Under a box" });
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
  await lets(p, { words: "Newer" });
  expect(extrasOf((await queue(sid)).waiting, p)).toEqual(["waiting", "waiting"]);

  // The first look is about the words too, but never about words the owner has not let out.
  await wipe();
  const q = await published({ fresh: true });
  await lets(q, { words: "a", out: false });
  expect(extrasOf((await queue(sid)).waiting, q)).toEqual([null, null]);
  expect((await call(sid, `/items/${q.fileItem}/words`)).status).toBe(404);
  await call(sid, `/pages/${q.page}`, { action: "approve", reason: "x", rev: await revOf(q) });
  expect([await marks(q), await q.open()]).toEqual([
    [null, null],
    ["Site", "Slides"],
  ]);
  // Words wait for no look of their own while the file has no clear check or no copy.
  await lets(q, { words: "a" });
  for (const lacks of ["check_state = 'waiting'", "copy_key = NULL"]) {
    await d1(`UPDATE public_item SET ${CLEAR}, copy_key = 'c', passed_id = NULL, ${lacks} WHERE id = ?`, q.fileItem);
    expect((await queue(sid)).waiting, lacks).toEqual([]);
    await call(sid, `/pages/${q.page}`, { action: "approve", reason: "x", rev: await revOf(q) });
    const [row] = await d1("SELECT passed_id, passed_text FROM public_item WHERE id = ?", q.fileItem);
    expect(row, lacks).toEqual({ passed_id: null, passed_text: null });
  }
});

it.each([
  ["both", { words: "a" }, null, null, "the text", (h: string) => [`no:${h}`, null], ["refused", "refused"]],
  ["a PDF after its words", { words: "a" }, "h", null, "the PDF", (h: string) => [h, 0], ["out", "refused"]],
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
    expect(await marks(p)).toEqual([hash, 1]);
    expect(await taken()).toEqual([]);
    // The item's Approve lets out what waits and not what was left out before.
    await d1("UPDATE public_item SET passed_text = 'no:older', passed_pdf = 0 WHERE id = ?", p.fileItem);
    expect([await act("approve", await revOf(p)), await marks(p)]).toEqual([200, [hash, 0]]);

    if (leave !== "words") return;
    // A report is answered by leaving the words out; in a child abuse case nothing is opened and no one is mailed.
    await wipe();
    const q = await published();
    await prepared(q);
    const other = await lets(q, { words: "a" });
    const refuseWords = async (more = {}) =>
      call(sid, `/items/${q.fileItem}`, { action: "refuse_words", reason: "x", leave: "words", ...more });
    const ofLink = await reported({ item: q.slugs.link }, "scam");
    expect((await refuseWords({ report: ofLink.report })).status).toBe(404);
    expect((await refuseWords({ reverses: ofLink.report })).status).toBe(409);
    const { report } = await reported({ item: q.slugs.file }, "private_information", "r@example.test");
    expect((await refuseWords({ report })).status).toBe(200);
    const [row] = await d1("SELECT status, resolution FROM report WHERE id = ?", report);
    expect(row).toEqual({ status: "resolved", resolution: "hidden" });
    expect([await marks(q), readDevMailbox("r@example.test").length]).toEqual([[`no:${other}`, null], 1]);
    clearDevMailbox();
    // Hidden by a report, it is that report that is answered first.
    await d1("UPDATE public_item SET passed_text = NULL");
    await reported({ item: q.slugs.file }, "child_safety");
    expect((await refuseWords()).status).toBe(409);
    for (const what of ["words", "pdf"]) expect((await call(sid, `/items/${q.fileItem}/${what}`)).status).toBe(404);
    // Of the whole page, a link and all: the item itself is not hidden then once a person had left it up.
    await d1("UPDATE public_item SET hidden_at = NULL, hidden_why = NULL");
    expect((await refuseWords()).status).toBe(200);
    expect(readDevMailbox(q.m.email)).toEqual([]);
    expect((await call(sid, "/taken")).body.taken).toMatchObject([{ what: "words", closed: true }]);
  },
);
