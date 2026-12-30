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
  itemKey,
  pageKey,
} from "../../src/shared/public/manifest.ts";
import { isPublicBucket, isPublicWorker } from "../../src/worker/spend/public.ts";
import { wranglerConfig } from "../../tools/wrangler-config.mjs";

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
      if (told && !kept) held.set(key, { until: clock.now + Number(told[1]), answer: answer.clone() });
      const [, start, end] = /^bytes=(\d+)-(\d+)$/.exec(request.headers.get("Range") ?? "") ?? [];
      if (!start || !end) return answer;
      const whole = await answer.arrayBuffer();
      const headers = new Headers(answer.headers);
      headers.set("Content-Range", `bytes ${start}-${end}/${whole.byteLength}`);
      headers.delete("Content-Length");
      return new Response(whole.slice(Number(start), Number(end) + 1), { status: 206, headers });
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
    ...{ image: [], pdf: true, pdfBytes: 3_565_158, text: false, about: null },
    ...over,
  };
  await putItem(slug, manifest);
  return { slug, copy, manifest, at: `/i/${slug}/${copy}` };
}
const owner = { id: id(), name: "ada", title: "Ada", about: "", search: true, initials: "A", color: 1, picture: null };

beforeEach(async () => {
  await control("on");
  await putPage("ada", { is: "page", ...owner, sections: [] });
});

it("a hidden and a replaced item's pictures are gone in half a minute, though the cache still holds them", async () => {
  const { open, clock, held } = site();
  const [hidden, replaced] = [await deck(), await deck()];
  for (const one of [hidden, replaced]) expect((await open(`${one.at}/p/2-480.webp`)).text).toBe("two");

  await putItem(hidden.slug, { is: "gone" });
  await putItem(replaced.slug, { ...replaced.manifest, copy: id() });
  clock.now = 25;
  for (const one of [hidden, replaced]) {
    expect(held.get(`Bytes ${one.at.slice(2)}/s/480.pack?3-3`)?.until).toBeGreaterThan(clock.now);
    // Nor is a browser told that what it has is still good.
    for (const file of ["p/2-480.webp", "thumb.webp", "file.pdf"])
      expect((await open(`${one.at}/${file}`, { headers: { "If-None-Match": `"${one.copy}"` } })).status).toBe(404);
  }
  expect((await open(`/i/${hidden.slug}`)).status).toBe(404);
  expect((await open(`/i/${replaced.slug}`)).status).toBe(200);
});

it("read from the bucket each time, a hidden item is gone at once", async () => {
  const { open } = site({ FRESH_FROM: "bucket" });
  const one = await deck();
  expect((await open(`${one.at}/thumb.webp`)).status).toBe(200);
  await putItem(one.slug, { is: "gone" });
  expect((await open(`${one.at}/thumb.webp`)).status).toBe(404);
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
    ...[
      "notes.json",
      "slides.json",
      "text.json",
      "doc.pdf",
      "file.pdf",
      "t.webp",
      "s/480.pack",
      "image-1920.jpg",
      "..%2fx",
    ].map((file) => `${one.at}/${file}`),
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
  const lines = [
    { kind: "link" as const, slug: slugs[0], title: bad, url },
    { kind: "updating" as const, slug: slugs[1], title: bad },
    { kind: "image" as const, slug: file.slug, title: bad, copy: file.copy },
  ];
  await putPage("ada", {
    ...{ is: "page", ...owner, title: bad, about: bad, initials: `"><b>` },
    sections: [{ title: bad, lines }],
  });
  for (const path of ["/ada", ...slugs.map((slug) => `/i/${slug}`), `/i/${file.slug}`]) {
    const { text } = await open(path);
    const seen: string[] = [];
    const reader = new HTMLRewriter().on("*", {
      element: (e) => {
        if (e.tagName === "script" && e.getAttribute("src") === "/js/visit.js") return;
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
  const shown = async (text: boolean, stored: string | null, over: Partial<PublicEnv> = {}) => {
    const one = await deck({ text, pdf: false, pdfBytes: null, about: "Cells <b>divide</b>" });
    if (stored !== null) await bucket.put(copyKey(one.slug, one.copy, "text.json"), stored);
    const answer = await site(over).open(`/i/${one.slug}`);
    expect(answer.status).toBe(200);
    expect(answer.text).toContain("Cells &lt;b&gt;divide&lt;/b&gt;");
    return answer.text;
  };
  const unread = "a screen reader can't read the words";
  const out = await shown(true, JSON.stringify(words));
  const order = [
    ...['alt="Slide 1 of 2"', '<p dir="auto">&lt;script&gt;x&lt;/script&gt; &amp; more</p>'],
    ...['<p dir="auto">https://a.example/</p>', "it is cut here", 'alt="Slide 2 of 2"', "No text on this slide"],
  ].map((part) => out.indexOf(part));
  expect(order).not.toContain(-1);
  expect(order).toEqual([...order].sort((a, b) => a - b));
  expect(out).not.toContain(unread);
  expect(out).not.toContain("<script>");

  const get = (key: string) => (key.endsWith("text.json") ? Promise.reject(new Error("down")) : bucket.get(key));
  for (const html of [
    await shown(false, JSON.stringify(words)),
    await shown(true, null),
    await shown(true, "{"),
    await shown(true, JSON.stringify({ ...words, v: 2 })),
    await shown(true, JSON.stringify(words), { PUBLIC_PAGES: { get } as unknown as R2Bucket }),
  ]) {
    expect(html).toContain('alt="Slide 2 of 2"');
    expect(html).toContain(unread);
    expect(html).not.toContain("more</p>");
  }
});

it("without the script no button is dead, and a slide has its size before it loads", async () => {
  const { open } = site();
  const { slug } = await deck();
  const { text } = await open(`/i/${slug}`);
  const buttons = text.match(/<button [^>]*>/g) ?? [];
  expect(buttons).toHaveLength(3);
  for (const button of buttons) expect(button).toContain(" hidden data-script");
  // 200 slides without a size are all in view at once, so all of them load.
  expect(text.match(/<img class="wide is-16x9" [^>]*width="1920" height="1080"/g)).toHaveLength(2);
});

it("a link names its host whole", async () => {
  const { open } = site();
  // www.github.io and github.io can be two people's: a host cut short names the wrong one.
  const link = { slug: id(), title: "Notes", url: "https://www.github.io/a" };
  await putItem(link.slug, { is: "link", ...link, page: "ada", search: false });
  await putPage("ada", {
    ...{ is: "page", ...owner },
    sections: [{ title: null, lines: [{ kind: "link", ...link }] }],
  });
  expect((await open("/ada")).text).toContain(">www.github.io<");
  expect((await open(`/i/${link.slug}`)).text).toContain("leads to www.github.io<");
});

it("every address of the contract answers, without a cookie, under a policy, with a way to report", async () => {
  const { open } = site();
  const one = await deck({ image: [1920] });
  await putPage("ada-old", { is: "moved", to: "ada" });
  const sent = { headers: { Cookie: "a=b" } };
  for (const { path } of visitorEntries) {
    const real = path
      .replace("/:name", "/ada")
      .replace(":slug", one.slug)
      .replace(":copy", one.copy)
      .replace(":n-:width", "1-480")
      .replace(":width", "1920");
    const answer = await open(real, sent);
    expect([path, answer.status]).toEqual([path, 200]);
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
  const lines = [
    { kind: "deck" as const, slug: one.slug, copy: one.copy, title: "Cells" },
    { kind: "link" as const, slug: id(), title: "Lab Site", url: "https://example.org/" },
  ];
  const picture = { slug: one.slug, copy: one.copy };
  await putPage("ada", { is: "page", ...owner, picture, sections: [{ title: null, lines }] });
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

it("a bucket that fails shows nothing", async () => {
  const get = () => Promise.reject(new Error("down"));
  const { open } = site({ PUBLIC_PAGES: { get } as unknown as R2Bucket });
  expect((await open("/ada")).status).toBe(503);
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

it("a page of 200 files opened twice, then 30 people with a page of 10 files each, pass behind one address", async () => {
  const spent = new Map<string, number>();
  const { limit } = config.ratelimits.find((one: { name: string }) => one.name === "RL_PUBLIC_MISS").simple;
  const miss = {
    limit: async ({ key }: RateLimitOptions) => {
      spent.set(key, (spent.get(key) ?? 0) + 1);
      return { success: (spent.get(key) as number) <= limit };
    },
  } as RateLimit;
  // Kept here and not in the bucket, whose local form takes seconds for this many.
  const kept = new Map([[CONTROL_KEY, encode(atControl, { state: "on", files: true })]]);
  const get = async (key: string) => {
    const text = kept.get(key);
    return text === undefined ? null : { size: text.length, text: async () => text, body: new Response(text).body };
  };
  const { open, clock } = site({ RL_PUBLIC_MISS: miss, PUBLIC_PAGES: { get } as unknown as R2Bucket });
  const files = Array.from({ length: 300 }, () => {
    const [slug, copy] = [id(), id()];
    const shown = {
      slug,
      copy,
      title: "Cells",
      page: "ada",
      search: true,
      text: false,
      about: null,
      pdf: false,
      pdfBytes: null,
    };
    kept.set(
      itemKey(slug),
      encode(atItem, { is: "file", kind: "image", ...shown, pages: [], packs: {}, image: [1920] }),
    );
    kept.set(copyKey(slug, copy, "t.webp"), "thumb");
    return { slug, copy, at: `/i/${slug}/${copy}` };
  });
  const publish = (name: string, some: typeof files) => {
    const lines = some.map(({ slug, copy }) => ({ kind: "deck" as const, slug, copy, title: "Cells" }));
    kept.set(pageKey(name), encode(atPage, { is: "page", ...owner, name, sections: [{ title: null, lines }] }));
  };
  const from = { headers: { "CF-Connecting-IP": "192.0.2.7" } };
  const opened = async (name: string, some: typeof files) => {
    const answers = [await open(`/${name}`, from)];
    for (const { at } of some) answers.push(await open(`${at}/thumb.webp`, from));
    return answers.filter((one) => one.status !== 200).length;
  };
  publish("ada", files.slice(0, 200));
  expect(await opened("ada", files.slice(0, 200))).toBe(0);
  clock.now = 26;
  expect(await opened("ada", files.slice(0, 200))).toBe(0);
  clock.now = 52;
  for (let i = 0; i < 30; i++) {
    const some = files.slice(i * 10, i * 10 + 10);
    publish(`person-${i}`, some);
    expect(await opened(`person-${i}`, some)).toBe(0);
  }
  expect([...spent.values()]).toEqual([201 + 201 + 330]);
}, 20_000);

it("an opened page or item is counted by its id alone, from the cache too, and a failing count costs nothing", async () => {
  const points: unknown[] = [];
  const OPENS = { writeDataPoint: (point: unknown) => points.push(point) } as unknown as AnalyticsEngineDataset;
  const { open, read } = site({ OPENS });
  const one = await deck();
  await putPage("ada-old", { is: "moved", to: "ada" });
  const agent = { "User-Agent": "Mozilla/5.0 (Macintosh) Safari/605.1.15" };
  const look = async (path: string, more: Record<string, string> = {}) => {
    const answer = await open(path, { headers: { ...agent, "CF-Connecting-IP": "192.0.2.7", ...more } });
    expect(answer.headers.get("x-page-id")).toBeNull();
    return answer;
  };
  const etag = (await look("/ada")).headers.get("ETag") as string;
  const before = read.length;
  expect((await look("/ada")).status).toBe(200);
  expect((await look("/ada", { "If-None-Match": etag })).status).toBe(304);
  expect(read).toHaveLength(before);
  expect(points.splice(0)).toEqual(Array(3).fill({ indexes: [owner.id] }));

  await look(`/i/${one.slug}`);
  expect(points.splice(0)).toEqual([{ indexes: [`i/${one.slug}`] }]);
  for (const [path, status] of [
    ["/ada-old", 302],
    ["/nobody", 404],
    [`${one.at}/thumb.webp`, 200],
  ] as const)
    expect((await look(path)).status).toBe(status);
  expect(points).toEqual([]);

  const writeDataPoint = () => {
    throw new Error("down");
  };
  expect((await site({ OPENS: { writeDataPoint } }).open("/ada", { headers: agent })).status).toBe(200);
});

it("a browser that has the page or picture is told so, and a page that changed is sent again", async () => {
  const { open, clock } = site();
  const one = await deck();
  for (const path of ["/ada", `${one.at}/thumb.webp`]) {
    const etag = `W/${(await open(path)).headers.get("ETag")}`;
    expect((await open(path, { headers: { "If-None-Match": etag } })).status).toBe(304);
    if (path !== "/ada") continue;
    await putPage("ada", { is: "page", ...owner, about: "new", sections: [] });
    clock.now = 25;
    expect((await open(path, { headers: { "If-None-Match": etag } })).text).toContain("new");
  }
});

it("a part of a PDF is a part, and all of it when the reader holds another copy", async () => {
  const { open } = site();
  const { at, copy } = await deck();
  const ask = (more: Record<string, string>) => open(`${at}/file.pdf`, { headers: { Range: "bytes=1-2", ...more } });
  const part = await ask({ "If-Range": `"${copy}"` });
  expect([part.status, part.text, part.headers.get("Content-Range")]).toEqual([206, "PD", "bytes 1-2/4"]);
  expect((await open(at.slice(0, at.lastIndexOf("/")))).text).toMatch(/Open PDF <span class="small">3.4 MB<\/span>/);
  const whole = await ask({ "If-Range": `"${id()}"` });
  expect([whole.status, whole.text]).toEqual([200, "%PDF"]);
});
