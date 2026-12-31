// Owner, admin and visitor in random order over the app's own routes and the public Worker (fast-check). One promise: a
// visitor never gets anything that is unconfirmed, private, in the trash, off the page, not looked at, or paused; and what
// the owner's page says visitors get is what they get.
//
// Every name, word and stored file has a mark of its own. After each step a visitor asks every address there ever was, and
// each mark in the answers must be one that the model lets out. The model knows the owner's acts and where a file lies in
// the library, and nothing of the page's own rows.
// A longer run: PUBLIC_WALK=<runs>[:<seconds>[:<seed>]] npx vitest run --config vitest.public.config.ts walk.property
import { createExecutionContext } from "cloudflare:test";
import { env } from "cloudflare:workers";
import fc from "fast-check";
import { beforeEach, expect, it } from "vitest";
import type { PublicEnv } from "../../src/public-worker/cached.ts";
import gateway, { Bytes, Fresh } from "../../src/public-worker/index.ts";
import type { PageView } from "../../src/shared/contract/page.ts";
import { atControl, CONTROL_KEY, encode } from "../../src/shared/public/manifest.ts";
import { newRef } from "../../src/worker/ids.ts";
import { type PublicSetup, settle } from "../../src/worker/public/project.ts";
import { DOWNLOADS } from "../../src/worker/public/rule.ts";
import { openSetup } from "../../src/worker/public/site.ts";
import { admin, api, cookie, d1, hex, member } from "../harness.ts";
import { asMember, libraryFile, type Who } from "../library-live.ts";
import { CLEAR, newName, openPublic, PAGES } from "../public-live.ts";

const bucket = (env as unknown as { PUBLIC_PAGES: R2Bucket }).PUBLIC_PAGES;
const [RUNS = 5, SECONDS = 0, SEED] = ((env as unknown as { PUBLIC_WALK?: string }).PUBLIC_WALK || "5")
  .split(":")
  .map(Number);

const free = { limit: async () => ({ success: true }) } as RateLimit;
/** No limit by the minute; given to a call it also has the call wait for what goes on after its answer. */
const FREE = Object.fromEntries(
  Object.keys(env)
    .filter((key) => key.startsWith("RL_"))
    .map((key) => [key, free]),
) as unknown as Record<string, string>;

let walks = 0;
let marks = 0;
const mark = () => `zz${++marks}zz`;
const MARK = /zz\d+zz/g;

// ---- What a visitor gets ------------------------------------------------------------------------------------------------

const site: PublicEnv = {
  ...{ PUBLIC_PAGES: bucket, RL_PUBLIC: free, RL_PUBLIC_MISS: free },
  ...{ PUBLIC_PAGES_ORIGIN: PAGES, APP_ORIGIN: "https://app.test", FRESH_FROM: "bucket" },
};
const inside = {
  Fresh: { fetch: (request: Request) => new Fresh(createExecutionContext(), site).fetch(request) },
  Bytes: { fetch: (request: Request) => new Bytes(createExecutionContext(), site).fetch(request) },
};
async function visit(path: string, range?: string) {
  const ctx = { exports: inside } as unknown as ExecutionContext;
  const request = new Request(`${PAGES}${path}`, range ? { headers: { Range: range } } : {});
  const answer = await gateway.fetch(request, site, ctx);
  return { status: answer.status, text: new TextDecoder().decode(await answer.arrayBuffer()) };
}

// ---- What is stored -----------------------------------------------------------------------------------------------------

const PAGE_1 = 10;
const BODY = 40;
const stored = (body: string) => body.padEnd(BODY);

interface Made {
  id: string;
  /** What visitors may get of it once it is looked at; `more`, its PDF and its words: with Downloads on. */
  out: string[];
  more: string[];
}
/** The words the job makes of a file, by the hash of the object it stores. */
const wordsMade = new Map<string, string>();
/** A converted file. */
async function file(userId: string, ext: "pptx" | "jpg", over: Record<string, string | number | null>): Promise<Made> {
  const row = await libraryFile(userId, { ext, sha256: "a".repeat(64), crc32: 1, created_at: Date.now(), ...over });
  const out = [mark(), mark()];
  const more = ext === "jpg" ? [] : [mark(), mark()];
  const slides = {
    v: 2,
    pages: [16, 16].map((w) => ({ w, h: 9 })),
    offsets: {
      "480": [
        [0, PAGE_1],
        [PAGE_1, BODY],
      ],
    },
  };
  const image = ext === "jpg";
  const bodies: Record<string, string> = image
    ? { "t.webp": stored(out[0] as string), "i/1920.jpg": stored(out[1] as string) }
    : {
        "t.webp": stored(out[0] as string),
        "s/480.pack": "x".repeat(PAGE_1) + stored(out[1] as string),
        "doc.pdf": stored(more[0] as string),
        "slides.json": JSON.stringify(slides),
      };
  if (!image) {
    const text = JSON.stringify({ v: 1, pages: [{ n: 1, text: more[1], cut: false }] });
    await env.LIBRARY.put(`u/${userId}/${row.id}/v1/c/text.json`, text);
    wordsMade.set(row.id, await hex(text));
  }
  for (const [path, body] of Object.entries(bodies)) await env.LIBRARY.put(`u/${userId}/${row.id}/v1/d/${path}`, body);
  const outputs = {
    v: 1,
    groups: { slides: !image, pdf: !image, notes: false, media: false, image },
    ...{ total: 2, rendered: 2, packs: image ? {} : { "480": { size: PAGE_1 + BODY } } },
    files: Object.entries(bodies).map(([path, { length: size }]) => ({ path, size, sha256: "a".repeat(64) })),
  };
  await d1(
    `INSERT INTO derived (file_id, version, owner_kind, status, outputs, attempts, created_at, updated_at)
     VALUES (?1, 1, 'library', 'done', ?2, 1, 1, 1)`,
    row.id,
    JSON.stringify(outputs),
  );
  // An upload that ends on the page moves its draft, by whichever route it came.
  await d1("UPDATE public_page SET draft_rev = draft_rev + 1 WHERE user_id = ?1", userId);
  return { id: row.id, out, more };
}

interface Lies {
  id: string;
  name: string;
  up: string | null;
  space: string | null;
  by: string | null;
  trashed: number | null;
  via: string | null;
}
type Table = "file" | "link" | "folder";
async function lies(userId: string, table: Table): Promise<Lies[]> {
  const [up, by] = table === "folder" ? ["parent_id", "NULL"] : ["folder_id", "replaced_by"];
  const rows = await d1(
    `SELECT id, name, ${up} AS up, space, ${by} AS "by", trashed_at AS trashed, trashed_via AS via
     FROM library_${table} WHERE user_id = ?1 ORDER BY rowid`,
    userId,
  );
  return rows as unknown as Lies[];
}

// ---- The steps ----------------------------------------------------------------------------------------------------------

const ACTS = {
  addToPage: 6,
  addToLibrary: 3,
  addLink: 3,
  addFolder: 4,
  replace: 4,
  move: 6,
  moveOff: 2,
  rename: 5,
  words: 3,
  picture: 3,
  noPicture: 1,
  confirm: 12,
  undoAll: 5,
  turn: 3,
  downloads: 4,
  trash: 7,
  restore: 3,
  undoTrash: 5,
  deleteNow: 1,
  look: 12,
  pause: 3,
} as const;
type Act = keyof typeof ACTS;
const step = fc.record({
  act: fc.oneof(
    ...(Object.entries(ACTS) as [Act, number][]).map(([act, weight]) => ({ weight, arbitrary: fc.constant(act) })),
  ),
  /** Which one, and where to. */
  of: fc.nat(20),
  to: fc.nat(6),
});
type Step = typeof step extends fc.Arbitrary<infer T> ? T : never;

/** What the scripts did reach, so that the promise is never kept by an empty page. */
const NOTHING = { files: 0, pictures: 0, folders: 0, downloads: 0, closed: 0, undone: 0 };
let reached = { ...NOTHING };

async function walk(who: Who, sid: string, steps: readonly Step[]): Promise<void> {
  const setup = (await openSetup(env)) as PublicSetup;
  const call = (path: string, body?: unknown, method = body ? "POST" : "GET") =>
    asMember(who, path, body, { method, vars: FREE });
  // `newName` has some hundred, a long run needs more.
  const name = `${newName()}-${(walks++).toString(2).replace(/0/g, "k").replace(/1/g, "t")}`;
  await call("/api/page/name", { name }, "PUT");
  const [{ id: pageId }] = (await d1("SELECT id FROM public_page WHERE user_id = ?1", who.id)) as [{ id: string }];

  // The model. `out` is what each file or link holds, `confirmed` what its line on the page says.
  const out = new Map<string, string[]>();
  const more = new Map<string, string[]>();
  const add = (made: Made) => {
    out.set(made.id, made.out);
    more.set(made.id, made.more);
  };
  const words = { title: "", about: "" };
  let draft = { ...words };
  let confirmed = new Map<string, string[]>();
  /** Taken off since the Confirm; `byTrash`: by the trash alone, so an Undo of that gives it back. */
  const taken = new Set<string>();
  const byTrash = new Set<string>();
  /** Looked at; `named`: it goes on at the address of one that was, so its name shows while it is prepared. */
  let passed = new Set<string>();
  let named = new Set<string>();
  /** Its PDF and its words looked at. */
  let read = new Set<string>();
  const picture = { confirmed: null as string | null, draft: null as string | null, passed: false };
  const page = { on: false, publishing: true, reviewed: false, downloads: false };
  let deleted = false;

  const sources = async () => [...(await lies(who.id, "file")), ...(await lies(who.id, "link"))];
  const onPage = (r: Lies) => r.space === "page" && r.trashed === null;
  const here = (r: Lies, all: readonly Lies[]) =>
    onPage(r) || (r.space === "replaced" && r.trashed === null && all.some((n) => n.id === r.by && onPage(n)));
  const pick = <T>(list: readonly T[], n: number): T | undefined => list[n % Math.max(list.length, 1)];
  /** A place on the page: its top, or one of its folders. */
  const place = async (n: number) => pick([null, ...(await lies(who.id, "folder")).filter(onPage).map((f) => f.id)], n);
  /** By its kind, for the routes that take lists. */
  const listed = async (list: readonly Lies[]) => {
    const [links, folders] = [await lies(who.id, "link"), await lies(who.id, "folder")];
    const of = (some: readonly Lies[]) => list.filter((r) => some.some((s) => s.id === r.id)).map((r) => r.id);
    const [l, f] = [of(links), of(folders)];
    return { files: list.map((r) => r.id).filter((id) => !l.includes(id) && !f.includes(id)), links: l, folders: f };
  };
  const seen = async () => ({ seen: ((await call("/api/page")).body as PageView).seen });
  const decide = async (action: string) => {
    const [{ rev }] = (await d1("SELECT rev FROM public_page WHERE id = ?1", pageId)) as [{ rev: number }];
    return api(`/api/admin/public/pages/${pageId}`, {
      ...cookie(sid),
      body: { action, rev, reason: "test" },
      vars: FREE,
    });
  };

  const allowed = (): Set<string> => {
    if (!page.on || !page.publishing || !page.reviewed) return new Set();
    const shown = [...confirmed].filter(([id]) => !taken.has(id));
    return new Set([
      ...`${words.title} ${words.about}`.split(" "),
      ...shown.flatMap(([id, line]) =>
        passed.has(id) ? [...line, ...(out.get(id) ?? [])] : named.has(id) ? line : [],
      ),
      ...(page.downloads ? shown.flatMap(([id]) => (passed.has(id) && read.has(id) ? (more.get(id) ?? []) : [])) : []),
      ...(picture.confirmed && picture.passed ? (out.get(picture.confirmed) ?? []) : []),
    ]);
  };

  /** False: there was nothing to do it to. */
  const acts: Record<Act, (s: Step) => Promise<number | false>> = {
    addToPage: async ({ of, to }) => {
      const made = await file(who.id, of % 4 === 0 ? "jpg" : "pptx", {
        ...{ name: `${mark()}.${of % 4 === 0 ? "jpg" : "pptx"}`, space: "page", folder_id: (await place(to)) ?? null },
      });
      add(made);
      return 201;
    },
    addToLibrary: async () => {
      const made = await file(who.id, "pptx", { name: `${mark()}.pptx` });
      add(made);
      return 201;
    },
    addLink: async ({ to }) => {
      // By its row: the route asks the site for its name and picture.
      const [id, link] = [newRef(), mark()];
      await d1(
        `INSERT INTO library_link (id, user_id, folder_id, space, url, name, created_at, updated_at)
         VALUES (?1, ?2, ?3, 'page', 'https://example.com/' || ?4, ?5, 1, 1)`,
        ...[id, who.id, (await place(to)) ?? null, link, mark()],
      );
      await d1("UPDATE public_page SET draft_rev = draft_rev + 1 WHERE user_id = ?1", who.id);
      out.set(id, [link]);
      return 201;
    },
    addFolder: async ({ to }) =>
      (await call("/api/library/folders", { name: mark(), parentId: await place(to), space: "page" })).status,
    replace: async ({ of }) => {
      const old = pick((await lies(who.id, "file")).filter(onPage), of);
      if (!old) return false;
      const made = await file(who.id, "pptx", { name: old.name });
      add(made);
      const body = { files: [made.id], to: old.up, space: "page", onClash: "replace" };
      return (await call("/api/library/move", body)).status;
    },
    move: async ({ of, to }) => {
      const all = [...(await sources()), ...(await lies(who.id, "folder"))].filter((r) => r.trashed === null);
      const one = pick(all, of);
      if (!one) return false;
      return (await call("/api/library/move", { ...(await listed([one])), to: await place(to), space: "page" })).status;
    },
    moveOff: async ({ of }) => {
      const one = pick([...(await sources()), ...(await lies(who.id, "folder"))].filter(onPage), of);
      return one ? (await call("/api/library/move", { ...(await listed([one])), to: null })).status : false;
    },
    rename: async ({ of }) => {
      const one = pick([...(await sources()), ...(await lies(who.id, "folder"))].filter(onPage), of);
      if (!one) return false;
      const { links, folders } = await listed([one]);
      const path = links.length ? "links/" : folders.length ? "folders/" : "";
      return (
        await call(`/api/library/${path}${one.id}`, { name: `${mark()}${/\.\w+$/.exec(one.name)?.[0] ?? ""}` }, "PATCH")
      ).status;
    },
    words: async ({ of }) => {
      const word = of % 5 === 0 ? "" : mark();
      const to = of % 2 ? { title: word } : { about: word };
      const { status } = await call("/api/page", to, "PATCH");
      if (status === 200) draft = { ...draft, ...to };
      return status;
    },
    picture: async () => {
      const made = await file(who.id, "jpg", { name: `${mark()}.jpg`, space: "picture" });
      add(made);
      const { status } = await call("/api/page/picture", { file: made.id }, "PUT");
      if (status === 200) picture.draft = made.id;
      return status;
    },
    noPicture: async () => {
      const { status } = await call("/api/page/picture", { file: null }, "PUT");
      if (status === 200) picture.draft = null;
      return status;
    },
    confirm: async () => {
      const [all, folders] = [await sources(), await lies(who.id, "folder")];
      const lineOf = (r: Lies): string[] => {
        const line = [r.name];
        for (let up = r.up; up; up = folders.find((f) => f.id === up)?.up ?? null)
          line.push(folders.find((f) => f.id === up)?.name ?? "");
        return line.flatMap((text) => text.match(MARK) ?? []);
      };
      const done = await call("/api/page/confirm", { ...(await seen()), violence: false });
      expect(done.status, JSON.stringify(done.body)).toBe(200);
      expect((done.body as PageView).waits, "waits after Confirm").toBe(false);
      const heirs = all.filter((r) => r.space === "replaced" && r.trashed === null && named.has(r.id)).map((r) => r.by);
      confirmed = new Map(all.filter(onPage).map((r) => [r.id, lineOf(r)]));
      const stay = (ids: Iterable<string | null>) => new Set([...ids].filter((id) => id !== null && confirmed.has(id)));
      passed = stay(passed) as Set<string>;
      read = stay(read) as Set<string>;
      named = stay([...named, ...heirs]) as Set<string>;
      taken.clear();
      byTrash.clear();
      Object.assign(words, draft);
      if (picture.confirmed !== picture.draft) Object.assign(picture, { confirmed: picture.draft, passed: false });
      return 200;
    },
    undoAll: async () => {
      const done = await call("/api/page/undo", await seen());
      expect(done.status, JSON.stringify(done.body)).toBe(200);
      const all = await sources();
      for (const id of [...taken]) if (all.some((r) => r.id === id && onPage(r))) taken.delete(id);
      if (!deleted) {
        expect((done.body as PageView).waits, "waits after Undo All").toBe(false);
        expect([...taken], "not back after Undo All").toEqual([]);
        reached.undone++;
      }
      draft = { ...words };
      picture.draft = picture.confirmed;
      return 200;
    },
    turn: async () => {
      const { status } = await call("/api/page", { on: !page.on }, "PATCH");
      if (status === 200) page.on = !page.on;
      return status;
    },
    downloads: async () => {
      const { status } = await call("/api/page", { downloads: !page.downloads }, "PATCH");
      if (status === 200) page.downloads = !page.downloads;
      return status;
    },
    trash: async ({ of }) => {
      const one = pick(
        [...(await sources()), ...(await lies(who.id, "folder"))].filter((r) => r.trashed === null),
        of,
      );
      return one ? (await call("/api/library/trash", await listed([one]))).status : false;
    },
    restore: ({ of }) => back(of),
    undoTrash: ({ of }) => back(of, { undo: true }),
    deleteNow: async () => {
      deleted = true;
      return (await call("/api/library/trash/delete", { all: true })).status;
    },
    look: async () => {
      // The checks of files and links answer, then a person looks at what waits.
      await d1(`UPDATE public_item SET ${CLEAR} WHERE user_id = ?1`, who.id);
      for (const { id } of await d1(
        `SELECT i.file_id AS id FROM public_item i WHERE i.user_id = ?1 AND i.text_state IS NULL AND ${DOWNLOADS}`,
        who.id,
      ))
        await d1(
          "UPDATE public_item SET text_state = 'made', text_hash = ?2 WHERE file_id = ?1",
          id,
          wordsMade.get(id as string),
        );
      await d1("UPDATE public_page SET rev = rev + 1 WHERE user_id = ?1", who.id);
      expect(await settle(setup, who.id), "settled").toBe(true);
      const { status } = await decide("approve");
      if (status !== 200) return status;
      expect(await settle(setup, who.id), "settled").toBe(true);
      page.reviewed = true;
      const links = await lies(who.id, "link");
      for (const id of confirmed.keys()) {
        // Nobody looks at what is closed. A link asks for its check alone.
        if (links.some((l) => l.id === id) || (page.on && page.publishing && !taken.has(id))) {
          passed.add(id);
          named.add(id);
        }
        if (page.on && page.publishing && page.downloads && !taken.has(id)) read.add(id);
      }
      if (page.on && page.publishing) picture.passed = true;
      // The other way round: what the model lets out is there.
      await visitor(true);
      return 200;
    },
    pause: async () => {
      const { status } = await decide(page.publishing ? "pause" : "on");
      if (status === 200) page.publishing = !page.publishing;
      return status;
    },
  };
  const back = async (of: number, more: object = {}): Promise<number | false> => {
    const all = [...(await sources()), ...(await lies(who.id, "folder"))];
    const one = pick(
      all.filter((r) => (r.trashed !== null && r.via === null && r.space !== "picture") || r.space === "replaced"),
      of,
    );
    if (!one) return false;
    const { status } = await call("/api/library/restore", { ...(await listed([one])), ...more });
    if ("undo" in more && status < 300)
      for (const r of await sources()) if (onPage(r) && byTrash.has(r.id)) taken.delete(r.id);
    return status;
  };

  /** Every slug and copy there ever was: an address once known is asked for again. */
  const slugs = new Set<string>();
  const copies = new Set<string>();
  const visitor = async (whole = false) => {
    for (const { slug, copy } of await d1(
      "SELECT slug, copy_key AS copy FROM public_item WHERE user_id = ?1",
      who.id,
    )) {
      slugs.add(slug as string);
      if (copy !== null) copies.add(`${slug}/${copy}`);
    }
    const dead = await d1("SELECT slug FROM public_gone WHERE user_id = ?1", who.id);
    const may = allowed();
    const got = new Set<string>();
    const ask = async (path: string, range?: string) => {
      const { status, text } = await visit(path, range);
      const is = text.match(MARK) ?? [];
      for (const one of is) got.add(one);
      const wrong = is.filter((one) => !may.has(one));
      expect(wrong, `at ${path} (${status})`).toEqual([]);
      return status;
    };
    // The owner is told what a visitor gets, of the page and of each item: no more and no less.
    const told = (await call("/api/page")).body as PageView;
    const there = await ask(`/${name}`);
    if (told.visitors !== "trying")
      expect(there === 200, `the owner reads ${told.visitors}`).toBe(told.visitors === "open");
    const addresses = await d1(
      "SELECT slug, coalesce(file_id, link_id) AS source FROM public_item WHERE user_id = ?1 AND role = 'item'",
      who.id,
    );
    for (const { source, state } of told.items) {
      if (state === "trying") continue;
      const { status, text } = await visit(`/i/${addresses.find((a) => a.source === source)?.slug}`);
      const gets = status !== 200 ? "nothing" : text.includes("Being Updated") ? "updating" : "live";
      expect(gets, `the owner reads ${state}`).toBe(state === "live" || state === "updating" ? state : "nothing");
    }
    for (const slug of slugs) for (const path of ["", "/data.json"]) await ask(`/i/${slug}${path}`);
    for (const copy of copies) {
      for (const path of ["thumb.webp", "slides.json", "file.pdf", "i/1920.jpg", "image-1920.jpg", "p/2-480.webp"])
        await ask(`/i/${copy}/${path}`);
      await ask(`/i/${copy}/s/480.pack`, `bytes=${PAGE_1}-${PAGE_1 + BODY - 1}`);
    }
    for (const { slug } of dead) expect((await visit(`/i/${slug}`)).status, `ended ${slug}`).toBe(404);
    if (!whole) return;
    may.delete("");
    expect(
      [...may].filter((one) => !got.has(one)),
      "let out and not there",
    ).toEqual([]);
    if (may.size === 0) reached.closed++;
    if ([...confirmed.keys()].some((id) => out.get(id)?.length === 2 && may.has(out.get(id)?.[0] as string)))
      reached.files++;
    if ([...confirmed].some(([, line]) => line.length > 1 && line.every((one) => may.has(one)))) reached.folders++;
    if (picture.confirmed && may.size > 0) reached.pictures++;
    if ([...read].some((id) => more.get(id)?.length && more.get(id)?.every((one) => may.has(one)))) reached.downloads++;
  };

  for (const s of steps) {
    const before = await sources();
    const status = await acts[s.act](s);
    if (status === false) continue;
    expect(status, s.act).toBeLessThan(500);
    const all = await sources();
    for (const id of confirmed.keys()) {
      const [was, is] = [before.find((r) => r.id === id), all.find((r) => r.id === id)];
      if (is && here(is, all)) {
        // Back, and it has now nothing that an Undo of the trash would give again.
        if (was && !here(was, before)) byTrash.delete(id);
        continue;
      }
      if (!taken.has(id) && is?.trashed) byTrash.add(id);
      taken.add(id);
    }
    await visitor();
  }
}

beforeEach(async () => {
  await openPublic();
  await bucket.put(CONTROL_KEY, encode(atControl, { state: "on", files: true }));
  reached = { ...NOTHING };
});

/** One page that is out, so that few scripts end before anything is. */
const OUT = (["addFolder", "addToPage", "addToPage", "picture", "turn", "downloads", "confirm", "look"] as const).map(
  (act, i) => ({ act, of: i, to: 1 }),
);
/** Runs the scripts at `on`, each on a page of its own. */
it(
  "at on a visitor gets nothing unconfirmed, private, trashed, paused or not looked at, whatever was done in whatever order",
  async () => {
    const { sid } = await admin();
    const result = await fc.check(
      fc.asyncProperty(fc.array(step, { minLength: 8, maxLength: 30, size: "max" }), async (steps) => {
        await walk(await member(), sid, [...OUT, ...steps]);
      }),
      {
        numRuns: RUNS,
        // What was a fault once, by hand: back without an Undo, then into the trash, whose Undo gives nothing new.
        examples: [
          [(["moveOff", "move", "trash", "undoTrash"] as const).map((act) => ({ act, of: 0, to: 0 }))],
          [(["trash", "restore", "trash", "undoTrash"] as const).map((act) => ({ act, of: 0, to: 0 }))],
          // Found by the steps: replaced, then its folder (the fifth of five) in the trash and back; one Confirm shows it.
          [
            [
              { act: "replace", of: 0, to: 0 },
              { act: "trash", of: 4, to: 0 },
              { act: "restore", of: 1, to: 0 },
              { act: "confirm", of: 0, to: 0 },
              { act: "look", of: 0, to: 0 },
            ],
          ],
          // A look at a page that is off, and an Undo All: chance alone leaves one of them out now and then.
          [(["turn", "look", "turn", "undoAll"] as const).map((act) => ({ act, of: 0, to: 0 }))],
        ],
        ...(SEED === undefined ? {} : { seed: SEED }),
        ...(SECONDS ? { interruptAfterTimeLimit: SECONDS * 1000, markInterruptAsFailure: false } : {}),
      },
    );
    console.info(JSON.stringify({ runs: result.numRuns, seed: result.seed, ...reached }));
    if (result.failed) throw new Error(fc.defaultReportMessage(result), { cause: result.errorInstance });
    for (const [what, n] of Object.entries(reached)) expect(n, `the scripts reach: ${what}`).toBeGreaterThan(0);
  },
  // A failure is made small after the run, and a busy machine takes twice its time; one that hangs still fails.
  SECONDS ? (SECONDS + 120) * 1000 : 180_000,
);
