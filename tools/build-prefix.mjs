// Puts every page script and stylesheet of dist/ under /v/<build>/, where <build> is the start of the SHA-256 of their
// bytes. `_headers` serves /v/* immutable and html no-cache, so a deploy renames the whole tree only when a byte of it
// changed, and the html that names it is always fresh. Specifiers between files of the tree stay relative as written,
// so no file's bytes depend on another's name.
//   - Vendored units, workers and the player's frame script keep their paths (ADR 0023's own names; the Worker serves
//     the frame by a fixed name): a specifier that crosses the tree's edge, in either direction, becomes absolute.
//   - The files of a build a deploy replaced go along for at least a day, until the next deploy after that
//     (tools/carry-builds.mjs). Then an old page's lazy import is a 404, which the caller shows as "Didn't Load" with Reload.
//   - A stylesheet the Worker links by its plain name (src/worker/auth/error-page.ts) is also kept there.
//   - A late part (the target of an import()) ends with an import of every module it needs, so they arrive together;
//     not one a page loads at once, nor one in CEILED.
import { createHash } from "node:crypto";
import { posix } from "node:path";

const BUILD_LEN = 12;
// Left where they are: the units carry their own hash, and `routes/fileorigin.ts` names the frame script.
const FIXED = /^js\/(?:vendor\/|workers\/|player\/)/;
const SOURCE = /^(?:js|css)\//;
const DECLARATIONS = /\.d\.ts$/;
// Late parts with a byte ceiling of their own in .size-limit.mjs, which an import list would use up: left as written.
const CEILED = /^js\/(?:modules\/|core\/mascot\.js$|join\/ask\.js$)/;
// Linked by the Worker's own html, which cannot know the build.
const PLAIN_SHEETS = new Set(["css/base.css", "css/site.css"]);
const STATIC = /\b(from|import)(\s*)"(\.{0,2}\/[^"]+)"/g;
const LAZY = /\bimport\(\s*"(\.{0,2}\/[^"]+)"\s*\)/g;
const MODULE_SCRIPT = /^([ \t]*)<script type="module" src="\/([^"]+\.js)"><\/script>/m;
const PAGE_LINK = /\b(href|src)="\/([^"#?]+\.(?:js|css))"/g;

/** In the tree: a script or sheet of public/js or public/css that is not a unit of its own. @param {string} rel */
const moved = (rel) => SOURCE.test(rel) && !FIXED.test(rel) && !DECLARATIONS.test(rel);
/** @param {string} rel @param {string} spec the file a specifier written in `rel` points at, under public/ */
const resolved = (rel, spec) => (spec.startsWith("/") ? spec.slice(1) : posix.join(posix.dirname(rel), spec));

/** The folder name `/v/<folder>/` of a built set, or undefined when it holds no script or sheet; more than one fails. @param {Iterable<string>} rels */
export const buildFolder = (rels) => {
  const folders = new Set();
  for (const rel of rels) {
    const folder = /^v\/([0-9a-f]+)\//.exec(rel)?.[1];
    if (folder) folders.add(folder);
  }
  if (folders.size > 1) throw new Error(`the build holds more than one /v/ folder: ${[...folders].join(", ")}`);
  return [...folders][0];
};

/**
 * @param {Map<string, Buffer | string>} files built bytes by path under dist/ (html with its comments already stripped)
 * @returns {Map<string, Buffer | string>}
 */
export function prefixAssets(files) {
  /** The built js whose specifiers are read: the tree's own and the dev trees', never a unit's. */
  const readable = (/** @type {string} */ rel) => rel.endsWith(".js") && !FIXED.test(rel);
  /** @type {Map<string, string>} */
  const code = new Map();
  /** @type {Map<string, string[]>} the static imports of each, under public/ */
  const statics = new Map();
  for (const [rel, data] of files) {
    if (!readable(rel)) continue;
    const text = data.toString();
    if (/\bimport\((?!\s*")/.test(text)) throw new Error(`${rel}: import() of a non-literal cannot be rewritten`);
    code.set(rel, text);
    statics.set(
      rel,
      [...text.matchAll(STATIC)].map((m) => resolved(rel, m[3] ?? "")),
    );
  }

  /** Every module `roots` reach by static imports, themselves included. @param {string[]} roots */
  const reach = (roots) => {
    const seen = new Set(roots);
    for (const rel of seen) for (const dep of statics.get(rel) ?? []) seen.add(dep);
    return seen;
  };

  // The build id first: the tree's bytes with every specifier that leaves it made absolute, and none of them naming it.
  /** @param {string} rel @param {string} text @param {(target: string, spec: string) => string | undefined} to */
  const rewrite = (rel, text, to) => {
    /** @param {string} spec */
    const swap = (spec) => to(resolved(rel, spec), spec) ?? spec;
    return text
      .replace(STATIC, (all, kw, space, spec) => (swap(spec) === spec ? all : `${kw}${space}"${swap(spec)}"`))
      .replace(LAZY, (all, spec) => (swap(spec) === spec ? all : `import("${swap(spec)}")`));
  };
  /** @type {Map<string, string>} */
  const inside = new Map();
  for (const [rel, text] of code) {
    if (!moved(rel)) continue;
    inside.set(
      rel,
      rewrite(rel, text, (target, spec) => {
        if (!moved(target)) return `/${target}`;
        if (spec.startsWith("/"))
          throw new Error(`${rel}: names ${target} by an absolute path, which must stay relative`);
        return undefined;
      }),
    );
  }
  // Late parts: each gets its whole chain named, unless a page loads it at once (that page would grow) or it imports
  // itself round a cycle (a name added there could run a module earlier). The names stand after the file's own imports,
  // so they are all visited by then and nothing runs in another order; appended, they shift no line of its source map.
  const atOnce = reach(
    [...files].flatMap(([rel, data]) => {
      const entry = rel.endsWith(".html") ? MODULE_SCRIPT.exec(data.toString())?.[2] : undefined;
      return entry ? [entry] : [];
    }),
  );
  const late = new Set(
    [...code].flatMap(([rel, text]) => [...text.matchAll(LAZY)].map((m) => resolved(rel, m[1] ?? ""))),
  );
  for (const rel of late) {
    const text = inside.get(rel);
    const direct = statics.get(rel) ?? [];
    const chain = reach(direct);
    if (text === undefined || CEILED.test(rel) || atOnce.has(rel) || chain.has(rel)) continue;
    const names = [...chain]
      .filter((dep) => !direct.includes(dep))
      .sort()
      .map((dep) => {
        if (!files.has(dep)) throw new Error(`${rel}: its static chain names ${dep}, which is not built`);
        const near = posix.relative(posix.dirname(rel), dep);
        const spec = !moved(dep) ? `/${dep}` : near.startsWith("../") ? near : `./${near}`;
        return `import"${spec}";`;
      });
    if (names.length > 0) inside.set(rel, `${text}${text.endsWith("\n") ? "" : "\n"}${names.join("")}\n`);
  }
  const hash = createHash("sha256");
  for (const rel of [...files.keys()].filter(moved).sort())
    hash
      .update(`${rel}\0`)
      .update(inside.get(rel) ?? files.get(rel) ?? "")
      .update("\0");
  const build = hash.digest("hex").slice(0, BUILD_LEN);
  /** @param {string} rel the served path of a file under public/ */
  const served = (rel) => (moved(rel) ? `v/${build}/${rel}` : rel);

  /** The modules a page downloads before any import(): its entry's static closure, entry excluded. @param {string} entry */
  const preloaded = (entry) => [...reach([entry])].filter((rel) => rel !== entry).sort();

  /** @param {string} html */
  const page = (html) => {
    const linked = html.replace(PAGE_LINK, (all, attr, path) => (moved(path) ? `${attr}="/${served(path)}"` : all));
    const found = MODULE_SCRIPT.exec(html);
    const entry = found?.[2] ?? "";
    if (!found || !code.has(entry)) return linked;
    const links = preloaded(entry).map((dep) => `<link rel="modulepreload" href="/${served(dep)}">`);
    const tag = `<script type="module" src="/${served(entry)}"></script>`;
    return linked.replace(tag, () => `${links.map((l) => `${l}\n${found[1]}`).join("")}${tag}`);
  };

  /** @type {Map<string, Buffer | string>} */
  const out = new Map();
  for (const [rel, data] of files) {
    // Type declarations are for the editor, not a page; a unit's own stay in it, its name covers them.
    if (DECLARATIONS.test(rel) && !FIXED.test(rel)) continue;
    const base = rel.endsWith(".map") ? rel.slice(0, -4) : rel;
    if (moved(base)) {
      out.set(served(rel), inside.get(rel) ?? data);
      if (PLAIN_SHEETS.has(rel)) out.set(rel, data);
    } else if (rel.endsWith(".html")) out.set(rel, page(data.toString()));
    else if (code.has(rel))
      out.set(
        rel,
        rewrite(rel, code.get(rel) ?? "", (t) => (moved(t) ? `/${served(t)}` : undefined)),
      );
    else out.set(rel, data);
  }
  return out;
}
