// What a visitor of the public pages can reach (src/public-worker/). The local runtime does not imitate the platform's
// cache, so these run behind a stand-in that always answers from what it holds, for as long as it was told to. Run by
// vitest.public.config.ts.
import { createExecutionContext } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { beforeEach, expect, it } from "vitest";
import type { Inner, PublicEnv } from "../../src/public-worker/cached.ts";
import gateway, { Bytes, Fresh } from "../../src/public-worker/index.ts";
import { visitorEntries } from "../../src/shared/contract/public.ts";
import {
  type AtItem,
  type AtPage,
  atControl,
  atItem,
  atPage,
  CONTROL_KEY,
  copyKey,
  encode,
  type FileManifest,
  itemKey,
  pageKey,
} from "../../src/shared/public/manifest.ts";
import { closeName, settle } from "../../src/worker/public/project.ts";
import { isPublicBucket, isPublicWorker } from "../../src/worker/spend/public.ts";
import { wranglerConfig } from "../../tools/wrangler-config.mjs";
import { d1, member } from "../harness.ts";
import { libraryFile } from "../library-live.ts";
import { putOnPage, setup } from "../public-live.ts";

type Glob = { glob: (p: string, o: object) => Record<string, string> };
const config = wranglerConfig(
  Object.values(
    (import.meta as unknown as Glob).glob("../../wrangler.public.jsonc", {
      query: "?raw",
      import: "default",
      eager: true,
    }),
  )[0] as string,
);

const bucket = (env as unknown as { PUBLIC_PAGES: R2Bucket }).PUBLIC_PAGES;
const id = () => crypto.randomUUID().replaceAll("-", "").slice(0, 22);
type Without<T> = T extends unknown ? Omit<T, "v" | "w"> : never;
const putItem = (slug: string, value: Without<AtItem>) => bucket.put(itemKey(slug), encode(atItem, value));
const putPage = (name: string, value: Without<AtPage>) => bucket.put(pageKey(name), encode(atPage, value));
const control = (state: "on" | "busy" | "off", files = true) =>
  bucket.put(CONTROL_KEY, encode(atControl, { state, files }));

/** A visitor's side of the Worker: its cache, its clock, and what it read from the bucket. */
function site(over: Partial<PublicEnv> = {}) {
  const read: string[] = [];
  const free = { limit: async () => ({ success: true }) } as RateLimit;
  const worker: PublicEnv = {
    PUBLIC_PAGES: {
      get: (key: string, options?: R2GetOptions) => {
        read.push(key);
        return bucket.get(key, options);
      },
    } as R2Bucket,
    RL_PUBLIC: free,
    RL_PUBLIC_MISS: free,
    ...config.vars,
    ...over,
  };
  const clock = { now: 0 };
  const held = new Map<string, { until: number; answer: Response }>();
  const cached = (name: string, run: (request: Request) => Promise<Response>) => ({
    async fetch(request: Request) {
      const { pathname, search } = new URL(request.url);
      const key = `${name} ${pathname}${search}`;
      const hit = held.get(key);
      const kept = hit && clock.now < hit.until;
      const answer = kept ? hit.answer.clone() : await run(request);
      const told = /^public, max-age=(\d+)(?:, must-revalidate)?$/.exec(answer.headers.get("Cache-Control") ?? "");
      // Whole whatever part is asked for, as the platform's own.
      if (told && !kept) held.set(key, { until: clock.now + Number(told[1]), answer: answer.clone() });
      return answer;
    },
  });
  const to: Inner = {
    Fresh: cached("Fresh", (request) => new Fresh(createExecutionContext(), worker).fetch(request)),
    Bytes: cached("Bytes", (request) => new Bytes(createExecutionContext(), worker).fetch(request)),
  };
  const open = async (path: string, init: RequestInit = {}) => {
    const ctx = { exports: to } as unknown as ExecutionContext;
    const answer = await gateway.fetch(new Request(`https://pages.example${path}`, init), worker, ctx);
    const text = new TextDecoder().decode(await answer.arrayBuffer());
    return { status: answer.status, headers: answer.headers, text };
  };
  return { open, read, clock, held };
}

/** A deck of two pages with a PDF, on the page `ada`, and its copy in the bucket. */
async function deck(over: Partial<Extract<AtItem, { is: "file" }>> = {}) {
  const [slug, copy] = [id(), id()];
  await bucket.put(copyKey(slug, copy, "s/480.pack"), "onetwo");
  await bucket.put(copyKey(slug, copy, "t.webp"), "thumb");
  await bucket.put(copyKey(slug, copy, "doc.pdf"), "%PDF");
  await bucket.put(copyKey(slug, copy, "i/1920.jpg"), "photo");
  const pack: [number, number][] = [
    [0, 3],
    [3, 3],
  ];
  const size = { w: 1920, h: 1080 };
  const manifest = {
    is: "file" as const,
    kind: "deck" as const,
    ...{ slug, copy, title: "Cells", page: "ada", search: true, pages: [size, size], packs: { "480": pack } },
    ...{ image: [], pdf: true, pdfBytes: 4, text: false, about: null },
    ...over,
  };
  await putItem(slug, manifest);
  return { slug, copy, manifest, at: `/i/${slug}/${copy}` };
}
const owner = { id: id(), name: "ada", title: "Ada", about: "", search: true, initials: "A", color: 1, picture: null };
const empty = { folders: [], items: [] };
/** An item of a page's list, at its top. */
const listed = <T extends object>(item: T) => ({ folder: null, ...item });

beforeEach(async () => {
  await control("on");
  await putPage("ada", { is: "page", ...owner, ...empty });
});

// From what the owner or an admin does to what a visitor gets: every address that answered just before it, the PDF too.
it.each<[string, (owner: string, name: string) => Promise<unknown>, boolean?]>([
  ["made private", (owner) => d1("UPDATE public_item SET visibility = 'me' WHERE user_id = ?1", owner), true],
  ["paused", (owner) => d1("UPDATE public_page SET publishing = 'paused' WHERE user_id = ?1", owner)],
  [
    "the name taken back",
    async (_, name) => {
      await d1("UPDATE public_name SET user_id = NULL, current = 0 WHERE name = ?1", name);
      expect(await closeName(setup, name)).toBe(true);
    },
  ],
])("%s: no address of the page answers past 25 seconds, whatever the cache holds", async (what, act, pageStays) => {
  const { id: who } = await member();
  const file = await libraryFile(who);
  const { name, slug } = await putOnPage(who, "file", file.id);
  await d1("UPDATE public_page SET downloads = 1 WHERE user_id = ?1", who);
  await d1("UPDATE public_item SET passed_pdf = 1, text_state = 'none' WHERE user_id = ?1", who);
  const step = async () => {
    await d1("UPDATE public_page SET rev = rev + 1 WHERE user_id = ?1", who);
    expect(await settle(setup, who)).toBe(true);
  };
  await step();
  const { open, clock } = site();
  const { copy, packs } = JSON.parse((await open(`/i/${slug}/data.json`)).text) as FileManifest;
  const [start, length] = packs["480"]?.[0] ?? [0, 0];
  const bytes = { headers: { Range: `bytes=${start}-${start + length - 1}` } };
  const at = `/i/${slug}/${copy}`;
  const items: [string, RequestInit?][] = [
    [`/i/${slug}`],
    [`/i/${slug}/data.json`],
    ...["slides.json", "thumb.webp", "p/1-480.webp", "file.pdf"].map((rest): [string] => [`${at}/${rest}`]),
    [`${at}/s/480.pack`, bytes],
  ];
  const all: [string, RequestInit?][] = [[`/${name}`], ...items];
  for (const [path, init] of all) expect([path, (await open(path, init)).status < 300]).toEqual([path, true]);

  await act(who, name);
  await step();
  clock.now += 25;
  // A name that is taken back closes its page; the items keep addresses that name nobody.
  const closed = what === "the name taken back" ? all.slice(0, 1) : pageStays ? items : all;
  for (const [path, init] of closed) expect([path, (await open(path, init)).status]).toEqual([path, 404]);
  if (pageStays) expect((await open(`/${name}`)).text).not.toContain(slug);

  // Nor a replaced item's old pictures, though the cache still holds them.
  const cache = site();
  const one = await deck();
  expect((await cache.open(`${one.at}/p/2-480.webp`)).text).toBe("two");
  await putItem(one.slug, { ...one.manifest, copy: id() });
  cache.clock.now = 25;
  expect((await cache.open(`${one.at}/p/2-480.webp`)).status).toBe(404);
  expect((await cache.open(`/i/${one.slug}`)).status).toBe(200);
});

it("no text of an address reaches a key but a name, a slug and a copy of fixed form", async () => {
  const { open, read } = site();
  const one = await deck({ pdf: false, pdfBytes: null });
  const known = [CONTROL_KEY, itemKey(one.slug)];
  for (const path of [
    ...[
      "/",
      "/i",
      "/i/",
      "/i/short",
      "/ab",
      "/ada.json",
      "/ada/x",
      "/ada//x",
      "/ada//",
      "/%61da",
      "/control.json",
      "/..%2fcontrol",
    ],
    ...[
      "/i/..%2f..%2fcontrol.json",
      `/i/${one.slug}%2f`,
      `/i/${one.slug}/${one.copy}`,
      `/i/${one.slug}/x/thumb.webp`,
      `/i/${one.slug}//x`,
    ],
    ...["notes.json", "text.json", "doc.pdf", "file.pdf", "t.webp", "s/480.pack", "image-1920.jpg", "..%2fx"].map(
      (file) => `${one.at}/${file}`,
    ),
    ...["p/0-480.webp", "p/3-480.webp", "p/1-960.webp", "p/1-480.webp/x", "p/1-__proto__.webp"].map(
      (file) => `${one.at}/${file}`,
    ),
    `/i/${one.slug}/${id()}/thumb.webp`,
  ])
    expect([path, (await open(path)).status]).toEqual([path, 404]);
  expect(read.filter((key) => !known.includes(key))).toEqual([]);

  // What is asked for beside the path changes neither the answer nor what the cache holds.
  await open("/ADA?utm=1");
  const before = read.length;
  expect((await open("/ada?utm=2")).status).toBe(200);
  expect(read.slice(before)).toEqual([]);
});

it("the config gives the public Worker one bucket, assets and limits, and nothing else", () => {
  expect(config.r2_buckets).toEqual([{ binding: "PUBLIC_PAGES", bucket_name: "bloop-public", jurisdiction: "eu" }]);
  // By these names the spend job tells visitors' use from members'.
  expect([isPublicWorker(config.name), isPublicBucket(config.r2_buckets[0].bucket_name)]).toEqual([true, true]);
  const allowed = [
    ...["$schema", "name", "main", "upload_source_maps", "compatibility_date", "workers_dev", "preview_urls"],
    ...["cache", "exports", "r2_buckets", "ratelimits", "assets", "limits", "observability", "vars"],
    "build",
  ];
  expect(Object.keys(config).filter((key) => !allowed.includes(key))).toEqual([]);
  expect(Object.keys(config.vars).sort()).toEqual(["APP_ORIGIN", "FRESH_FROM", "PUBLIC_PAGES_ORIGIN"]);
  // Whatever lies in it is open to everyone (build-prefix.test.ts says what does).
  expect(config.assets.directory).toBe("./dist-public");
  // The gateway in the cache would answer without looking at a manifest, and with the whole Worker in it every static
  // file is billed.
  expect([config.cache.enabled, config.exports.default.cache.enabled]).toEqual([false, false]);
  expect(config.observability.logs.invocation_logs).toBe(false);
});

it("a member's words and addresses never become markup", async () => {
  const { open } = site();
  const bad = `"'><script>x</script><img src=x onerror=x></title>&`;
  const url = `https://a.example/?q="><script>x</script>'`;
  const slugs = [id(), id()] as const;
  const shown = { title: bad, page: "ada", search: false };
  await putItem(slugs[0], { is: "link", slug: slugs[0], ...shown, url });
  await putItem(slugs[1], { is: "updating", slug: slugs[1], ...shown });
  const file = await deck({ kind: "image", pages: [], packs: {}, image: [1920], title: bad });
  const folder = id();
  const items = [
    { kind: "link" as const, slug: slugs[0], title: bad, url, folder },
    listed({ kind: "updating" as const, slug: slugs[1], title: bad }),
    listed({ kind: "image" as const, slug: file.slug, title: bad, copy: file.copy, pages: 0 }),
  ];
  await putPage("ada", {
    ...{ is: "page", ...owner, title: bad, about: bad, initials: `"><b>` },
    ...{ folders: [{ id: folder, title: bad, parent: null }], items },
  });
  for (const path of ["/ada", ...slugs.map((slug) => `/i/${slug}`), `/i/${file.slug}`]) {
    const { text } = await open(path);
    const seen: string[] = [];
    const reader = new HTMLRewriter().on("*", {
      element: (e) => {
        // The page's own two: its script, and its data, which runs nothing.
        const own = e.getAttribute("src") === "/assets/visit.js" || e.getAttribute("type") === "application/json";
        if (e.tagName === "script" && own) return;
        seen.push(e.tagName, ...[...e.attributes].map(([name]) => name as string));
      },
    });
    await reader.transform(new Response(text)).text();
    expect(seen).toContain("h1");
    expect(seen.filter((name) => /^(?:script|b|on.*|x)$/.test(name))).toEqual([]);
    expect(text).toContain("&lt;script&gt;x&lt;/script&gt;");
  }
});

it("a slide's words stand after its picture as words, and only while they are out", async () => {
  const words = {
    v: 1,
    pages: [{ n: 1, text: "<script>x</script> & more\n\nhttps://a.example/", cut: true }],
  };
  const shown = async (text: boolean) => {
    const one = await deck({ text, pdf: false, pdfBytes: null, about: "Cells <b>divide</b>" });
    await bucket.put(copyKey(one.slug, one.copy, "text.json"), JSON.stringify(words));
    const answer = await site().open(`/i/${one.slug}`);
    expect(answer.status).toBe(200);
    expect(answer.text).toContain("Cells &lt;b&gt;divide&lt;/b&gt;");
    return answer.text;
  };
  const out = await shown(true);
  expect(out).toContain('<p dir="auto">&lt;script&gt;x&lt;/script&gt; &amp; more</p>');
  expect(out).not.toContain("<script>");
  expect(await shown(false)).not.toContain("more</p>");
});

it("every address of the contract answers, without a cookie, under a policy, with a way to report", async () => {
  const { open } = site();
  const one = await deck({ image: [1920] });
  await putPage("ada-old", { is: "moved", to: "ada" });
  const sent = { headers: { Cookie: "a=b" } };
  // /assets/ are files the platform serves beside the Worker (build-prefix.test.ts says which).
  for (const { path } of visitorEntries.filter((entry) => !entry.path.startsWith("/assets/"))) {
    const real = path
      .replace("/:name", "/ada")
      .replace(":slug", one.slug)
      .replace(":copy", one.copy)
      .replace(":n-:width", "1-480")
      .replace("s/:width", "s/480")
      .replace(":width", "1920");
    // A pack answers one page's Range and nothing else (the contract's line): this is the deck's first.
    const packed = path.endsWith(".pack");
    const answer = await open(real, packed ? { headers: { ...sent.headers, Range: "bytes=0-2" } } : sent);
    expect([path, answer.status]).toEqual([path, packed ? 206 : 200]);
    expect(answer.headers.get("Set-Cookie")).toBeNull();
    expect(answer.headers.get("Content-Security-Policy")).toMatch(/^default-src 'none'.*frame-ancestors 'none'/);
    // A proxy on the way that kept an answer would keep it after it is hidden.
    expect(answer.headers.get("Cache-Control")).toMatch(/^private, (?:no-cache|max-age=300)$/);
    expect((await open(real, { method: "HEAD" })).text).toBe("");
    expect((await open(real, { method: "POST" })).status).toBe(405);
  }
  const moved = await open("/ada-old");
  expect([moved.status, moved.headers.get("Location")]).toEqual([302, "/ada"]);
  for (const [path, report] of [
    ["/ada", `report?page=${owner.id}&amp;from=ada`],
    [`/i/${one.slug}`, `report?item=${one.slug}`],
    ["/nobody", "report"],
  ] as const) {
    const { text } = await open(path);
    for (const link of [report, "terms", "privacy"]) expect(text).toContain(`href="https://bloop.here/${link}"`);
  }
});

it("a search engine is told to leave out what is shared by its link alone, its pictures too", async () => {
  const { open } = site();
  const [linked, listed] = [await deck({ page: null, search: true }), await deck()];
  const told = async (one: { slug: string; at: string }) => [
    (await open(`/i/${one.slug}`)).text.includes(`name="robots" content="noindex"`),
    (await open(`${one.at}/thumb.webp`)).headers.get("X-Robots-Tag"),
  ];
  expect(await told(linked)).toEqual([true, "noindex"]);
  expect(await told(listed)).toEqual([false, null]);
});

it("the switch comes before every read: busy says back soon, off and no switch say not found", async () => {
  const one = await deck();
  for (const [state, status] of [
    ["busy", 503],
    ["off", 404],
    [null, 404],
  ] as const) {
    await (state ? control(state) : bucket.delete(CONTROL_KEY));
    const { open, read } = site();
    for (const path of ["/ada", `/i/${one.slug}`, `${one.at}/thumb.webp`])
      expect((await open(path)).status).toBe(status);
    expect(new Set(read)).toEqual(new Set([CONTROL_KEY]));
  }
});

it("while files are off a page shows its links alone, whatever its manifest still names", async () => {
  const one = await deck();
  const items = [
    listed({ kind: "deck" as const, slug: one.slug, copy: one.copy, title: "Cells", pages: 2 }),
    listed({ kind: "link" as const, slug: id(), title: "Lab Site", url: "https://example.org/" }),
  ];
  const picture = { slug: one.slug, copy: one.copy };
  await putPage("ada", { is: "page", ...owner, picture, folders: [], items });
  const seen = async () => {
    const { open } = site();
    const { status, text } = await open("/ada");
    const files = [`/i/${one.slug}`, `${one.at}/thumb.webp`].map(async (path) => (await open(path)).status);
    return [status, text.includes("Lab Site"), text.includes(one.slug), ...(await Promise.all(files))];
  };
  expect(await seen()).toEqual([200, true, true, 200, 200]);
  await control("on", false);
  expect(await seen()).toEqual([200, true, false, 404, 404]);
});

it("someone who guesses addresses is stopped before the bucket is asked, and a hall that opens one page is not", async () => {
  const spent: string[] = [];
  const miss = {
    limit: async ({ key }: RateLimitOptions) => ({ success: spent.push(key) <= 3 }),
  } as RateLimit;
  const { open, read } = site({ RL_PUBLIC_MISS: miss });
  const from = { headers: { "CF-Connecting-IP": "2001:db8:1:2::9" } };
  for (let i = 0; i < 50; i++) expect((await open("/ada", from)).status).toBe(200);
  expect(spent).toEqual(["2001:db8:1"]);
  for (const status of [404, 404, 429, 429]) expect((await open(`/i/${id()}`, from)).status).toBe(status);
  expect(read.filter((key) => key.startsWith("item/"))).toHaveLength(2);

  const none = { limit: async () => ({ success: false }) } as unknown as RateLimit;
  const over = site({ RL_PUBLIC: none });
  expect((await over.open("/ada", from)).status).toBe(429);
  expect(over.read).toEqual([]);
});
