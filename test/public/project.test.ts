// The projector and its jobs over the real tables and a real bucket: what visitors could open after each step. A check
// is stood in for by the row it would write.
import { env } from "cloudflare:workers";
import { beforeEach, expect, it } from "vitest";
import { HOUR_MS } from "../../public/js/shared/units.js";
import {
  atItem,
  atPage,
  copyKey,
  decode,
  encode,
  itemKey,
  PUBLIC_KINDS,
  pageKey,
} from "../../src/shared/public/manifest.ts";
import { sha256Hex } from "../../src/worker/ids.ts";
import { changePage } from "../../src/worker/public/draft.ts";
import { changeSource, setVisibility, textMade } from "../../src/worker/public/items.ts";
import {
  asApproved,
  type PublicBucket,
  type PublicSetup,
  project,
  settle,
  setupOf,
} from "../../src/worker/public/project.ts";
import { currentName, itemIn, type Rows, readRows, type Visibility } from "../../src/worker/public/rows.ts";
import { DOWNLOADS, EXTRAS_WAIT, ITEM_FROM } from "../../src/worker/public/rule.ts";
import { comparePublic, sweepPublic } from "../../src/worker/public/sweep.ts";
import { adminItems } from "../../src/worker/public/view.ts";
import { d1, member } from "../harness.ts";
import { libraryFile } from "../library-live.ts";
import { byHand, CLEAR, confirmed } from "../public-live.ts";

const bucket = (env as unknown as { PUBLIC_PAGES: PublicBucket }).PUBLIC_PAGES;
const site = { kinds: PUBLIC_KINDS, origin: "https://pages.test" };
const setup = setupOf(env, site) as PublicSetup;
/** The same, with a step before each call to the bucket: a pause, or an error. `wrote` gets every put that held. */
const through = (before: (op: string, key: string) => Promise<void> | void, wrote: string[] = []): PublicSetup => ({
  ...setup,
  pages: {
    get: async (key) => {
      await before("get", key);
      return bucket.get(key);
    },
    head: (key) => bucket.head(key),
    put: async (key, value, options) => {
      await before("put", key);
      const done = await bucket.put(key, value, options);
      if (done) wrote.push(`${key} ${value}`);
      return done;
    },
    list: (options) => bucket.list(options),
    delete: (keys) => bucket.delete(keys),
  },
});

const stored = async (key: string) => (await bucket.get(key))?.text();
const item = async (slug: string) => decode(atItem, await stored(itemKey(slug)));
const page = async (name: string) => decode(atPage, await stored(pageKey(name)));
const keys = async (prefix: string) => (await bucket.list({ prefix })).objects.map((o) => o.key);
/** The nightly comparison walks every page there is, so each test starts with none. */
beforeEach(async () => {
  for (const table of ["public_item", "public_section", "public_name", "public_page", "public_gone"])
    await d1(`DELETE FROM ${table}`);
  for (let all = await keys(""); all.length > 0; all = await keys("")) await bucket.delete(all);
});

const rowsOf = async (userId: string) => (await readRows(setup.db, userId, PUBLIC_KINDS)) as Rows;
const only = async (userId: string) => {
  const row = (await rowsOf(userId)).items[0];
  if (!row) throw new Error("no item");
  return row;
};
const touch = (userId: string) =>
  d1("UPDATE public_page SET rev = max(rev + 1, ?2) WHERE user_id = ?1", userId, Date.now());

/** A finished conversion with everything it stores, the private parts too. */
async function prepared(userId: string, over: { ext: string; image?: boolean }) {
  const file = await libraryFile(userId, { ext: over.ext, name: `secret draft.${over.ext}`, space: "page" });
  const slides = { v: 2, pages: [{ n: 1, w: 16, h: 9 }], offsets: { "480": [[0, 5]] }, timing: [{ hidden: true }] };
  const bodies: Record<string, string> = over.image
    ? { "t.webp": "thumb", "i/1920.jpg": "jpeg" }
    : { "t.webp": "thumb", "s/480.pack": "pages", "doc.pdf": "a pdf", "slides.json": JSON.stringify(slides) };
  for (const [path, body] of Object.entries(bodies)) await env.LIBRARY.put(`u/${userId}/${file.id}/v1/d/${path}`, body);
  const image = over.image === true;
  const outputs = {
    v: 1,
    groups: { slides: !image, pdf: !image, notes: !image, media: false, image },
    total: 1,
    rendered: 1,
    files: [...Object.entries(bodies), ...(image ? [] : [["notes.json", "private"] as const])].map(([path, body]) => ({
      path,
      size: body.length,
      sha256: "a".repeat(64),
    })),
    packs: image ? {} : { "480": { size: 5 } },
  };
  await d1(
    `INSERT INTO derived (file_id, version, owner_kind, status, outputs, attempts, created_at, updated_at)
     VALUES (?1, 1, 'library', 'done', ?2, 1, 1, 1)`,
    file.id,
    JSON.stringify(outputs),
  );
  return file;
}

/** A person has seen the files as they are now and let them through; a link needs that only after a takedown. */
const look = async (userId: string) => {
  await d1(
    `UPDATE public_item AS i SET passed_id = file_id, passed_text = text_hash,
       passed_pdf = CASE WHEN text_state IS NOT NULL AND ${DOWNLOADS} THEN 1 ELSE passed_pdf END WHERE user_id = ?1`,
    userId,
  );
  await touch(userId);
};
/** Checked, and looked at. */
const clear = async (userId: string) => {
  await d1(`UPDATE public_item SET ${CLEAR} WHERE user_id = ?1`, userId);
  await look(userId);
};

/** A link on the page's space, for a member to have or to be replaced by. */
const addLink = (userId: string, id: string, url: string, name: string) =>
  d1(
    "INSERT INTO library_link (id, user_id, url, name, space, created_at, updated_at) VALUES (?1, ?2, ?3, ?4, 'page', 1, 1)",
    ...[id, userId, url, name],
  );

/** A member whose page is on and looked at, with one file or link on it that visitors can open. */
async function shown(what: { ext: string; image?: boolean } | "link" = "link", lets = false) {
  const m = await member();
  let source = `link-${m.id}`;
  if (what === "link") await addLink(m.id, source, "https://example.org/a", "A site");
  else source = (await prepared(m.id, what)).id;
  const { name } = await confirmed(m.id, what === "link" ? "link" : "file", source);
  await d1("UPDATE public_page SET title = 'Ada Berg', on_at = 1, reviewed_at = 1 WHERE user_id = ?1", m.id);
  await downloads(m.id, lets);
  await clear(m.id);
  expect(await settle(setup, m.id)).toBe(true);
  const row = await only(m.id);
  expect((await item(row.slug))?.is).toBe(what === "link" ? "link" : "file");
  return { id: m.id, name, source, slug: row.slug, row };
}

interface To {
  visibility?: Visibility;
  title?: string;
  about?: string;
}
/** What Confirm would leave about the one item, by hand. */
async function setTo(userId: string, { visibility, ...to }: To): Promise<void> {
  const { id } = await only(userId);
  const set = Object.keys(to).map((column, i) => `${column} = ?${i + 2}`);
  const values = Object.values(to);
  const columns = setup.db.prepare(`UPDATE public_item SET ${set.join(", ")} WHERE id = ?1`);
  await byHand(
    userId,
    ...(visibility ? setVisibility(setup.db, userId, [id], visibility, Date.now()) : []),
    ...(set.length > 0 ? [columns.bind(id, ...values)] : []),
  );
}
const power = (userId: string, on: boolean) => changePage(setup.db, userId, { on }, Date.now());
/** The words and the PDF of the page's files. */
const downloads = (userId: string, on: boolean) => changePage(setup.db, userId, { downloads: on }, Date.now());
const replace = (userId: string, from: string, to: string) =>
  byHand(userId, changeSource(setup.db, userId, from, to, Date.now()));
const stateNow = async (userId: string) =>
  adminItems(await rowsOf(userId), site.origin, { now: Date.now(), failed: false })[0]?.state;

/** Resolves `reached` at the first call that `at` names, and holds every such call until `go`. `wrote` counts from there. */
function gate(at: (op: string, key: string) => boolean) {
  let reach = () => {};
  let go = () => {};
  const reached = new Promise<void>((r) => (reach = r));
  const open = new Promise<void>((r) => (go = r));
  let gone = false;
  const wrote: string[] = [];
  const slow = through(async (op, key) => {
    if (gone || !at(op, key)) return;
    wrote.length = 0;
    reach();
    await open;
  }, wrote);
  return {
    slow,
    reached,
    wrote,
    go: () => {
      gone = true;
      go();
    },
  };
}

// Break: leave the page as it was where its manifest cannot be made, or stop at the first part that cannot be written.
it("a page that cannot be written is closed, and the run says that it is not done", async () => {
  const p = await shown();
  await d1("UPDATE public_page SET about = ?2 WHERE user_id = ?1", p.id, "x".repeat(5_000));
  await setTo(p.id, { visibility: "me" });
  expect(await project(setup, p.id)).toBe(false);
  expect([(await page(p.name))?.is, (await item(p.slug))?.is]).toEqual(["gone", "gone"]);

  const other = await shown();
  await setTo(other.id, { visibility: "me" });
  const stuck = through(async (op, key) => {
    if (op === "put" && key === itemKey(other.slug)) throw new Error("R2 is away");
  });
  expect(await project(stuck, other.id)).toBe(false);
  expect(await page(other.name)).toMatchObject({ is: "page", items: [] });
});

it("a change made while a run is writing is not counted as done by it", async () => {
  const p = await shown();
  await setTo(p.id, { title: "Older" });
  const held = gate((op, key) => op === "put" && key === itemKey(p.slug));
  const run = project(held.slow, p.id);
  await held.reached;
  await setTo(p.id, { title: "Newer" });
  held.go();
  expect(await run).toBe(true);
  expect(await item(p.slug)).toMatchObject({ title: "Newer" });
});

// One conditional write guards the item, the page and the words.
it("an older run cannot open what was closed twice in the meantime, though both closings read the same", async () => {
  // Nor write older text over newer, paused between its reads or before its write.
  for (const op of ["get", "put"]) {
    const q = await shown();
    await setTo(q.id, { title: "Older" });
    const paused = gate((o, key) => o === op && (op === "get" || key === itemKey(q.slug)));
    const stale = project(paused.slow, q.id);
    await paused.reached;
    await setTo(q.id, { title: "Newer" });
    expect(await project(setup, q.id)).toBe(true);
    paused.go();
    expect(await stale).toBe(true);
    // Not even for a moment: a run that wrote the older text and mended it after would end the same.
    expect(
      paused.wrote.filter((text) => text.includes("Older")),
      op,
    ).toEqual([]);
    expect(await item(q.slug), op).toMatchObject({ is: "link", title: "Newer" });
    expect(await page(q.name), op).toMatchObject({ items: [{ title: "Newer" }] });
  }

  // Nor open a page that was turned off twice.
  const turned = await shown();
  await power(turned.id, false);
  expect(await project(setup, turned.id)).toBe(true);
  await power(turned.id, true);
  const waiting = gate((op, key) => op === "put" && key === pageKey(turned.name));
  const earlier = project(waiting.slow, turned.id);
  await waiting.reached;
  await power(turned.id, false);
  expect(await project(setup, turned.id)).toBe(true);
  waiting.go();
  await earlier;
  expect(waiting.wrote.filter((text) => text.includes("Ada Berg"))).toEqual([]);
  expect((await page(turned.name))?.is).toBe("gone");

  // Nor add older words over newer ones.
  const deck = await shown({ ext: "pptx" });
  await downloads(deck.id, true);
  const out = async (text: string) => {
    await words(deck.id, deck.source, text);
    await look(deck.id);
  };
  await out("Older words");
  const adding = gate((op, key) => op === "put" && key.endsWith("text.json"));
  const slower = settle(adding.slow, deck.id);
  await adding.reached;
  await out("Newer words");
  expect(await settle(setup, deck.id)).toBe(true);
  adding.go();
  await slower;
  expect(await item(deck.slug)).toMatchObject({ is: "file", text: true });
  expect(await stored(copyKey(deck.slug, deck.row.copy_key as string, "text.json"))).toContain("Newer words");

  const p = await shown();
  const trash = "UPDATE public_item SET visibility = 'me', visibility_was = 'page' WHERE user_id = ?1";
  const off = async () => {
    await d1(trash, p.id);
    await touch(p.id);
    expect(await project(setup, p.id)).toBe(true);
    expect((await item(p.slug))?.is).toBe("gone");
  };
  await off();
  await setTo(p.id, { visibility: "page" });
  const held = gate((op, key) => op === "put" && key === itemKey(p.slug));
  const older = project(held.slow, p.id);
  await held.reached;
  await off();
  held.go();
  await older;
  expect(held.wrote.filter((text) => text.includes("example.org"))).toEqual([]);
  expect((await item(p.slug))?.is).toBe("gone");
  expect((await only(p.id)).live_at).toBeNull();
  expect(await page(p.name)).toMatchObject({ is: "page", items: [] });
});

it("one sweep closes what a writer changed behind the page's back, on the page and by its link", async () => {
  const [account, trash, disabled] = [await shown(), await shown(), await shown({ ext: "pptx" })];
  await d1("UPDATE app_user SET suspended_at = 1 WHERE id = ?1", account.id);
  await d1("UPDATE library_link SET trashed_at = 1 WHERE id = ?1", trash.source);
  await d1("UPDATE library_file SET disabled_at = 1 WHERE id = ?1", disabled.source);
  // A stopped account takes down a page with nothing on it too.
  const bare = await shown();
  await setTo(bare.id, { visibility: "me" });
  await project(setup, bare.id);
  await d1("UPDATE app_user SET suspended_at = 1 WHERE id = ?1", bare.id);
  await sweepPublic(setup);
  expect((await page(bare.name))?.is).toBe("gone");
  for (const p of [account, trash, disabled]) expect((await item(p.slug))?.is).toBe("gone");
  expect((await page(account.name))?.is).toBe("gone");
  expect(await page(trash.name)).toMatchObject({ is: "page", items: [] });
  expect(await keys(`copy/${disabled.slug}/`)).toEqual([]);
  // Put right again, it comes back by itself, from a new copy.
  await d1("UPDATE library_file SET disabled_at = NULL WHERE id = ?1", disabled.source);
  await sweepPublic(setup);
  const back = await only(disabled.id);
  expect(await item(disabled.slug)).toMatchObject({ is: "file", copy: back.copy_key });
  expect(back.copy_key).not.toBe(disabled.row.copy_key);
});

it("a copy holds the pictures bloop made and, where the owner said so, the PDF: nothing else", async () => {
  const deck = await shown({ ext: "pptx" });
  const names = async (p: { slug: string }) =>
    (await keys(`copy/${p.slug}/`)).map((k) => k.split("/").slice(3).join("/")).toSorted();
  expect(await names(deck)).toEqual(["s/480.pack", "t.webp"]);
  const manifest = await item(deck.slug);
  expect(manifest).toMatchObject({ is: "file", pdf: false, pages: [{ w: 16, h: 9 }], packs: { "480": [[0, 5]] } });
  expect(JSON.stringify([manifest, await page(deck.name)])).not.toMatch(/hidden|private|v1\/|library/);

  await setTo(deck.id, { about: "Four cells" });
  expect(await project(setup, deck.id)).toBe(true);
  expect(await item(deck.slug)).toMatchObject({ about: "Four cells", text: false });
  await downloads(deck.id, true);
  await setup.db.batch(textMade(setup.db, deck.source, "none", null, Date.now()));
  await look(deck.id);
  expect(await settle(setup, deck.id)).toBe(true);
  // In the same copy: a reader who has the file open keeps the addresses of its slides.
  expect((await only(deck.id)).copy_key).toBe(deck.row.copy_key);
  expect(await names(deck)).toEqual(["doc.pdf", "s/480.pack", "t.webp"]);
  expect(await item(deck.slug)).toMatchObject({ pdf: true, pdfBytes: "a pdf".length, about: null });
  await downloads(deck.id, false);
  expect(await project(setup, deck.id)).toBe(true);
  expect(await names(deck)).not.toContain("doc.pdf");
  expect(await item(deck.slug)).toMatchObject({ pdf: false });
  // Yes again, before anything else ran: the look at this PDF still counts, and it is copied again.
  await downloads(deck.id, true);
  expect(await settle(setup, deck.id)).toBe(true);
  expect(await item(deck.slug)).toMatchObject({ pdf: true });

  const image = await shown({ ext: "heic", image: true });
  expect(await names(image)).toEqual(["i/1920.jpg", "t.webp"]);
  expect(await item(image.slug)).toMatchObject({ kind: "image", image: [1920], pages: [], pdf: false });
});

/** What the job does: the object beside the file's outputs, then the row. */
async function words(userId: string, fileId: string, text = "Hidden under a box"): Promise<string> {
  const body = JSON.stringify({ v: 1, pages: [{ n: 1, text, cut: false }] });
  await env.LIBRARY.put(`u/${userId}/${fileId}/v1/c/text.json`, body);
  const hash = await sha256Hex(body);
  await setup.db.batch(textMade(setup.db, fileId, "made", hash, Date.now()));
  return hash;
}

it("the pictures stay while words or a PDF wait for a look, and neither goes out before it", async () => {
  const p = await shown({ ext: "pptx" });
  /** After each step visitors have the same pictures at the same addresses; what of the rest is out, and what waits. */
  const now = async () => {
    await settle(setup, p.id);
    const at = await item(p.slug);
    expect(at).toMatchObject({ is: "file", copy: p.row.copy_key, packs: { "480": [[0, 5]] } });
    expect(await page(p.name)).toMatchObject({ items: [{ kind: "deck", copy: p.row.copy_key }] });
    const { text, pdf } = at as { text: boolean; pdf: boolean };
    const kept = (await keys(`copy/${p.slug}/`)).flatMap((k) => k.match(/(doc\.pdf|text\.json)$/)?.[1] ?? []);
    expect(kept.toSorted()).toEqual([...(pdf ? ["doc.pdf"] : []), ...(text ? ["text.json"] : [])]);
    const [row] = await d1(`SELECT ${EXTRAS_WAIT} AS waits FROM ${ITEM_FROM} WHERE i.user_id = ?1`, p.id);
    expect(await stateNow(p.id)).toBe("live");
    return { text, pdf, waits: row?.waits === 1 };
  };
  const none = { text: false, pdf: false };

  await downloads(p.id, true);
  await words(p.id, p.source);
  expect(await now()).toEqual({ ...none, waits: true });
  await look(p.id);
  expect(await now()).toEqual({ text: true, pdf: true, waits: false });
  expect(await stored(itemKey(p.slug))).not.toContain("Hidden");

  // The PDF alone waits: its words are the ones that were seen.
  await d1("UPDATE public_item SET passed_pdf = NULL WHERE user_id = ?1", p.id);
  await touch(p.id);
  expect(await now()).toEqual({ text: true, pdf: false, waits: true });
  await look(p.id);
  expect(await now()).toEqual({ text: true, pdf: true, waits: false });

  // Other words: nobody has seen them, and the PDF has them in it.
  await words(p.id, p.source, "Other words");
  expect(await now()).toEqual({ ...none, waits: true });
  await d1("UPDATE public_item SET passed_text = 'no:' || text_hash WHERE user_id = ?1", p.id);
  await touch(p.id);
  expect(await now()).toEqual({ ...none, waits: false });
  // What was left out is these words; the next ones are a person's to see.
  await words(p.id, p.source, "Third words");
  expect(await now()).toEqual({ ...none, waits: true });

  // A PDF of a file with no words waits for a look too.
  for (const made of ["none", "failed"] as const) {
    await setup.db.batch(textMade(setup.db, p.source, made, null, Date.now()));
    await d1("UPDATE public_item SET passed_pdf = NULL WHERE user_id = ?1", p.id);
    await touch(p.id);
    expect(await now(), made).toEqual({ ...none, waits: true });
  }
  await look(p.id);
  expect(await now()).toEqual({ text: false, pdf: true, waits: false });
});

it("a replaced file is closed until it is checked and a person has seen it, and opens at the same address", async () => {
  const p = await shown({ ext: "pptx" });
  const next = await prepared(p.id, { ext: "pptx" });
  await d1("UPDATE public_item SET kept_at = 1, passed_id = file_id WHERE user_id = ?1", p.id);
  await d1(
    "UPDATE public_item SET text_state = 'made', text_hash = 'h', passed_text = 'h', passed_pdf = 1 WHERE user_id = ?1",
    p.id,
  );
  await replace(p.id, p.source, next.id);
  // What a person decided was about the old one.
  const row = "SELECT file_id, kept_at, passed_id, passed_text, passed_pdf FROM public_item WHERE user_id = ?1";
  expect(await d1(row, p.id)).toEqual([
    { file_id: next.id, kept_at: null, passed_id: p.source, passed_text: null, passed_pdf: null },
  ]);
  expect(await only(p.id)).toMatchObject({ text_state: null, text_hash: null });
  const closed = async () => {
    expect(await settle(setup, p.id)).toBe(true);
    expect(["gone", "updating"]).toContain((await item(p.slug))?.is);
  };
  await closed();
  // The old file's copy is gone, and none of the new one is made before its check.
  expect(await keys(`copy/${p.slug}/`)).toEqual([]);
  // A clear check alone opens nothing: the copy made for the person's look is named to no visitor.
  await d1(`UPDATE public_item SET ${CLEAR} WHERE user_id = ?1`, p.id);
  await touch(p.id);
  await closed();
  await look(p.id);
  expect(await settle(setup, p.id)).toBe(true);
  expect(await item(p.slug)).toMatchObject({ is: "file", copy: (await only(p.id)).copy_key });

  // A link that another one replaces is checked and looked at again, at the same place.
  const linked = await shown();
  await d1("UPDATE public_item SET kept_at = 1, passed_id = link_id WHERE user_id = ?1", linked.id);
  const after = `next-${linked.id}`;
  await addLink(linked.id, after, "https://example.org/b", "B");
  await replace(linked.id, linked.source, after);
  expect(await project(setup, linked.id)).toBe(true);
  expect(await stored(itemKey(linked.slug))).not.toContain("example.org");
  expect((await item(linked.slug))?.is).toBe("updating");
  expect(await d1("SELECT kept_at, passed_id, link_id FROM public_item WHERE user_id = ?1", linked.id)).toEqual([
    { kept_at: null, passed_id: null, link_id: after },
  ]);
});

it("new content is checked anew and lifts no takedown, and what a check refused stays refused", async () => {
  const p = await shown({ ext: "pptx" });
  const row = "SELECT check_state, check_key, checked_at, hidden_why, copy_key FROM public_item WHERE user_id = ?1";
  const replaced = async (set: string) => {
    await d1(`UPDATE public_item SET check_key = 'k', checked_at = 5, ${set} WHERE user_id = ?1`, p.id);
    const now = (await only(p.id)).file_id as string;
    await replace(p.id, now, (await prepared(p.id, { ext: "pptx" })).id);
    return (await d1(row, p.id))[0];
  };
  const fresh = { check_state: "waiting", check_key: null, checked_at: null, hidden_why: null, copy_key: null };
  expect(await replaced("hidden_why = 'hash_incomplete', check_state = 'waiting'")).toEqual(fresh);
  const taken = { ...fresh, check_key: "k", checked_at: 5, hidden_why: "admin" };
  expect(await replaced("hidden_why = 'admin', check_state = 'clear', hidden_at = 5")).toEqual(taken);
  expect(await replaced("hidden_why = 'hash_abuse', check_state = 'refused', hidden_at = 5")).toEqual({
    ...fresh,
    check_state: "refused",
    check_key: "k",
    checked_at: 5,
    hidden_why: "hash_abuse",
  });
  await project(setup, p.id);
  expect((await item(p.slug))?.is).toBe("gone");
});

// Break: count a clear answer without asking what it was given about.
// Break: count a clear answer without asking what it was given about.
it("what was taken down, replaced and put back opens by a check of what it has now: link", async () => {
  const p = await shown();
  const next = `next-${p.id}`;
  await addLink(p.id, next, "https://example.org/b", "B");
  const set = (sql: string) => d1(`UPDATE public_item SET ${sql} WHERE user_id = ?1`, p.id);
  await set("hidden_at = 5, hidden_why = 'admin'");
  await replace(p.id, p.source, next);
  // Put back and answered for; whatever the row says of a check, it was one of the old link.
  await set("hidden_at = NULL, hidden_why = NULL, visibility = 'page', calm_at = 6, check_state = 'clear'");
  await look(p.id);
  expect(await settle(setup, p.id)).toBe(true);
  expect(JSON.stringify(await item(p.slug))).not.toContain("example.org/b");
  expect(["gone", "updating"]).toContain((await item(p.slug))?.is);
  expect((await only(p.id)).check_state).toBe("waiting");
});

it("a look is drawn from what is checked and copied, and opens nothing", async () => {
  const p = await shown({ ext: "pptx" });
  await d1("UPDATE public_page SET reviewed_at = NULL WHERE user_id = ?1", p.id);
  await touch(p.id);
  await project(setup, p.id);
  const look = await asApproved(setup, p.id);
  expect(look?.page).toMatchObject({ name: p.name, items: [{ slug: p.slug, copy: p.row.copy_key }] });
  expect(look?.items).toMatchObject([{ is: "file", slug: p.slug, copy: p.row.copy_key }]);
  expect((await page(p.name))?.is).toBe("gone");
  await d1("UPDATE public_item SET check_state = 'review' WHERE user_id = ?1", p.id);
  expect((await asApproved(setup, p.id))?.items).toEqual([]);

  // The folder of a link no check has answered for is named: the approval lets the name out with it.
  const linked = await shown();
  const box = "b".repeat(22);
  await d1("INSERT INTO public_section (id, user_id, title, position) VALUES (?1, ?2, 'Box', 0)", box, linked.id);
  await d1(
    "UPDATE public_item SET section_id = ?1, check_state = 'review', live_at = NULL WHERE user_id = ?2",
    box,
    linked.id,
  );
  expect((await asApproved(setup, linked.id))?.page).toMatchObject({ folders: [{ title: "Box" }], items: [] });
});

it("the nightly comparison closes a manifest without a row and mends one that differs from its rows", async () => {
  const p = await shown();
  const live = (await stored(itemKey(p.slug))) as string;
  const [slug, name] = ["x".repeat(22), "nobody-here"];
  await comparePublic(setup);
  await bucket.put(itemKey(slug), live);
  await bucket.put(pageKey(name), (await stored(pageKey(p.name))) as string);
  await bucket.put(itemKey(p.slug), encode(atItem, { is: "gone" }));
  expect(await comparePublic(setup)).toMatchObject({ closed: 2 });
  expect((await item(slug))?.is).toBe("gone");
  expect((await page(name))?.is).toBe("gone");
  expect((await item(p.slug))?.is).toBe("link");
  await comparePublic(setup, Date.now() + 91 * 24 * HOUR_MS);
  expect(await stored(itemKey(slug))).toBeUndefined();

  // A copy without a live item is deleted, one in the making is spared.
  const deck = await shown({ ext: "pptx" });
  const copy = deck.row.copy_key as string;
  const stray = copyKey("s".repeat(22), "c".repeat(22), "t.webp");
  const older = copyKey(deck.slug, "o".repeat(22), "t.webp");
  const pdf = copyKey(deck.slug, copy, "doc.pdf");
  const text = copyKey(deck.slug, copy, "text.json");
  for (const key of [stray, older, pdf, text]) await bucket.put(key, "left over");
  await comparePublic(setup);
  expect(await keys(`copy/${deck.slug}/`)).toContain(older);
  await comparePublic(setup, Date.now() + 2 * HOUR_MS);
  expect(await keys("copy/ssss")).toEqual([]);
  expect((await keys(`copy/${deck.slug}/`)).toSorted()).toEqual([
    copyKey(deck.slug, copy, "s/480.pack"),
    copyKey(deck.slug, copy, "t.webp"),
  ]);
});

it("while a restored database is not compared yet, runs only take down", async () => {
  const [hide, open] = [await shown(), await shown()];
  await setTo(open.id, { visibility: "me" });
  await project(setup, open.id);
  const guard = await d1("SELECT value, updated_at FROM setting WHERE key = 'restore_guard'");
  await d1("DELETE FROM setting WHERE key = 'restore_guard'");
  try {
    await setTo(hide.id, { title: "Not yet" });
    expect(await project(setup, hide.id)).toBe(false);
    expect(await item(hide.slug)).toMatchObject({ title: "A site" });
    await setTo(hide.id, { visibility: "me" });
    await project(setup, hide.id);
    expect((await item(hide.slug))?.is).toBe("gone");
    expect(await page(hide.name)).toMatchObject({ is: "page", items: [] });
    await setTo(open.id, { visibility: "page" });
    expect(await settle(setup, open.id)).toBe(false);
    expect(await item((await only(open.id)).slug)).toBeNull();
    expect(await page(open.name)).toMatchObject({ items: [] });
  } finally {
    await d1(
      "INSERT INTO setting (key, value, updated_at) VALUES ('restore_guard', ?1, ?2)",
      guard[0]?.value,
      guard[0]?.updated_at,
    );
  }
  expect(await settle(setup, open.id)).toBe(true);
  expect((await item((await only(open.id)).slug))?.is).toBe("link");
});

it("a change late for a quarter of an hour fails the job, which is how an admin hears of it", async () => {
  const p = await shown();
  await setTo(p.id, { title: "Stuck" });
  const broken = through((op, key) => {
    if (op === "put" && key === pageKey(p.name)) throw new Error("R2 is away");
  });
  await sweepPublic(broken);
  await expect(sweepPublic(broken, Date.now() + HOUR_MS / 2)).rejects.toThrow("public pages late: 1");
  await sweepPublic(setup, Date.now() + HOUR_MS / 2);
  expect(itemIn(await rowsOf(p.id), p.row.id)?.title).toBe("Stuck");
  expect(currentName(await rowsOf(p.id))?.name).toBe(p.name);
  expect(await item(p.slug)).toMatchObject({ title: "Stuck" });
});
