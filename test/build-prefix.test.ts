// Every page script and sheet lives under /v/<build>/ (tools/build-prefix.mjs), served immutable while html revalidates:
// a deploy that changes a byte of them names a new folder, and one that changes none keeps the old. Project `node`.
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { COPY } from "../public/js/core/copy-auth.js";
import { ACCOUNT_PILL_OUT } from "../src/shared/account-pill.ts";
import { buildFolder } from "../tools/build-prefix.mjs";
import { staticHeadersFile } from "../tools/static-headers.mjs";

/** build-assets.mjs is loaded by URL: this project's types (the Workers' URL) clash with the node ones it uses, so its import must not be followed. */
const { build, builtFiles, visitorFiles } = (await import(
  /* @vite-ignore */ new URL("../tools/build-assets.mjs", import.meta.url).href
)) as {
  build: (root: string, generated: string[], extra: Map<string, unknown>, dev: boolean, keepOld?: boolean) => unknown;
  builtFiles: (root: string, generated?: string[], dev?: boolean) => Map<string, Buffer | string>;
  visitorFiles: () => Map<string, Buffer | string>;
};

const REPO = join(import.meta.dirname, "..");
const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

const TREE: Record<string, string> = {
  "a.html": '<link rel="stylesheet" href="/css/x.css">\n<script type="module" src="/js/a.js"></script>\n',
  "css/x.css": "body{color:red}",
  "js/a.js": 'import{b}from"./b.js";import{u}from"./vendor/lib-00000000/u.js";export const a=[b,u,import("./c.js")];\n',
  "js/b.js": "export const b=1;\n",
  "js/c.js": "export const c=1;\n",
  "js/vendor/lib-00000000/u.js": "export const u=1;\n",
  "js/types.d.ts": "export {};\n",
  "dev/page.js": 'import{b}from"../js/b.js";export const p=b;\n',
};

function site(files: Record<string, string>): string {
  const root = mkdtempSync(join(tmpdir(), "bloop-prefix-"));
  roots.push(root);
  for (const [rel, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, "public", rel)), { recursive: true });
    writeFileSync(join(root, "public", rel), text);
  }
  return root;
}
/** Built bytes by path under dist/, the dev trees included, without writing dist/. */
const built = (files: Record<string, string>) => {
  const root = site(files);
  const out = new Map<string, string>();
  for (const [rel, data] of builtFiles(root, [], true)) out.set(rel, String(data));
  return out;
};
const buildId = (out: Map<string, string>) =>
  /^v\/([0-9a-f]{12})\//.exec([...out.keys()].find((k) => k.startsWith("v/")) ?? "")?.[1];

describe("the build folder", () => {
  it("holds every script and sheet of the tree, which the page links and preloads by it", () => {
    const out = built(TREE);
    const id = buildId(out);
    expect(id).toMatch(/^[0-9a-f]{12}$/);
    expect([...out.keys()].filter((k) => /^(js|css)\//.test(k) && !k.startsWith("js/vendor/")).sort()).toEqual([]);
    expect(out.has(`v/${id}/js/a.js`) && out.has(`v/${id}/css/x.css`) && out.has(`v/${id}/js/b.js.map`)).toBe(true);
    expect(out.get("a.html")).toBe(
      `<link rel="stylesheet" href="/v/${id}/css/x.css">\n` +
        `<link rel="modulepreload" href="/v/${id}/js/b.js">\n` +
        `<link rel="modulepreload" href="/js/vendor/lib-00000000/u.js">\n` +
        `<script type="module" src="/v/${id}/js/a.js"></script>\n`,
    );
    expect([...out.keys()].some((k) => k.endsWith(".d.ts"))).toBe(false);
    expect(buildFolder([...out.keys()])).toBe(id);
    expect(buildFolder(["a.html"])).toBeUndefined();
    expect(() => buildFolder(["v/0123456789ab/js/a.js", "v/ba9876543210/js/a.js"])).toThrow(/more than one/);
    // build() hashes a vendored unit's bytes into its name: drop the unit, as the tree has no real one.
    const { "js/vendor/lib-00000000/u.js": _unit, ...plain } = TREE;
    const root = site({ ...plain, "js/a.js": "export const a=1;\n" });
    build(root, [], new Map(), true);
    const files = readdirSync(join(root, "dist"), { recursive: true, encoding: "utf8" });
    expect(files.filter((f) => /^(js|css)\//.test(f))).toEqual([]);
    expect(files.some((f) => /^v\/[0-9a-f]{12}\/js\/a\.js$/.test(f))).toBe(true);
  });

  it("keeps its name for the same bytes and takes a new one when any file of it changes", () => {
    const first = buildId(built(TREE));
    expect(buildId(built(TREE))).toBe(first);
    expect(buildId(built({ ...TREE, "js/c.js": "export const c=2;\n" }))).not.toBe(first);
    expect(buildId(built({ ...TREE, "css/x.css": "body{color:blue}" }))).not.toBe(first);
  });

  it("leaves specifiers inside the tree as written, and makes those across its edge absolute", () => {
    const out = built(TREE);
    const id = buildId(out);
    expect(out.get(`v/${id}/js/a.js`)).toContain('from"./b.js"');
    expect(out.get(`v/${id}/js/a.js`)).toContain('from"/js/vendor/lib-00000000/u.js"');
    expect(out.get(`v/${id}/js/a.js`)).toContain('import("./c.js")');
    expect(out.get("dev/page.js")).toContain(`from"/v/${id}/js/b.js"`);
  });

  it("refuses a lazy import of a non-literal and an absolute specifier inside the tree", () => {
    expect(() => built({ ...TREE, "js/c.js": "export const c=(x)=>import(x);\n" })).toThrow(/non-literal/);
    expect(() => built({ ...TREE, "js/c.js": 'import{b}from"/js/b.js";export const c=b;\n' })).toThrow(/absolute/);
  });
});

describe("the real pages", () => {
  const out = builtFiles(REPO);
  const pages = [...out].filter(([rel]) => rel.endsWith(".html"));

  it("link and preload only files that exist", () => {
    expect(pages.length).toBeGreaterThan(8);
    for (const [rel, html] of pages)
      for (const [, path] of String(html).matchAll(/(?:href|src)="\/((?:v\/[0-9a-f]{12}\/)?(?:js|css)\/[^"]+)"/g))
        expect(out.has(path ?? ""), `${rel} links ${path}`).toBe(true);
  });

  it("carry the account pill as src/shared/account-pill.ts writes it, on every page with the nav", () => {
    // The page build's output sits in public/ (gitignored), which builtFiles lists only when told which they are.
    const site = readdirSync(join(REPO, "public"), { recursive: true, encoding: "utf8" }).filter(
      (rel) => rel.endsWith(".html") && !/^(dev|proto)\//.test(rel),
    );
    const withNav = site.filter((rel) => readFileSync(join(REPO, "public", rel), "utf8").includes("nav-logo"));
    expect(withNav.length).toBeGreaterThan(8);
    for (const rel of withNav) expect(readFileSync(join(REPO, "public", rel), "utf8"), rel).toContain(ACCOUNT_PILL_OUT);
  });

  it("carry the Terms line on /signin word for word as the code step and the invite say it", () => {
    const page = readFileSync(join(REPO, "public/signin.html"), "utf8");
    const line = /id="legal" hidden>(.*?)<\/p>/.exec(page)?.[1] ?? "";
    expect(line.replace(/<[^>]+>/g, "")).toBe(COPY.confirm + COPY.terms + COPY.and + COPY.privacy);
  });

  it("keep the plain sheets the Worker's own pages link", () => {
    const worker = readFileSync(join(REPO, "src/worker/auth/error-page.ts"), "utf8");
    const linked = [...worker.matchAll(/href="\/(css\/[^"]+)"/g)].map((m) => m[1] ?? "");
    expect(linked.length).toBeGreaterThan(0);
    for (const sheet of linked) expect(out.has(sheet), sheet).toBe(true);
  });
});

describe("the public Worker's own folder", () => {
  it("holds what a public page loads, and no page or script of the app", () => {
    const held = [...visitorFiles().keys()].sort();
    const font = expect.stringMatching(/^fonts\/inter-latin-[0-9a-f]{8}\.woff2$/);
    expect(held).toEqual(["css/visit.css", "favicon.svg", font, "js/visit.js"]);
    const worker = readFileSync(join(REPO, "src/public-worker/cached.ts"), "utf8");
    const named = [...worker.matchAll(/(?:style|script): "\/([^"]+)"/g)].map((m) => m[1]);
    expect(named).toEqual(["css/visit.css", "js/visit.js"]);
  });
});

describe("cache headers", () => {
  const IMMUTABLE = "public, max-age=31536000, immutable";
  /** The Cache-Control a static asset answers with, for a hit or a miss alike (the rules match the path, not the status). */
  const cacheOf = (headers: string, path: string): string | undefined => {
    let cache: string | undefined;
    for (const block of headers.trim().split("\n\n")) {
      const [pattern = "", ...lines] = block.split("\n").map((l) => l.trim());
      const hit = pattern.endsWith("*") ? path.startsWith(pattern.slice(0, -1)) : path === pattern;
      if (!pattern.startsWith("/") || !hit) continue;
      for (const line of lines) {
        if (line === "! Cache-Control") cache = undefined;
        if (line.startsWith("Cache-Control: ")) cache = line.slice("Cache-Control: ".length);
      }
    }
    return cache;
  };
  const rels = [...builtFiles(REPO).keys()];
  const folder = buildFolder(rels);
  const real = staticHeadersFile(folder, rels);
  const first = (pattern: RegExp) => `/${rels.find((r) => pattern.test(r))}`;

  it.each([
    ["a page", "/a", "no-cache"],
    ["an unknown path", "/nope", "no-cache"],
    ["a page script of this build", first(/^v\/[0-9a-f]{12}\/js\//), IMMUTABLE],
    ["a vendored unit", first(/^js\/vendor\//), IMMUTABLE],
    ["a font", first(/^fonts\/.+\.woff2$/), IMMUTABLE],
    ["a hashed image", first(/^img\/.+\.[0-9a-f]{8}\.avif$/), IMMUTABLE],
    ["a plain image", "/img/google.svg", "no-cache"],
  ])("SITE-11 %s answers %s", (_class, path, cache) => {
    expect(cacheOf(real, path)).toBe(cache);
  });

  it.each([
    ["another build", "/v/ffffffffffff/js/a.js"],
    ["a missing vendored unit", "/js/vendor/nope-0123abcd/a.js"],
    ["a missing font", "/fonts/nope-0123abcd.woff2"],
    ["a missing hashed image", "/img/nope.0123abcd.avif"],
  ])("SITE-11 a miss for %s is not kept", (_class, path) => {
    expect(cacheOf(real, path)).toBe("no-cache");
  });

  it("SITE-11 the real build keeps 20 of the 100 _headers rules spare", () => {
    expect(real.trim().split("\n\n").length).toBeLessThanOrEqual(80);
  });

  it("SITE-11 refuses a name the headers file would read as a pattern, and more rules than Cloudflare reads", () => {
    expect(() => staticHeadersFile("0123456789ab", ["img/a:b.0123abcd.avif"])).toThrow(/pattern/);
    const many = Array.from({ length: 100 }, (_, i) => `img/p${i}.0123abcd.avif`);
    expect(() => staticHeadersFile("0123456789ab", many)).toThrow(/rules/);
  });

  it("SITE-11 a deploy strands no page: the old page's lazy import is a 404 that is not kept, and the new html names the new build", () => {
    const { "js/vendor/lib-00000000/u.js": _unit, ...plain } = TREE;
    const root = site({ ...plain, "js/a.js": 'export const a=import("./c.js");\n' });
    // A deploy prunes earlier builds (keepOld false), unlike the dev loop.
    const deploy = () => build(root, [], new Map([["_headers", staticHeadersFile]]), true, false);
    const folderOf = () => /\/v\/([0-9a-f]{12})\//.exec(readFileSync(join(root, "dist/a.html"), "utf8"))?.[1];
    deploy();
    const old = folderOf();
    writeFileSync(join(root, "public/js/c.js"), "export const c=2;\n");
    deploy();
    const now = folderOf();
    expect(now).toMatch(/^[0-9a-f]{12}$/);
    expect(now).not.toBe(old);
    expect(existsSync(join(root, "dist/v", old ?? "", "js/c.js"))).toBe(false);
    expect(existsSync(join(root, "dist/v", now ?? "", "js/c.js"))).toBe(true);
    const headers = readFileSync(join(root, "dist/_headers"), "utf8");
    expect(cacheOf(headers, `/v/${old}/js/c.js`)).toBe("no-cache");
    expect(cacheOf(headers, `/v/${now}/js/c.js`)).toBe(IMMUTABLE);
  });
});
