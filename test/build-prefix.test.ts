// Every page script and sheet lives under /v/<build>/ (tools/build-prefix.mjs), served immutable while html revalidates:
// a deploy that changes a byte of them names a new folder, and one that changes none keeps the old. Project `node`.
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { COPY } from "../public/js/core/copy-auth.js";
import { buildFolder } from "../tools/build-prefix.mjs";
import { staticHeadersFile } from "../tools/static-headers.mjs";

/** build-assets.mjs is loaded by URL: this project's types (the Workers' URL) clash with the node ones it uses, so its import must not be followed. */
const { build, builtFiles } = (await import(
  /* @vite-ignore */ new URL("../tools/build-assets.mjs", import.meta.url).href
)) as {
  build: (root: string, generated: string[], extra: Map<string, unknown>, dev: boolean, keepOld?: boolean) => unknown;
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
  "js/a.js": 'export const a=import("./c.js");\n',
  "js/c.js": "export const c=1;\n",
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
describe("the real pages", () => {
  it("carry the Terms line on /signin word for word as the code step and the invite say it", () => {
    const page = readFileSync(join(REPO, "public/signin.html"), "utf8");
    const line = /id="legal" hidden>(.*?)<\/p>/.exec(page)?.[1] ?? "";
    expect(line.replace(/<[^>]+>/g, "")).toBe(COPY.confirm + COPY.terms + COPY.and + COPY.privacy);
  });
});

describe("late parts", () => {
  // Break: the browser learns a late part's chain one file at a time, or a page's first load grows.
  it("name their whole chain after their own imports; a part some page loads at once stays as written", () => {
    const root = site({
      "a.html": '<script type="module" src="/js/a.js"></script>\n',
      "js/a.js": 'import "./f.js";\nexport const a=()=>[import("./c.js"),import("./f.js")];\n',
      "js/c.js": 'import "./d.js";\n',
      "js/d.js": 'import "./e.js";\n',
      "js/e.js": "export const e=1;\n",
      "js/f.js": 'import "./g.js";\n',
      "js/g.js": 'import "./e.js";\n',
    });
    const built = builtFiles(root);
    const text = (name: string) => String(built.get(`v/${buildFolder(built.keys())}/js/${name}.js`));
    expect(text("c")).toBe('import"./d.js";\nimport"./e.js";\n');
    expect(text("f")).toBe('import"./g.js";\n');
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
    ["a page script of this build", first(/^v\/[0-9a-f]{12}\/js\//), IMMUTABLE],
  ])("SITE-11 %s answers %s", (_class, path, cache) => {
    expect(cacheOf(real, path)).toBe(cache);
  });

  it.each([["a missing vendored unit", "/js/vendor/nope-0123abcd/a.js"]])(
    "SITE-11 a miss for %s is not kept",
    (_class, path) => {
      expect(cacheOf(real, path)).toBe("no-cache");
    },
  );

  // Break: a page that shares the phone page's policy may ask for the camera too.
  it("CAM-01 of all the build's rules, /a's alone lets a page ask for the camera", () => {
    const granting = real.split("\n\n").filter((rule) => /camera=\((?!\))/.test(rule));
    expect(granting.map((rule) => rule.split("\n")[0])).toEqual(["/a"]);
    expect(granting[0]).toContain("camera=(self)");
  });

  // The deploy adds the older builds' files (carry-builds.test.ts); what it leaves behind must not stick in a cache.
  it("SITE-11 a build holds its own folder alone: an older one's answers are never kept, and the new html names the new build", () => {
    const root = site(TREE);
    // A release's build prunes earlier ones (keepOld false), unlike the dev loop.
    const deploy = () => build(root, [], new Map([["_headers", staticHeadersFile]]), true, false);
    const folderOf = () => /\/v\/([0-9a-f]{12})\//.exec(readFileSync(join(root, "dist/a.html"), "utf8"))?.[1];
    deploy();
    const old = folderOf();
    deploy();
    expect(folderOf()).toBe(old);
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
