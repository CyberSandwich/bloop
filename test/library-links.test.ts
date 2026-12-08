// Library links through the public routes: Add Link (the fetch is the one fake site below), the shared batch routes, the
// whole-library read, the tokened asset path, ownership, idempotency and the purge. Each case makes its own users.
// The SSRF refusals are test/link-fetch.test.ts. Project `worker`.
import { env } from "cloudflare:workers";
import { afterEach, describe, expect, it, vi } from "vitest";
import { LATE_WRITE_WINDOW_MS, purgeDueFiles } from "../src/worker/library/purge.ts";
import { api, cookie, d1, freshIp, member, call as send } from "./harness.ts";

type Who = Awaited<ReturnType<typeof member>>;
// biome-ignore lint/suspicious/noExplicitAny: library answers are read by field
type Body = Record<string, any>;
const post = <T = Body>(m: Who, path: string, body: unknown, key?: string, vars?: Record<string, string>) =>
  api<T>(path, {
    ...cookie(m.sid),
    headers: { ...cookie(m.sid).headers, ...(key ? { "Idempotency-Key": key } : {}) },
    method: "POST",
    body,
    ...(vars ? { vars } : {}),
  });
const patch = (m: Who, path: string, body: unknown) => api<Body>(path, { ...cookie(m.sid), method: "PATCH", body });
const tree = (m: Who) => api<Body>("/api/library/tree", cookie(m.sid));
const addLink = (m: Who, url: string, folderId: string | null = null, key?: string) =>
  post(m, "/api/library/links", { url, folderId }, key);
const folder = async (m: Who, name: string, parentId: string | null = null) =>
  (await post<{ id: string }>(m, "/api/library/folders", { name, parentId })).body.id;
const row = async (id: string) => (await d1("SELECT * FROM library_link WHERE id = ?", id))[0];
const DAY = 86_400_000;

const PNG = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 7, 7, 7]);
const PAGE =
  '<title>Plain</title><meta property="og:title" content="Gains from Trade"><meta property="og:site_name" content="Econ"><meta property="og:image" content="/p.png"><link rel="apple-touch-icon" href="/i.png">';
const SITE = "https://site.example/a";

/** Every outbound fetch of the Worker, answered by the fake site `https://site.example/`; others are recorded and refused. */
function fakeSite(routes: Record<string, () => Response> = {}) {
  const asked: string[] = [];
  const all: Record<string, () => Response> = {
    [SITE]: () => new Response(`<html><head>${PAGE}</head></html>`),
    "https://site.example/p.png": () => new Response(PNG),
    "https://site.example/i.png": () => new Response(PNG),
    ...routes,
  };
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    asked.push(url);
    return all[url]?.() ?? new Response("", { status: 404 });
  });
  return asked;
}

afterEach(() => vi.restoreAllMocks());

describe("Add Link", () => {
  it("stores the cleaned address, names it from its page and serves its picture and icon only by token", async () => {
    fakeSite({ [`${SITE}?ref=1`]: () => new Response(`<head>${PAGE}</head>`) });
    const m = await member();
    const added = await addLink(m, `${SITE}?utm_source=mail&ref=1`);
    expect(added.status).toBe(201);
    expect(added.body).toMatchObject({
      url: `${SITE}?ref=1`,
      name: "Gains from Trade - Econ",
      title: "Gains from Trade",
      site: "Econ",
    });
    const stored = await row(added.body.id);
    expect(stored?.pic_key).toBe(`u/${m.id}/l/${added.body.id}/pic.png`);
    expect(stored?.icon_key).toBe(`u/${m.id}/l/${added.body.id}/icon.png`);

    const served = await send(new Request(added.body.pic));
    expect([served.status, served.headers.get("Content-Type"), new Uint8Array(await served.arrayBuffer())]).toEqual([
      200,
      "image/png",
      PNG,
    ]);
    expect(served.headers.get("X-Content-Type-Options")).toBe("nosniff");
    expect((await send(new Request(added.body.icon))).status).toBe(200);
    // A token reads only its own link's assets, and only the two names.
    expect((await send(new Request(added.body.pic.replace(/\/pic$/, "/other")))).status).toBe(404);
    expect((await send(new Request(added.body.pic.replace(/p1\.[^/]+/, "p1.x.y.z")))).status).toBe(404);

    expect((await post(m, "/api/library/trash", { links: [added.body.id] })).body.done).toEqual([added.body.id]);
    expect((await send(new Request(added.body.pic))).status).toBe(404);
  });

  it("LINK-04 a token for a link of B's is not a way to read it as A, and signing out ends it", async () => {
    fakeSite();
    const [a, b] = [await member(), await member()];
    const mine = await addLink(a, SITE);
    expect((await send(new Request(mine.body.pic))).status).toBe(200);
    await d1("DELETE FROM phone_session WHERE user_id = ?", a.id);
    expect((await send(new Request(mine.body.pic))).status).toBe(404);
    expect((await tree(b)).body.links).toEqual([]);
  });

  it("LINK-04 a purge between the fetch and the put leaves no asset behind", async () => {
    fakeSite();
    const m = await member();
    const put = env.LIBRARY.put.bind(env.LIBRARY);
    vi.spyOn(env.LIBRARY, "put").mockImplementation(async (key, value, options) => {
      await d1("DELETE FROM library_link WHERE user_id = ?", m.id);
      return put(key, value, options);
    });
    await addLink(m, SITE);
    expect((await env.LIBRARY.list({ prefix: `u/${m.id}/l/` })).objects).toEqual([]);
  });

  it("a site that fails leaves the link named by its host", async () => {
    fakeSite({ [SITE]: () => new Response("no", { status: 500 }) });
    const added = await addLink(await member(), `${SITE}#frag`);
    expect(added.status).toBe(201);
    expect([added.body.name, added.body.title, added.body.icon, added.body.pic]).toEqual([
      "site.example",
      undefined,
      undefined,
      undefined,
    ]);
  });

  it("LINK-03 a private or own address is stored and never requested", async () => {
    const asked = fakeSite();
    const m = await member();
    for (const url of ["https://127.0.0.1/admin", "https://printer.internal/x", "http://site.example/a"]) {
      expect((await addLink(m, url)).status).toBe(201);
    }
    expect(asked).toEqual([]);
  });

  it.each([
    ["a non-web scheme", "javascript:alert(1)"],
    ["text that is no address", "not a url"],
    ["an address with a login", "https://someone@site.example/"],
  ])("%s is refused", async (_why, url) => {
    const asked = fakeSite();
    expect([(await addLink(await member(), url)).status, asked]).toEqual([400, []]);
  });

  it("names a clash like a folder does, and refuses a folder that is not the owner's", async () => {
    fakeSite({ [SITE]: () => new Response("", { status: 500 }) });
    const [m, other] = [await member(), await member()];
    const names = [(await addLink(m, SITE)).body.name, (await addLink(m, SITE)).body.name];
    expect(names).toEqual(["site.example", "site.example 2"]);
    const theirs = await folder(other, "Private");
    const refused = await addLink(m, SITE, theirs);
    expect([refused.status, refused.body.code]).toEqual([404, "not_found"]);
    const mine = await folder(m, "Mine");
    expect((await addLink(m, SITE, mine)).body.folderId).toBe(mine);
  });

  it("LIB-02 a link counts toward the file cap, and the cap refuses the next add", async () => {
    fakeSite();
    const m = await member();
    expect((await post(m, "/api/library/links", { url: SITE }, undefined, { LIBRARY_MAX_FILES: "1" })).status).toBe(
      201,
    );
    const full = await post(m, "/api/library/links", { url: SITE }, undefined, { LIBRARY_MAX_FILES: "1" });
    expect([full.status, full.body.code]).toEqual([409, "library_full"]);
  });

  it("LIB-02 the same key sent twice adds and fetches once and answers the same; another body under it is refused", async () => {
    const asked = fakeSite();
    const m = await member();
    const key = crypto.randomUUID();
    const [first, second] = [await addLink(m, SITE, null, key), await addLink(m, SITE, null, key)];
    expect([second.status, second.body]).toEqual([201, first.body]);
    expect((await d1("SELECT id FROM library_link WHERE user_id = ?", m.id)).length).toBe(1);
    expect(asked.filter((u) => u === SITE).length).toBe(1);
    const other = await addLink(m, "https://site.example/b", null, key);
    expect([other.status, other.body.code]).toEqual([422, "idempotency_key_reused"]);
  });

  it("RL_LINK refuses the add before any row or fetch, and a replay of an added key is not metered again", async () => {
    const asked = fakeSite();
    const m = await member();
    const refusing = { limit: async () => ({ success: false }) } as never;
    // A local request skips the platform limits (TEST_TIMING), so the call comes from an address of its own.
    const metered = (key?: string) =>
      api<Body>("/api/library/links", {
        ...cookie(m.sid),
        headers: { ...cookie(m.sid).headers, ...(key ? { "Idempotency-Key": key } : {}) },
        method: "POST",
        body: { url: SITE, folderId: null },
        vars: { RL_LINK: refusing },
        ip: freshIp(),
      });
    const over = await metered();
    expect([
      over.status,
      asked.length,
      (await d1("SELECT id FROM library_link WHERE user_id = ?", m.id)).length,
    ]).toEqual([429, 0, 0]);
    const key = crypto.randomUUID();
    expect((await addLink(m, SITE, null, key)).status).toBe(201);
    const replay = await metered(key);
    expect(replay.status).toBe(201);
  });

  it("holds while uploads are switched off", async () => {
    fakeSite();
    const m = await member();
    const off = await post(m, "/api/library/links", { url: SITE }, undefined, { SWITCH_UPLOADS: "off" });
    expect(off.status).toBe(503);
  });
});

describe("a link in the library", () => {
  it("renames within the folder's own link names, and refuses a bad name", async () => {
    fakeSite({ [SITE]: () => new Response("", { status: 500 }) });
    const m = await member();
    const [one, two] = [(await addLink(m, SITE)).body.id, (await addLink(m, SITE)).body.id];
    expect((await patch(m, `/api/library/links/${two}`, { name: "site.example" })).body.name).toBe("site.example 2");
    expect((await patch(m, `/api/library/links/${one}`, { name: "Reading list" })).body.name).toBe("Reading list");
    expect((await patch(m, `/api/library/links/${one}`, { name: "a/b" })).status).toBe(400);
    expect((await patch(m, `/api/library/links/${one}`, { name: "x", extra: 1 })).status).toBe(400);
  });

  it("the whole-library read lists live links, the trash's own links and counts them", async () => {
    fakeSite();
    const m = await member();
    const [keep, gone] = [(await addLink(m, SITE)).body.id, (await addLink(m, "https://site.example/b")).body.id];
    await post(m, "/api/library/trash", { links: [gone] });
    const { body } = await tree(m);
    expect([body.links.map((l: Body) => l.id), body.trash.links.map((l: Body) => l.id), body.trash.count]).toEqual([
      [keep],
      [gone],
      1,
    ]);
    expect(body.trash.links[0]).toMatchObject({
      id: gone,
      trashedAt: expect.any(Number),
      purgeAfter: expect.any(Number),
    });
  });

  it("moves into a folder, numbering a clash, and a Replace trashes the link it replaced", async () => {
    fakeSite({ [SITE]: () => new Response("", { status: 500 }) });
    const m = await member();
    const target = await folder(m, "Reading");
    const [a, b] = [(await addLink(m, SITE)).body.id, (await addLink(m, SITE, target)).body.id];
    const kept = await post(m, "/api/library/move", { links: [a], to: target });
    expect([kept.body.done, (await row(a))?.folder_id, (await row(a))?.name]).toEqual([[a], target, "site.example 2"]);
    const [c] = [(await addLink(m, SITE)).body.id];
    await post(m, "/api/library/move", { links: [c], to: target, onClash: "replace" });
    expect([(await row(c))?.name, (await row(b))?.trashed_at === null, (await row(a))?.trashed_at === null]).toEqual([
      "site.example",
      false,
      true,
    ]);
  });

  it("a trashed folder takes its links, a restore brings them back, and the folder's Delete Now makes them due", async () => {
    fakeSite({ [SITE]: () => new Response("", { status: 500 }) });
    const m = await member();
    const dir = await folder(m, "Reading");
    const inside = (await addLink(m, SITE, dir)).body.id;
    expect((await post(m, "/api/library/trash", { folders: [dir] })).body.done).toEqual([dir]);
    expect([(await row(inside))?.trashed_via, (await tree(m)).body.trash.folders[0].items]).toEqual([dir, 1]);
    expect((await post(m, "/api/library/restore", { folders: [dir] })).body.done).toEqual([dir]);
    expect([(await row(inside))?.trashed_at, (await row(inside))?.trashed_via]).toEqual([null, null]);
    await post(m, "/api/library/trash", { folders: [dir] });
    await post(m, "/api/library/trash/delete", { folders: [dir] });
    expect(((await row(inside))?.purge_after as number) < Date.now()).toBe(true);
  });

  it("a copied folder takes its links with it, each with its own icon and picture", async () => {
    fakeSite();
    const m = await member();
    const dir = await folder(m, "Reading");
    const source = (await addLink(m, SITE, dir)).body.id;
    const copied = await post<{ copies: { id: string; copy: string }[] }>(m, "/api/library/copy", {
      folders: [dir],
      to: null,
    });
    expect(copied.status).toBe(201);
    const top = copied.body.copies[0]?.copy;
    const [made] = (await d1(
      "SELECT id, url, icon_key, pic_key FROM library_link WHERE user_id = ? AND folder_id = ?",
      m.id,
      top,
    )) as Body[];
    expect([made?.url, made?.id === source]).toEqual([SITE, false]);
    const kept = (await env.LIBRARY.list({ prefix: `u/${m.id}/l/${made?.id}/` })).objects.map((o) => o.key);
    expect(kept.sort()).toEqual([made?.icon_key, made?.pic_key].sort());
    expect(kept.length).toBe(2);
    expect((await env.LIBRARY.list({ prefix: `u/${m.id}/l/${source}/` })).objects.length).toBe(2);
  });

  it("a folder copy still copies its links, bare, when the bucket refuses their assets", async () => {
    fakeSite();
    const m = await member();
    const dir = await folder(m, "Reading");
    await addLink(m, SITE, dir);
    const put = vi.spyOn(env.LIBRARY, "put").mockRejectedValue(new Error("r2 down"));
    const copied = await post<{ copies: { id: string; copy: string }[] }>(m, "/api/library/copy", {
      folders: [dir],
      to: null,
    });
    put.mockRestore();
    expect(copied.status).toBe(201);
    const [made] = (await d1(
      "SELECT url, icon_key, pic_key FROM library_link WHERE user_id = ? AND folder_id = ?",
      m.id,
      copied.body.copies[0]?.copy,
    )) as Body[];
    expect([made?.url, made?.icon_key, made?.pic_key]).toEqual([SITE, null, null]);
  });

  it("restores a link on its own, and refuses a restore of one that is live", async () => {
    fakeSite({ [SITE]: () => new Response("", { status: 500 }) });
    const m = await member();
    const id = (await addLink(m, SITE)).body.id;
    expect((await post(m, "/api/library/restore", { links: [id] })).body.refused).toEqual([{ id, code: "not_found" }]);
    await post(m, "/api/library/trash", { links: [id] });
    expect((await post(m, "/api/library/restore", { links: [id] })).body.done).toEqual([id]);
    expect((await row(id))?.trashed_at).toBeNull();
  });

  it("LIB-01 B's link ids are not_found to A on every verb and nothing of B's changes", async () => {
    fakeSite({ [SITE]: () => new Response("", { status: 500 }) });
    const [mine, theirs] = [await member(), await member()];
    const [own, due, gone, live] = [
      (await addLink(mine, SITE)).body.id,
      (await addLink(mine, SITE)).body.id,
      (await addLink(theirs, SITE)).body.id,
      (await addLink(theirs, SITE)).body.id,
    ];
    const target = await folder(mine, "Target");
    await post(mine, "/api/library/trash", { links: [own, due] });
    await post(theirs, "/api/library/trash", { links: [gone] });
    const before = [await row(gone), await row(live)];
    for (const [path, body, landed] of [
      ["/api/library/restore", { links: [own, gone] }, own],
      ["/api/library/trash/delete", { links: [due, gone] }, due],
    ] as const) {
      const answer = await post(mine, path, body);
      expect([path, answer.body.done, answer.body.refused]).toEqual([
        path,
        [landed],
        [{ id: gone, code: "not_found" }],
      ]);
    }
    for (const [path, body] of [
      ["/api/library/move", { links: [live], to: target }],
      ["/api/library/trash", { links: [live] }],
    ] as const) {
      const answer = await post(mine, path, body);
      expect([path, answer.status, answer.body.code, answer.body.done]).toEqual([path, 404, "not_found", []]);
    }
    expect((await patch(mine, `/api/library/links/${live}`, { name: "mine now" })).status).toBe(404);
    expect([await row(gone), await row(live)]).toEqual(before);
    expect((await tree(mine)).body.links.map((l: Body) => l.id)).toEqual([own]);
  });

  it("LIB-02 a trash replayed after a restore does not trash again", async () => {
    fakeSite({ [SITE]: () => new Response("", { status: 500 }) });
    const m = await member();
    const id = (await addLink(m, SITE)).body.id;
    const [key, body] = [crypto.randomUUID(), { links: [id] }];
    expect((await post(m, "/api/library/trash", body, key)).body.done).toEqual([id]);
    await post(m, "/api/library/restore", body);
    expect((await post(m, "/api/library/trash", body, key)).body.done).toEqual([id]);
    expect((await row(id))?.trashed_at).toBeNull();
  });
});

describe("the purge of links", () => {
  const purge = async (m: Who) => {
    const deps = (now: number) => ({ cancelConversion: async () => {}, exporting: async () => false, now: () => now });
    await purgeDueFiles(env, { userId: m.id, budget: { rounds: 50 } }, deps(Date.now() + 1000));
    await purgeDueFiles(
      env,
      { userId: m.id, budget: { rounds: 50 } },
      deps(Date.now() + LATE_WRITE_WINDOW_MS + 60_000),
    );
  };

  it("LINK-04 Delete Now removes the link row and every asset it stored, and not another link's", async () => {
    fakeSite({ "https://site.example/b": () => new Response(`<head>${PAGE}</head>`) });
    const m = await member();
    const [gone, kept] = [(await addLink(m, SITE)).body.id, (await addLink(m, "https://site.example/b")).body.id];
    await post(m, "/api/library/trash", { links: [gone] });
    const stray = `u/${m.id}/l/${gone}/stray`;
    await env.LIBRARY.put(stray, "x");
    expect((await post(m, "/api/library/trash/delete", { links: [gone] })).body.due).toBe(1);
    await purge(m);
    expect(await row(gone)).toBeUndefined();
    expect((await env.LIBRARY.list({ prefix: `u/${m.id}/l/${gone}/` })).objects).toEqual([]);
    expect(await env.LIBRARY.head(`u/${m.id}/l/${kept}/icon.png`)).not.toBeNull();
  });

  it("LINK-04 Empty Trash takes the links with it, and a folder holding a due link goes too", async () => {
    fakeSite();
    const m = await member();
    const dir = await folder(m, "Reading");
    const inside = (await addLink(m, SITE, dir)).body.id;
    await post(m, "/api/library/trash", { folders: [dir] });
    expect((await post(m, "/api/library/trash/delete", { all: true })).body.due).toBeGreaterThanOrEqual(2);
    await purge(m);
    expect([await row(inside), (await d1("SELECT id FROM library_folder WHERE id = ?", dir)).length]).toEqual([
      undefined,
      0,
    ]);
    expect((await env.LIBRARY.list({ prefix: `u/${m.id}/l/` })).objects).toEqual([]);
  });

  it("a trashed link is kept until its time, then purged", async () => {
    fakeSite();
    const m = await member();
    const id = (await addLink(m, SITE)).body.id;
    await post(m, "/api/library/trash", { links: [id] });
    await purge(m);
    expect((await row(id))?.purge_after as number).toBeGreaterThan(Date.now() + 29 * DAY);
  });
});
