// Builds dist/, the directory wrangler serves: public/ copied byte for byte, except each JS module minified on its
// own (no bundle), so the module graph and export names stay as written, and each
// stylesheet stripped of comments and whitespace, and each page of its comments. ADR 0011. Then every page script and
// stylesheet moves under /v/<build>/ (tools/build-prefix.mjs). `_headers` is not in
// public/: the CLI adds it, written from src/worker/headers.ts (tools/static-headers.mjs).
// The CLI is tools/build-assets-cli.mjs; wrangler.jsonc `build` runs it before a local `wrangler dev` and `wrangler deploy`
// (the CI deploy job sets PREBUILT_DIST and ships the check job's dist/).
// The public Worker has a folder of its own, dist-public/ (`visitorFiles`), so no page of the app is ever served there.
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { lstatSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { basename, dirname, join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { buildSync, transformSync } from "esbuild";
import { buildFolder, prefixAssets } from "./build-prefix.mjs";
import { immutableUnits } from "./immutable-units.mjs";

const REPO = fileURLToPath(new URL("../", import.meta.url));
// The browser floor (design.md): syntax past it is lowered, and syntax that cannot be lowered fails the build.
export const TARGET = "safari15.4";
// A build's file in flight (`<path>.<pid>.tmp`): another build's is never deleted from under it.
const IN_FLIGHT = /\.\d+\.tmp$/;
const DEV_TREES = /^(dev|proto)\//;
const PROTO_TREE = /^proto\//;
const OLD_BUILD = /^v\//;
// A module's page for whoever changes it (public/js/modules/<id>/README.md) is no part of the site.
const MODULE_DOC = /^js\/modules\/.*\.md$/;

/** @param {string} dir @returns {string[]} files under dir, relative and `/`-separated; none when dir is missing */
function walk(dir) {
  let entries;
  try {
    entries = readdirSync(dir, { recursive: true, withFileTypes: true });
  } catch {
    return [];
  }
  return entries
    .filter((d) => d.isFile())
    .map((d) => relative(dir, join(d.parentPath, d.name)).split(sep).join("/"))
    .sort();
}

/**
 * The files of `<root>/public` that git does not ignore: a `.DS_Store` inside an immutable unit must not change its hash,
 * and the build and `tools/rehash-immutable.mjs` must list the same files. Outside a git work tree, every file.
 * The local dev loop's trees (src/worker/pages.ts DEV_TREES): `dev/` and the gitignored `proto/` are in a dev build
 * (`npm run dev`) only, so a deployed dist/ never holds them.
 * @param {string} root
 * @param {string[]} generated paths under public/ the page build wrote: git ignores them, dist/ serves them
 * @param {boolean} dev
 */
function publicFiles(root, generated, dev) {
  const all = walk(join(root, "public")).filter((rel) => (dev || !DEV_TREES.test(rel)) && !MODULE_DOC.test(rel));
  const listed = spawnSync("git", ["ls-files", "-z", "--cached", "--others", "--exclude-standard", "--", "public"], {
    cwd: root,
    encoding: "utf8",
  });
  if (listed.status !== 0) return all;
  const keep = new Set(
    listed.stdout
      .split("\0")
      .filter(Boolean)
      .map((file) => file.slice("public/".length)),
  );
  return all.filter((rel) => keep.has(rel) || generated.includes(rel) || (dev && PROTO_TREE.test(rel)));
}

/**
 * The minified module and its source map. The map is never linked (no sourceMappingURL), so no user downloads
 * even its name; a developer attaches `/js/<file>.map` in the browser's tools by hand, and its source shows
 * beside the module, at `/js/<file>`.
 * @param {string} source
 * @param {string} rel path under public/
 */
export function minify(source, rel) {
  return transformSync(source, {
    loader: "js",
    format: "esm",
    minify: true,
    target: TARGET,
    sourcemap: "external",
    sourcefile: basename(rel),
    // A license comment (the vendored QR file's) stays where it is.
    legalComments: "inline",
  });
}

/**
 * A stylesheet with its comments and whitespace removed and its nested rules written out, which a browser at the floor
 * drops, and nothing else. No minifySyntax: it merges rules with the same body into one selector list, and a lone
 * `:popover-open` rule must stay apart, since an engine that does not know the selector drops the whole list
 * (design.md). No target, so no other syntax is lowered or rewritten.
 * @param {string} source
 * @param {string} rel path under public/
 */
export function minifyCss(source, rel) {
  const how = { minifyWhitespace: true, supported: { nesting: false }, sourcefile: basename(rel) };
  return transformSync(source, { loader: "css", ...how }).code;
}

// A start or end tag's name; a raw-text element's content is data, never markup.
const TAG = /<(\/?)([a-z][^\s/>]*)/iy;
const RAW_TEXT = /^(script|style|textarea|title)$/i;

/** Where the tag whose attributes start at `from` ends (after its `>`, quotes respected), or -1. */
function tagEnd(/** @type {string} */ html, /** @type {number} */ from) {
  let quote = "";
  for (let k = from; k < html.length; k++) {
    const c = html[k];
    if (quote) quote = c === quote ? "" : quote;
    else if (c === '"' || c === "'") quote = c;
    else if (c === ">") return k + 1;
  }
  return -1;
}

/**
 * The page without its comments. `<script>`, `<style>`, `<textarea>` and `<title>` content is copied as written
 * (JSON-LD may hold `<!--`); a line a comment leaves empty goes with it. Anything this does not read the way a
 * browser does throws, so the strip never guesses: an unterminated, empty (`<!-->`), `--!>`-closed or nested
 * comment, a comment inside `<pre>`, or `<!--` inside a tag (an attribute value). ADR 0011.
 * @param {string} html
 * @param {string} rel path under public/, for the error
 */
export function stripComments(html, rel) {
  let out = "";
  let pre = 0;
  let i = 0;
  while (i < html.length) {
    const lt = html.indexOf("<", i);
    if (lt < 0) break;
    out += html.slice(i, lt);
    i = lt;
    if (html.startsWith("<!--", lt)) {
      if (html.startsWith("<!-->", lt) || html.startsWith("<!--->", lt)) throw new Error(`${rel}: empty comment`);
      const end = html.indexOf("-->", lt + 4);
      if (end < 0) throw new Error(`${rel}: unterminated comment`);
      const body = html.slice(lt + 4, end);
      if (body.includes("<!--")) throw new Error(`${rel}: nested comment`);
      if (body.includes("--!>")) throw new Error(`${rel}: comment closed by --!>`);
      if (pre > 0) throw new Error(`${rel}: comment inside <pre>`);
      i = end + 3;
      // The comment's own line: dropped whole when nothing else is on it.
      const lineStart = out.lastIndexOf("\n") + 1;
      const lineEnd = html.indexOf("\n", i);
      const after = html.slice(i, lineEnd < 0 ? html.length : lineEnd);
      if (out.slice(lineStart).trim() === "" && after.trim() === "") {
        out = out.slice(0, lineStart);
        i = lineEnd < 0 ? html.length : lineEnd + 1;
      }
      continue;
    }
    TAG.lastIndex = lt;
    const tag = TAG.exec(html);
    if (!tag) {
      out += "<";
      i = lt + 1;
      continue;
    }
    const [, slash, name = ""] = tag;
    const tagStop = tagEnd(html, lt + tag[0].length);
    if (tagStop < 0) throw new Error(`${rel}: unterminated <${name}> tag`);
    if (html.slice(lt, tagStop).includes("<!--")) throw new Error(`${rel}: comment inside a <${name}> tag`);
    let stop = tagStop;
    if (!slash && RAW_TEXT.test(name)) {
      const hit = new RegExp(`</${name}\\s*>`, "i").exec(html.slice(tagStop));
      if (!hit) throw new Error(`${rel}: unterminated <${name}>`);
      stop = tagStop + hit.index + hit[0].length;
    } else if (name.toLowerCase() === "pre") pre = Math.max(0, pre + (slash ? -1 : 1));
    out += html.slice(lt, stop);
    i = stop;
  }
  return out + html.slice(i);
}

/** @param {string} path @param {Buffer | string} data */
function same(path, data) {
  try {
    return readFileSync(path).equals(Buffer.from(data));
  } catch {
    return false;
  }
}

/** @param {string} path @returns {"file" | "dir" | undefined} */
function kind(path) {
  try {
    return lstatSync(path).isDirectory() ? "dir" : "file";
  } catch {
    return undefined;
  }
}

const UNIT_NAME = /^(.+)-([0-9a-f]{8})(\.[^/]*)?$/;

/**
 * The 8 hex a unit's name must carry: its files' paths inside it and bytes, in path order.
 * @param {string} unit
 * @param {string[]} files
 * @param {(rel: string) => Buffer | string} read
 */
export function unitHash(unit, files, read) {
  const hash = createHash("sha256");
  for (const rel of [...files].sort())
    hash
      .update(`${rel.slice(unit.length)}\0`)
      .update(read(rel))
      .update("\0");
  return hash.digest("hex").slice(0, 8);
}

/**
 * The units whose name does not carry their bytes' hash, with the name each should have (null when the name has no hash
 * to replace; add `-00000000` before the extension and rehash).
 * @param {string[]} rels
 * @param {(rel: string) => Buffer | string} read
 * @returns {{ unit: string, expected: string | null }[]}
 */
export function staleUnits(rels, read) {
  /** @type {{ unit: string, expected: string | null }[]} */
  const stale = [];
  for (const [unit, files] of immutableUnits(rels)) {
    const name = unit.slice(unit.lastIndexOf("/") + 1);
    const hash = unitHash(unit, files, read);
    const parts = UNIT_NAME.exec(name);
    if (!parts) stale.push({ unit, expected: null });
    else if (parts[2] !== hash) {
      stale.push({ unit, expected: `${unit.slice(0, unit.length - name.length)}${parts[1]}-${hash}${parts[3] ?? ""}` });
    }
  }
  return stale;
}

/**
 * The built bytes of every file of `<root>/public`, by path under dist/.
 * @param {string} root
 * @param {string[]} [generated] paths under public/ the page build wrote
 * @param {boolean} [dev] a dev build: see `publicFiles`
 */
export function builtFiles(root = REPO, generated = [], dev = false) {
  const src = join(root, "public");
  /** @type {Map<string, Buffer | string>} */
  const files = new Map();
  for (const rel of publicFiles(root, generated, dev)) {
    const bytes = readFileSync(join(src, rel));
    if (PROTO_TREE.test(rel)) {
      // As written: a half-typed throwaway file breaks only itself, not the build, which would hang the dev server.
      files.set(rel, bytes.toString("utf8"));
    } else if (rel.endsWith(".css")) {
      files.set(rel, minifyCss(bytes.toString("utf8"), rel));
    } else if (rel.endsWith(".html")) {
      files.set(rel, stripComments(bytes.toString("utf8"), rel));
    } else if (rel.endsWith(".js")) {
      const { code, map } = minify(bytes.toString("utf8"), rel);
      files.set(rel, code);
      files.set(`${rel}.map`, map);
    } else {
      files.set(rel, bytes);
    }
  }
  return prefixAssets(files);
}

/**
 * The immutable units of a build whose name is not the hash of its served bytes. A source map is left out of the hash:
 * it names its own file, and it is a debugging aid, not what a page runs.
 * @param {Map<string, Buffer | string>} files
 */
export function staleBuilt(files) {
  return staleUnits(
    [...files.keys()].filter((rel) => !rel.endsWith(".map")),
    (rel) => files.get(rel) ?? "",
  );
}

// What a visitor's page is styled by before its script runs, in this order: the Library's own first sheets, then what
// stands differently for a visitor.
const VISITOR_SHEETS = [
  ...["base", "components", "files", "head", "message", "library-tokens", "library", "library-chrome"],
  ...["library-motion", "dock", "library-menus", "page-card", "visit"],
];
/** A sheet a module asks for when it needs it (core/sheet.js `styled`). */
const SHEET_NAMED = /["'`](\/css\/[a-z0-9-]+\.css)["'`]/g;
const URL_NAMED = /url\((["']?)\/([^"')]+)\1\)/g;

/** @param {string} root @param {string} rel */
const sheetOf = (root, rel) => minifyCss(readFileSync(join(root, "public", rel), "utf8"), basename(rel));

/** The visitors' first sheet, whole: also what an admin's look at a page wears. @param {string} root */
export const visitorSheet = (root = REPO) => VISITOR_SHEETS.map((name) => sheetOf(root, `css/${name}.css`)).join("");

/**
 * What the public Worker serves beside its answers, all under `assets/`, the one path the app forwards to it. The script
 * is the Library's own modules, as written and minified each, those that `js/visit.js` can reach and no other: they lie
 * with the sheets they ask for in a folder named by their bytes, so a browser keeps them for good. Two files keep their
 * names and are asked for again at each visit: `visit.js`, which names the folder, and `visit.css`.
 * @param {string} root
 * @returns {Map<string, Buffer | string>} by path under dist-public/
 */
export function visitorFiles(root = REPO) {
  const src = join(root, "public");
  const { metafile } = buildSync({
    entryPoints: ["js/visit.js"],
    absWorkingDir: src,
    ...{ bundle: true, format: "esm", target: TARGET, write: false, metafile: true, logLevel: "silent" },
  });
  /** Named by a sheet, so served beside them. @type {Set<string>} */
  const named = new Set(["favicon.svg"]);
  const moved = (/** @type {string} */ css) =>
    css.replace(URL_NAMED, (_all, quote, rel) => {
      named.add(rel);
      return `url(${quote}/assets/${rel}${quote})`;
    });
  /** @type {Map<string, string>} */
  const unit = new Map();
  for (const rel of Object.keys(metafile.inputs).sort()) {
    const { code } = minify(readFileSync(join(src, rel), "utf8"), rel);
    unit.set(rel, code);
    // Read from the minified code, where no comment names one.
    for (const [, sheet = ""] of code.matchAll(SHEET_NAMED)) {
      const at = sheet.slice(1);
      if (!unit.has(at)) unit.set(at, moved(sheetOf(root, at)));
    }
  }
  const hash = createHash("sha256");
  for (const [rel, text] of unit) hash.update(`${rel}\0`).update(text).update("\0");
  const folder = `assets/${hash.digest("hex").slice(0, 8)}`;
  const css = moved(visitorSheet(root));
  // All the entry imports before any tap, named at once, so they arrive together and not one level after another. The HTML
  // cannot name them as the app's pages do (modulepreload, build-prefix.mjs): it is kept longer than a build. The entry
  // stands first, so each still runs in its own order. A set read while it grows is read to the end.
  const first = new Set(["js/visit.js"]);
  for (const rel of first)
    for (const { path, kind } of metafile.inputs[rel]?.imports ?? []) if (kind === "import-statement") first.add(path);
  const at = folder.slice("assets/".length);
  /** @type {Map<string, Buffer | string>} */
  const files = new Map([
    ["assets/visit.js", `${[...first].map((rel) => `import"./${at}/${rel}";`).join("")}\n`],
    ["assets/visit.css", css],
  ]);
  for (const [rel, text] of unit) files.set(`${folder}/${rel}`, text);
  for (const rel of named) files.set(`assets/${rel}`, readFileSync(join(src, rel)));
  return files;
}

/** Brings `<root>/dist-public` to `visitorFiles`. @param {string} root @param {(rels: string[]) => string} headers */
export function buildVisitor(root = REPO, headers = () => "") {
  const files = visitorFiles(root);
  files.set("_headers", headers([...files.keys()]));
  return bring(join(root, "dist-public"), files);
}

/**
 * Brings `<root>/dist` to the build of `<root>/public`. Stale files go first, then any path of the wrong kind (a
 * file that became a folder, or the reverse). A changed file is written to a per-process temp name and renamed
 * over its target, so a server reading dist/ never sees half a file and two builds never share a temp file; an
 * unchanged file is left alone.
 * @param {string} root
 * @param {string[]} [generated] see `builtFiles`
 * @param {Map<string, string | ((build: string | undefined, rels: string[]) => string)>} [extra] files that exist only in dist/, by path
 *   (the generated `_headers`, a function of the build's folder name and file paths)
 * @param {boolean} [dev] a dev build: see `publicFiles`; it also writes `dev/build.txt`, the build's folder name, which
 *   the compare grid polls to reload its frames after a save
 * @param {boolean} [keepOld] leave earlier builds' `v/` files in place, so a page opened before a save still imports
 *   its own modules lazily (the dev loop); a dev build that prunes passes false
 * @returns {{ written: string[], deleted: string[] }}
 */
export function build(root = REPO, generated = [], extra = new Map(), dev = false, keepOld = dev) {
  const out = join(root, "dist");
  const built = builtFiles(root, generated, dev);
  const folder = buildFolder(built.keys());
  const files = new Map([
    ...built,
    ...[...extra].map(
      ([rel, text]) =>
        /** @type {[string, string]} */ ([rel, typeof text === "function" ? text(folder, [...built.keys()]) : text]),
    ),
  ]);
  if (dev) files.set("dev/build.txt", folder ?? "");
  const stale = staleBuilt(files);
  if (stale.length > 0) {
    const list = stale.map((s) => (s.expected ? `${s.unit} should be ${s.expected}` : `${s.unit} has no hash`));
    throw new Error(
      `an immutable name must end in the hash of its bytes (node tools/rehash-immutable.mjs): ${list.join("; ")}`,
    );
  }

  return bring(out, files, (rel) => keepOld && OLD_BUILD.test(rel));
}

/**
 * @param {string} out
 * @param {Map<string, Buffer | string>} files all of what `out` shall hold
 * @param {(rel: string) => boolean} [keep] an old file that stays
 * @returns {{ written: string[], deleted: string[] }}
 */
function bring(out, files, keep = () => false) {
  const deleted = walk(out).filter((rel) => !files.has(rel) && !IN_FLIGHT.test(rel) && !keep(rel));
  for (const rel of deleted) rmSync(join(out, rel), { force: true });

  /** @type {string[]} */
  const written = [];
  for (const [rel, data] of files) {
    const path = join(out, rel);
    if (same(path, data)) continue;
    // A file that became a folder was stale above; a folder that became a file is emptied, so clear it here.
    if (kind(path) === "dir") rmSync(path, { recursive: true, force: true });
    mkdirSync(dirname(path), { recursive: true });
    const tmp = `${path}.${process.pid}.tmp`;
    writeFileSync(tmp, data);
    renameSync(tmp, path);
    written.push(rel);
  }
  return { written, deleted };
}
