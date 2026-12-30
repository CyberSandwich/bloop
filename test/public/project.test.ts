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
import type { Env } from "../../src/worker/env.ts";
import { sha256Hex } from "../../src/worker/ids.ts";
import {
  asApproved,
  closeName,
  type PublicBucket,
  type PublicSetup,
  project,
  settle,
  setupOf,
} from "../../src/worker/public/project.ts";
import { publisherOf } from "../../src/worker/public/publisher.ts";
import { EXTRAS_WAIT, ITEM_FROM } from "../../src/worker/public/rule.ts";
import {
  agreeText,
  changeItem,
  changePage,
  changeSource,
  claimName,
  currentName,
  itemIn,
  type Rows,
  readRows,
  showItems,
  textMade,
  viewOf,
} from "../../src/worker/public/store.ts";
import { comparePublic, sweepPublic } from "../../src/worker/public/sweep.ts";
import { d1, member } from "../harness.ts";
import { libraryFile } from "../library-live.ts";
import { CLEAR } from "../public-live.ts";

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
  const file = await libraryFile(userId, { ext: over.ext, name: `secret draft.${over.ext}` });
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
    `UPDATE public_item SET passed_id = file_id, passed_text = text_hash,
       passed_pdf = CASE WHEN pdf = 1 AND text_state IS NOT NULL THEN 1 ELSE passed_pdf END WHERE user_id = ?1`,
    userId,
  );
  await touch(userId);
};
/** Checked, and looked at. */
const clear = async (userId: string) => {
  await d1(`UPDATE public_item SET ${CLEAR} WHERE user_id = ?1`, userId);
  await look(userId);
};

let seq = 0;
/** A member whose page is on and looked at, with one file or link on it that visitors can open. */
async function shown(what: { ext: string; image?: boolean } | "link" = "link", pdf = false) {
  const m = await member();
  const letters = "abcdefghjkmnpqrstuwxyz"; // none that looks like another
  const name = `page-${letters[seq % 21]}${letters[Math.floor(seq++ / 21)]}`;
  expect(await claimName(setup.db, m.id, name, Date.now(), "pepper")).toBe("yours");
  await changePage(setup.db, m.id, { title: "Ada Berg", on: true }, Date.now());
  await d1("UPDATE public_page SET reviewed_at = 1 WHERE user_id = ?1", m.id);
  const ask = { visibility: "page" as const, section: null, pdf };
  let source = `link-${m.id}`;
  if (what === "link") {
    const row =
      "INSERT INTO library_link (id, user_id, url, name, created_at, updated_at) VALUES (?1, ?2, ?3, 'A site', 1, 1)";
    await d1(row, source, m.id, "https://example.org/a");
  } else source = (await prepared(m.id, what)).id;
  const sources = what === "link" ? { links: [source] } : { files: [source] };
  const done = await showItems(setup.db, m.id, await rowsOf(m.id), { ...ask, ...sources }, PUBLIC_KINDS, Date.now());
  expect(done.ok).toBe(true);
  await clear(m.id);
  expect(await settle(setup, m.id)).toBe(true);
  const row = await only(m.id);
  expect((await item(row.slug))?.is).toBe(what === "link" ? "link" : "file");
  return { id: m.id, name, source, slug: row.slug, row };
}

const setTo = async (userId: string, to: Parameters<typeof changeItem>[3]) =>
  changeItem(setup.db, userId, await only(userId), to, Date.now());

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

it("an older run paused between its reads, or before its write, does not write over a newer one", async () => {
  for (const op of ["get", "put"]) {
    const p = await shown();
    await setTo(p.id, { title: "Older" });
    const held = gate((o, key) => o === op && (op === "get" || key === itemKey(p.slug)));
    const older = project(held.slow, p.id);
    await held.reached;
    await setTo(p.id, { title: "Newer" });
    expect(await project(setup, p.id)).toBe(true);
    held.go();
    expect(await older).toBe(true);
    // Not even for a moment: a run that wrote the older text and mended it after would end the same.
    expect(
      held.wrote.filter((text) => text.includes("Older")),
      op,
    ).toEqual([]);
    expect(await item(p.slug), op).toMatchObject({ is: "link", title: "Newer" });
    expect(await page(p.name), op).toMatchObject({ sections: [{ lines: [{ title: "Newer" }] }] });
  }
});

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
  expect(await page(other.name)).toMatchObject({ is: "page", sections: [] });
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

it("an older run cannot open what was closed twice in the meantime, though both closings read the same", async () => {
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
  expect(await page(p.name)).toMatchObject({ is: "page", sections: [] });
});

it("nor a page that was turned off twice", async () => {
  const p = await shown();
  const turn = (on: boolean) => changePage(setup.db, p.id, { on }, Date.now());
  await turn(false);
  expect(await project(setup, p.id)).toBe(true);
  await turn(true);
  const held = gate((op, key) => op === "put" && key === pageKey(p.name));
  const older = project(held.slow, p.id);
  await held.reached;
  await turn(false);
  expect(await project(setup, p.id)).toBe(true);
  held.go();
  await older;
  expect(held.wrote.filter((text) => text.includes("Ada Berg"))).toEqual([]);
  expect((await page(p.name))?.is).toBe("gone");
});

it("one sweep closes what a writer changed behind the page's back, on the page and by its link", async () => {
  const [account, trash, disabled] = [await shown(), await shown(), await shown({ ext: "pptx" })];
  await d1("UPDATE app_user SET suspended_at = 1 WHERE id = ?1", account.id);
  await d1("UPDATE library_link SET trashed_at = 1 WHERE id = ?1", trash.source);
  await d1("UPDATE library_file SET disabled_at = 1 WHERE id = ?1", disabled.source);
  await sweepPublic(setup);
  for (const p of [account, trash, disabled]) expect((await item(p.slug))?.is).toBe("gone");
  expect((await page(account.name))?.is).toBe("gone");
  expect(await page(trash.name)).toMatchObject({ is: "page", sections: [] });
  expect(await keys(`copy/${disabled.slug}/`)).toEqual([]);
  // Put right again, it comes back by itself, from a new copy.
  await d1("UPDATE library_file SET disabled_at = NULL WHERE id = ?1", disabled.source);
  await sweepPublic(setup);
  const back = await only(disabled.id);
  expect(await item(disabled.slug)).toMatchObject({ is: "file", copy: back.copy_key });
  expect(back.copy_key).not.toBe(disabled.row.copy_key);
});

it("an account that is stopped takes down a page with nothing on it", async () => {
  const p = await shown();
  await setTo(p.id, { visibility: "me" });
  await project(setup, p.id);
  await d1("UPDATE app_user SET suspended_at = 1 WHERE id = ?1", p.id);
  await sweepPublic(setup);
  expect((await page(p.name))?.is).toBe("gone");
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
  await setTo(deck.id, { pdf: true });
  await setup.db.batch(textMade(setup.db, deck.source, "none", null, Date.now()));
  await look(deck.id);
  expect(await settle(setup, deck.id)).toBe(true);
  // In the same copy: a reader who has the file open keeps the addresses of its slides.
  expect((await only(deck.id)).copy_key).toBe(deck.row.copy_key);
  expect(await names(deck)).toEqual(["doc.pdf", "s/480.pack", "t.webp"]);
  expect(await item(deck.slug)).toMatchObject({ pdf: true, pdfBytes: "a pdf".length, about: null });
  await setTo(deck.id, { pdf: false });
  expect(await project(setup, deck.id)).toBe(true);
  expect(await names(deck)).not.toContain("doc.pdf");
  expect(await item(deck.slug)).toMatchObject({ pdf: false });
  // Yes again, before anything else ran: the look at this PDF still counts, and it is copied again.
  await setTo(deck.id, { pdf: true });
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

it("words go out only when the owner has read these very ones, and come down with a No", async () => {
  const p = await shown({ ext: "pptx" });
  const out = async () => (await keys(`copy/${p.slug}/`)).filter((k) => k.endsWith("text.json"));
  await setTo(p.id, { text: true });
  const hash = await words(p.id, p.source);
  // A copy made meanwhile does not take them along either.
  await d1("UPDATE public_item SET copy_key = NULL WHERE user_id = ?1", p.id);
  await touch(p.id);
  expect(await settle(setup, p.id)).toBe(true);
  expect([(await item(p.slug)) as { text?: boolean }, await out()]).toMatchObject([{ text: false }, []]);
  expect(await agreeText(setup.db, p.id, await only(p.id), "of others", Date.now())).toMatchObject({ ok: false });

  expect(await agreeText(setup.db, p.id, await only(p.id), hash, Date.now())).toMatchObject({ ok: true });
  await look(p.id);
  expect(await settle(setup, p.id)).toBe(true);
  expect(await item(p.slug)).toMatchObject({ is: "file", text: true });
  const [key = ""] = await out();
  expect(key).toContain((await only(p.id)).copy_key);
  expect(await stored(key)).toContain("Hidden under a box");
  expect(await stored(itemKey(p.slug))).not.toContain("Hidden");

  // Made again and different: what was read is not what would stand there.
  await words(p.id, p.source, "Something else");
  expect(await project(setup, p.id)).toBe(true);
  expect(await item(p.slug)).toMatchObject({ is: "file", text: false });
  expect(await out()).toEqual([]);

  await agreeText(setup.db, p.id, await only(p.id), (await only(p.id)).text_hash as string, Date.now());
  await look(p.id);
  await settle(setup, p.id);
  expect(await out()).toHaveLength(1);
  await setTo(p.id, { pdf: false });
  expect(await project(setup, p.id)).toBe(true);
  expect(await item(p.slug)).toMatchObject({ is: "file", text: false, pdf: false });
  expect(await out()).toEqual([]);
});

it("the pictures stay while words or a PDF wait for a look, and neither goes out before it", async () => {
  const p = await shown({ ext: "pptx" });
  /** After each step visitors have the same pictures at the same addresses; what of the rest is out, and what waits. */
  const now = async () => {
    await settle(setup, p.id);
    const at = await item(p.slug);
    expect(at).toMatchObject({ is: "file", copy: p.row.copy_key, packs: { "480": [[0, 5]] } });
    expect(await page(p.name)).toMatchObject({ sections: [{ lines: [{ kind: "deck", copy: p.row.copy_key }] }] });
    const { text, pdf } = at as { text: boolean; pdf: boolean };
    const kept = (await keys(`copy/${p.slug}/`)).flatMap((k) => k.match(/(doc\.pdf|text\.json)$/)?.[1] ?? []);
    expect(kept.toSorted()).toEqual([...(pdf ? ["doc.pdf"] : []), ...(text ? ["text.json"] : [])]);
    const [row] = await d1(`SELECT ${EXTRAS_WAIT} AS waits FROM ${ITEM_FROM} WHERE i.user_id = ?1`, p.id);
    const view = viewOf(await rowsOf(p.id), site, { now: Date.now(), failed: false }).sections[0]?.items[0];
    expect(view?.state).toBe("live");
    return { text, pdf, waits: row?.waits === 1, says: [view?.textState, view?.pdfState] };
  };
  const agree = async () =>
    agreeText(setup.db, p.id, await only(p.id), (await only(p.id)).text_hash as string, Date.now());
  const none = { text: false, pdf: false };

  await setTo(p.id, { text: true });
  await words(p.id, p.source);
  expect(await now()).toEqual({ ...none, waits: false, says: ["read", null] });
  await agree();
  expect(await now()).toEqual({ ...none, waits: true, says: ["waiting", null] });
  await look(p.id);
  expect(await now()).toEqual({ text: true, pdf: false, waits: false, says: ["on", null] });

  // The PDF alone waits: its words are the ones that were seen.
  await setTo(p.id, { pdf: true });
  expect(await now()).toEqual({ text: true, pdf: false, waits: true, says: ["on", "waiting"] });
  await look(p.id);
  expect(await now()).toEqual({ text: true, pdf: true, waits: false, says: ["on", null] });

  // Other words: nobody has seen them, and the PDF has them in it.
  await words(p.id, p.source, "Other words");
  expect(await now()).toEqual({ ...none, waits: true, says: ["waiting", "waiting"] });
  await d1("UPDATE public_item SET passed_text = 'no:' || text_hash WHERE user_id = ?1", p.id);
  await touch(p.id);
  expect(await now()).toEqual({ ...none, waits: false, says: ["refused", "refused"] });
  await setTo(p.id, { pdf: false, text: true });
  await agree();
  expect(await now()).toEqual({ ...none, waits: false, says: ["refused", null] });
  // What was left out is these words; the next ones are the owner's to read, then a person's.
  await words(p.id, p.source, "Third words");
  expect(await now()).toEqual({ ...none, waits: false, says: ["read", null] });
  await agree();
  expect(await now()).toEqual({ ...none, waits: true, says: ["waiting", null] });
});

it("a PDF of a file with no words waits for a look too, and one whose words are not made yet waits for them", async () => {
  const p = await shown({ ext: "pptx" }, true);
  const state = async () => {
    await settle(setup, p.id);
    const [row] = await d1(`SELECT ${EXTRAS_WAIT} AS waits FROM ${ITEM_FROM} WHERE i.user_id = ?1`, p.id);
    return [((await item(p.slug)) as { pdf: boolean }).pdf, row?.waits];
  };
  await d1("UPDATE public_item SET passed_pdf = 1 WHERE user_id = ?1", p.id);
  await touch(p.id);
  expect(await state()).toEqual([false, 0]);
  await d1("UPDATE public_item SET passed_pdf = NULL WHERE user_id = ?1", p.id);
  for (const made of ["none", "failed"] as const) {
    await setup.db.batch(textMade(setup.db, p.source, made, null, Date.now()));
    expect(await state(), made).toEqual([false, 1]);
  }
  await d1("UPDATE public_item SET passed_pdf = 0 WHERE user_id = ?1", p.id);
  await touch(p.id);
  expect(await state()).toEqual([false, 0]);
  await look(p.id);
  expect(await state()).toEqual([true, 0]);
});

it("the sweep adds what an approval let out, and no manifest offers other words than the copy has", async () => {
  const p = await shown({ ext: "pptx" });
  await setTo(p.id, { text: true });
  const letOut = async (text: string) => {
    await agreeText(setup.db, p.id, await only(p.id), await words(p.id, p.source, text), Date.now());
    await look(p.id);
    expect(await project(setup, p.id)).toBe(true);
    return ((await item(p.slug)) as { text: boolean }).text;
  };
  for (const text of ["First words", "Second words"]) {
    expect(await letOut(text)).toBe(false);
    await sweepPublic(setup);
    expect(await item(p.slug)).toMatchObject({ is: "file", text: true });
    expect(await stored(copyKey(p.slug, p.row.copy_key as string, "text.json"))).toContain(text);
  }
});

it("a paused run that adds older words does not put them over newer ones", async () => {
  const p = await shown({ ext: "pptx" });
  await setTo(p.id, { text: true });
  const out = async (text: string) => {
    const hash = await words(p.id, p.source, text);
    await agreeText(setup.db, p.id, await only(p.id), hash, Date.now());
    await look(p.id);
  };
  await out("Older words");
  const held = gate((op, key) => op === "put" && key.endsWith("text.json"));
  const older = settle(held.slow, p.id);
  await held.reached;
  await out("Newer words");
  expect(await settle(setup, p.id)).toBe(true);
  held.go();
  await older;
  expect(await item(p.slug)).toMatchObject({ is: "file", text: true });
  expect(await stored(copyKey(p.slug, p.row.copy_key as string, "text.json"))).toContain("Newer words");
});

it("an answer given while a copy is made is not lost, and words that cannot be read hold nothing up", async () => {
  const p = await shown({ ext: "pptx" });
  await setTo(p.id, { text: true });
  await words(p.id, p.source);
  await d1("UPDATE public_item SET copy_key = NULL WHERE user_id = ?1", p.id);
  await touch(p.id);
  const held = gate((op, key) => op === "put" && key.startsWith("copy/"));
  const run = settle(held.slow, p.id);
  await held.reached;
  await agreeText(setup.db, p.id, await only(p.id), (await only(p.id)).text_hash as string, Date.now());
  await look(p.id);
  held.go();
  await run;
  await sweepPublic(setup);
  expect(await item(p.slug)).toMatchObject({ is: "file", text: true });

  await env.LIBRARY.put(`u/${p.id}/${p.source}/v1/c/text.json`, "{");
  await d1("UPDATE public_item SET copy_key = NULL WHERE user_id = ?1", p.id);
  await touch(p.id);
  expect(await settle(setup, p.id)).toBe(true);
  expect(await item(p.slug)).toMatchObject({ is: "file", text: false });
  // Not tried again every five minutes.
  expect((await only(p.id)).extras_lack).toBe(0);
});

it("no copy is made before the check is clear", async () => {
  const p = await shown({ ext: "pptx" });
  await d1("UPDATE public_item SET check_state = 'review', copy_key = NULL, live_at = NULL WHERE user_id = ?1", p.id);
  await bucket.delete(await keys(`copy/${p.slug}/`));
  await touch(p.id);
  const wrote: string[] = [];
  await settle(
    through(() => {}, wrote),
    p.id,
  );
  expect(wrote.filter((text) => text.startsWith("copy/"))).toEqual([]);
});

it("a replaced file is closed and private: no look opens it, only its owner's answer with one, at the same address", async () => {
  const p = await shown({ ext: "pptx" });
  const next = await prepared(p.id, { ext: "pptx" });
  await d1("UPDATE public_item SET kept_at = 1, passed_id = file_id WHERE user_id = ?1", p.id);
  await d1(
    "UPDATE public_item SET text_state = 'made', text_hash = 'h', text_agreed = 'h', passed_text = 'h', passed_pdf = 1 WHERE user_id = ?1",
    p.id,
  );
  await setup.db.batch(changeSource(setup.db, p.id, p.source, next.id, Date.now()));
  // What a person decided was about the old one.
  const row = "SELECT file_id, kept_at, passed_id, passed_text, passed_pdf FROM public_item WHERE user_id = ?1";
  expect(await d1(row, p.id)).toEqual([
    { file_id: next.id, kept_at: null, passed_id: p.source, passed_text: null, passed_pdf: null },
  ]);
  expect(await only(p.id)).toMatchObject({ text_state: null, text_hash: null, text_agreed: null });
  const closed = async () => {
    expect(await settle(setup, p.id)).toBe(true);
    expect((await item(p.slug))?.is).toBe("gone");
    expect(JSON.stringify(await page(p.name))).not.toContain(p.slug);
    expect(await keys(`copy/${p.slug}/`)).toEqual([]);
    const view = viewOf(await rowsOf(p.id), site, { now: Date.now(), failed: false }).sections[0]?.items[0];
    expect(view).toMatchObject({ state: "private", visibility: "me", again: "page", replaced: true });
  };
  await closed();
  await clear(p.id);
  await closed();
  expect(await setTo(p.id, { visibility: "page" })).toEqual({ ok: false, error: "bad_request" });
  await closed();
  await setTo(p.id, { visibility: "page", violence: false });
  expect(await settle(setup, p.id)).toBe(true);
  expect(await item(p.slug)).toMatchObject({ is: "file", copy: (await only(p.id)).copy_key });
});

it("a change asked for one file is not made to the file that has taken its place", async () => {
  const p = await shown({ ext: "pptx" });
  const before = await rowsOf(p.id);
  const next = await prepared(p.id, { ext: "pptx" });
  await setup.db.batch(changeSource(setup.db, p.id, p.source, next.id, Date.now()));
  const refused = { ok: false, error: "wrong_state" };
  const to = { visibility: "link", violence: false } as const;
  expect(await changeItem(setup.db, p.id, p.row, to, Date.now())).toEqual(refused);
  const ask = { ...to, section: null, pdf: false, files: [p.source] };
  expect(await showItems(setup.db, p.id, before, ask, PUBLIC_KINDS, Date.now())).toEqual(refused);
  expect(await d1("SELECT visibility, calm_at, section_id FROM public_item WHERE user_id = ?1", p.id)).toEqual([
    { visibility: "me", calm_at: null, section_id: null },
  ]);
});

it("a file that is still in its upload's check says Being Updated in the place of the one it replaced, and nothing more", async () => {
  const p = await shown({ ext: "pptx" });
  const next = await prepared(p.id, { ext: "pptx" });
  await d1("UPDATE library_file SET status = 'checking' WHERE id = ?1", next.id);
  await setup.db.batch(changeSource(setup.db, p.id, p.source, next.id, Date.now()));
  // The owner answers for it before the bucket was told anything.
  await setTo(p.id, { visibility: "page", violence: false });
  expect(await settle(setup, p.id)).toBe(true);
  expect((await item(p.slug))?.is).toBe("updating");
  expect(await page(p.name)).toMatchObject({ sections: [{ lines: [{ kind: "updating" }] }] });
  expect(await keys(`copy/${p.slug}/`)).toEqual([]);
  expect(viewOf(await rowsOf(p.id), site, { now: Date.now(), failed: false }).sections[0]?.items[0]?.state).toBe(
    "updating",
  );
  // Anything else against it still closes it, and so does the end of that check without a file to show.
  for (const [off, on] of [
    ["UPDATE app_user SET suspended_at = 1 WHERE id = ?1", "UPDATE app_user SET suspended_at = NULL WHERE id = ?1"],
    ["UPDATE library_file SET status = 'refused' WHERE user_id = ?1 AND status = 'checking'", ""],
  ] as const) {
    await d1(off, p.id);
    await touch(p.id);
    await project(setup, p.id);
    expect((await item(p.slug))?.is, off).toBe("gone");
    if (on === "") continue;
    await d1(on, p.id);
    await d1("UPDATE public_item SET live_at = 1 WHERE user_id = ?1", p.id);
    await touch(p.id);
    await project(setup, p.id);
    expect((await item(p.slug))?.is).toBe("updating");
  }
});

it("a link that another one replaces is checked and looked at again, at the same place", async () => {
  const p = await shown();
  await d1("UPDATE public_item SET kept_at = 1, passed_id = link_id WHERE user_id = ?1", p.id);
  const next = `next-${p.id}`;
  await d1(
    "INSERT INTO library_link (id, user_id, url, name, created_at, updated_at) VALUES (?1, ?2, 'https://example.org/b', 'B', 1, 1)",
    next,
    p.id,
  );
  await setup.db.batch(changeSource(setup.db, p.id, p.source, next, Date.now()));
  expect(await project(setup, p.id)).toBe(true);
  expect(await stored(itemKey(p.slug))).not.toContain("example.org");
  expect((await item(p.slug))?.is).toBe("updating");
  expect(await d1("SELECT kept_at, passed_id, link_id FROM public_item WHERE user_id = ?1", p.id)).toEqual([
    { kept_at: null, passed_id: null, link_id: next },
  ]);
});

it("new content is checked anew and lifts no takedown, and what a check refused stays refused", async () => {
  const p = await shown({ ext: "pptx" });
  const row = "SELECT check_state, check_key, checked_at, hidden_why, copy_key FROM public_item WHERE user_id = ?1";
  const replace = async (set: string) => {
    await d1(`UPDATE public_item SET check_key = 'k', checked_at = 5, ${set} WHERE user_id = ?1`, p.id);
    const now = (await only(p.id)).file_id as string;
    await setup.db.batch(changeSource(setup.db, p.id, now, (await prepared(p.id, { ext: "pptx" })).id, Date.now()));
    return (await d1(row, p.id))[0];
  };
  const fresh = { check_state: "waiting", check_key: null, checked_at: null, hidden_why: null, copy_key: null };
  expect(await replace("hidden_why = 'hash_incomplete', check_state = 'waiting'")).toEqual(fresh);
  const taken = { ...fresh, check_key: "k", checked_at: 5, hidden_why: "admin" };
  expect(await replace("hidden_why = 'admin', check_state = 'clear', hidden_at = 5")).toEqual(taken);
  expect(await replace("hidden_why = 'hash_abuse', check_state = 'refused', hidden_at = 5")).toEqual({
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
it.each(["pptx", "link"] as const)(
  "what was taken down, replaced and put back opens by a check of what it has now: %s",
  async (what) => {
    const p = await shown(what === "link" ? "link" : { ext: what });
    const next = what === "link" ? { id: `next-${p.id}` } : await prepared(p.id, { ext: what });
    const add =
      "INSERT INTO library_link (id, user_id, url, name, created_at, updated_at) VALUES (?1, ?2, 'https://example.org/b', 'B', 1, 1)";
    if (what === "link") await d1(add, next.id, p.id);
    const set = (sql: string) => d1(`UPDATE public_item SET ${sql} WHERE user_id = ?1`, p.id);
    await set("hidden_at = 5, hidden_why = 'admin'");
    await setup.db.batch(changeSource(setup.db, p.id, p.source, next.id, Date.now()));
    // Put back and answered for; whatever the row says of a check, it was one of the old file or link.
    await set("hidden_at = NULL, hidden_why = NULL, visibility = 'page', calm_at = 6, check_state = 'clear'");
    await look(p.id);
    expect(await settle(setup, p.id)).toBe(true);
    expect(JSON.stringify(await item(p.slug))).not.toContain("example.org/b");
    expect(["gone", "updating"]).toContain((await item(p.slug))?.is);
    expect((await only(p.id)).check_state).toBe("waiting");
    await clear(p.id);
    expect(await settle(setup, p.id)).toBe(true);
    expect((await item(p.slug))?.is).toBe(what === "link" ? "link" : "file");
  },
);

it("a look is drawn from what is checked and copied, and opens nothing", async () => {
  const p = await shown({ ext: "pptx" });
  await d1("UPDATE public_page SET reviewed_at = NULL WHERE user_id = ?1", p.id);
  await touch(p.id);
  await project(setup, p.id);
  const look = await asApproved(setup, p.id);
  expect(look?.page).toMatchObject({ name: p.name, sections: [{ lines: [{ slug: p.slug, copy: p.row.copy_key }] }] });
  expect(look?.items).toMatchObject([{ is: "file", slug: p.slug, copy: p.row.copy_key }]);
  expect((await page(p.name))?.is).toBe("gone");
  await d1("UPDATE public_item SET check_state = 'review' WHERE user_id = ?1", p.id);
  expect((await asApproved(setup, p.id))?.items).toEqual([]);
});

it("when the year after a takedown ends, the night shows what waited, new or replaced, with no change to its rows", async () => {
  const [fresh, replaced] = [await shown(), await shown()];
  await d1("UPDATE public_page SET taken_at = ?1 WHERE user_id IN (?2, ?3)", Date.now(), fresh.id, replaced.id);
  await d1("UPDATE public_item SET live_at = NULL WHERE user_id = ?1", fresh.id);
  await bucket.put(itemKey(fresh.slug), encode(atItem, { is: "gone" }));
  for (const p of [fresh, replaced]) {
    await touch(p.id);
    expect(await project(setup, p.id)).toBe(true);
  }
  expect([(await item(fresh.slug))?.is, (await item(replaced.slug))?.is]).toEqual(["gone", "updating"]);
  await d1("UPDATE public_page SET taken_at = 1 WHERE user_id IN (?1, ?2)", fresh.id, replaced.id);
  await comparePublic(setup);
  expect([(await item(fresh.slug))?.is, (await item(replaced.slug))?.is]).toEqual(["link", "link"]);
});

it("an open item whose restored row forgot that it is live is noted again, and stays", async () => {
  const p = await shown();
  await d1("UPDATE public_item SET live_at = NULL WHERE user_id = ?1", p.id);
  await sweepPublic(setup);
  expect((await only(p.id)).live_at).not.toBeNull();
  expect((await item(p.slug))?.is).toBe("link");
});

it("the nightly comparison deletes a copy without a live item and spares one in the making", async () => {
  const p = await shown({ ext: "pptx" });
  const copy = p.row.copy_key as string;
  const stray = copyKey("s".repeat(22), "c".repeat(22), "t.webp");
  const older = copyKey(p.slug, "o".repeat(22), "t.webp");
  const pdf = copyKey(p.slug, copy, "doc.pdf");
  const text = copyKey(p.slug, copy, "text.json");
  for (const key of [stray, older, pdf, text]) await bucket.put(key, "left over");
  await comparePublic(setup);
  expect(await keys(`copy/${p.slug}/`)).toContain(older);
  await comparePublic(setup, Date.now() + 2 * HOUR_MS);
  expect(await keys("copy/ssss")).toEqual([]);
  expect((await keys(`copy/${p.slug}/`)).toSorted()).toEqual([
    copyKey(p.slug, copy, "s/480.pack"),
    copyKey(p.slug, copy, "t.webp"),
  ]);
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
});

it("a taken name is closed though no account leads to it, and a run that began before does not open it again", async () => {
  const p = await shown();
  expect(await closeName(setup, p.name)).toBe(false);
  expect((await page(p.name))?.is).toBe("page");

  await setTo(p.id, { title: "Changed" });
  const held = gate((op, key) => op === "put" && key === pageKey(p.name));
  const older = project(held.slow, p.id);
  await held.reached;
  await d1("UPDATE public_name SET user_id = NULL, current = 0 WHERE name = ?1", p.name);
  await touch(p.id);
  expect(await closeName(setup, p.name)).toBe(true);
  held.go();
  await older;
  expect(held.wrote.filter((text) => text.includes("Ada Berg"))).toEqual([]);
  expect((await page(p.name))?.is).toBe("gone");

  // The bucket fails once: tried again. It stays away: not said to be done.
  let fails = 1;
  const away = through((op) => {
    if (op === "put" && fails-- > 0) throw new Error("R2 is away");
  });
  expect(await closeName(away, p.name)).toBe(true);
  fails = 9;
  expect(await closeName(away, p.name)).toBe(false);
});

it("the admin's side reads every item as its owner does, the page's picture too, and nothing while pages are off", async () => {
  const p = await shown({ ext: "heic", image: true });
  await d1(
    `INSERT INTO public_item (id, user_id, slug, file_id, role, visibility, title, check_state, created_at)
     SELECT 'picture-' || user_id, user_id, '${"p".repeat(22)}', file_id, 'picture', 'page', 'Me', 'waiting', 1
     FROM public_item WHERE user_id = ?1`,
    p.id,
  );
  const app = env as unknown as Env;
  const views = await publisherOf(async () => setup).views(app, p.id);
  expect(views.map((v) => [v.id, v.state])).toEqual([
    [`picture-${p.id}`, "checking"],
    [p.row.id, "live"],
  ]);
  const off = publisherOf(async () => null);
  expect([await off.views(app, p.id), await off.kinds(app), await off.drawn(app, p.id)]).toEqual([[], [], null]);
  expect([await off.project(app, p.id), await off.closeName(app, p.name)]).toEqual([false, false]);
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
    expect(await page(hide.name)).toMatchObject({ is: "page", sections: [] });
    await setTo(open.id, { visibility: "page" });
    expect(await settle(setup, open.id)).toBe(false);
    expect(await item((await only(open.id)).slug)).toBeNull();
    expect(await page(open.name)).toMatchObject({ sections: [] });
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
