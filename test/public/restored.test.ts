// A database put back to an earlier state, and what visitors can open once its hold is lifted: read from the public
// bucket, which no restore touches, after the Worker's own five-minute jobs.
import { createScheduledController } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { beforeAll, expect, it } from "vitest";
import { atItem, atPage, copyKey, decode, itemKey, PUBLIC_KINDS, pageKey } from "../../src/shared/public/manifest.ts";
import worker from "../../src/worker/index.ts";
import { missingFor } from "../../src/worker/public/gate.ts";
import { closeName, type PublicBucket, settle } from "../../src/worker/public/project.ts";
import { keepStricter } from "../../src/worker/public/restored.ts";
import {
  answerName,
  changeItem,
  changePage,
  claimName,
  itemIn,
  letName,
  readRows,
  showItems,
} from "../../src/worker/public/store.ts";
import { admin, api, cookie, d1, member } from "../harness.ts";
import { libraryFile } from "../library-live.ts";
import { CLEAR, newName, openFiles, openPublic, putOnPage, setSetting, setup } from "../public-live.ts";

const bucket = (env as unknown as { PUBLIC_PAGES: PublicBucket }).PUBLIC_PAGES;
const PEPPER = "k".repeat(40);
const DAY = 86_400_000;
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
    const answers = "pdf = 1, text = 1, text_state = 'none', passed_pdf = 1, copy_pdf = 1";
    await d1(`UPDATE public_item SET ${answers} WHERE id = ?1`, p.id);
    await changePage(setup.db, m.id, { about: "Before" }, Date.now());
    await settle(setup, m.id);
    expect(await itemAt(p.slug)).toMatchObject({ is: "file", pdf: true });
  }
  return p;
}
type Shown = Awaited<ReturnType<typeof shown>>;

async function change(p: Shown, to: Parameters<typeof changeItem>[3]) {
  const item = itemIn(await readRows(setup.db, p.m.id, PUBLIC_KINDS), p.id);
  if (!item) throw new Error("no item");
  await changeItem(setup.db, p.m.id, item, to, Date.now());
}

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
  const [hidden, off, taken] = [await shown("link"), await shown("link"), await shown("link")];
  const [renamed, swapped, reworded] = [await shown("link"), await shown("link"), await shown("link")];
  const later = await member();
  const restore = await snapshot();

  await change(hidden, { visibility: "me" });
  await change(narrowed, { visibility: "link" });
  await change(noPdf, { pdf: false });
  await changePage(setup.db, off.m.id, { on: false }, Date.now());
  await d1("UPDATE public_name SET user_id = NULL, current = 0 WHERE name = ?1", taken.name);
  await d1("UPDATE public_page SET rev = rev + 1 WHERE user_id = ?1", taken.m.id);
  expect(await closeName(setup, taken.name)).toBe(true);
  const [renamedTo, laterName] = [newName(), newName()];
  expect(await claimName(setup.db, renamed.m.id, renamedTo, Date.now(), PEPPER)).toBe("looking");
  await setup.db.batch(letName(setup.db, renamed.m.id, Date.now()));
  const other = crypto.randomUUID();
  await link(swapped.m.id, other);
  await d1("UPDATE public_item SET link_id = ?2, passed_id = ?2 WHERE id = ?1", swapped.id, other);
  await d1("UPDATE public_page SET rev = rev + 1 WHERE user_id = ?1", swapped.m.id);
  await change(reworded, { title: "Without the phone number" });
  await changePage(setup.db, reworded.m.id, { about: "Shorter" }, Date.now());
  for (const p of [hidden, narrowed, noPdf, off, taken, renamed, swapped, reworded])
    expect(await settle(setup, p.m.id)).toBe(true);
  // A name whose page the restored rows do not know.
  expect(await claimName(setup.db, later.id, laterName, Date.now(), PEPPER)).toBe("yours");
  await changePage(setup.db, later.id, { on: true }, Date.now());
  await d1("UPDATE public_page SET reviewed_at = 1 WHERE user_id = ?1", later.id);
  await settle(setup, later.id);
  expect((await pageAt(laterName))?.is).toBe("page");

  await restore();
  await lift();
  await jobs();
  expect(await held()).toBe(false);
  // As the nightly comparison does for every page: whatever the rows let out is out by now.
  for (const p of [same, narrowed, noPdf, hidden, off, taken, renamed, swapped, reworded]) await settle(setup, p.m.id);

  expect(await itemAt(same.slug)).toMatchObject({ is: "file", pdf: true, page: same.name });
  expect(await pageAt(same.name)).toMatchObject({ about: "Before", sections: [{ lines: [{ slug: same.slug }] }] });
  expect((await itemAt(hidden.slug))?.is).toBe("gone");
  expect(await pageAt(hidden.name)).toMatchObject({ is: "page", sections: [] });
  expect(await itemAt(narrowed.slug)).toMatchObject({ is: "file", page: null, pdf: true });
  expect(await pageAt(narrowed.name)).toMatchObject({ is: "page", sections: [] });
  expect(await itemAt(noPdf.slug)).toMatchObject({ is: "file", pdf: false });
  // The answer too, or the next copy has the PDF again.
  expect(await d1("SELECT pdf, text FROM public_item WHERE id = ?1", noPdf.id)).toEqual([{ pdf: 0, text: 0 }]);
  for (const p of [off, taken, renamed]) expect((await pageAt(p.name))?.is, p.name).toBe("gone");
  expect((await itemAt(swapped.slug))?.is).toBe("gone");
  expect(await itemAt(reworded.slug)).toMatchObject({ title: "Without the phone number" });
  expect(await pageAt(reworded.name)).toMatchObject({ about: "Shorter" });

  // Shown again by its owner: at a new address, and only after a person has looked.
  await change(hidden, { visibility: "page" });
  await d1(`UPDATE public_item SET ${CLEAR} WHERE id = ?1`, hidden.id);
  await changePage(setup.db, taken.m.id, { on: true }, Date.now());
  for (const p of [hidden, taken]) await settle(setup, p.m.id);
  const [again] = await d1("SELECT slug FROM public_item WHERE id = ?1", hidden.id);
  expect(again?.slug).not.toBe(hidden.slug);
  expect(await itemAt(again?.slug as string)).toBeNull();
  expect((await pageAt(taken.name))?.is).toBe("gone");

  // A name in use since goes to nobody else, and back to its owner.
  const answer = (id: string, name: string) => answerName(setup.db, id, name, Date.now() + 31 * DAY, PEPPER);
  expect(await answer(same.m.id, renamedTo)).toBe("taken");
  expect(await answer(same.m.id, laterName)).toBe("taken");
  expect(await answer(renamed.m.id, renamedTo)).toBe("free");
});

/** What an admin's Hide leaves. */
async function takeDown(p: Shown) {
  await d1("UPDATE public_item SET hidden_at = 1, hidden_why = 'admin' WHERE id = ?1", p.id);
  await d1("UPDATE public_page SET rev = rev + 1 WHERE user_id = ?1", p.m.id);
  expect(await settle(setup, p.m.id)).toBe(true);
  expect((await itemAt(p.slug))?.is).toBe("gone");
}
const turn = async (p: Shown, on: boolean) => {
  await changePage(setup.db, p.m.id, { on }, Date.now());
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
it("what the restored rows keep closed waits for a new look before it opens: page off, name taken, suspended, files shut, private", async () => {
  const [offLink, offFile, name] = [await shown("link"), await shown("file"), await shown("link")];
  const [away, shut] = [await shown("link"), await shown("file")];
  for (const p of [offLink, offFile, name]) await turn(p, false);
  await suspend(away, "suspended");
  const own = [await shown("link"), await shown("file")];
  for (const p of own) await change(p, { visibility: "me" });
  for (const p of own) await settle(setup, p.m.id);
  const restore = await snapshot();
  /** Shown again by its owner: whether visitors have it, at the address it now has. */
  const reopened = async (p: Shown) => {
    await change(p, { visibility: "page", violence: false });
    await checked(p);
    const [row] = await d1("SELECT slug FROM public_item WHERE id = ?1", p.id);
    const now = { ...p, slug: row?.slug as string };
    return { now, open: ((await itemAt(now.slug))?.is ?? "gone") !== "gone" };
  };
  for (const p of own) {
    const { now, open } = await reopened(p);
    expect(open).toBe(true);
    await takeDown(now);
  }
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
  for (const p of own) expect((await reopened(p)).open).toBe(false);
  // The owner's choice stays, so a person's yes is all that is missing.
  expect(await d1("SELECT visibility FROM public_item WHERE id = ?1", shut.id)).toEqual([{ visibility: "page" }]);
});

// Break: wait for the nightly comparison, or ask `live_at` alone whether a link was ever up.
it("what is open though the rows close it is closed before the lift, and a link taken down since waits when shared again", async () => {
  const [off, waited, late] = [await shown("link"), await shown("link"), await shown("link")];
  await turn(off, false);
  await d1("UPDATE public_item SET check_state = 'waiting', live_at = NULL WHERE id = ?1", waited.id);
  let last = "";
  const added = async () => {
    const id = crypto.randomUUID();
    await link(late.m.id, id);
    const rows = await readRows(setup.db, late.m.id, PUBLIC_KINDS);
    if (!rows) throw new Error("no page");
    const ask = { links: [id], visibility: "page" as const, section: null };
    const done = await showItems(setup.db, late.m.id, rows, ask, PUBLIC_KINDS, Date.now());
    if (!done.ok) throw new Error(done.error);
    last = done.ids[0] as string;
    await checked(late);
    const [item] = await d1("SELECT slug FROM public_item WHERE id = ?1", done.ids[0]);
    return item?.slug as string;
  };
  const restore = await snapshot();
  await turn(off, true);
  expect([await pageAt(off.name), await itemAt(off.slug)]).toMatchObject([{ is: "page" }, { is: "link" }]);
  await d1(`UPDATE public_item SET ${CLEAR} WHERE id = ?1`, waited.id);
  await turn(waited, true);
  await takeDown(waited);
  const since = await added();
  expect((await itemAt(since))?.is).toBe("link");

  await restore();
  await lift();
  await jobs();
  expect([await pageAt(off.name), await itemAt(off.slug), await itemAt(since)]).toMatchObject(
    Array(3).fill({ is: "gone" }),
  );
  await change(waited, { visibility: "page" });
  await checked(waited);
  const [again] = await d1("SELECT slug FROM public_item WHERE id = ?1", waited.id);
  expect((await itemAt(again?.slug as string))?.is ?? null).toBeNull();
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
  await change(p, { visibility: "me" });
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
    await change(p, { visibility: "me" });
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

  await restore();
  for (let n = 0; n < 100 && (await open()) > 0; n++) await keepStricter(env, "hold", { manifests: 1 });
  expect(await d1("SELECT 1 FROM setting WHERE key = 'restore_guard_public'")).toHaveLength(1);
  await restore();
  await runsOf("another hold");
  expect(await open()).toBe(0);
});
