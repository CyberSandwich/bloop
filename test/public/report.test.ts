// A report from a public page, at the route: what it names, what it hides at once, who is told, and what the form reads.
import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { COPY } from "../../public/js/core/copy-report.js";
import { REPORT_CATEGORIES } from "../../src/shared/contract/requests-other.ts";
import { atItem, decode, itemKey } from "../../src/shared/public/manifest.ts";
import { clearDevMailbox, readDevMailbox } from "../../src/worker/auth/email.ts";
import { COPIES_MAX_BYTES } from "../../src/worker/library/hold.ts";
import type { PublicBucket } from "../../src/worker/public/project.ts";
import { admin, api, cookie, d1, freshIp, member, screen, screenObject } from "../harness.ts";
import { libraryFile } from "../library-live.ts";
import { openPublic, PAGES, putOnPage, setSetting } from "../public-live.ts";

const bucket = (env as unknown as { PUBLIC_PAGES: PublicBucket }).PUBLIC_PAGES;
const EMAIL = "reader@example.test";

beforeEach(async () => {
  await openPublic();
  clearDevMailbox();
  const real = globalThis.fetch;
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) =>
    String(input) === "https://challenges.cloudflare.com/turnstile/v0/siteverify"
      ? Response.json({ success: true, hostname: "localhost", action: "report" })
      : real(input, init),
  );
});
afterEach(() => vi.restoreAllMocks());

const send = (body: Record<string, unknown>, key: string = crypto.randomUUID()) =>
  api("/api/reports", {
    body: { category: "scam", detail: "It is a trick.", turnstile: "t", ...body },
    headers: { "Idempotency-Key": key },
    ip: freshIp(),
    vars: {
      TURNSTILE_SECRET_KEY: "1x0000000000000000000000000000000AA",
      TURNSTILE_SITE_KEY: "1x00000000000000000000AA",
    },
  });
async function onPage() {
  const m = await member();
  const source = (await libraryFile(m.id)).id;
  return { m, source, ...(await putOnPage(m.id, "file", source)) };
}
const reportOf = async (userId: string) =>
  (await d1("SELECT id, category, detail, file_id, public_item_id FROM report WHERE public_user_id = ?1", userId))[0];
const open = async (slug: string) => decode(atItem, await (await bucket.get(itemKey(slug)))?.text())?.is;
const holds = async (fileId: string) => d1("SELECT copied_at, bytes FROM hold WHERE file_id = ?1", fileId);

it("every reason the form offers is one the server takes, and it takes no other", () => {
  expect(COPY.categories.map(([value]) => value).toSorted()).toEqual([...REPORT_CATEGORIES].toSorted());
});

it("a report names the item or page, keeps no copy, hides nothing by itself, and its reporter is told once", async () => {
  const p = await onPage();
  const key = crypto.randomUUID();
  for (const _ of [1, 2]) expect((await send({ item: p.slug, email: EMAIL }, key)).status).toBe(201);
  const row = await reportOf(p.m.id);
  expect(row).toMatchObject({ category: "scam", file_id: p.source, public_item_id: p.id });
  expect(row?.detail).toContain(`on the page ${p.name}.\nIt is a trick.`);
  expect(await open(p.slug)).toBe("file");
  expect(await holds(p.source)).toEqual([]);
  expect(readDevMailbox(EMAIL)).toHaveLength(1);
  expect((await send({ item: p.slug, page: p.page })).status).toBe(400);
  // Break: what an admin read before a further report still opens the item after it, or a resend counts as one.
  const rev = async () => (await d1("SELECT rev FROM public_page WHERE user_id = ?1", p.m.id))[0]?.rev as number;
  const seen = await rev();
  await send({ item: p.slug, email: EMAIL }, key);
  expect(await rev()).toBe(seen);
  await send({ item: p.slug });
  expect(await rev()).toBeGreaterThan(seen);

  const other = await onPage();
  expect((await send({ page: other.page })).status).toBe(201);
  expect(await reportOf(other.m.id)).toMatchObject({ file_id: null, public_item_id: null });
  // An address nothing is at is still a report.
  const lost = "A".repeat(22);
  expect((await send({ item: lost, detail: "lost one", email: EMAIL })).status).toBe(201);
  expect(readDevMailbox(EMAIL)).toHaveLength(1);
  expect(await d1("SELECT public_user_id FROM report WHERE detail LIKE ?1", `%${lost}%lost one`)).toEqual([
    { public_user_id: null },
  ]);
});

it.each(["on", "off"])(
  "an intimate image of someone under 18 is hidden at once as child abuse, asked nothing more, with the switch %s",
  async (value) => {
    const p = await onPage();
    await setSetting("public", value);
    expect((await send({ category: "intimate_image", under18: true, item: p.slug })).status).toBe(201);
    expect(await reportOf(p.m.id)).toMatchObject({ category: "child_safety" });
    expect(await open(p.slug)).toBe("gone");
    // Kept from deletion, and copied by nobody but an admin.
    expect(await holds(p.source)).toEqual([{ copied_at: null, bytes: 0 }]);
  },
);

// Break: the address stays open until the next sweep or while there is no room for a copy, or a dismissed report keeps it
// closed for as long as the copy is kept.
it.each([
  ["room for its copy", 0],
  ["no room for its copy", COPIES_MAX_BYTES],
])(
  "a child abuse report from a room, with %s, closes the file's public item at once until it is dismissed",
  async (_, taken) => {
    const [m, { sid }, scr] = [await member(), await admin(), await screen("live")];
    const file = await libraryFile(m.id);
    const p = await putOnPage(m.id, "file", file.id);
    await d1(
      "INSERT INTO session (id, screen_ref, mode, kind, claimed_at, user_id) VALUES (?1, ?2, 'live', 'owner', 1, ?3)",
      ...[`of-${file.id}`, scr.ref, m.id],
    );
    await runInDurableObject(screenObject(scr.ref), (inst) => {
      const self = inst as unknown as { m: { session: unknown } };
      const items = [{ id: "i1", kind: "file", name: "a.pdf", type: "pdf", source: "library", ref: file.ref }];
      self.m = { ...self.m, session: { items, shown: { item: "i1", page: 1, present: false } } };
    });
    await d1(
      "INSERT INTO hold (id, file_id, bucket, r2_key, created_at, release_after, copied_at, bytes) VALUES ('full', 'other', 'library', 'h/full', 1, 9e15, 1, ?1)",
      taken,
    );
    expect((await send({ s: scr.ref, category: "child_safety" })).status).toBe(201);
    await d1("DELETE FROM hold WHERE id = 'full'");
    expect(await holds(file.id)).toHaveLength(taken ? 0 : 1);
    expect(await open(p.slug)).toBe("gone");
    const [row] = await d1("SELECT id FROM report WHERE file_id = ?1", file.id);
    const dismiss = { body: { action: "dismiss", reason: "a drawing" }, ...cookie(sid) };
    expect((await api(`/api/admin/reports/${row?.id}/resolve`, dismiss)).status).toBe(200);
    await vi.waitFor(async () => expect(await open(p.slug)).toBe("file"));
  },
);

it("with the pages off an admin still reads a report, looks at what it names and decides it", async () => {
  const [p, { sid }] = [await onPage(), await admin()];
  await setSetting("public", "off");
  await setSetting("public_files", "off");
  expect((await send({ item: p.slug })).status).toBe(201);
  const report = (await reportOf(p.m.id))?.id;
  const { body } = await api<{ reports: { report: string }[] }>("/api/admin/public", cookie(sid));
  expect(body.reports.map((r) => r.report)).toContain(report);
  for (const look of [`pages/${p.page}/view`, `items/${p.id}/p/1`])
    expect((await api(`/api/admin/public/${look}`, cookie(sid))).status, look).toBe(200);
  // A refusal says what it is, as with the pages on.
  const bare = { body: { action: "hide" }, ...cookie(sid) };
  expect((await api(`/api/admin/public/items/${p.id}`, bare)).status).toBe(400);
  const hide = { body: { action: "hide", reason: "a trick", report }, ...cookie(sid) };
  expect((await api(`/api/admin/public/items/${p.id}`, hide)).body).toEqual({ projected: true });
  expect(await d1("SELECT status FROM report WHERE id = ?1", report as string)).toEqual([{ status: "resolved" }]);
  expect(await open(p.slug)).toBe("gone");
});

it("the form reads what any visitor reads there, and nothing of what is not public", async () => {
  const p = await onPage();
  await d1("UPDATE public_page SET title = 'Ada' WHERE user_id = ?1", p.m.id);
  await d1("UPDATE public_item SET title = 'Talk' WHERE id = ?1", p.id);
  const named = async (query: string) => {
    const res = await api(`/api/reports/named?${query}`, { ip: freshIp() });
    return res.status === 200 ? res.body : res.status;
  };
  expect(await named(`item=${p.slug}`)).toEqual({ title: "Talk", page: p.name });
  expect(await named(`page=${p.page}`)).toEqual({ title: "Ada", page: p.name });
  await d1("UPDATE public_item SET visibility = 'link' WHERE id = ?1", p.id);
  expect(await named(`item=${p.slug}`)).toEqual({ title: "Talk", page: null });
  await d1("UPDATE public_item SET visibility = 'me' WHERE id = ?1", p.id);
  await d1("UPDATE public_page SET on_at = NULL WHERE user_id = ?1", p.m.id);
  const nothing = { title: null, page: null };
  expect([await named(`item=${p.slug}`), await named(`page=${p.page}`)]).toEqual([nothing, nothing]);
  expect([await named(""), await named("item=x")]).toEqual([400, 400]);
});

it("the library and the report form learn that public pages are on, and nothing of them while they are off", async () => {
  const m = await member();
  const read = async () => {
    const config = await api("/api/auth/config", { ip: freshIp() });
    const tree = await api("/api/library/tree", cookie(m.sid));
    return [config.body.publicPages, (tree.body.switches as Record<string, string>).public];
  };
  expect(await read()).toEqual([PAGES, "on"]);
  await setSetting("public", "off");
  expect(await read()).toEqual([undefined, undefined]);
  expect((await api(`/api/reports/named?page=${"A".repeat(22)}`, { ip: freshIp() })).status).toBe(404);
});
