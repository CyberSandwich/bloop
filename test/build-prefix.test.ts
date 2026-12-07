// Every page script and sheet lives under /v/<build>/ (tools/build-prefix.mjs), served immutable while html revalidates:
// a deploy that changes a byte of them names a new folder, and one that changes none keeps the old. Project `node`.
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { buildFolder } from "../tools/build-prefix.mjs";
import { staticHeadersFile } from "../tools/static-headers.mjs";

/** build-assets.mjs is loaded by URL: this project's types (the Workers' URL) clash with the node ones it uses, so its import must not be followed. */
const { build, builtFiles } = (await import(
  /* @vite-ignore */ new URL("../tools/build-assets.mjs", import.meta.url).href
)) as {
  build: (root: string, generated: string[], extra: Map<string, unknown>, dev: boolean) => unknown;
  builtFiles: (root: string, generated?: string[], dev?: boolean) => Map<string, Buffer | string>;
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

  it("does not ship type declarations", () => {
    expect([...built(TREE).keys()].some((k) => k.endsWith(".d.ts"))).toBe(false);
  });

  it("refuses a lazy import of a non-literal and an absolute specifier inside the tree", () => {
    expect(() => built({ ...TREE, "js/c.js": "export const c=(x)=>import(x);\n" })).toThrow(/non-literal/);
    expect(() => built({ ...TREE, "js/c.js": 'import{b}from"/js/b.js";export const c=b;\n' })).toThrow(/absolute/);
  });

  it("names one folder, none for a site without scripts, and fails on two", () => {
    expect(buildFolder(["v/0123456789ab/js/a.js", "v/0123456789ab/css/x.css", "a.html"])).toBe("0123456789ab");
    expect(buildFolder(["a.html"])).toBeUndefined();
    expect(() => buildFolder(["v/0123456789ab/js/a.js", "v/ba9876543210/js/a.js"])).toThrow(/more than one/);
  });

  it("writes dist/ without the unprefixed tree", () => {
    const { "js/vendor/lib-00000000/u.js": _unit, ...plain } = TREE;
    const root = site({ ...plain, "js/a.js": "export const a=1;\n" });
    build(root, [], new Map(), true);
    const files = readdirSync(join(root, "dist"), { recursive: true, encoding: "utf8" });
    expect(files.filter((f) => /^(js|css)\//.test(f))).toEqual([]);
    expect(files.some((f) => /^v\/[0-9a-f]{12}\/js\/a\.js$/.test(f))).toBe(true);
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

  it("keep the plain sheets the Worker's own pages link", () => {
    const worker = readFileSync(join(REPO, "src/worker/auth/error-page.ts"), "utf8");
    const linked = [...worker.matchAll(/href="\/(css\/[^"]+)"/g)].map((m) => m[1] ?? "");
    expect(linked.length).toBeGreaterThan(0);
    for (const sheet of linked) expect(out.has(sheet), sheet).toBe(true);
  });
});

describe("cache headers", () => {
  const blocksOf = (text: string) =>
    new Map(
      text
        .trim()
        .split("\n\n")
        .map((b) => {
          const [path = "", ...rest] = b.split("\n");
          return [path, rest.map((l) => l.trim())] as const;
        }),
    );
  const blocks = blocksOf(staticHeadersFile("0123456789ab"));
  const IMMUTABLE = "Cache-Control: public, max-age=31536000, immutable";

  it("html revalidates: every path starts at no-cache", () => {
    expect(blocks.get("/*")).toContain("Cache-Control: no-cache");
  });

  it.each(["/v/0123456789ab/*", "/js/vendor/*", "/js/workers/:unit/*", "/fonts/*"])(
    "%s is immutable, with the default detached first",
    (path) => {
      expect(blocks.get(path)).toEqual(["! Cache-Control", IMMUTABLE]);
    },
  );

  it("names the build's own folder, so a miss under any other build (a 404) is never cached", () => {
    expect([...blocks.keys()].filter((p) => p.startsWith("/v/"))).toEqual(["/v/0123456789ab/*"]);
  });

  it("is written with the folder the build made", () => {
    const { "js/vendor/lib-00000000/u.js": _unit, ...plain } = TREE;
    const root = site({ ...plain, "js/a.js": "export const a=1;\n" });
    build(root, [], new Map([["_headers", staticHeadersFile]]), true);
    const folder = readdirSync(join(root, "dist/v"))[0];
    expect(blocksOf(readFileSync(join(root, "dist/_headers"), "utf8")).get(`/v/${folder}/*`)).toEqual([
      "! Cache-Control",
      IMMUTABLE,
    ]);
  });
});
