// A database put back to an earlier state, and what visitors can open once its hold is lifted: read from the public
// bucket, which no restore touches, after the Worker's own five-minute jobs.
import { createScheduledController } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { beforeAll, expect, it } from "vitest";
import { atItem, atPage, copyKey, decode, itemKey, pageKey } from "../../src/shared/public/manifest.ts";
import worker from "../../src/worker/index.ts";
import { changePage } from "../../src/worker/public/draft.ts";
import { missingFor } from "../../src/worker/public/gate.ts";
import { closeName, type PublicBucket, settle } from "../../src/worker/public/project.ts";
import { keepStricter } from "../../src/worker/public/restored.ts";
import { admin, api, cookie, d1, member } from "../harness.ts";
import { libraryFile } from "../library-live.ts";
import {
  byHand,
  CLEAR,
  confirmAll,
  openFiles,
  openPublic,
  putOnPage,
  setSetting,
  setup,
  showAs,
} from "../public-live.ts";

const bucket = (env as unknown as { PUBLIC_PAGES: PublicBucket }).PUBLIC_PAGES;

beforeAll(openPublic);

const text = async (key: string) => (await bucket.get(key))?.text();
const pageAt = async (name: string) => decode(atPage, await text(pageKey(name)));
const itemAt = async (slug: string) => decode(atItem, await text(itemKey(slug)));
const jobs = (over: object = {}) =>
  worker.scheduled(createScheduledController({ cron: "*/5 * * * *", scheduledTime: Date.now() }), {
    ...env,
    ...over,
  } as typeof env);

const link = (userId: string, id: string) =>
  d1(
    "INSERT INTO library_link (id, user_id, url, name, created_at, updated_at) VALUES (?1, ?2, ?3, 'x', 1, 1)",
    ...[id, userId, `https://example.org/${id}`],
  );

/** A member's page with one file or link that visitors have open; a file with its PDF. */
async function shown(kind: "file" | "link") {
  const m = await member();
  let source: string = crypto.randomUUID();
  if (kind === "file") source = (await libraryFile(m.id)).id;
  else await link(m.id, source);
  const p = { m, ...(await putOnPage(m.id, kind, source)) };
  // As a check leaves it (checks.ts), or the jobs would check it anew.
  await d1("UPDATE public_item SET check_key = ?2 WHERE id = ?1", p.id, kind === "file" ? `${source}.1` : source);
  if (kind === "file") {
    const [row] = await d1("SELECT copy_key FROM public_item WHERE id = ?1", p.id);
    await bucket.put(copyKey(p.slug, row?.copy_key as string, "doc.pdf"), "a pdf");
    await downloads(m.id, true);
    await d1("UPDATE public_item SET text_state = 'none', passed_pdf = 1, copy_pdf = 1 WHERE id = ?1", p.id);
    await about(m.id, "Before");
    await settle(setup, m.id);
    expect(await itemAt(p.slug)).toMatchObject({ is: "file", pdf: true });
  }
  return p;
}
type Shown = Awaited<ReturnType<typeof shown>>;

const about = (userId: string, words: string) =>
  byHand(userId, setup.db.prepare("UPDATE public_page SET about = ?2 WHERE user_id = ?1").bind(userId, words));
/** The page's switches, by the app's own write. */
const power = (userId: string, on: boolean) => changePage(setup.db, userId, { on }, Date.now());
const downloads = (userId: string, on: boolean) => changePage(setup.db, userId, { downloads: on }, Date.now());

const TABLES = ["admin_action", "public_page", "public_name", "public_section", "public_item", "public_gone"];
/** The public rows as they are now, and the way back to them, with the number a restore takes back. */
async function snapshot(): Promise<() => Promise<void>> {
  const kept = await Promise.all(TABLES.map(async (name) => ({ name, rows: await d1(`SELECT * FROM ${name}`) })));
  return async () => {
    await env.DB.batch([
      ...TABLES.toReversed().map((name) => env.DB.prepare(`DELETE FROM ${name}`)),
      ...kept.flatMap(({ name, rows }) =>
        rows.map((row) =>
          env.DB.prepare(`INSERT INTO ${name} VALUES (${Object.keys(row).map(() => "?")})`).bind(...Object.values(row)),
        ),
      ),
      env.DB.prepare("UPDATE setting SET value = '1' WHERE key = 'restore_guard'"),
    ]);
  };
}
const lift = () =>
  d1(
    "INSERT OR REPLACE INTO setting (key, value, updated_at) VALUES ('restore_guard_lift', ?1, 1)",
    String(Date.now()),
  );
const held = async () => (await d1("SELECT value FROM setting WHERE key = 'restore_guard'"))[0]?.value === "1";

// Break: lift without the comparison, or leave one of its rules out, and what was closed since is open again.
it("a restore brings back nothing that was taken down, hidden, narrowed or renamed since", async () => {
  const [same, narrowed, noPdf] = [await shown("file"), await shown("file"), await shown("file")];
  const [hidden, off, swapped] = [await shown("link"), await shown("link"), await shown("link")];
  // Downloads was off in the copy, on afterwards, and a person took the PDF back then.
  const refused = await shown("file");
  await downloads(refused.m.id, false);
  await settle(setup, refused.m.id);
  const restore = await snapshot();
  await d1("UPDATE public_item SET passed_pdf = NULL WHERE id = ?1", refused.id);

  await showAs(hidden.m.id, hidden.id, "me");
  await showAs(narrowed.m.id, narrowed.id, "link");
  await downloads(noPdf.m.id, false);
  await power(off.m.id, false);
  const other = crypto.randomUUID();
  await link(swapped.m.id, other);
  await d1("UPDATE public_item SET link_id = ?2, passed_id = ?2 WHERE id = ?1", swapped.id, other);
  await d1("UPDATE public_page SET rev = rev + 1 WHERE user_id = ?1", swapped.m.id);
  for (const p of [hidden, narrowed, noPdf, off, swapped]) expect(await settle(setup, p.m.id)).toBe(true);

  await restore();
  await lift();
  await jobs();
  expect(await held()).toBe(false);
  // As the nightly comparison does for every page: whatever the rows let out is out by now.
  for (const p of [same, narrowed, noPdf, hidden, off, swapped]) await settle(setup, p.m.id);

  expect(await itemAt(same.slug)).toMatchObject({ is: "file", pdf: true, page: same.name });
  expect(await pageAt(same.name)).toMatchObject({ about: "Before", items: [{ slug: same.slug }] });
  expect((await itemAt(hidden.slug))?.is).toBe("gone");
  expect(await pageAt(hidden.name)).toMatchObject({ is: "page", items: [] });
  expect(await itemAt(narrowed.slug)).toMatchObject({ is: "file", page: null, pdf: true });
  expect(await pageAt(narrowed.name)).toMatchObject({ is: "page", items: [] });
  expect(await itemAt(noPdf.slug)).toMatchObject({ is: "file", pdf: false });
  await downloads(refused.m.id, true);
  await settle(setup, refused.m.id);
  expect(await itemAt(refused.slug)).toMatchObject({ is: "file", pdf: false });
  // The switch too, or the next copy has the PDF again.
  expect(await d1("SELECT downloads FROM public_page WHERE id = ?1", noPdf.page)).toEqual([{ downloads: 0 }]);
  expect(await d1("SELECT downloads FROM public_page WHERE id = ?1", same.page)).toEqual([{ downloads: 1 }]);
  expect((await pageAt(off.name))?.is).toBe("gone");
  expect((await itemAt(swapped.slug))?.is).toBe("gone");

  // Shown again by its owner: at a new address, and only after a person has looked.
  await showAs(hidden.m.id, hidden.id, "page");
  await d1(`UPDATE public_item SET ${CLEAR} WHERE id = ?1`, hidden.id);
  await settle(setup, hidden.m.id);
  const [again] = await d1("SELECT slug FROM public_item WHERE id = ?1", hidden.id);
  expect(again?.slug).not.toBe(hidden.slug);
  expect(await itemAt(again?.slug as string)).toBeNull();
});

/** What an admin's Hide leaves. */
async function takeDown(p: Shown) {
  await d1("UPDATE public_item SET hidden_at = 1, hidden_why = 'admin' WHERE id = ?1", p.id);
  await d1("UPDATE public_page SET rev = rev + 1 WHERE user_id = ?1", p.m.id);
  expect(await settle(setup, p.m.id)).toBe(true);
  expect((await itemAt(p.slug))?.is).toBe("gone");
}
const turn = async (p: Shown, on: boolean) => {
  await power(p.m.id, on);
  await settle(setup, p.m.id);
};
const suspend = async (p: Shown, status: "suspended" | "active") => {
  await d1("UPDATE app_user SET status = ?2 WHERE id = ?1", p.m.id, status);
  await d1("UPDATE public_page SET rev = rev + 1 WHERE user_id = ?1", p.m.id);
  await settle(setup, p.m.id);
};
/** Every check answers clear, and the page is brought in step: what is not open now waits for a person. */
async function checked(p: Shown) {
  await d1(`UPDATE public_item SET ${CLEAR} WHERE user_id = ?1 AND check_state = 'waiting'`, p.m.id);
  await settle(setup, p.m.id);
  return { item: (await itemAt(p.slug))?.is ?? null, page: (await pageAt(p.name))?.is ?? null };
}

// Break: compare only what the rows would open, or let what they keep closed be opened by its owner alone.
it("what the restored rows keep closed waits for a new look before it opens: page off, name taken, suspended, files shut", async () => {
  const [offLink, offFile, name] = [await shown("link"), await shown("file"), await shown("link")];
  const [away, shut] = [await shown("link"), await shown("file")];
  for (const p of [offLink, offFile, name]) await turn(p, false);
  await suspend(away, "suspended");
  const late = await shown("link");
  let last = "";
  /** A link added to `late`'s page and looked over by its checks: the address it has for visitors. */
  const added = async () => {
    const id = crypto.randomUUID();
    await link(late.m.id, id);
    await d1("UPDATE library_link SET space = 'page' WHERE id = ?1", id);
    await confirmAll(late.m.id);
    await checked(late);
    const [item] = await d1("SELECT id, slug FROM public_item WHERE link_id = ?1", id);
    last = item?.id as string;
    return item?.slug as string;
  };
  const restore = await snapshot();
  expect((await itemAt(await added()))?.is).toBe("link");
  for (const p of [offLink, offFile, name]) await turn(p, true);
  await suspend(away, "active");
  for (const p of [offLink, away, shut]) await takeDown(p);
  await d1(`UPDATE public_item SET ${CLEAR} WHERE id = ?1`, offFile.id);
  await settle(setup, offFile.m.id);
  await takeDown(offFile);
  await d1("UPDATE public_name SET user_id = NULL, current = 0 WHERE name = ?1", name.name);
  await d1("UPDATE public_page SET rev = rev + 1 WHERE user_id = ?1", name.m.id);
  expect(await closeName(setup, name.name)).toBe(true);

  await restore();
  await suspend(away, "suspended");
  for (const key of missingFor("files", {}, 0)) await setSetting(key, null);
  await lift();
  await jobs();
  expect(await held()).toBe(false);
  await openFiles();
  for (const p of [offLink, offFile, name]) await turn(p, true);
  await suspend(away, "active");
  // The bucket shows these pages, and not what was on them.
  for (const p of [offLink, offFile, shut]) expect(await checked(p)).toEqual({ item: "gone", page: "page" });
  for (const p of [name, away]) expect(await checked(p)).toEqual({ item: "gone", page: "gone" });
  // The owner's choice stays, so a person's yes is all that is missing.
  expect(await d1("SELECT visibility FROM public_item WHERE id = ?1", shut.id)).toEqual([{ visibility: "page" }]);
  // The item made since has no row that tells whose it was, so any account's new link waits.
  expect(await itemAt(await added())).toBeNull();
  expect((await itemAt(late.slug))?.is).toBe("link");
  // Nor does an admin's yes to one let the next one out.
  const [page] = await d1("SELECT rev FROM public_page WHERE user_id = ?1", late.m.id);
  const yes = { action: "approve", reason: "fine", rev: page?.rev };
  const res = await api(`/api/admin/public/items/${last}`, { body: yes, ...cookie((await admin()).sid) });
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  expect(await itemAt(await added())).toBeNull();
});

// Break: take the lift first and compare after, and a bucket that cannot be read opens everything.
it("the hold stays while the bucket cannot be read", async () => {
  const p = await shown("link");
  const restore = await snapshot();
  await showAs(p.m.id, p.id, "me");
  await settle(setup, p.m.id);
  await restore();
  await lift();
  const down = async () => Promise.reject(new Error("down"));
  await jobs({ PUBLIC_PAGES: { get: down, head: down, list: down, put: down, delete: down } });
  expect(await held()).toBe(true);
  await jobs({ PUBLIC_PAGES: undefined });
  expect(await held()).toBe(true);
  await jobs();
  expect(await held()).toBe(false);
  expect((await itemAt(p.slug))?.is).toBe("gone");
});

// Break: start from the first page each run, or go on where an earlier hold stopped, and pages are left out for good.
it("many pages are compared over several runs, each going on where the last one stopped", async () => {
  const all = [await shown("link"), await shown("link"), await shown("link")];
  const restore = await snapshot();
  for (const p of all) {
    await showAs(p.m.id, p.id, "me");
    await settle(setup, p.m.id);
  }
  await restore();
  const open = async () =>
    (await d1("SELECT id FROM public_item WHERE visibility = 'page'")).filter((r) => all.some((p) => p.id === r.id))
      .length;
  const runsOf = async (hold: string) => {
    for (let n = 1; n < 100; n++) if (await keepStricter(env, hold, { manifests: 1 })) return n;
    throw new Error("never done");
  };
  expect(await runsOf("hold")).toBeGreaterThan(all.length);
  expect(await open()).toBe(0);
});
