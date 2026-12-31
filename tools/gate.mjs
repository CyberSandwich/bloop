// The one command before pushing, also the pre-push hook, the Claude Code Stop hook and CI's check job:
//   node tools/gate.mjs
// Prints each step's time and the total. Exit 1 when a blocking step fails; WARN lines never fail.
// When only content/ changed (short-gate.mjs): build, page checks, sizes, copy, page tests and the leak check.
// Checks on gitignored or outside files (CLAUDE.md, tasks/, internal/, the repo's decisions) skip when the file is
// absent, as it always is in CI; anywhere else a WARN line before the verdict names what is missing.
// refs, internal docs and citations fail only in the main checkout and warn in a lane: the docs are
// linked into every worktree, so one edit would fail them all. The leak-check script lives outside the repo:
// `git config gate.leakCheck <path>` names it; unset skips the step, a path that does not exist warns.
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { citedDocs } from "./citations.mjs";
import { git as gitIn, MAIN, ROOT } from "./lib.mjs";
import { checkModuleDocs, checkModules, checkRefs } from "./refs.mjs";
import { contentOnly } from "./short-gate.mjs";

const TARGET_S = 60;
const BIOME_EXT = /\.(?:[cm]?[jt]s|json|jsonc|css|html)$/;
const BUDGETS = [
  { file: "CLAUDE.md", max: 3000, unit: "bytes" },
  { file: "tasks/todo.md", max: 8 * 1024, unit: "bytes" },
  { file: "tasks/lessons.md", max: 30, unit: "lines" },
];
// internal/*.md is capped in bytes (a line cap is dodged with long lines); one past CONTENTS_AFTER lines has a Contents: line.
const INTERNAL_MAX_BYTES = 20 * 1024;
// The threat table is searched by id, never read whole, and no row is dropped to fit, so it has its own cap.
const THREATS_MAX_BYTES = 76 * 1024;
const CONTENTS_AFTER = 100;
// Past this many files, toc.md included, internal/ is sprawl around its good files: merge before adding one.
const INTERNAL_MAX_FILES = 7;
// No trailing slash required: a worktree's internal, tasks and .claude are symlinks, which git would track as files.
const PRIVATE_PATH = /^(?:internal|tasks|\.claude)(?:\/|$)|(?:^|\/)CLAUDE\.md$|Mobile Documents|\/Users\//;
// The threat table, in two files: every row of internal/threats*.md is checked.
const THREATS = /^threats.*\.md$/;
// Shipped copy: the pages' sources, the hand pages, the client strings and the server-written mail and error pages.
const COPY = [
  "content",
  "public/*.html",
  "public/js",
  ":(exclude)public/js/vendor",
  "src/worker/auth/templates.ts",
  "src/worker/auth/error-page.ts",
];
// Literals with one owner: a copy elsewhere in these paths fails the `literals` step. Each rule's owner is the only file
// that may hold it (an owner holds none of the others' literals). Comment text is not tested.
const LITERAL_SCOPE = ["src", "public/js", ":(exclude)public/js/vendor"];
const LITERAL_RULES = [
  { re: /\b86_?400_?000\b|24 \* 3_600_000|24 \* 60 \* 60 \* 1000/, owner: "public/js/shared/units.js", use: "DAY_MS" },
  { re: /\b60_000\b/, owner: "public/js/shared/units.js", use: "MINUTE_MS" },
  { re: /\b3_600_000\b/, owner: "public/js/shared/units.js", use: "HOUR_MS" },
  { re: /1024 \* 1024|1024 \*\* [23]|\b1_048_576\b/, owner: "public/js/shared/units.js", use: "MIB or GIB" },
  { re: /\[(?:0-9a-f|a-f0-9)\]\{64\}/, owner: "src/worker/shapes.ts", use: "SHA256_HEX, HEX64 or sha" },
  { re: /\{ v: 1, (?:t:|\.\.\.)/, owner: "public/js/shared/frame.js", use: "encodeFrame" },
  { re: /MAX_FRAME_BYTES\s*=\s*\d/, owner: "public/js/shared/frame.js", use: "MAX_FRAME_BYTES" },
  // The pages keep their own base64 (they cannot import the Worker's).
  { re: /\b(?:atob|btoa)\(/, owner: "src/worker/ids.ts", use: "base64url or fromBase64url", only: /^src\// },
];
// A copy is DUP_LINES or more equal lines in a row, in the code of LITERAL_SCOPE. DUP_MAX is 4 because four copies
// existed when the step was added: lower it as they go, never raise it.
const DUP_LINES = 8;
const DUP_MAX = 4;
/** @param {string} line @returns {string} the line without comment text */
const code = (line) =>
  /^\s*(?:\/\*|\*)/.test(line) ? "" : line.replace(/\/\*.*?\*\//g, "").replace(/(?<!:)\/\/.*$/, "");

/** @param {string[]} args @returns {string} */
const git = (args) => gitIn(args).out;
// The folder the docs cite as `context/...`; absent in CI.
const VENTURE = `${MAIN}/../../../../../0-system/context/work/projects/primary/bloop`;
// Set by git config where the main checkout does not sit beside it.
const CONTEXT = git(["config", "gate.venture"]) || VENTURE;
// The repo's decisions: a folder of .md files (nested), joined for the checks; null where the folder is absent.
const DECISIONS = `${CONTEXT}/product/repo-decisions`;
// The guides beside them.
const OPS = `${CONTEXT}/ops`;
/** @returns {string | null} */
const decisionsText = () =>
  existsSync(DECISIONS)
    ? readdirSync(DECISIONS, { recursive: true })
        .map(String)
        .filter((f) => f.endsWith(".md"))
        .sort()
        .map((f) => readFileSync(`${DECISIONS}/${f}`, "utf8"))
        .join("\n")
    : null;
const lines = (/** @type {string} */ s) => (s ? s.split("\n") : []);
const bin = (/** @type {string} */ name) => `${ROOT}node_modules/.bin/${name}`;

/** Runs a command; resolves with its exit code and combined output.
 * @param {string} cmd @param {string[]} args @returns {Promise<{ code: number, out: string }>} */
function run(cmd, args) {
  return new Promise((resolve) => {
    const child = spawn(cmd, args, { cwd: ROOT, env: process.env });
    let out = "";
    child.stdout.on("data", (d) => {
      out += d;
    });
    child.stderr.on("data", (d) => {
      out += d;
    });
    child.on("error", (e) => resolve({ code: 1, out: String(e) }));
    child.on("close", (code) => resolve({ code: code ?? 1, out }));
  });
}

const npm = (/** @type {string} */ script) => () => run("npm", ["run", "--silent", script]);

async function format() {
  const base = git(["rev-parse", "--verify", "--quiet", "origin/main"]) ? "origin/main" : "HEAD";
  const files = [
    ...new Set([
      ...lines(git(["diff", "--name-only", "--diff-filter=d", base])),
      ...lines(git(["ls-files", "--others", "--exclude-standard"])),
    ]),
  ].filter((f) => BIOME_EXT.test(f) && existsSync(`${ROOT}${f}`));
  if (files.length === 0) return { code: 0, out: "" };
  const before = git(["status", "--porcelain"]);
  const result = await run(bin("biome"), ["check", "--write", "--no-errors-on-unmatched", ...files]);
  const after = git(["status", "--porcelain"]);
  const note = before === after ? "" : "biome rewrote files: commit them\n";
  return { code: result.code, out: note + result.out };
}

/** Builds pages and dist/, then .facts/. The build also rewrites a hand page's regions: a diff means the commit is missing them. */
async function build() {
  const before = git(["status", "--porcelain"]);
  const result = await run("npm", ["run", "--silent", "build"]);
  if (result.code !== 0) return result;
  if (git(["status", "--porcelain"]) !== before)
    return { code: 1, out: `build changed tracked files, commit them:\n${git(["status", "--short"])}\n` };
  return run("npm", ["run", "--silent", "facts"]);
}

/** The three first-load budgets, printed on every run; only a size over its limit blocks. */
async function size() {
  const result = await run(bin("size-limit"), ["--json"]);
  /** @type {{ name: string, size: number, sizeLimit: number, passed: boolean }[]} */
  let entries;
  try {
    entries = JSON.parse(result.out);
  } catch {
    return { code: 1, out: `size-limit gave no JSON:\n${result.out}` };
  }
  // CI's zlib packs up to 50 bytes worse than a Mac's: a page this close can pass here and fail there.
  const mark = (/** @type {(typeof entries)[number]} */ e) => {
    if (!e.passed) return "OVER";
    return !process.env.CI && e.sizeLimit - e.size < 50 ? "WARN near the limit, CI may read it over:" : "ok  ";
  };
  const out = entries.map((e) => `${mark(e)} ${e.name}: ${e.size} of ${e.sizeLimit} bytes gzip\n`).join("");
  return { code: entries.every((e) => e.passed) ? 0 : 1, out, show: true };
}

function budgets() {
  const over = [];
  for (const { file, max, unit } of BUDGETS) {
    if (!existsSync(`${ROOT}${file}`)) continue;
    const text = readFileSync(`${ROOT}${file}`, "utf8");
    const n = unit === "bytes" ? Buffer.byteLength(text) : text.split("\n").length - 1;
    if (n > max) over.push(`budget: ${file} is ${n} ${unit}, cap ${max}`);
  }
  // tasks/ holds only the budgeted files; a plan or report is archived to the drive when its work lands.
  const allowed = BUDGETS.filter((b) => b.file.startsWith("tasks/")).map((b) => b.file.slice("tasks/".length));
  if (existsSync(`${ROOT}tasks`))
    for (const f of readdirSync(`${ROOT}tasks`).filter((f) => !allowed.includes(f)))
      over.push(`tasks/${f}: only ${allowed.join(", ")} belong in tasks/; archive it`);
  return Promise.resolve({ code: over.length ? 1 : 0, out: over.join("\n") });
}

/** The emergency guides name only admin routes that exist, any one segment standing for a `:name`; a line that says "not built" may name one that does not. */
function guideRoutes() {
  if (!existsSync(OPS)) return [];
  const src = lines(git(["ls-files", "-co", "--exclude-standard", "--", "src/worker/routes"]))
    .filter((f) => existsSync(`${ROOT}${f}`))
    .map((f) => readFileSync(`${ROOT}${f}`, "utf8"))
    .join("\n");
  const built = [
    ...new Set(
      [...src.matchAll(/\[([^\]]+)\],\s*"(\/api\/admin\/[^"]+)"/g)].flatMap(([, methods = "", path]) =>
        [...methods.matchAll(/[A-Z]+/g)].map(([method]) => `${method} ${path}`),
      ),
    ),
  ].map((name) => new RegExp(`^${name.replace(/:\w+/g, "[^/]+")}$`));
  return readdirSync(OPS, { recursive: true })
    .map(String)
    .filter((f) => f.endsWith(".md"))
    .flatMap((f) =>
      lines(readFileSync(`${OPS}/${f}`, "utf8")).flatMap((line, i) =>
        /not built/i.test(line)
          ? []
          : [...line.matchAll(/\b(?:GET|PUT|POST|PATCH|DELETE) \/api\/admin\/[\w:/<>{}.-]*[\w>}]/g)]
              .filter(([name]) => !built.some((re) => re.test(name)))
              .map(([name]) => `ops/${f}:${i + 1}: names ${name}, which is no route`),
      ),
    );
}

/** Every backticked repo path in CLAUDE.md, internal/ and the repo's decisions file exists (a bare tail such as
 * `auth/email.ts` may stand for any tracked path ending in it); a seam the docs name but no src file cites is a WARN. */
function refs() {
  const listed = (/** @type {string} */ dir) => (existsSync(`${ROOT}${dir}`) ? readdirSync(`${ROOT}${dir}`) : []);
  /** @type {{ label: string, file: string, priv: boolean }[]} */
  const docs = [{ label: "CLAUDE.md", file: `${ROOT}CLAUDE.md`, priv: false }];
  const decisions = decisionsText();
  const decisionDocs = decisions === null ? [] : [{ label: "repo-decisions", text: decisions, priv: false }];
  for (const f of listed("internal"))
    if (f.endsWith(".md")) docs.push({ label: `internal/${f}`, file: `${ROOT}internal/${f}`, priv: true });
  // Tracked and unignored files, plus the gitignored internal/ and tasks/ the docs also name.
  const known = [
    ...lines(git(["ls-files", "--cached", "--others", "--exclude-standard"])),
    ...["internal", "tasks"].flatMap((d) => listed(d).map((f) => `${d}/${f}`)),
  ];
  const { bad, seams } = checkRefs(
    docs
      .filter((d) => existsSync(d.file))
      .map((d) => ({ label: d.label, text: readFileSync(d.file, "utf8"), priv: d.priv }))
      .concat(decisionDocs),
    {
      known,
      top: new Set(listed("")),
      onDisk: (path) => existsSync(`${ROOT}${path}`),
      lineCount: (path) => lines(readFileSync(`${ROOT}${path}`, "utf8")).length,
      venture: (path) => (existsSync(CONTEXT) ? existsSync(`${CONTEXT}/${path}`) : null),
    },
  );
  const src = known
    .filter((f) => f.startsWith("src/") && existsSync(`${ROOT}${f}`))
    .map((f) => readFileSync(`${ROOT}${f}`, "utf8"))
    .join("\n");
  for (const [seam, at] of seams) {
    const words = seam
      .trim()
      .replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
      .replace(/\s+/g, "[\\s-]+");
    if (!new RegExp(`seam: ${words}|${words}[\\s-]+seam`, "i").test(src))
      bad.push(`WARN ${at}: no src file cites seam: ${seam}`);
  }
  bad.push(...guideRoutes());
  return Promise.resolve({ code: bad.some((b) => !b.startsWith("WARN")) ? 1 : 0, out: bad.join("\n") });
}

/** The refs step: the docs' paths, blocking in the main checkout alone (`mainOnly`), and the modules' limits, blocking everywhere. */
async function refsAndModules() {
  const docs = await mainOnly(refs)();
  const files = lines(git(["ls-files", "-co", "--exclude-standard", "--", "public/js/modules"]))
    .filter((f) => /\.(?:js|css|md)$/.test(f) && existsSync(`${ROOT}${f}`))
    .map((f) => ({ path: f, text: readFileSync(`${ROOT}${f}`, "utf8") }));
  const bad = [...checkModules(files.filter((f) => !f.path.endsWith(".md"))), ...checkModuleDocs(files)];
  return { code: docs.code || (bad.length ? 1 : 0), out: [docs.out, ...bad].filter(Boolean).join("\n") };
}

/** Private docs stay few and small enough to open whole, say what they hold, and each have a row in internal/toc.md. */
function internalDocs() {
  const dir = `${ROOT}internal`;
  if (!existsSync(dir)) return Promise.resolve({ code: 0, out: "" });
  const docs = readdirSync(dir).filter((f) => f.endsWith(".md") && f !== "toc.md");
  const out = [];
  let code = 0;
  if (docs.length + 1 > INTERNAL_MAX_FILES) {
    code = 1;
    out.push(`internal/ holds ${docs.length + 1} files, cap ${INTERNAL_MAX_FILES}: merge before adding one`);
  }
  for (const f of docs) {
    const text = readFileSync(`${dir}/${f}`, "utf8");
    const bytes = Buffer.byteLength(text);
    const max = THREATS.test(f) ? THREATS_MAX_BYTES : INTERNAL_MAX_BYTES;
    if (bytes > max) {
      code = 1;
      out.push(`internal/${f} is ${bytes} bytes, cap ${max}: cut what the code already says`);
    }
    const n = text.split("\n").length - 1;
    if (n > CONTENTS_AFTER && !/^Contents:/m.test(text)) out.push(`WARN internal/${f} has no Contents: line`);
  }
  const toc = existsSync(`${dir}/toc.md`) ? readFileSync(`${dir}/toc.md`, "utf8") : "";
  for (const f of docs.filter((d) => !toc.includes(`](${d})`))) {
    code = 1;
    out.push(`internal/toc.md has no row linking ${f}`);
  }
  return Promise.resolve({ code, out: out.join("\n") });
}

/** The first string argument of every it() and test() call. An it.each title with a `%` placeholder takes its id from
 * a table row, so in that file every string literal that is exactly an id counts as a title too. @param {string} src */
function itTitles(src) {
  const titles = [];
  let rowIds = false;
  for (const m of src.matchAll(/(?<![.\w])(?:it|test)(\.each)?\(/g)) {
    let i = (m.index ?? 0) + m[0].length;
    if (m[1]) {
      for (let depth = 1; depth > 0 && i < src.length; i++) depth += src[i] === "(" ? 1 : src[i] === ")" ? -1 : 0;
      if (src[i] !== "(") continue;
      i++;
    }
    const title = /^\s*(["'`])((?:\\.|(?!\1)[^\\])*)\1/.exec(src.slice(i));
    if (title?.[2]) titles.push(title[2]);
    if (m[1] && title?.[2]?.includes("%")) rowIds = true;
  }
  if (rowIds) for (const id of src.matchAll(/(["'`])([A-Z]+-\d+)\1/g)) titles.push(id[2]);
  return titles;
}

/** Every threat row that names a test file has its id in an it() title; rows whose file is not written yet are listed. */
function threatIds() {
  const sources = existsSync(`${ROOT}internal`)
    ? readdirSync(`${ROOT}internal`)
        .filter((f) => THREATS.test(f))
        .map((f) => `internal/${f}`)
    : [];
  if (sources.length === 0) return Promise.resolve({ code: 0, out: "" });
  const rows = sources.flatMap((src) =>
    [...readFileSync(`${ROOT}${src}`, "utf8").matchAll(/^\| ([A-Z]+-\d+) \|.*\| (test\/\S+\.test\.ts) \|$/gm)].map(
      ([, id, file]) => ({ src, id, file }),
    ),
  );
  const files = readdirSync(`${ROOT}test`, { recursive: true })
    .map(String)
    .filter((f) => f.endsWith(".test.ts"));
  const titles = files.flatMap((f) => itTitles(readFileSync(`${ROOT}test/${f}`, "utf8"))).join("\n");
  const missing = [];
  const unwritten = new Set();
  for (const { src, id, file } of rows) {
    if (!existsSync(`${ROOT}${file}`)) unwritten.add(`WARN ${src}: ${file} does not exist yet; its rows are unchecked`);
    else if (!new RegExp(`\\b${id}\\b`).test(titles))
      missing.push(`threat ${id} (${src}, ${file}) is in no it() title`);
  }
  const note = [...unwritten];
  return Promise.resolve({ code: missing.length ? 1 : 0, out: [...missing, ...note].join("\n") });
}

/** A runtime dependency needs a line in the repo's decisions file, read only where that folder exists. */
function dependencies() {
  const decisions = decisionsText();
  if (decisions === null) return Promise.resolve({ code: 0, out: "" });
  const deps = Object.keys(JSON.parse(readFileSync(`${ROOT}package.json`, "utf8")).dependencies ?? {});
  const bad = deps.filter((d) => !decisions.includes(d));
  return Promise.resolve({
    code: bad.length ? 1 : 0,
    out: bad.map((d) => `runtime dependency ${d} has no line in the venture's repo-decisions`).join("\n"),
  });
}

async function leak() {
  const script = git(["config", "--get", "gate.leakCheck"]);
  if (!script) return { code: 0, out: "skipped (gate.leakCheck unset)\n" };
  if (!existsSync(script))
    return { code: 0, out: `WARN leak-check did NOT run: gate.leakCheck names ${script}, which does not exist\n` };
  const base = git(["rev-parse", "--verify", "--quiet", "origin/main"]);
  if (!base || base === git(["rev-parse", "HEAD"]))
    return { code: 0, out: "skipped (no commits ahead of origin/main)\n" };
  return run(script, [ROOT, "--range", "origin/main..HEAD"]);
}

/** Private paths, tracked files .gitignore names (a generated page re-added by a reset), and hooks git would skip. */
function trackedPaths() {
  const bad = [
    ...lines(git(["ls-files"]))
      .filter((f) => PRIVATE_PATH.test(f))
      .map((f) => `tracked private path: ${f}`),
    ...lines(git(["ls-files", "-i", "-c", "--exclude-standard"])).map((f) => `tracked but ignored: ${f}`),
    // Git silently skips a hook that is not executable.
    ...lines(git(["ls-files", "-s", "tools/hooks"]))
      .filter((l) => !l.startsWith("100755"))
      .map((l) => `hook not executable (git update-index --chmod=+x): ${l.split("\t")[1]}`),
  ];
  return Promise.resolve({ code: bad.length ? 1 : 0, out: bad.join("\n") });
}

const codeFiles = () =>
  lines(git(["ls-files", "-co", "--exclude-standard", "--", ...LITERAL_SCOPE])).filter(
    (f) => /\.(?:js|ts)$/.test(f) && existsSync(`${ROOT}${f}`),
  );

/** Copied blocks, each counted once however long; comments, import statements and lone brackets are left out. */
function duplication() {
  /** @type {Map<string, { f: string, i: number, n: number }>} */
  const seen = new Map();
  /** @type {string[]} */
  const pairs = [];
  for (const f of codeFiles().sort()) {
    const kept = readFileSync(`${ROOT}${f}`, "utf8")
      .replace(/^import\s[^;]*;/gm, (statement) => statement.replace(/[^\n]/g, ""))
      .split("\n")
      .map((line, i) => ({ line: line.trim(), n: i + 1 }))
      .filter(({ line }) => line.length > 3 && !/^(?:\/\/|\*|\/\*)/.test(line));
    /** @type {{ f: string, i: number } | undefined} the first copy of the window before this one */
    let last;
    for (let i = 0; i + DUP_LINES <= kept.length; i++) {
      const block = kept.slice(i, i + DUP_LINES);
      const key = block.map((l) => l.line).join("\n");
      const n = block[0]?.n ?? 0;
      const first = seen.get(key);
      if (!first) seen.set(key, { f, i, n });
      else if (first.f !== last?.f || first.i !== last.i + 1) pairs.push(`${first.f}:${first.n} = ${f}:${n}`);
      last = first;
    }
  }
  const advice = `${pairs.length} copied blocks, DUP_MAX is ${DUP_MAX}: share one, or lower DUP_MAX when it falls`;
  if (pairs.length > DUP_MAX) return Promise.resolve({ code: 1, out: [...pairs, advice].join("\n") });
  return Promise.resolve({ code: 0, out: pairs.length < DUP_MAX ? `WARN ${advice}` : "" });
}

/** A repeated literal has one owner: a copy elsewhere names the owner to import. */
function literals() {
  const files = codeFiles();
  /** @type {string[]} */
  const bad = [];
  for (const f of files) {
    const rules = LITERAL_RULES.filter((r) => r.owner !== f && (r.only?.test(f) ?? true));
    lines(readFileSync(`${ROOT}${f}`, "utf8")).forEach((line, i) => {
      const text = code(line);
      for (const r of rules) if (r.re.test(text)) bad.push(`${f}:${i + 1}: import ${r.use} from ${r.owner}`);
    });
  }
  return Promise.resolve({ code: bad.length ? 1 : 0, out: bad.join("\n") });
}

/**
 * Shipped copy holds no en or em dash, no phrase from tools/never-say.txt (`#` lines are comments) and no mark that waits
 * for a day (EARLIER-RELEASE-DAY, or any other name): write the day over it.
 */
function copy() {
  const phrases = lines(readFileSync(`${ROOT}tools/never-say.txt`, "utf8"))
    .map((l) => l.trim().toLowerCase())
    .filter((l) => l && !l.startsWith("#"));
  const files = lines(git(["ls-files", "--", ...COPY])).filter((f) => existsSync(`${ROOT}${f}`));
  /** @type {string[]} */
  const bad = [];
  for (const f of files) {
    const raw = readFileSync(`${ROOT}${f}`, "utf8");
    for (const [mark] of raw.matchAll(/\b[A-Z]+(?:-[A-Z]+)*-DAY\b/g)) bad.push(`${f}: ${mark} waits for its day`);
    const text = raw.toLowerCase();
    if (/[\u2013\u2014]/.test(text)) bad.push(`${f}: an en or em dash`);
    for (const p of phrases)
      if (new RegExp(`\\b${p.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`).test(text)) bad.push(`${f}: never say "${p}"`);
  }
  return Promise.resolve({ code: bad.length ? 1 : 0, out: bad.join("\n") });
}

/** tools/features.json lists every `data-feature` hook ("area": "suffix suffix"): each must still be in public/ (a literal,
 * or the prefix of a template), and each id the pages and the gallery (public/dev) name must be listed, so a refactor
 * cannot drop a control and a new one gets registered. State ids stay owned by public/dev/fixtures*.js and are not
 * derived from feature ids, so there is no state-per-feature check. */
function features() {
  const read = (/** @type {string} */ f) => readFileSync(`${ROOT}${f}`, "utf8");
  const listed = Object.entries(JSON.parse(read("tools/features.json"))).flatMap(([area, rest]) =>
    String(rest)
      .split(" ")
      .map((s) => `${area}-${s}`),
  );
  const files = lines(git(["ls-files", "public"])).filter((f) => /\.(?:js|html)$/.test(f) && existsSync(`${ROOT}${f}`));
  const page = files.filter((f) => !f.startsWith("public/dev/")).map(read);
  const text = page.join("\n");
  const bad = listed
    .filter((id) => !new RegExp(`["'\`]${id}["'\`]|\`${id.replace(/[^-]*$/, "")}\\$\\{`).test(text))
    .map((id) => `features.json: ${id} is in no public/ source`);
  // An attribute or selector, or a helper call such as action(label, "admin-gate", run).
  const named =
    /data-feature(?:=|["']?\s*:\s*)["']([a-z0-9-]+)|\b(?:action|barButton|button)\([^\n]*?,\s*"([a-z]+-[a-z-]+)"/g;
  for (const id of new Set(
    [...page, ...files.map(read)].flatMap((t) => [...t.matchAll(named)].map((m) => m[1] ?? m[2])),
  ))
    if (!listed.includes(String(id))) bad.push(`public/ names data-feature ${id}: add it to tools/features.json`);
  return Promise.resolve({ code: bad.length ? 1 : 0, out: bad.join("\n") });
}

/** A comment in src/ or public/ that names a .md file names one that exists: a tracked path, or a bare name or internal/
 * path in internal/ (gitignored: skipped where that folder is absent, as in CI). */
function citations() {
  const tracked = new Set(lines(git(["ls-files"])));
  const hasInternal = existsSync(`${ROOT}internal`);
  const bad = [];
  for (const f of [...tracked].filter(
    (f) => /^(?:src|public)\/.+\.(?:[jt]s|css|html)$/.test(f) && existsSync(`${ROOT}${f}`),
  )) {
    for (const path of citedDocs(readFileSync(`${ROOT}${f}`, "utf8"))) {
      const priv = !path.includes("/") || path.startsWith("internal/");
      const ok =
        path === "CLAUDE.md" ||
        (priv ? !hasInternal || existsSync(`${ROOT}internal/${path.replace(/^internal\//, "")}`) : tracked.has(path));
      if (!ok) bad.push(`${f}: cites ${path}, which does not exist`);
    }
  }
  return Promise.resolve({ code: bad.length ? 1 : 0, out: bad.join("\n") });
}

/** A step over the shared docs: outside the main checkout its failures are WARN lines.
 * @param {() => Promise<{ code: number, out: string }>} fn */
const mainOnly = (fn) => async () => {
  const result = await fn();
  if (result.code === 0 || ROOT === `${MAIN}/`) return result;
  return { code: 0, out: result.out.replace(/^(?!WARN )(?=.)/gm, "WARN ") };
};

/** @type {{ name: string, fn: () => Promise<{ code: number, out: string, show?: boolean }> }[][]} */
const STAGES = [
  [{ name: "format+lint", fn: format }],
  [{ name: "build", fn: build }],
  [
    { name: "typecheck", fn: npm("typecheck") },
    // The two suites of package.json's `test`, side by side. The build stage already did what `pretest` would.
    { name: "test", fn: () => run(bin("vitest"), ["run"]) },
    { name: "test public", fn: () => run(bin("vitest"), ["run", "--config", "vitest.public.config.ts"]) },
    { name: "html-validate", fn: npm("html-validate") },
    { name: "knip", fn: () => run(bin("knip"), ["--no-progress"]) },
    { name: "size", fn: size },
    { name: "budgets", fn: budgets },
    { name: "internal docs", fn: mainOnly(internalDocs) },
    { name: "refs", fn: refsAndModules },
    { name: "threat ids", fn: threatIds },
    { name: "dependencies", fn: dependencies },
    { name: "tracked paths", fn: trackedPaths },
    { name: "copy", fn: copy },
    { name: "literals", fn: literals },
    { name: "duplication", fn: duplication },
    { name: "features", fn: features },
    { name: "citations", fn: mainOnly(citations) },
    { name: "leak-check", fn: leak },
  ],
];

// One gate at a time across every worktree of this repo: concurrent suites starve each other into worker-start and
// test timeouts. The lock is a directory in the shared git dir; a holder that died, or one older than 10 minutes,
// is taken over. Waiting does not count toward the time target.
const LOCK = resolve(ROOT, git(["rev-parse", "--git-common-dir"]).trim(), "bloop-gate.lock");
const alive = (/** @type {number} */ pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return /** @type {NodeJS.ErrnoException} */ (e).code === "EPERM";
  }
};
for (let waited = false; ; ) {
  try {
    mkdirSync(LOCK);
    writeFileSync(`${LOCK}/pid`, String(process.pid));
    break;
  } catch {
    const pid = Number(existsSync(`${LOCK}/pid`) ? readFileSync(`${LOCK}/pid`, "utf8") : 0);
    const old = existsSync(LOCK) && Date.now() - statSync(LOCK).mtimeMs > 10 * 60_000;
    if (old || (pid && !alive(pid))) rmSync(LOCK, { recursive: true, force: true });
    else {
      if (!waited) console.log(`waiting for another gate (pid ${pid || "?"}) to finish`);
      waited = true;
      await new Promise((r) => setTimeout(r, 1000));
    }
  }
}
process.on("exit", () => rmSync(LOCK, { recursive: true, force: true }));
for (const sig of ["SIGINT", "SIGTERM"]) process.on(sig, () => process.exit(130));

const PAGE_TESTS = ["test/auth.test.ts", "test/release-day.test.ts"];
const SHORT_STEPS = ["html-validate", "size", "copy", "refs", "leak-check"];
const short = contentOnly(gitIn);
if (short) console.log("only content/ changed since origin/main: the short run");
const stages = short
  ? STAGES.map((stage) =>
      stage.some((step) => step.name === "test")
        ? [
            { name: "page tests", fn: () => run(bin("vitest"), ["run", ...PAGE_TESTS]) },
            ...stage.filter((step) => SHORT_STEPS.includes(step.name)),
          ]
        : stage,
    )
  : STAGES;

const started = Date.now();
/** @type {string[]} */
const failedSteps = [];
for (const stage of stages) {
  if (failedSteps.length) break;
  const results = await Promise.all(
    stage.map(async ({ name, fn }) => {
      const t = Date.now();
      /** @type {{ code: number, out: string, show?: boolean }} */
      let result;
      try {
        result = await fn();
      } catch (e) {
        // A step that throws fails by name, so the last line still lists it.
        result = { code: 1, out: `${name} threw: ${e}\n` };
      }
      return { name, ...result, s: (Date.now() - t) / 1000 };
    }),
  );
  for (const r of results) {
    console.log(`${r.code === 0 ? "ok  " : "FAIL"} ${r.name.padEnd(14)} ${r.s.toFixed(1)}s`);
    if (r.out.trim() && (r.code !== 0 || r.show || /WARN|rewrote|skipped/i.test(r.out))) console.log(r.out.trimEnd());
    if (r.code !== 0) failedSteps.push(r.name);
  }
}
const total = (Date.now() - started) / 1000;
// Wall time is the regrowth control: past twice the target the gate fails, so a slow suite is fixed, not tolerated.
// Only a known machine can tell growth from a slow day, so CI's rented one prints the same number as a warning.
if (!failedSteps.length && total > TARGET_S * 2) {
  console.log(
    `${process.env.CI ? "WARN" : "FAIL"} gate took ${total.toFixed(1)}s, more than twice its ${TARGET_S}s target: make the slow step faster`,
  );
  if (!process.env.CI) failedSteps.push("time");
}
// A step with nothing to read says ok, so a checkout without its private files says so here.
const absent = process.env.CI ? [] : ["CLAUDE.md", "internal", "tasks"].filter((f) => !existsSync(`${ROOT}${f}`));
if (absent.length)
  console.log(
    `WARN not in this checkout: ${absent.join(", ")}. The checks on them were skipped (tools/wt.mjs links them in a new worktree)`,
  );
if (!process.env.CI && ![DECISIONS, OPS].every((dir) => existsSync(dir)))
  console.log(
    "WARN the context folder is not there: the checks on the repo's decisions and guides were skipped (git config gate.venture names it)",
  );
console.log(
  failedSteps.length
    ? `gate FAILED (${failedSteps.join(", ")}) in ${total.toFixed(1)}s`
    : `gate passed in ${total.toFixed(1)}s (target ${TARGET_S}s)`,
);
// exitCode, not exit(): on a pipe (CI) exit() drops buffered output, and with it the FAIL line that names the step.
process.exitCode = failedSteps.length ? 1 : 0;
